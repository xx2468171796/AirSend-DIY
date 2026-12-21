//! PC speaker playback delayed to stay in sync with the soundbar (`local_sync.rs`).
//!
//! Every captured chunk that goes to AirPlay is also copied here and rendered on the PC
//! output after `delay_ms`, so PC speakers and the soundbar sound together. The delay line is
//! kept constant: excess queued audio (clock drift) is trimmed, gaps are filled with silence.

use crate::session_mute::MUTE_SILENCES_CAPTURE;
use crate::win_scanner::{ComScope, OwnedHandle};
use audio_capture::CaptureFormat;
use crossbeam_channel::{bounded, Receiver, Sender};
use std::collections::VecDeque;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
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

const DEVICE_BUFFER_HNS: i64 = 300_000; // 30 ms shared-mode render buffer
const DRIFT_SLACK_MS: usize = 15;

/// Copies one captured chunk to the PC renderer (no-op unless sync playback runs).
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

/// Starts PC playback of the captured stream, delayed by `delay_ms`.
pub fn start(fmt: CaptureFormat, delay_ms: u32, device_id: Option<String>) -> LocalSyncGuard {
    let (tx, rx) = bounded::<Vec<i16>>(256);
    let slot = FEED.get_or_init(|| Mutex::new(None));
    if let Ok(mut guard) = slot.lock() {
        *guard = Some(tx);
    }
    let running = Arc::new(AtomicBool::new(true));
    let flag = running.clone();
    let handle = thread::Builder::new()
        .name("diy-local-sync".into())
        .spawn(move || {
            if let Err(err) = render_loop(&rx, fmt, delay_ms, device_id, &flag) {
                tracing::warn!(%err, "PC sync playback stopped");
            }
        })
        .ok();
    tracing::info!(delay_ms, "PC speakers sync playback started");
    LocalSyncGuard { running, handle }
}

fn render_loop(
    rx: &Receiver<Vec<i16>>,
    fmt: CaptureFormat,
    delay_ms: u32,
    device_id: Option<String>,
    running: &AtomicBool,
) -> Result<(), String> {
    let _com = ComScope::enter();
    let _mmcss = crate::win_loopback::MmcssGuard::enter();
    let ch = usize::from(fmt.channels);
    let rate = fmt.sample_rate as usize;
    let delay_frames = rate * delay_ms as usize / 1000;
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
        let mut queue: VecDeque<i16> = VecDeque::with_capacity((delay_frames + rate) * ch);
        queue.resize(delay_frames * ch, 0);
        client.Start().map_err(|e| e.to_string())?;
        while running.load(Ordering::Relaxed) {
            let _ = WaitForSingleObject(ev.0, 40);
            while let Ok(chunk) = rx.try_recv() {
                queue.extend(chunk);
            }
            let padding = client.GetCurrentPadding().map_err(|e| e.to_string())? as usize;
            let total = queue.len() / ch + padding;
            if total > delay_frames + slack {
                let drop_frames = (total - delay_frames).min(queue.len() / ch);
                queue.drain(..drop_frames * ch);
            }
            let avail = buf_frames.saturating_sub(padding);
            if avail == 0 {
                continue;
            }
            let ptr = render.GetBuffer(avail as u32).map_err(|e| e.to_string())?;
            let dst = std::slice::from_raw_parts_mut(ptr.cast::<i16>(), avail * ch);
            let silent = MUTE_SILENCES_CAPTURE.load(Ordering::Relaxed);
            for slot in dst.iter_mut() {
                let s = queue.pop_front().unwrap_or(0);
                *slot = if silent { 0 } else { s };
            }
            render.ReleaseBuffer(avail as u32, 0).map_err(|e| e.to_string())?;
        }
        let _ = client.Stop();
    }
    Ok(())
}
