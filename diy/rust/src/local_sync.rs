//! PC speaker playback delayed to stay in millisecond sync with TCL Q95K (`local_sync.rs`).
//!
//! Dynamically reads `LIVE_DELAY_MS` on every 10 ms audio wake so dragging the sync slider
//! or running acoustic auto-calibration shifts the delay line smoothly with zero stream restart.

use crate::win_scanner::{ComScope, OwnedHandle};
use audio_capture::CaptureFormat;
use crossbeam_channel::{bounded, Receiver, Sender};
use std::collections::VecDeque;
use std::sync::{
    atomic::{AtomicBool, AtomicU32, Ordering},
    Arc, Mutex, OnceLock,
};
use std::thread::{self, JoinHandle};
use windows::{
    core::HSTRING,
    Win32::{
        Media::Audio::*,
        System::{
            Com::{CoCreateInstance, CLSCTX_ALL},
            Threading::{CreateEventW, WaitForSingleObject},
        },
    },
};

static FEED: OnceLock<Mutex<Option<Sender<Vec<i16>>>>> = OnceLock::new();
static LIVE_DELAY_MS: AtomicU32 = AtomicU32::new(225);
static CALIBRATING_ZERO_DELAY: AtomicBool = AtomicBool::new(false);

const DEVICE_BUFFER_HNS: i64 = 250_000; // 25 ms shared-mode render buffer
const DRIFT_SLACK_MS: usize = 14;

pub fn set_delay_ms(delay_ms: u32) {
    LIVE_DELAY_MS.store(delay_ms.min(2000), Ordering::Relaxed);
}

pub fn current_delay_ms() -> u32 {
    LIVE_DELAY_MS.load(Ordering::Relaxed)
}

pub fn set_calibration_zero_delay(zero: bool) {
    CALIBRATING_ZERO_DELAY.store(zero, Ordering::SeqCst);
}

/// Copies one EQ-processed chunk to the PC sync renderer (no-op unless sync playback is active).
pub fn feed(pcm: &[i16]) {
    let Some(slot) = FEED.get() else { return };
    if let Ok(guard) = slot.lock() {
        if let Some(tx) = guard.as_ref() {
            let _ = tx.try_send(pcm.to_vec());
        }
    }
}

pub struct LocalSyncGuard {
    running: Arc<AtomicBool>,
    handle: Option<JoinHandle<()>>,
}

impl Drop for LocalSyncGuard {
    fn drop(&mut self) {
        if let Some(slot) = FEED.get() {
            if let Ok(mut guard) = slot.lock() {
                *guard = None;
            }
        }
        self.running.store(false, Ordering::SeqCst);
        if let Some(h) = self.handle.take() {
            let _ = h.join();
        }
    }
}

pub fn start(fmt: CaptureFormat, initial_delay_ms: u32, device_id: Option<String>) -> LocalSyncGuard {
    set_delay_ms(initial_delay_ms);
    let (tx, rx) = bounded::<Vec<i16>>(320);
    let slot = FEED.get_or_init(|| Mutex::new(None));
    if let Ok(mut guard) = slot.lock() {
        *guard = Some(tx);
    }
    let running = Arc::new(AtomicBool::new(true));
    let flag = running.clone();
    let handle = thread::Builder::new()
        .name("diy-local-sync".into())
        .spawn(move || {
            if let Err(err) = render_loop(&rx, fmt, device_id, &flag) {
                tracing::warn!(%err, "PC sync playback stopped");
            }
        })
        .ok();
    tracing::info!(initial_delay_ms, "PC speakers sync renderer started");
    LocalSyncGuard { running, handle }
}

fn render_loop(
    rx: &Receiver<Vec<i16>>,
    fmt: CaptureFormat,
    device_id: Option<String>,
    running: &AtomicBool,
) -> Result<(), String> {
    let _com = ComScope::enter();
    let _mmcss = crate::win_loopback::MmcssGuard::enter();
    let ch = usize::from(fmt.channels);
    let rate = fmt.sample_rate as usize;
    let slack = rate * DRIFT_SLACK_MS / 1000;
    unsafe {
        let en: IMMDeviceEnumerator =
            CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL).map_err(|e| e.to_string())?;
        let dev = match device_id.as_deref() {
            Some(id) => en.GetDevice(&HSTRING::from(id)),
            None => en.GetDefaultAudioEndpoint(eRender, eConsole),
        }
        .map_err(|e| e.to_string())?;
        let client: IAudioClient = dev.Activate(CLSCTX_ALL, None).map_err(|e| e.to_string())?;
        let wf = WAVEFORMATEX {
            wFormatTag: WAVE_FORMAT_PCM as u16,
            nChannels: fmt.channels,
            nSamplesPerSec: fmt.sample_rate,
            nAvgBytesPerSec: fmt.sample_rate * u32::from(fmt.channels) * 2,
            nBlockAlign: fmt.channels * 2,
            wBitsPerSample: 16,
            cbSize: 0,
        };
        let flags = AUDCLNT_STREAMFLAGS_EVENTCALLBACK
            | AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM
            | AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY;
        client
            .Initialize(AUDCLNT_SHAREMODE_SHARED, flags, DEVICE_BUFFER_HNS, 0, &wf, None)
            .map_err(|e| e.to_string())?;
        let ev = OwnedHandle(CreateEventW(None, false, false, None).map_err(|e| e.to_string())?);
        client.SetEventHandle(ev.0).map_err(|e| e.to_string())?;
        let buf_frames = client.GetBufferSize().map_err(|e| e.to_string())? as usize;
        let render: IAudioRenderClient = client.GetService().map_err(|e| e.to_string())?;

        let init_frames = rate * current_delay_ms() as usize / 1000;
        let mut queue: VecDeque<i16> = VecDeque::with_capacity((rate * 3) * ch);
        queue.resize(init_frames * ch, 0);
        client.Start().map_err(|e| e.to_string())?;

        while running.load(Ordering::Relaxed) {
            let _ = WaitForSingleObject(ev.0, 25);
            while let Ok(chunk) = rx.try_recv() {
                queue.extend(chunk);
            }
            let target_ms = if CALIBRATING_ZERO_DELAY.load(Ordering::Relaxed) {
                0
            } else {
                current_delay_ms() as usize
            };
            let delay_frames = rate * target_ms / 1000;
            let padding = client.GetCurrentPadding().map_err(|e| e.to_string())? as usize;
            let total = queue.len() / ch + padding;
            if total > delay_frames + slack {
                let drop_frames = (total - delay_frames).min(queue.len() / ch);
                queue.drain(..drop_frames * ch);
            } else if total + slack < delay_frames && !queue.is_empty() {
                let pad_frames = (delay_frames - total).min(rate * 2);
                for _ in 0..(pad_frames * ch) {
                    queue.push_front(0);
                }
            }
            let avail = buf_frames.saturating_sub(padding);
            if avail == 0 {
                continue;
            }
            let ptr = render.GetBuffer(avail as u32).map_err(|e| e.to_string())?;
            let dst = std::slice::from_raw_parts_mut(ptr.cast::<i16>(), avail * ch);
            for slot in dst.iter_mut() {
                *slot = queue.pop_front().unwrap_or(0);
            }
            render.ReleaseBuffer(avail as u32, 0).map_err(|e| e.to_string())?;
        }
        let _ = client.Stop();
    }
    Ok(())
}
