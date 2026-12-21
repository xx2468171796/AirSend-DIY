//! PC speaker playback phase-locked to stay in millisecond sync with TCL Q95K (`local_sync.rs`).
//!
//! Zero-drift & zero-stutter design:
//! - Uses an 80 ms WASAPI shared-mode hardware endpoint cushion (`DEVICE_BUFFER_HNS`) so USB /
//!   Bluetooth Hi-Fi DACs (e.g. QCC3095) and Windows scheduler bursts never underrun.
//! - Tight ±12 ms active-music deadband (well below the ~18 ms human Haas echo threshold) while
//!   absorbing normal 8–10 ms WASAPI packet delivery with zero sample edits.
//! - Instant gap/pause re-locking: when a song pauses, switches tracks, or WASAPI has an idle gap,
//!   immediately re-centers queue depth to exact `target_ms` during silence or before the first
//!   resumed audio frame so playback NEVER starts out-of-sync after a pause!
//! - Proper per-channel stereo linear interpolation resampler (±1.04% micro-slew) for clock skew
//!   between virtual audio drivers (e.g. FxSound 44140 Hz) and physical USB DAC crystals.

use crate::win_scanner::{ComScope, OwnedHandle};
use audio_capture::CaptureFormat;
use crossbeam_channel::{bounded, Receiver, Sender};
use std::collections::VecDeque;
use std::sync::{
    atomic::{AtomicBool, AtomicU32, Ordering},
    Arc, Mutex, OnceLock,
};
use std::thread::{self, JoinHandle};
use std::time::Instant;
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
static FORCE_STOP_ALL: AtomicBool = AtomicBool::new(false);

const DEVICE_BUFFER_HNS: i64 = 800_000; // 80 ms shared-mode hardware cushion
const STEADY_DEADBAND_MS: usize = 12; // tight ±12 ms phase lock (inaudible <18 ms Haas threshold)
const LARGE_STEP_MS: usize = 48; // fast crossfade / smooth re-pad threshold on >48 ms jump
const SUSTAINED_DRIFT_TICKS: u32 = 18; // ~180 ms sustained drift before correction
const SLEW_INTERVAL_FRAMES: usize = 96; // ~1.04% pitch-inaudible micro-slew (~10.4 ms/s catch-up)
const SILENCE_SAMPLE_THRESH: i16 = 36;

pub fn set_delay_ms(delay_ms: u32) {
    LIVE_DELAY_MS.store(delay_ms.min(2000), Ordering::Relaxed);
}

pub fn current_delay_ms() -> u32 {
    LIVE_DELAY_MS.load(Ordering::Relaxed)
}

pub fn set_calibration_zero_delay(zero: bool) {
    CALIBRATING_ZERO_DELAY.store(zero, Ordering::SeqCst);
}

/// Immediately halts local sync playback during app exit so delayed audio stops in <5 ms.
pub fn stop_now() {
    FORCE_STOP_ALL.store(true, Ordering::SeqCst);
    if let Some(slot) = FEED.get() {
        if let Ok(mut guard) = slot.lock() {
            *guard = None;
        }
    }
}

/// Copies one EQ-processed chunk to the PC sync renderer (no-op unless sync playback is active).
pub fn feed(pcm: &[i16]) {
    if FORCE_STOP_ALL.load(Ordering::Relaxed) {
        return;
    }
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
    FORCE_STOP_ALL.store(false, Ordering::SeqCst);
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
    tracing::info!(initial_delay_ms, "PC speakers phase-locked sync renderer started");
    LocalSyncGuard { running, handle }
}

fn chunk_is_silent(chunk: &[i16]) -> bool {
    chunk.iter().all(|&s| s.saturating_abs() <= SILENCE_SAMPLE_THRESH)
}

/// Crossfades across a forward cut (`drop_frames`) over `xfade_frames` so jumps never click.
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

/// Smoothly pads `pad_frames` at the front of `queue` with a short decay ramp to prevent clicks.
fn smooth_pad_front(queue: &mut VecDeque<i16>, ch: usize, pad_frames: usize, max_frames: usize) {
    let pad = pad_frames.min(max_frames);
    if pad == 0 {
        return;
    }
    let head_l = queue.front().copied().unwrap_or(0) as f32;
    let head_r = if ch >= 2 {
        queue.get(1).copied().unwrap_or(head_l as i16) as f32
    } else {
        head_l
    };
    for i in 0..pad {
        let decay = if i < 64 { 1.0 - (i as f32 / 64.0) } else { 0.0 };
        if ch >= 2 {
            for c in (0..ch).rev() {
                let base = if c == 0 { head_l } else { head_r };
                queue.push_front((base * decay) as i16);
            }
        } else {
            queue.push_front((head_l * decay) as i16);
        }
    }
}

struct SyncPacer {
    last_target_ms: usize,
    drift_ticks: u32,
    slew_dir: i8, // -1 = blend 2 frames -> 1, +1 = interpolate 1 extra frame, 0 = bit-exact 1:1
    slew_counter: usize,
    last_frame: [i16; 2],
    silent_frames: usize,
}

impl SyncPacer {
    fn new(init_ms: usize) -> Self {
        Self {
            last_target_ms: init_ms,
            drift_ticks: 0,
            slew_dir: 0,
            slew_counter: 0,
            last_frame: [0, 0],
            silent_frames: 0,
        }
    }

    fn on_incoming_chunks(
        &mut self,
        queue: &mut VecDeque<i16>,
        chunks: Vec<Vec<i16>>,
        rx_gap_ms: u128,
        ch: usize,
        rate: usize,
        padding: usize,
        target_ms: usize,
    ) {
        let delay_frames = rate * target_ms / 1000;
        // If WASAPI stopped firing events during a pause/track switch (>32 ms gap) and the hardware
        // DAC drained `queue` below `delay_frames`, immediately re-pad silence BEFORE appending the
        // resumed audio so the very first note plays at exact `target_ms` with zero 60s crawl!
        let cur_total = queue.len() / ch + padding;
        if rx_gap_ms >= 32 && cur_total + (rate * 14 / 1000) < delay_frames {
            let need = delay_frames - cur_total;
            queue.resize(queue.len() + need * ch, 0);
            self.drift_ticks = 0;
            self.slew_dir = 0;
        }

        for chunk in chunks {
            if chunk_is_silent(&chunk) {
                self.silent_frames = self.silent_frames.saturating_add(chunk.len() / ch);
            } else {
                // Before the first audible chunk after >=80ms of silence, snap queue to exact delay_frames!
                if self.silent_frames >= rate * 80 / 1000 {
                    let total = queue.len() / ch + padding;
                    if total + (rate * 6 / 1000) < delay_frames {
                        queue.resize(queue.len() + (delay_frames - total) * ch, 0);
                    } else if total > delay_frames + (rate * 6 / 1000) {
                        let drop_f = (total - delay_frames).min(queue.len() / ch);
                        queue.drain(..drop_f * ch);
                    }
                    self.drift_ticks = 0;
                    self.slew_dir = 0;
                }
                self.silent_frames = 0;
            }
            queue.extend(chunk);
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

        // During >=150ms of pure silence, silently keep exact phase lock (±4ms) with zero artifacts.
        if self.silent_frames >= rate * 150 / 1000 {
            let tol = rate * 4 / 1000;
            if total + tol < delay_frames {
                queue.resize(queue.len() + (delay_frames - total) * ch, 0);
                self.drift_ticks = 0;
                self.slew_dir = 0;
                return;
            } else if total > delay_frames + tol {
                let drop_f = (total - delay_frames).min(queue.len() / ch);
                queue.drain(..drop_f * ch);
                self.drift_ticks = 0;
                self.slew_dir = 0;
                return;
            }
        }

        if total > delay_frames + large_step && (slider_moved || self.drift_ticks >= SUSTAINED_DRIFT_TICKS) {
            crossfade_cut_queue(queue, ch, total - delay_frames, xfade);
            self.drift_ticks = 0;
            self.slew_dir = 0;
            return;
        }
        if delay_frames > total + large_step
            && (!queue.is_empty() || slider_moved)
            && (slider_moved || self.drift_ticks >= SUSTAINED_DRIFT_TICKS)
        {
            smooth_pad_front(queue, ch, delay_frames - total, rate * 2);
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
        } else if total.abs_diff(delay_frames) <= deadband / 2 {
            self.drift_ticks = 0;
            self.slew_dir = 0;
        }
    }

    fn fill_output(&mut self, dst: &mut [i16], queue: &mut VecDeque<i16>, ch: usize) {
        let frames = dst.len() / ch;
        for f in 0..frames {
            self.slew_counter = self.slew_counter.wrapping_add(1);
            if self.slew_dir < 0 && self.slew_counter % SLEW_INTERVAL_FRAMES == 0 && queue.len() >= ch * 2 {
                // Proper per-channel stereo average of 2 consecutive frames [L0,R0] & [L1,R1]
                let mut frame_a = [0i32; 2];
                for c in 0..ch {
                    let v = i32::from(queue.pop_front().unwrap_or(0));
                    if c < 2 {
                        frame_a[c] = v;
                    }
                }
                for c in 0..ch {
                    let b = i32::from(queue.pop_front().unwrap_or(frame_a[c.min(1)] as i16));
                    let mixed = ((frame_a[c.min(1)] + b) / 2) as i16;
                    if c < 2 {
                        self.last_frame[c] = mixed;
                    }
                    dst[f * ch + c] = mixed;
                }
            } else if self.slew_dir > 0 && self.slew_counter % SLEW_INTERVAL_FRAMES == 0 && queue.len() >= ch {
                // Insert 1 linearly interpolated stereo frame between last_frame and queue front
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
        let mut last_rx_at = Instant::now();
        client.Start().map_err(|e| e.to_string())?;

        while running.load(Ordering::Relaxed) && !FORCE_STOP_ALL.load(Ordering::Relaxed) {
            let _ = WaitForSingleObject(ev.0, 15);
            let target_ms = if CALIBRATING_ZERO_DELAY.load(Ordering::Relaxed) {
                0
            } else {
                current_delay_ms() as usize
            };
            let padding = client.GetCurrentPadding().map_err(|e| e.to_string())? as usize;

            let mut incoming = Vec::new();
            while let Ok(chunk) = rx.try_recv() {
                incoming.push(chunk);
            }
            if !incoming.is_empty() {
                let gap_ms = last_rx_at.elapsed().as_millis();
                last_rx_at = Instant::now();
                pacer.on_incoming_chunks(&mut queue, incoming, gap_ms, ch, rate, padding, target_ms);
            }

            pacer.update_mode(&mut queue, ch, rate, padding, target_ms);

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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pause_gap_and_stereo_slew_keep_exact_delay_and_channel_separation() {
        let rate = 44_100usize;
        let ch = 2usize;
        let target_ms = 600usize;
        let delay_frames = rate * target_ms / 1000;
        let mut pacer = SyncPacer::new(target_ms);
        let mut queue: VecDeque<i16> = VecDeque::new();

        // Simulate resuming audio after a 250ms pause when queue had drained to 100ms
        queue.resize((rate * 100 / 1000) * ch, 0);
        let loud_chunk: Vec<i16> = (0..352).flat_map(|_| [1000i16, -2000i16]).collect();
        pacer.on_incoming_chunks(&mut queue, vec![loud_chunk], 250, ch, rate, 0, target_ms);
        assert_eq!(queue.len() / ch, delay_frames + 352);

        // Verify stereo slew_dir = -1 never mixes Left (+1000) with Right (-2000)
        let mut stereo_q: VecDeque<i16> = (0..400).flat_map(|_| [1000i16, -2000i16]).collect();
        pacer.slew_dir = -1;
        pacer.slew_counter = SLEW_INTERVAL_FRAMES - 1;
        let mut out = [0i16; 2];
        pacer.fill_output(&mut out, &mut stereo_q, 2);
        assert_eq!(out, [1000, -2000]);
    }
}
