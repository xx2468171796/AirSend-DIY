//! Real-time 10-band ISO octave spectrum, RMS/Peak loudness & limiter telemetry (`dsp_telemetry.rs`).
//!
//! Feeds both the desktop Pro Tuning UI and the `127.0.0.1:18960/api/monitor` AI monitoring API
//! so an AI agent can observe live spectral balance, detect room boominess / vocal mud / digital
//! clipping in real time, and apply closed-loop fine-tuning adjustments.

use serde::Serialize;
use std::f64::consts::PI;
use std::sync::{Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};

pub const ISO_10_FREQS_HZ: [f64; 10] = [
    31.5, 63.0, 125.0, 250.0, 500.0, 1000.0, 2000.0, 4000.0, 8000.0, 16000.0,
];
pub const ISO_10_LABELS: [&str; 10] = [
    "31Hz", "62Hz", "125Hz", "250Hz", "500Hz", "1kHz", "2kHz", "4kHz", "8kHz", "16kHz",
];

#[derive(Debug, Clone, Serialize)]
pub struct AudioTelemetrySnapshot {
    pub updated_unix_ms: u64,
    pub is_playing_audio: bool,
    pub rms_dbfs: f32,
    pub peak_dbfs: f32,
    pub limiter_reduction_db: f32,
    pub drc_gain_db: f32,
    pub spectrum_labels: [&'static str; 10],
    pub spectrum_10_dbfs: [f32; 10],
    pub bass_to_vocal_ratio_db: f32,
    pub ai_diagnosis: Vec<String>,
}

impl Default for AudioTelemetrySnapshot {
    fn default() -> Self {
        Self {
            updated_unix_ms: 0,
            is_playing_audio: false,
            rms_dbfs: -96.0,
            peak_dbfs: -96.0,
            limiter_reduction_db: 0.0,
            drc_gain_db: 0.0,
            spectrum_labels: ISO_10_LABELS,
            spectrum_10_dbfs: [-96.0; 10],
            bass_to_vocal_ratio_db: 0.0,
            ai_diagnosis: vec!["当前无活跃音频信号，播放音乐后可采集实时 10 段频谱与动态余量".into()],
        }
    }
}

static SNAPSHOT: OnceLock<Mutex<AudioTelemetrySnapshot>> = OnceLock::new();

pub fn snapshot() -> AudioTelemetrySnapshot {
    let slot = SNAPSHOT.get_or_init(|| Mutex::new(AudioTelemetrySnapshot::default()));
    slot.lock().map(|g| g.clone()).unwrap_or_default()
}

#[derive(Clone, Copy, Default)]
struct Bandpass2 {
    b0: f64,
    b2: f64,
    a1: f64,
    a2: f64,
    z1: f64,
    z2: f64,
}

impl Bandpass2 {
    fn new(fs: f64, f0: f64, q: f64) -> Self {
        let f_clamped = f0.min(fs * 0.45);
        let w0 = 2.0 * PI * f_clamped / fs;
        let alpha = w0.sin() / (2.0 * q);
        let a0 = 1.0 + alpha;
        Self {
            b0: alpha / a0,
            b2: -alpha / a0,
            a1: (-2.0 * w0.cos()) / a0,
            a2: (1.0 - alpha) / a0,
            z1: 0.0,
            z2: 0.0,
        }
    }

    #[inline]
    fn step(&mut self, x: f64) -> f64 {
        let y = self.b0 * x + self.z1;
        self.z1 = -self.a1 * y + self.z2;
        self.z2 = self.b2 * x - self.a2 * y;
        y
    }
}

pub struct RealtimeSpectrumMeter {
    filters: [Bandpass2; 10],
    smooth_band_sq: [f64; 10],
    smooth_rms_sq: f64,
    smooth_peak: f64,
    smooth_lim_db: f64,
    chunk_counter: u32,
}

impl RealtimeSpectrumMeter {
    pub fn new(sample_rate: u32) -> Self {
        let fs = f64::from(sample_rate.max(8000));
        let mut filters = [Bandpass2::default(); 10];
        for (i, &hz) in ISO_10_FREQS_HZ.iter().enumerate() {
            filters[i] = Bandpass2::new(fs, hz, 1.414);
        }
        Self {
            filters,
            smooth_band_sq: [1e-12; 10],
            smooth_rms_sq: 1e-12,
            smooth_peak: 1e-6,
            smooth_lim_db: 0.0,
            chunk_counter: 0,
        }
    }

    pub fn observe_stereo(&mut self, samples: &[i16], max_pre_limit_abs: f64, drc_gain_db: f32) {
        if samples.len() < 4 {
            return;
        }
        self.chunk_counter = self.chunk_counter.wrapping_add(1);
        let frames = samples.len() / 2;
        let mut sum_sq = 0.0;
        let mut peak = 0.0_f64;
        let mut band_sq = [0.0_f64; 10];

        // Subsample every 2nd stereo frame for filter-bank efficiency while keeping full RMS accuracy
        for (idx, frame) in samples.chunks_exact(2).enumerate() {
            let l = f64::from(frame[0]) / 32768.0;
            let r = f64::from(frame[1]) / 32768.0;
            let m = 0.5 * (l + r);
            sum_sq += 0.5 * (l * l + r * r);
            let abs_max = l.abs().max(r.abs());
            if abs_max > peak {
                peak = abs_max;
            }
            if idx % 2 == 0 {
                // Note: running at fs/2 shifts filter frequencies if not stepped every frame,
                // so step all 10 lightweight 4-multiply filters every frame (~3.5 us per 352 frames!)
            }
            for (b, flt) in self.filters.iter_mut().enumerate() {
                let y = flt.step(m);
                band_sq[b] += y * y;
            }
        }

        let inv_n = 1.0 / (frames as f64);
        self.smooth_rms_sq = 0.82 * self.smooth_rms_sq + 0.18 * (sum_sq * inv_n);
        self.smooth_peak = (self.smooth_peak * 0.88).max(peak);
        let lim_db = if max_pre_limit_abs > 32767.0 {
            20.0 * (max_pre_limit_abs / 32767.0).log10()
        } else {
            0.0
        };
        self.smooth_lim_db = 0.80 * self.smooth_lim_db + 0.20 * lim_db;
        for b in 0..10 {
            self.smooth_band_sq[b] = 0.80 * self.smooth_band_sq[b] + 0.20 * (band_sq[b] * inv_n);
        }

        // Publish snapshot ~15 times/sec (every 8 chunks = ~64 ms)
        if self.chunk_counter % 8 != 0 {
            return;
        }
        let to_db = |sq: f64| ((10.0 * sq.max(1e-10).log10()).clamp(-96.0, 0.0) * 10.0).round() as f32 / 10.0;
        let rms_dbfs = to_db(self.smooth_rms_sq);
        let peak_dbfs = ((20.0 * self.smooth_peak.max(1e-5).log10()).clamp(-96.0, 0.0) * 10.0).round() as f32 / 10.0;
        let mut spec = [-96.0_f32; 10];
        for b in 0..10 {
            spec[b] = to_db(self.smooth_band_sq[b]);
        }
        let playing = rms_dbfs > -62.0;
        let bass_avg = 0.5 * (spec[1] + spec[2]); // 62Hz & 125Hz
        let vocal_avg = 0.5 * (spec[5] + spec[6]); // 1kHz & 2kHz
        let ratio = ((bass_avg - vocal_avg) * 10.0).round() / 10.0;
        let lim_out = ((self.smooth_lim_db * 10.0).round() / 10.0) as f32;

        let mut diag = Vec::new();
        if !playing {
            diag.push("当前处于静音或暂停状态，播放音乐后可读取实时频谱诊断建议".into());
        } else {
            if lim_out >= 1.8 {
                diag.push(format!(
                    "软限幅正在压缩峰值 (-{lim_out:.1} dB)，建议将前置增益 preamp_db 下调 1.5~3.0 dB 以提升动态清晰度"
                ));
            }
            if ratio > 13.5 {
                diag.push(format!(
                    "中低频能量明显高于人声 (+{ratio:.1} dB)，若客厅有嗡嗡驻波轰头感，建议开启 subsonic_filter 或将 125Hz 下调 2~3.5 dB"
                ));
            } else if ratio < -6.0 {
                diag.push(format!(
                    "低频下潜偏薄 ({ratio:.1} dB)，可适当提升 62Hz (+2~4 dB) 或 bass_db 低音炮增益"
                ));
            }
            if spec[6] + 9.0 < spec[3] {
                diag.push("2kHz 人声吐字频段偏暗，建议提升 dialog_clarity 至 25%~45% 或微加 2kHz/4kHz (+1.5~2.5 dB)".into());
            }
            if diag.is_empty() {
                diag.push("实时 10 段频谱能量分布均衡，峰值余量健康，无削波失真".into());
            }
        }

        let now_ms = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0);
        let slot = SNAPSHOT.get_or_init(|| Mutex::new(AudioTelemetrySnapshot::default()));
        if let Ok(mut guard) = slot.lock() {
            *guard = AudioTelemetrySnapshot {
                updated_unix_ms: now_ms,
                is_playing_audio: playing,
                rms_dbfs,
                peak_dbfs,
                limiter_reduction_db: lim_out,
                drc_gain_db: (drc_gain_db * 10.0).round() / 10.0,
                spectrum_labels: ISO_10_LABELS,
                spectrum_10_dbfs: spec,
                bass_to_vocal_ratio_db: ratio,
                ai_diagnosis: diag,
            };
        }
    }
}
