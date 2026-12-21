//! PC speaker playback delayed to stay in millisecond sync with TCL Q95K (`local_sync.rs`).
//!
//! Zero-stutter design:
//! - Uses an 80 ms WASAPI shared-mode hardware endpoint cushion (`DEVICE_BUFFER_HNS`) so USB /
//!   Bluetooth Hi-Fi DACs (e.g. QCC3095) and Windows scheduler bursts never underrun.
//! - Uses a wide ±55 ms steady-state jitter deadband so normal 15–30 ms WASAPI process-loopback
//!   capture bursts never drop or zero-pad a single sample.
//! - When the user drags the sync slider or sustained clock drift exceeds the deadband for >240 ms,
//!   uses click-free linear interpolation slew / 12 ms crossfade — NEVER hard zero insertion!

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

const DEVICE_BUFFER_HNS: i64 = 800_000; // 80 ms shared-mode hardware cushion
const STEADY_DEADBAND_MS: usize = 55; // absorbs 15-35 ms WASAPI capture bursts with 0 edits
const LARGE_STEP_MS: usize = 160; // threshold for 12 ms crossfade jump vs gentle 0.78% slew
const SUSTAINED_DRIFT_TICKS: u32 = 24; // ~240 ms sustained drift required before micro-slew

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
    let (tx, rx) = bounded::<Vec<i16>>(400);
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
    tracing::info!(initial_delay_ms, "PC speakers zero-stutter sync renderer started");
    LocalSyncGuard { running, handle }
}

/// Crossfades across a large forward cut (`drop_frames`) over `xfade_frames` so slider jumps never click.
fn crossfade_cut_queue(queue: &mut VecDeque<i16>, ch: usize, drop_frames: usize, xfade_frames: usize) {
    let q_frames = queue.len() / ch;
    let xfade = xfade_frames.min(drop_frames).min(q_frames.saturating_sub(drop_frames));
    if xfade > 0 {
        for f in 0..xfade {
            let w_new = (f + 1) as f32 / (xfade + 1) as f32;
            let w_old = 1.0 - w_new;
            for c in 0..ch {
                let old_s = queue[f * ch + c] as f32;
                let new_s = queue[(drop_frames + f) * ch + c] as f32;
                queue[(drop_frames + f) * ch + c] = (old_s * w_old + new_s * w_new).round() as i16;
            }
        }
    }
    let actual_drop = drop_frames.min(q_frames);
    queue.drain(..actual_drop * ch);
}

struct SyncPacer {
    last_target_ms: usize,
    drift_ticks: u32,
    slew_dir: i8, // -1 = gently drop 1/128 frame, +1 = gently dup 1/128 frame, 0 = bit-exact 1:1
    slew_counter: usize,
    last_frame: [i16; 2],
}

impl SyncPacer {
    fn new(init_ms: usize) -> Self {
        Self {
            last_target_ms: init_ms,
            drift_ticks: 0,
            slew_dir: 0,
            slew_counter: 0,
            last_frame: [0, 0],
        }
    }

    fn update_mode(&mut self, queue: &mut VecDeque<i16>, ch: usize, rate: usize, padding: usize, target_ms: usize) {
        let delay_frames = rate * target_ms / 1000;
        let deadband = rate * STEADY_DEADBAND_MS / 1000;
        let large_step = rate * LARGE_STEP_MS / 1000;
        let xfade = rate * 12 / 1000;
        let total = queue.len() / ch + padding;
        let slider_moved = target_ms.abs_diff(self.last_target_ms) >= 10;
        self.last_target_ms = target_ms;

        if total > delay_frames + large_step && (slider_moved || self.drift_ticks >= SUSTAINED_DRIFT_TICKS) {
            crossfade_cut_queue(queue, ch, total - delay_frames, xfade);
            self.drift_ticks = 0;
            self.slew_dir = 0;
            return;
        }
        if slider_moved && delay_frames > total + large_step {
            // Smoothly ramp into silence pad only on an explicit large rightward user slider drag
            let pad = (delay_frames - total).min(rate * 2);
            let head_l = queue.front().copied().unwrap_or(0) as f32;
            let head_r = queue.get(1 % ch.max(1)).copied().unwrap_or(head_l as i16) as f32;
            for i in 0..pad {
                let decay = if i < 64 { 1.0 - (i as f32 / 64.0) } else { 0.0 };
                if ch >= 2 {
                    queue.push_front((head_r * decay) as i16);
                    queue.push_front((head_l * decay) as i16);
                } else {
                    queue.push_front((head_l * decay) as i16);
                }
            }
            self.drift_ticks = 0;
            self.slew_dir = 0;
            return;
        }

        if total > delay_frames + deadband {
            self.drift_ticks = self.drift_ticks.saturating_add(1);
            if self.drift_ticks >= SUSTAINED_DRIFT_TICKS || slider_moved {
                self.slew_dir = -1;
            }
        } else if total + deadband < delay_frames && !queue.is_empty() {
            self.drift_ticks = self.drift_ticks.saturating_add(1);
            if self.drift_ticks >= SUSTAINED_DRIFT_TICKS || slider_moved {
                self.slew_dir = 1;
            }
        } else if total.abs_diff(delay_frames) <= deadband / 3 {
            self.drift_ticks = 0;
            self.slew_dir = 0;
        }
    }

    fn fill_output(&mut self, dst: &mut [i16], queue: &mut VecDeque<i16>, ch: usize) {
        let frames = dst.len() / ch;
        for f in 0..frames {
            self.slew_counter = self.slew_counter.wrapping_add(1);
            if self.slew_dir < 0 && self.slew_counter % 128 == 0 && queue.len() >= ch * 2 {
                // Blend 2 adjacent stereo frames into 1 (0.78% tempo speedup, click-free)
                for c in 0..ch {
                    let a = i32::from(queue.pop_front().unwrap_or(0));
                    let b = i32::from(queue.front().copied().unwrap_or(a as i16));
                    let mixed = ((a + b) / 2) as i16;
                    if c < 2 {
                        self.last_frame[c] = mixed;
                    }
                    dst[f * ch + c] = mixed;
                }
                if ch == 2 {
                    let _ = queue.pop_front();
                    let next_r = queue.pop_front().unwrap_or(self.last_frame[1]);
                    self.last_frame[1] = ((i32::from(self.last_frame[1]) + i32::from(next_r)) / 2) as i16;
                    dst[f * ch + 1] = self.last_frame[1];
                }
            } else if self.slew_dir > 0 && self.slew_counter % 128 == 0 && queue.len() >= ch {
                // Insert 1 linearly interpolated frame between last_frame and queue front (0.78% slowdown)
                for c in 0..ch {
                    let prev = i32::from(self.last_frame[c.min(1)]);
                    let next = i32::from(queue.get(c).copied().unwrap_or(0));
                    dst[f * ch + c] = ((prev + next) / 2) as i16;
                }
            } else if queue.len() >= ch {
                for c in 0..ch {
                    let s = queue.pop_front().unwrap_or(0);
                    if c < 2 {
                        self.last_frame[c] = s;
                    }
                    dst[f * ch + c] = s;
                }
            } else {
                // Smooth exponential tail decay when source pauses so stopping never clicks
                for c in 0..ch {
                    let idx = c.min(1);
                    self.last_frame[idx] = ((i32::from(self.last_frame[idx]) * 15) / 16) as i16;
                    if self.last_frame[idx].abs() < 4 {
                        self.last_frame[idx] = 0;
                    }
                    dst[f * ch + c] = self.last_frame[idx];
                }
            }
        }
    }
}

fn render_loop(
    rx: &Receiver<Vec<i16>>,
    fmt: CaptureFormat,
    device_id: Option<String>,
    running: &AtomicBool,
) -> Result<(), String> {
    let _com = ComScope::enter();
    let _mmcss = crate::win_loopback::MmcssGuard::enter();
    let ch = usize::from(fmt.channels).max(1);
    let rate = fmt.sample_rate as usize;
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

        let init_ms = current_delay_ms() as usize;
        let init_frames = rate * init_ms / 1000;
        let mut queue: VecDeque<i16> = VecDeque::with_capacity((rate * 3) * ch);
        queue.resize(init_frames * ch, 0);
        let mut pacer = SyncPacer::new(init_ms);
        client.Start().map_err(|e| e.to_string())?;

        while running.load(Ordering::Relaxed) {
            let _ = WaitForSingleObject(ev.0, 20);
            while let Ok(chunk) = rx.try_recv() {
                queue.extend(chunk);
            }
            let target_ms = if CALIBRATING_ZERO_DELAY.load(Ordering::Relaxed) {
                0
            } else {
                current_delay_ms() as usize
            };
            let padding = client.GetCurrentPadding().map_err(|e| e.to_string())? as usize;
            pacer.update_mode(&mut queue, ch, rate, padding, target_ms);

            // Cap hardware buffer fill when target_ms < 80ms so ultra-small sync delays stay exact
            let delay_frames = rate * target_ms / 1000;
            let hw_cap = (delay_frames + rate * 22 / 1000).clamp(rate * 20 / 1000, buf_frames);
            let avail = hw_cap.saturating_sub(padding);
            if avail == 0 {
                continue;
            }
            let ptr = render.GetBuffer(avail as u32).map_err(|e| e.to_string())?;
            let dst = std::slice::from_raw_parts_mut(ptr.cast::<i16>(), avail * ch);
            pacer.fill_output(dst, &mut queue, ch);
            render.ReleaseBuffer(avail as u32, 0).map_err(|e| e.to_string())?;
        }
        let _ = client.Stop();
    }
    Ok(())
}
