//! Real-time 5-band Biquad digital graphic/parametric equalizer + preamp + 8 tuning presets (`dsp_eq.rs`).
//!
//! Processes stereo `i16` PCM frames in-place at 44.1 kHz with zero heap allocations per frame.
//! Pairs with TCL Q95K's hardware Bass/Treble/Loudness/Surround DSP for complete tonal control.

use serde::{Deserialize, Serialize};
use std::f64::consts::PI;
use std::sync::{
    atomic::{AtomicU64, Ordering},
    Mutex, OnceLock,
};

pub const EQ_FREQS_HZ: [f64; 5] = [60.0, 230.0, 910.0, 3600.0, 14000.0];

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct SoftwareEqConfig {
    pub enabled: bool,
    /// Active preset id (`"reference"`, `"hifi_music"`, `"super_bass"`, `"vocal"`, `"cinema"`, `"rock"`, `"electronic"`, `"night"`, `"custom"`).
    pub preset: String,
    /// Preamp gain in dB (`-12.0 ..= 6.0`).
    pub preamp_db: f32,
    /// 5-band gains in dB (`-12.0 ..= 12.0`): `[60Hz, 230Hz, 910Hz, 3.6kHz, 14kHz]`.
    pub bands_db: [f32; 5],
}

impl Default for SoftwareEqConfig {
    fn default() -> Self {
        Self {
            enabled: true,
            preset: "reference".into(),
            preamp_db: 0.0,
            bands_db: [0.0; 5],
        }
    }
}

impl SoftwareEqConfig {
    pub fn normalized(mut self) -> Self {
        self.preamp_db = (self.preamp_db * 2.0).round() / 2.0;
        self.preamp_db = self.preamp_db.clamp(-12.0, 6.0);
        for b in &mut self.bands_db {
            *b = ((*b * 2.0).round() / 2.0).clamp(-12.0, 12.0);
        }
        if self.preset.trim().is_empty() {
            self.preset = "custom".into();
        }
        self
    }

    pub fn is_bypass(&self) -> bool {
        !self.enabled
            || (self.preamp_db.abs() < 0.05 && self.bands_db.iter().all(|g| g.abs() < 0.05))
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct TuningPresetInfo {
    pub id: &'static str,
    pub label: &'static str,
    pub description: &'static str,
    pub preamp_db: f32,
    pub bands_db: [f32; 5],
    pub hw_bass: f64,
    pub hw_treble: f64,
    pub hw_loudness: bool,
    pub hw_postprocessing: bool,
}

pub fn tuning_presets() -> Vec<TuningPresetInfo> {
    vec![
        TuningPresetInfo {
            id: "reference",
            label: "原声直通",
            description: "5 段 0 dB 平直直通，还原母带原始混音",
            preamp_db: 0.0,
            bands_db: [0.0, 0.0, 0.0, 0.0, 0.0],
            hw_bass: 0.0,
            hw_treble: 0.0,
            hw_loudness: false,
            hw_postprocessing: true,
        },
        TuningPresetInfo {
            id: "hifi_music",
            label: "Hi-Fi 音乐",
            description: "低频饱满弹性、人声温润、高频泛音通透（日常听歌首选）",
            preamp_db: -1.0,
            bands_db: [2.5, 1.5, 0.5, 1.5, 2.5],
            hw_bass: 2.0,
            hw_treble: 1.5,
            hw_loudness: true,
            hw_postprocessing: true,
        },
        TuningPresetInfo {
            id: "super_bass",
            label: "澎湃超重低音",
            description: "大幅强化 60Hz 低音炮下潜与鼓点拳拳到肉冲击感",
            preamp_db: -2.5,
            bands_db: [6.5, 3.5, -0.5, 1.0, 1.5],
            hw_bass: 6.0,
            hw_treble: 1.5,
            hw_loudness: true,
            hw_postprocessing: true,
        },
        TuningPresetInfo {
            id: "vocal",
            label: "清澈人声",
            description: "突出 910Hz–3.6kHz 人声结像与口型细节，收敛轰头低频",
            preamp_db: -1.0,
            bands_db: [-1.5, 0.5, 3.5, 2.5, 1.5],
            hw_bass: 0.0,
            hw_treble: 2.0,
            hw_loudness: false,
            hw_postprocessing: false,
        },
        TuningPresetInfo {
            id: "cinema",
            label: "杜比影院环绕",
            description: "强化极低频氛围与高频空间定位，开启 Q95K 多声道环绕扩展",
            preamp_db: -2.0,
            bands_db: [5.0, 2.0, 1.0, 2.5, 3.0],
            hw_bass: 5.0,
            hw_treble: 3.0,
            hw_loudness: true,
            hw_postprocessing: true,
        },
        TuningPresetInfo {
            id: "rock",
            label: "摇滚现场",
            description: "经典 V 型曲线，强化底鼓贝斯与电吉他失真金属质感",
            preamp_db: -2.0,
            bands_db: [4.5, 2.0, -1.0, 3.0, 3.5],
            hw_bass: 3.5,
            hw_treble: 2.5,
            hw_loudness: true,
            hw_postprocessing: true,
        },
        TuningPresetInfo {
            id: "electronic",
            label: "电子 / ACG",
            description: "极速瞬态重低音 + 14kHz 晶莹空气感高频延伸",
            preamp_db: -2.0,
            bands_db: [5.5, 1.5, 0.0, 2.5, 4.0],
            hw_bass: 4.5,
            hw_treble: 3.0,
            hw_loudness: true,
            hw_postprocessing: true,
        },
        TuningPresetInfo {
            id: "night",
            label: "夜间防扰柔音",
            description: "大幅削减穿墙低频震动，保留清晰中频对白与轻柔人声",
            preamp_db: 0.0,
            bands_db: [-6.0, -2.5, 2.0, 1.0, 0.0],
            hw_bass: -5.0,
            hw_treble: 0.5,
            hw_loudness: true,
            hw_postprocessing: false,
        },
    ]
}

static EQ_EPOCH: AtomicU64 = AtomicU64::new(1);
static LIVE_EQ: OnceLock<Mutex<SoftwareEqConfig>> = OnceLock::new();

pub fn update_live_eq(cfg: SoftwareEqConfig) {
    let slot = LIVE_EQ.get_or_init(|| Mutex::new(SoftwareEqConfig::default()));
    if let Ok(mut guard) = slot.lock() {
        *guard = cfg;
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
    fn set_peaking(&mut self, fs: f64, f0: f64, q: f64, gain_db: f64) {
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

pub struct RealtimeEqProcessor {
    seen_epoch: u64,
    sample_rate: u32,
    bypass: bool,
    preamp_lin: f64,
    stages: [Biquad; 5],
}

impl RealtimeEqProcessor {
    pub fn new(sample_rate: u32) -> Self {
        let mut p = Self {
            seen_epoch: 0,
            sample_rate: sample_rate.max(8000),
            bypass: true,
            preamp_lin: 1.0,
            stages: [Biquad::default(); 5],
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
        self.bypass = cfg.is_bypass();
        if self.bypass {
            return;
        }
        let fs = f64::from(self.sample_rate);
        self.preamp_lin = 10.0_f64.powf(f64::from(cfg.preamp_db) / 20.0);
        self.stages[0].set_low_shelf(fs, EQ_FREQS_HZ[0], f64::from(cfg.bands_db[0]));
        self.stages[1].set_peaking(fs, EQ_FREQS_HZ[1], 1.0, f64::from(cfg.bands_db[1]));
        self.stages[2].set_peaking(fs, EQ_FREQS_HZ[2], 1.0, f64::from(cfg.bands_db[2]));
        self.stages[3].set_peaking(fs, EQ_FREQS_HZ[3], 1.1, f64::from(cfg.bands_db[3]));
        self.stages[4].set_high_shelf(fs, EQ_FREQS_HZ[4], f64::from(cfg.bands_db[4]));
    }

    pub fn process_in_place(&mut self, samples: &mut [i16], channels: u16) {
        self.refresh_if_needed();
        if self.bypass || channels != 2 {
            return;
        }
        let pre = self.preamp_lin;
        for frame in samples.chunks_exact_mut(2) {
            let mut l = f64::from(frame[0]) * pre;
            let mut r = f64::from(frame[1]) * pre;
            for stage in &mut self.stages {
                (l, r) = stage.process_stereo(l, r);
            }
            frame[0] = l.round().clamp(-32768.0, 32767.0) as i16;
            frame[1] = r.round().clamp(-32768.0, 32767.0) as i16;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bypass_leaves_pcm_bit_identical_and_boost_increases_energy() {
        update_live_eq(SoftwareEqConfig::default());
        let mut proc = RealtimeEqProcessor::new(44_100);
        let orig: Vec<i16> = (0..704)
            .map(|i| ((i as f64 * 0.08).sin() * 4000.0) as i16)
            .collect();
        let mut buf = orig.clone();
        proc.process_in_place(&mut buf, 2);
        assert_eq!(buf, orig);

        update_live_eq(SoftwareEqConfig {
            enabled: true,
            preset: "super_bass".into(),
            preamp_db: 0.0,
            bands_db: [6.0, 4.0, 2.0, 2.0, 2.0],
        });
        proc.process_in_place(&mut buf, 2);
        let e_orig: f64 = orig.iter().map(|&s| (s as f64).powi(2)).sum();
        let e_eq: f64 = buf.iter().map(|&s| (s as f64).powi(2)).sum();
        assert!(e_eq > e_orig * 1.3);
    }
}
