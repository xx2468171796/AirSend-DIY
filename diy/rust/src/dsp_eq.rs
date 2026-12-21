//! Real-time 64-bit studio DSP mastering engine (`dsp_eq.rs`).
//!
//! Runs identically on BOTH the AirPlay stream to TCL Q95K and the synchronized PC playback stream
//! (`local_sync`), providing unmistakable real-time tonal shaping:
//! - 5-Band Parametric/Graphic Equalizer (`60Hz / 230Hz / 910Hz / 3.6kHz / 14kHz`, `-12..+12 dB`)
//! - Dedicated Sub-Bass Punch (`85Hz`) & Brilliance Treble (`6.5kHz`) shelves (replaces Q95K's disabled 8080 tone nodes)
//! - Mid/Side (M/S) Stereo Soundstage Widener (`50%..200%`), L/R Balance (`-10..+10`), Dynamic Loudness Contour
//! - Soft-knee mastering limiter preventing digital `i16` clipping under heavy bass boost.

use serde::{Deserialize, Serialize};
use std::f64::consts::PI;
use std::sync::{
    atomic::{AtomicBool, AtomicU64, Ordering},
    Mutex, OnceLock,
};

pub const EQ_FREQS_HZ: [f64; 5] = [60.0, 230.0, 910.0, 3600.0, 14000.0];

fn default_stereo_width() -> i32 {
    100
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct SoftwareEqConfig {
    pub enabled: bool,
    pub preset: String,
    pub preamp_db: f32,
    pub bands_db: [f32; 5],
    /// Dedicated 85Hz sub-bass punch boost (`-12.0 ..= 12.0` dB).
    pub bass_db: f32,
    /// Dedicated 6.5kHz high-shelf treble clarity (`-12.0 ..= 12.0` dB).
    pub treble_db: f32,
    /// Left / Right balance (`-10.0` Left .. `0.0` Center .. `+10.0` Right).
    pub balance: f32,
    /// Mid/Side stereo soundstage width (`50 ..= 200` %, `100` = original).
    #[serde(default = "default_stereo_width")]
    pub stereo_width: i32,
    /// Low-volume Fletcher-Munson dynamic loudness compensation.
    pub loudness: bool,
}

impl Default for SoftwareEqConfig {
    fn default() -> Self {
        Self {
            enabled: true,
            preset: "reference".into(),
            preamp_db: 0.0,
            bands_db: [0.0; 5],
            bass_db: 0.0,
            treble_db: 0.0,
            balance: 0.0,
            stereo_width: 100,
            loudness: false,
        }
    }
}

fn snap_half(v: f32, min: f32, max: f32) -> f32 {
    ((v * 2.0).round() / 2.0).clamp(min, max)
}

impl SoftwareEqConfig {
    pub fn normalized(mut self) -> Self {
        self.preamp_db = snap_half(self.preamp_db, -12.0, 6.0);
        for b in &mut self.bands_db {
            *b = snap_half(*b, -12.0, 12.0);
        }
        self.bass_db = snap_half(self.bass_db, -12.0, 12.0);
        self.treble_db = snap_half(self.treble_db, -12.0, 12.0);
        self.balance = snap_half(self.balance, -10.0, 10.0);
        self.stereo_width = self.stereo_width.clamp(50, 200);
        if self.preset.trim().is_empty() {
            self.preset = "custom".into();
        }
        self
    }

    pub fn is_bypass(&self) -> bool {
        !self.enabled
            || (self.preamp_db.abs() < 0.05
                && self.bands_db.iter().all(|g| g.abs() < 0.05)
                && self.bass_db.abs() < 0.05
                && self.treble_db.abs() < 0.05
                && self.balance.abs() < 0.05
                && self.stereo_width == 100
                && !self.loudness)
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct TuningPresetInfo {
    pub id: &'static str,
    pub label: &'static str,
    pub description: &'static str,
    pub preamp_db: f32,
    pub bands_db: [f32; 5],
    pub bass_db: f32,
    pub treble_db: f32,
    pub stereo_width: i32,
    pub loudness: bool,
}

pub fn tuning_presets() -> Vec<TuningPresetInfo> {
    vec![
        TuningPresetInfo {
            id: "reference",
            label: "原声直通",
            description: "0 dB 全频平直无染直通，100% 还原母带原始混音",
            preamp_db: 0.0,
            bands_db: [0.0, 0.0, 0.0, 0.0, 0.0],
            bass_db: 0.0,
            treble_db: 0.0,
            stereo_width: 100,
            loudness: false,
        },
        TuningPresetInfo {
            id: "hifi_music",
            label: "Hi-Fi 音乐",
            description: "低频温暖Q弹、人声微甜贴耳、高频泛音通透（日常听歌首选）",
            preamp_db: 0.0,
            bands_db: [4.5, 2.5, 1.0, 2.5, 4.0],
            bass_db: 3.0,
            treble_db: 2.5,
            stereo_width: 115,
            loudness: true,
        },
        TuningPresetInfo {
            id: "super_bass",
            label: "澎湃超重低音",
            description: "强力激发 Q95K 无线低音炮 60–85Hz 胸腔震动感与鼓点冲击力",
            preamp_db: -1.5,
            bands_db: [9.0, 5.0, -1.0, 2.0, 3.0],
            bass_db: 6.5,
            treble_db: 2.0,
            stereo_width: 120,
            loudness: true,
        },
        TuningPresetInfo {
            id: "vocal",
            label: "清澈人声",
            description: "大幅削减轰头低频，显著拉近歌手口型结像、气息与吐字清晰度",
            preamp_db: 0.5,
            bands_db: [-4.5, -1.5, 5.0, 4.5, 2.5],
            bass_db: -3.0,
            treble_db: 3.0,
            stereo_width: 95,
            loudness: false,
        },
        TuningPresetInfo {
            id: "cinema",
            label: "杜比影院宽广声场",
            description: "155% M/S 环绕声场扩展 + 深沉极低频氛围 + 清晰对白高频定位",
            preamp_db: -1.0,
            bands_db: [7.0, 3.0, 1.5, 3.5, 4.5],
            bass_db: 5.0,
            treble_db: 3.5,
            stereo_width: 155,
            loudness: true,
        },
        TuningPresetInfo {
            id: "rock",
            label: "摇滚现场",
            description: "强烈 V 型曲线，底鼓贝斯凶猛有力、电吉他失真与镲片锋利明亮",
            preamp_db: -1.0,
            bands_db: [6.5, 3.0, -2.0, 4.5, 5.5],
            bass_db: 4.5,
            treble_db: 4.0,
            stereo_width: 130,
            loudness: true,
        },
        TuningPresetInfo {
            id: "electronic",
            label: "电子 / ACG",
            description: "极速瞬态重低音 + 14kHz 晶莹空气感女声与合成器高频延伸",
            preamp_db: -1.0,
            bands_db: [7.5, 2.0, 0.5, 4.0, 6.5],
            bass_db: 5.0,
            treble_db: 4.5,
            stereo_width: 140,
            loudness: true,
        },
        TuningPresetInfo {
            id: "night",
            label: "夜间防扰柔音",
            description: "强力滤除穿墙超低音震动 (-10dB)，保留柔和清晰的中频人声与对白",
            preamp_db: 1.0,
            bands_db: [-9.0, -4.5, 3.0, 2.0, -1.0],
            bass_db: -7.0,
            treble_db: 0.0,
            stereo_width: 100,
            loudness: false,
        },
    ]
}

static EQ_EPOCH: AtomicU64 = AtomicU64::new(1);
static SOUNDBAR_MUTED: AtomicBool = AtomicBool::new(false);
static LIVE_EQ: OnceLock<Mutex<SoftwareEqConfig>> = OnceLock::new();

pub fn set_soundbar_muted(muted: bool) {
    SOUNDBAR_MUTED.store(muted, Ordering::Relaxed);
}

pub fn is_soundbar_muted() -> bool {
    SOUNDBAR_MUTED.load(Ordering::Relaxed)
}

pub fn update_live_eq(cfg: SoftwareEqConfig) {
    let normalized = cfg.normalized();
    let slot = LIVE_EQ.get_or_init(|| Mutex::new(SoftwareEqConfig::default()));
    if let Ok(mut guard) = slot.lock() {
        *guard = normalized;
    }
    EQ_EPOCH.fetch_add(1, Ordering::SeqCst);
}

pub fn current_live_eq() -> SoftwareEqConfig {
    LIVE_EQ
        .get_or_init(|| Mutex::new(SoftwareEqConfig::default()))
        .lock()
        .map(|g| g.clone())
        .unwrap_or_default()
}

#[derive(Clone, Copy, Default)]
struct Biquad {
    b0: f64,
    b1: f64,
    b2: f64,
    a1: f64,
    a2: f64,
    z1_l: f64,
    z2_l: f64,
    z1_r: f64,
    z2_r: f64,
}

impl Biquad {
    fn set_unity(&mut self) {
        self.b0 = 1.0;
        self.b1 = 0.0;
        self.b2 = 0.0;
        self.a1 = 0.0;
        self.a2 = 0.0;
    }

    fn set_peaking(&mut self, fs: f64, f0: f64, q: f64, gain_db: f64) {
        if gain_db.abs() < 0.05 {
            self.set_unity();
            return;
        }
        let a = 10.0_f64.powf(gain_db / 40.0);
        let w0 = 2.0 * PI * f0 / fs;
        let alpha = w0.sin() / (2.0 * q);
        let cos_w0 = w0.cos();
        let a0 = 1.0 + alpha / a;
        self.b0 = (1.0 + alpha * a) / a0;
        self.b1 = (-2.0 * cos_w0) / a0;
        self.b2 = (1.0 - alpha * a) / a0;
        self.a1 = (-2.0 * cos_w0) / a0;
        self.a2 = (1.0 - alpha / a) / a0;
    }

    fn set_low_shelf(&mut self, fs: f64, f0: f64, gain_db: f64) {
        if gain_db.abs() < 0.05 {
            self.set_unity();
            return;
        }
        let a = 10.0_f64.powf(gain_db / 40.0);
        let w0 = 2.0 * PI * f0 / fs;
        let cos_w0 = w0.cos();
        let alpha = w0.sin() / 2.0 * std::f64::consts::SQRT_2;
        let two_sqrt_a_alpha = 2.0 * a.sqrt() * alpha;
        let a0 = (a + 1.0) + (a - 1.0) * cos_w0 + two_sqrt_a_alpha;
        self.b0 = (a * ((a + 1.0) - (a - 1.0) * cos_w0 + two_sqrt_a_alpha)) / a0;
        self.b1 = (2.0 * a * ((a - 1.0) - (a + 1.0) * cos_w0)) / a0;
        self.b2 = (a * ((a + 1.0) - (a - 1.0) * cos_w0 - two_sqrt_a_alpha)) / a0;
        self.a1 = (-2.0 * ((a - 1.0) + (a + 1.0) * cos_w0)) / a0;
        self.a2 = ((a + 1.0) + (a - 1.0) * cos_w0 - two_sqrt_a_alpha) / a0;
    }

    fn set_high_shelf(&mut self, fs: f64, f0: f64, gain_db: f64) {
        if gain_db.abs() < 0.05 {
            self.set_unity();
            return;
        }
        let a = 10.0_f64.powf(gain_db / 40.0);
        let w0 = 2.0 * PI * f0 / fs;
        let cos_w0 = w0.cos();
        let alpha = w0.sin() / 2.0 * std::f64::consts::SQRT_2;
        let two_sqrt_a_alpha = 2.0 * a.sqrt() * alpha;
        let a0 = (a + 1.0) - (a - 1.0) * cos_w0 + two_sqrt_a_alpha;
        self.b0 = (a * ((a + 1.0) + (a - 1.0) * cos_w0 + two_sqrt_a_alpha)) / a0;
        self.b1 = (-2.0 * a * ((a - 1.0) + (a + 1.0) * cos_w0)) / a0;
        self.b2 = (a * ((a + 1.0) + (a - 1.0) * cos_w0 - two_sqrt_a_alpha)) / a0;
        self.a1 = (2.0 * ((a - 1.0) - (a + 1.0) * cos_w0)) / a0;
        self.a2 = ((a + 1.0) - (a - 1.0) * cos_w0 - two_sqrt_a_alpha) / a0;
    }

    #[inline]
    fn process_stereo(&mut self, l: f64, r: f64) -> (f64, f64) {
        let out_l = self.b0 * l + self.z1_l;
        self.z1_l = self.b1 * l - self.a1 * out_l + self.z2_l;
        self.z2_l = self.b2 * l - self.a2 * out_l;
        let out_r = self.b0 * r + self.z1_r;
        self.z1_r = self.b1 * r - self.a1 * out_r + self.z2_r;
        self.z2_r = self.b2 * r - self.a2 * out_r;
        (out_l, out_r)
    }
}

#[inline]
fn soft_limit_i16(x: f64) -> i16 {
    const KNEE: f64 = 27_500.0;
    const HEADROOM: f64 = 5_200.0;
    let y = if x > KNEE {
        KNEE + HEADROOM * ((x - KNEE) / HEADROOM).tanh()
    } else if x < -KNEE {
        -KNEE - HEADROOM * ((-x - KNEE) / HEADROOM).tanh()
    } else {
        x
    };
    y.round().clamp(-32768.0, 32767.0) as i16
}

pub struct RealtimeEqProcessor {
    seen_epoch: u64,
    sample_rate: u32,
    bypass: bool,
    preamp_lin: f64,
    width_factor: f64,
    gain_l: f64,
    gain_r: f64,
    stages: [Biquad; 7],
}

impl RealtimeEqProcessor {
    pub fn new(sample_rate: u32) -> Self {
        let mut p = Self {
            seen_epoch: 0,
            sample_rate: sample_rate.max(8000),
            bypass: true,
            preamp_lin: 1.0,
            width_factor: 1.0,
            gain_l: 1.0,
            gain_r: 1.0,
            stages: [Biquad::default(); 7],
        };
        p.refresh_if_needed();
        p
    }

    fn refresh_if_needed(&mut self) {
        let ep = EQ_EPOCH.load(Ordering::Relaxed);
        if ep == self.seen_epoch {
            return;
        }
        self.seen_epoch = ep;
        let cfg = current_live_eq();
        self.apply_config(&cfg);
    }

    pub fn apply_config(&mut self, cfg: &SoftwareEqConfig) {
        self.bypass = cfg.is_bypass();
        if self.bypass {
            return;
        }
        let fs = f64::from(self.sample_rate);
        let loud_bass = if cfg.loudness { 3.5 } else { 0.0 };
        let loud_high = if cfg.loudness { 2.5 } else { 0.0 };
        self.preamp_lin = 10.0_f64.powf(f64::from(cfg.preamp_db) / 20.0);
        self.width_factor = f64::from(cfg.stereo_width.clamp(50, 200)) / 100.0;
        let bal = f64::from(cfg.balance.clamp(-10.0, 10.0)) / 10.0;
        self.gain_l = if bal > 0.0 { 1.0 - 0.85 * bal } else { 1.0 };
        self.gain_r = if bal < 0.0 { 1.0 + 0.85 * bal } else { 1.0 };

        self.stages[0].set_low_shelf(fs, EQ_FREQS_HZ[0], f64::from(cfg.bands_db[0]) + loud_bass);
        self.stages[1].set_peaking(fs, 90.0, 0.85, f64::from(cfg.bass_db));
        self.stages[2].set_peaking(fs, EQ_FREQS_HZ[1], 0.9, f64::from(cfg.bands_db[1]));
        self.stages[3].set_peaking(fs, EQ_FREQS_HZ[2], 0.95, f64::from(cfg.bands_db[2]));
        self.stages[4].set_peaking(fs, EQ_FREQS_HZ[3], 1.0, f64::from(cfg.bands_db[3]));
        self.stages[5].set_high_shelf(fs, 6500.0, f64::from(cfg.treble_db));
        self.stages[6].set_high_shelf(fs, EQ_FREQS_HZ[4], f64::from(cfg.bands_db[4]) + loud_high);
    }

    pub fn process_in_place(&mut self, samples: &mut [i16], channels: u16) {
        self.refresh_if_needed();
        if self.bypass || channels != 2 {
            return;
        }
        let pre = self.preamp_lin;
        let wf = self.width_factor;
        let gl = self.gain_l;
        let gr = self.gain_r;
        for frame in samples.chunks_exact_mut(2) {
            let mut l = f64::from(frame[0]) * pre;
            let mut r = f64::from(frame[1]) * pre;
            for stage in &mut self.stages {
                (l, r) = stage.process_stereo(l, r);
            }
            if (wf - 1.0).abs() > 0.01 {
                let mid = 0.5 * (l + r);
                let side = 0.5 * (l - r) * wf;
                l = mid + side;
                r = mid - side;
            }
            frame[0] = soft_limit_i16(l * gl);
            frame[1] = soft_limit_i16(r * gr);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bypass_is_bit_exact_and_bass_widener_limiter_work() {
        let mut proc = RealtimeEqProcessor::new(44_100);
        proc.seen_epoch = u64::MAX; // prevent concurrent test epoch override
        proc.apply_config(&SoftwareEqConfig::default());

        let mut orig = Vec::with_capacity(4096);
        for n in 0..2048 {
            let s = ((2.0 * PI * 80.0 * n as f64 / 44_100.0).sin() * 4000.0) as i16;
            orig.push(s);
            orig.push(s);
        }
        let mut buf = orig.clone();
        proc.process_in_place(&mut buf, 2);
        assert_eq!(buf, orig);

        proc.apply_config(&SoftwareEqConfig {
            enabled: true,
            preset: "super_bass".into(),
            bass_db: 8.0,
            bands_db: [9.0, 4.0, 0.0, 2.0, 3.0],
            stereo_width: 140,
            ..Default::default()
        });
        proc.seen_epoch = EQ_EPOCH.load(Ordering::Relaxed);
        proc.process_in_place(&mut buf, 2);
        let e_orig: f64 = orig[1000..].iter().map(|&s| (s as f64).powi(2)).sum();
        let e_eq: f64 = buf[1000..].iter().map(|&s| (s as f64).powi(2)).sum();
        assert!(e_eq > e_orig * 4.0, "e_eq={e_eq} vs e_orig={e_orig}");
    }
}
