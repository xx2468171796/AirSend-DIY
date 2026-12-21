//! Automatic PC + Soundbar Acoustic Delay Calibration & Sync Beat Generator (`auto_calibrate.rs`).
//!
//! Two-layer automatic alignment:
//! 1. **Acoustic Microphone Matched-Filter Calibration**: Emits a 100 ms Hann-windowed linear FM chirp
//!    (`900 Hz -> 3400 Hz`) first through the PC speaker (`local_sync` at 0 ms extra delay) and then
//!    through the TCL Q95K AirPlay stream, capturing both via the PC microphone and computing exact
//!    time-of-arrival difference `T_soundbar - T_pc` via coarse-to-fine cross-correlation.
//! 2. **Hardware Pipeline Auto-Model & Live Woodblock Metronome**: When no physical microphone signal
//!    is present (or whenever AirPlay latency changes), computes optimal delay from AirPlay render delay,
//!    encoder buffer, and Bluetooth/wired PC endpoint profile, plus optional live dual-speaker beat ticks.

use crate::pc_audio::device_friendly_name;
use crate::win_scanner::{ComScope, OwnedHandle};
use serde::Serialize;
use std::f64::consts::PI;
use std::ptr;
use std::sync::{
    atomic::{AtomicBool, AtomicU64, Ordering},
    Mutex, OnceLock,
};
use std::thread;
use std::time::{Duration, Instant};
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

const FS: usize = 44_100;
const CHIRP_FRAMES: usize = 4_410; // 100 ms @ 44.1 kHz

#[derive(Debug, Clone, Serialize)]
pub struct MicEndpointInfo {
    pub id: String,
    pub name: String,
    pub is_virtual: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct CalibrationReport {
    /// `"mic_acoustic"` or `"hardware_model"`
    pub method: String,
    pub sync_delay_ms: u32,
    pub sync_offset_ms: i32,
    pub pc_latency_ms: f64,
    pub soundbar_latency_ms: f64,
    pub snr: f64,
    pub mic_name: String,
    pub message: String,
}

enum ProbeStage {
    Idle,
    Silence,
    EmitPc { cursor: usize, emitted_at: Option<Instant> },
    EmitSoundbar { cursor: usize, emitted_at: Option<Instant> },
}

static PROBE: OnceLock<Mutex<ProbeStage>> = OnceLock::new();
static CHIRP_REF: OnceLock<Vec<f32>> = OnceLock::new();
static METRONOME_ON: AtomicBool = AtomicBool::new(false);
static METRONOME_FRAME: AtomicU64 = AtomicU64::new(0);

fn probe_lock() -> &'static Mutex<ProbeStage> {
    PROBE.get_or_init(|| Mutex::new(ProbeStage::Idle))
}

pub fn set_metronome(enabled: bool) {
    METRONOME_FRAME.store(0, Ordering::Relaxed);
    METRONOME_ON.store(enabled, Ordering::Relaxed);
}

pub fn is_metronome_active() -> bool {
    METRONOME_ON.load(Ordering::Relaxed)
}

fn reference_chirp() -> &'static [f32] {
    CHIRP_REF.get_or_init(|| {
        let f0 = 900.0_f64;
        let f1 = 3400.0_f64;
        let dur = CHIRP_FRAMES as f64 / FS as f64;
        let k = (f1 - f0) / dur;
        (0..CHIRP_FRAMES)
            .map(|i| {
                let t = i as f64 / FS as f64;
                let env = 0.5 * (1.0 - (2.0 * PI * i as f64 / (CHIRP_FRAMES - 1) as f64).cos());
                let phase = 2.0 * PI * (f0 * t + 0.5 * k * t * t);
                (env * phase.sin()) as f32
            })
            .collect()
    })
}

/// Estimates baseline PC sync delay when microphone acoustic pickup isn't used.
pub fn estimate_hardware_sync_delay(airplay_latency_ms: u32, pc_endpoint_name: &str) -> (u32, i32, f64, f64) {
    let lower = pc_endpoint_name.to_ascii_lowercase();
    let is_bt_or_wireless = lower.contains("qcc")
        || lower.contains("bluetooth")
        || lower.contains("wireless")
        || lower.contains("airpods")
        || lower.contains("headphones");
    let pc_est_ms = if is_bt_or_wireless { 140.0 } else { 38.0 };
    // AirPlay render delay + ~45 ms sender/ALAC queue
    let sb_est_ms = f64::from(airplay_latency_ms) + 45.0;
    let delay = (sb_est_ms - pc_est_ms).round().clamp(0.0, 2000.0) as u32;
    let offset = delay as i32 - airplay_latency_ms as i32;
    (delay, offset, pc_est_ms, sb_est_ms)
}

/// Splits one EQ-processed stereo chunk into `(airplay_chunk, pc_local_sync_chunk)`,
/// injecting calibration chirps or sync metronome ticks when active.
pub fn route_chunk(mut pcm: Vec<i16>) -> (Vec<i16>, Vec<i16>) {
    if let Ok(mut stage) = probe_lock().try_lock() {
        match &mut *stage {
            ProbeStage::Idle => {}
            ProbeStage::Silence => {
                let z = vec![0i16; pcm.len()];
                return (z.clone(), z);
            }
            ProbeStage::EmitPc { cursor, emitted_at } => {
                if emitted_at.is_none() {
                    *emitted_at = Some(Instant::now());
                }
                let pc_out = fill_chirp_stereo(pcm.len(), cursor);
                if *cursor >= CHIRP_FRAMES {
                    *stage = ProbeStage::Silence;
                }
                return (vec![0i16; pcm.len()], pc_out);
            }
            ProbeStage::EmitSoundbar { cursor, emitted_at } => {
                if emitted_at.is_none() {
                    *emitted_at = Some(Instant::now());
                }
                let sb_out = fill_chirp_stereo(pcm.len(), cursor);
                if *cursor >= CHIRP_FRAMES {
                    *stage = ProbeStage::Silence;
                }
                return (sb_out, vec![0i16; pcm.len()]);
            }
        }
    }

    if METRONOME_ON.load(Ordering::Relaxed) {
        overlay_woodblock_tick(&mut pcm);
    }
    let pc_chunk = pcm.clone();
    let sb_chunk = if crate::dsp_eq::is_soundbar_muted() {
        vec![0i16; pcm.len()]
    } else {
        pcm
    };
    (sb_chunk, pc_chunk)
}

fn fill_chirp_stereo(samples_len: usize, cursor: &mut usize) -> Vec<i16> {
    let chirp = reference_chirp();
    let mut out = vec![0i16; samples_len];
    for frame in out.chunks_exact_mut(2) {
        if *cursor < chirp.len() {
            let s = (chirp[*cursor] * 17_500.0).round().clamp(-32000.0, 32000.0) as i16;
            frame[0] = s;
            frame[1] = s;
            *cursor += 1;
        }
    }
    out
}

fn overlay_woodblock_tick(pcm: &mut [i16]) {
    const PERIOD_FRAMES: u64 = 33_075; // 750 ms @ 44.1 kHz
    const TICK_FRAMES: u64 = 750; // ~17 ms crisp click
    let mut idx = METRONOME_FRAME.load(Ordering::Relaxed);
    for frame in pcm.chunks_exact_mut(2) {
        let pos = idx % PERIOD_FRAMES;
        if pos < TICK_FRAMES {
            let t = pos as f64 / FS as f64;
            let decay = (-t * 240.0).exp();
            let tick = ((2.0 * PI * 1250.0 * t).sin() * decay * 18_000.0) as i32;
            frame[0] = (i32::from(frame[0]) / 3 + tick).clamp(-32767, 32767) as i16;
            frame[1] = (i32::from(frame[1]) / 3 + tick).clamp(-32767, 32767) as i16;
        }
        idx = idx.wrapping_add(1);
    }
    METRONOME_FRAME.store(idx, Ordering::Relaxed);
}

pub fn list_microphones() -> Vec<MicEndpointInfo> {
    let _com = ComScope::enter();
    let mut out = Vec::new();
    unsafe {
        let Ok(en) = CoCreateInstance::<_, IMMDeviceEnumerator>(&MMDeviceEnumerator, None, CLSCTX_ALL)
        else {
            return out;
        };
        let Ok(col) = en.EnumAudioEndpoints(eCapture, DEVICE_STATE_ACTIVE) else {
            return out;
        };
        for idx in 0..col.GetCount().unwrap_or(0) {
            let Ok(dev) = col.Item(idx) else { continue };
            let id = dev.GetId().ok().and_then(|p| p.to_string().ok()).unwrap_or_default();
            let name = device_friendly_name(&dev);
            let lower = name.to_ascii_lowercase();
            let is_virtual = lower.contains("cable") || lower.contains("stereo mix") || lower.contains("立体声混音");
            out.push(MicEndpointInfo { id, name, is_virtual });
        }
    }
    out.sort_by_key(|m| m.is_virtual);
    out
}

fn find_chirp_lag_ms(window: &[f32], chirp: &[f32]) -> (f64, f64) {
    if window.len() <= chirp.len() + 32 {
        return (0.0, 0.0);
    }
    let max_lag = window.len() - chirp.len();
    let mut best_coarse_lag = 0usize;
    let mut best_coarse_val = 0.0_f64;
    let mut sum_abs = 0.0_f64;
    let mut count = 0usize;

    for lag in (0..max_lag).step_by(3) {
        let mut acc = 0.0_f32;
        for k in (0..chirp.len()).step_by(3) {
            acc += window[lag + k] * chirp[k];
        }
        let mag = f64::from(acc.abs());
        sum_abs += mag;
        count += 1;
        if mag > best_coarse_val {
            best_coarse_val = mag;
            best_coarse_lag = lag;
        }
    }
    let noise_floor = (sum_abs / count.max(1) as f64).max(1e-7);
    let fine_start = best_coarse_lag.saturating_sub(18);
    let fine_end = (best_coarse_lag + 18).min(max_lag);
    let mut best_lag = best_coarse_lag;
    let mut best_val = 0.0_f64;
    for lag in fine_start..=fine_end {
        let mut acc = 0.0_f32;
        for k in 0..chirp.len() {
            acc += window[lag + k] * chirp[k];
        }
        let mag = f64::from(acc.abs());
        if mag > best_val {
            best_val = mag;
            best_lag = lag;
        }
    }
    let snr = (best_val / 3.0) / noise_floor;
    (best_lag as f64 * 1000.0 / FS as f64, snr)
}

fn capture_mic_run(
    mic_id: &str,
    airplay_latency_ms: u32,
) -> Result<(f64, f64, f64, f64), String> {
    let _com = ComScope::enter();
    unsafe {
        let en: IMMDeviceEnumerator =
            CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL).map_err(|e| e.to_string())?;
        let dev = en.GetDevice(&HSTRING::from(mic_id)).map_err(|e| e.to_string())?;
        let client: IAudioClient = dev.Activate(CLSCTX_ALL, None).map_err(|e| e.to_string())?;
        let wf = WAVEFORMATEX {
            wFormatTag: WAVE_FORMAT_PCM as u16,
            nChannels: 1,
            nSamplesPerSec: FS as u32,
            nAvgBytesPerSec: (FS * 2) as u32,
            nBlockAlign: 2,
            wBitsPerSample: 16,
            cbSize: 0,
        };
        let flags = AUDCLNT_STREAMFLAGS_EVENTCALLBACK
            | AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM
            | AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY;
        client
            .Initialize(AUDCLNT_SHAREMODE_SHARED, flags, 300_000, 0, &wf, None)
            .map_err(|e| e.to_string())?;
        let ev = OwnedHandle(CreateEventW(None, false, false, None).map_err(|e| e.to_string())?);
        client.SetEventHandle(ev.0).map_err(|e| e.to_string())?;
        let cap: IAudioCaptureClient = client.GetService().map_err(|e| e.to_string())?;
        client.Start().map_err(|e| e.to_string())?;

        crate::local_sync::set_calibration_zero_delay(true);
        *probe_lock().lock().unwrap() = ProbeStage::Silence;
        thread::sleep(Duration::from_millis(90));
        while cap.GetNextPacketSize().unwrap_or(0) > 0 {
            let mut p = ptr::null_mut();
            let mut f = 0u32;
            let mut fl = 0u32;
            if cap.GetBuffer(&mut p, &mut f, &mut fl, None, None).is_ok() {
                let _ = cap.ReleaseBuffer(f);
            }
        }

        let t0 = Instant::now();
        let mut recorded: Vec<f32> = Vec::with_capacity(FS * 5);
        let t_pc_trigger = Instant::now();
        *probe_lock().lock().unwrap() = ProbeStage::EmitPc { cursor: 0, emitted_at: None };

        let sb_wait = Duration::from_millis(680);
        let total_dur = Duration::from_millis(780 + u64::from(airplay_latency_ms) + 750);
        let mut sb_triggered = false;
        let mut t_sb_trigger = t0;

        while t0.elapsed() < total_dur {
            let _ = WaitForSingleObject(ev.0, 12);
            while cap.GetNextPacketSize().unwrap_or(0) > 0 {
                let mut p = ptr::null_mut();
                let mut f = 0u32;
                let mut fl = 0u32;
                if cap.GetBuffer(&mut p, &mut f, &mut fl, None, None).is_err() {
                    break;
                }
                if p.is_null() || (fl & AUDCLNT_BUFFERFLAGS_SILENT.0 as u32) != 0 {
                    recorded.resize(recorded.len() + f as usize, 0.0);
                } else {
                    let slice = std::slice::from_raw_parts(p.cast::<i16>(), f as usize);
                    recorded.extend(slice.iter().map(|&s| f32::from(s) / 32768.0));
                }
                let _ = cap.ReleaseBuffer(f);
            }
            if !sb_triggered && t_pc_trigger.elapsed() >= sb_wait {
                sb_triggered = true;
                t_sb_trigger = Instant::now();
                *probe_lock().lock().unwrap() = ProbeStage::EmitSoundbar { cursor: 0, emitted_at: None };
            }
        }

        let _ = client.Stop();
        *probe_lock().lock().unwrap() = ProbeStage::Idle;
        crate::local_sync::set_calibration_zero_delay(false);

        let chirp = reference_chirp();
        let pc_start = ((t_pc_trigger - t0).as_secs_f64() * FS as f64) as usize;
        let pc_end = (pc_start + (FS * 620 / 1000)).min(recorded.len());
        let sb_start = ((t_sb_trigger - t0).as_secs_f64() * FS as f64) as usize;
        let sb_end = recorded.len();

        let (pc_ms, pc_snr) = if pc_end > pc_start + chirp.len() {
            find_chirp_lag_ms(&recorded[pc_start..pc_end], chirp)
        } else {
            (0.0, 0.0)
        };
        let (sb_ms, sb_snr) = if sb_end > sb_start + chirp.len() {
            find_chirp_lag_ms(&recorded[sb_start..sb_end], chirp)
        } else {
            (0.0, 0.0)
        };
        Ok((pc_ms, sb_ms, pc_snr, sb_snr))
    }
}

pub fn run_auto_calibration(
    preferred_mic_id: Option<&str>,
    airplay_latency_ms: u32,
    pc_endpoint_name: &str,
) -> CalibrationReport {
    let mics = list_microphones();
    let chosen_mic = preferred_mic_id
        .and_then(|id| mics.iter().find(|m| m.id == id))
        .or_else(|| mics.iter().find(|m| !m.is_virtual))
        .cloned();

    if let Some(mic) = chosen_mic {
        match capture_mic_run(&mic.id, airplay_latency_ms) {
            Ok((pc_ms, sb_ms, pc_snr, sb_snr)) => {
                let min_snr = pc_snr.min(sb_snr);
                if min_snr >= 4.2 && sb_ms > pc_ms + 20.0 {
                    let delay = (sb_ms - pc_ms).round().clamp(0.0, 2000.0) as u32;
                    let offset = delay as i32 - airplay_latency_ms as i32;
                    return CalibrationReport {
                        method: "mic_acoustic".into(),
                        sync_delay_ms: delay,
                        sync_offset_ms: offset,
                        pc_latency_ms: (pc_ms * 10.0).round() / 10.0,
                        soundbar_latency_ms: (sb_ms * 10.0).round() / 10.0,
                        snr: (min_snr * 10.0).round() / 10.0,
                        mic_name: mic.name.clone(),
                        message: format!(
                            "麦克风实测声学校准成功（本机 {:.0} ms，回音壁 {:.0} ms，自动对齐补偿 {} ms）",
                            pc_ms, sb_ms, delay
                        ),
                    };
                }
                let (delay, offset, pc_est, sb_est) =
                    estimate_hardware_sync_delay(airplay_latency_ms, pc_endpoint_name);
                return CalibrationReport {
                    method: "hardware_model".into(),
                    sync_delay_ms: delay,
                    sync_offset_ms: offset,
                    pc_latency_ms: pc_est,
                    soundbar_latency_ms: sb_est,
                    snr: (min_snr * 10.0).round() / 10.0,
                    mic_name: mic.name,
                    message: format!(
                        "麦克风未拾取到足够强的扫频声（信噪比 {:.1}），已自动按硬件链路模型校准为 {} ms；也可开启下方「节拍测试音」微调",
                        min_snr, delay
                    ),
                };
            }
            Err(err) => {
                tracing::warn!(%err, "mic calibration failed, falling back to hardware model");
            }
        }
    }

    let (delay, offset, pc_est, sb_est) =
        estimate_hardware_sync_delay(airplay_latency_ms, pc_endpoint_name);
    CalibrationReport {
        method: "hardware_model".into(),
        sync_delay_ms: delay,
        sync_offset_ms: offset,
        pc_latency_ms: pc_est,
        soundbar_latency_ms: sb_est,
        snr: 0.0,
        mic_name: "硬件链路自动解算".into(),
        message: format!(
            "已按回音壁 {} ms 缓冲与本机声卡链路自动解算同步延迟为 {} ms",
            airplay_latency_ms, delay
        ),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn matched_filter_recovers_injected_chirp_arrival_to_sub_millisecond() {
        let chirp = reference_chirp();
        let expected_lag = 11_025usize; // exactly 250.0 ms
        let mut recording = vec![0.001_f32; FS];
        for (i, &c) in chirp.iter().enumerate() {
            recording[expected_lag + i] += c * 0.4;
        }
        let (ms, snr) = find_chirp_lag_ms(&recording, chirp);
        assert!((ms - 250.0).abs() < 0.2, "got {ms} ms");
        assert!(snr > 15.0, "snr={snr}");
    }
}
