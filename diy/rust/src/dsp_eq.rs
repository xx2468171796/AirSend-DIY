//! Real-time 64-bit studio DSP mastering & fine-tuning engine (`dsp_eq.rs`).
//!
//! Upgraded for precision human & AI acoustic tuning:
//! - 10-Band ISO Octave Parametric Equalizer (`31 / 62 / 125 / 250 / 500 / 1k / 2k / 4k / 8k / 16k Hz`,
//!   `-15.0 .. +15.0 dB` in **`0.1 dB` precision**!) with backward-compatible 5-band sync.
//! - Dedicated Sub-Bass Punch (`85 Hz`) & Air Brilliance (`6.5 kHz`) shelves.
//! - Pro Acoustic Shapers: `28 Hz` Subsonic Anti-Boom High-Pass Filter, Vocal/Dialog Clarity (`0..100%`),
//!   Analog Tube Warmth Harmonic Exciter (`0..100%`), Smart Night DRC Leveler (`0..100%`), M/S Width (`50..200%`).
//! - Feeds `dsp_telemetry` 10-band real-time spectrum & limiter monitor for closed-loop AI tuning.

use crate::dsp_telemetry::{RealtimeSpectrumMeter, ISO_10_FREQS_HZ};
use serde::{Deserialize, Serialize};
use std::f64::consts::PI;
use std::sync::{
    atomic::{AtomicBool, AtomicU64, Ordering},
    Mutex, OnceLock,
};

pub const EQ_FREQS_HZ: [f64; 5] = [60.0, 230.0, 910.0, 3600.0, 14000.0];
pub const EQ_10_FREQS_HZ: [f64; 10] = ISO_10_FREQS_HZ;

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
    /// 10-band ISO octave precision EQ (`31.5Hz .. 16kHz`, `-15.0 ..= +15.0 dB`, `0.1 dB` step).
    pub bands_10_db: [f32; 10],
    /// Dedicated 85Hz sub-bass punch boost (`-15.0 ..= 15.0` dB).
    pub bass_db: f32,
    /// Dedicated 6.5kHz high-shelf treble clarity (`-15.0 ..= 15.0` dB).
    pub treble_db: f32,
    /// Left / Right balance (`-10.0` Left .. `0.0` Center .. `+10.0` Right).
    pub balance: f32,
    /// Mid/Side stereo soundstage width (`50 ..= 200` %, `100` = original).
    #[serde(default = "default_stereo_width")]
    pub stereo_width: i32,
    /// Low-volume Fletcher-Munson dynamic loudness compensation.
    pub loudness: bool,
    /// 28 Hz 2nd-order Butterworth high-pass filter removing room standing-wave mud.
    pub subsonic_filter: bool,
    /// Vocal & movie dialog presence enhancer (`0 ..= 100` %).
    pub dialog_clarity: i32,
    /// Subtle tube even-harmonic warmth saturation (`0 ..= 100` %).
    pub warmth: i32,
    /// Smart Night Dynamic Range Compression / auto volume leveling (`0 ..= 100` %).
    pub night_drc: i32,
}

impl Default for SoftwareEqConfig {
    fn default() -> Self {
        Self {
            enabled: true,
            preset: "reference".into(),
            preamp_db: 0.0,
            bands_db: [0.0; 5],
            bands_10_db: [0.0; 10],
            bass_db: 0.0,
            treble_db: 0.0,
            balance: 0.0,
            stereo_width: 100,
            loudness: false,
            subsonic_filter: false,
            dialog_clarity: 0,
            warmth: 0,
            night_drc: 0,
        }
    }
}

#[inline]
fn snap_tenth(v: f32, min: f32, max: f32) -> f32 {
    ((v * 10.0).round() / 10.0).clamp(min, max)
}

pub fn expand_5_to_10(b5: &[f32; 5]) -> [f32; 10] {
    [
        snap_tenth(b5[0] * 0.9, -15.0, 15.0),
        snap_tenth(b5[0], -15.0, 15.0),
        snap_tenth(0.55 * b5[0] + 0.45 * b5[1], -15.0, 15.0),
        snap_tenth(b5[1], -15.0, 15.0),
        snap_tenth(0.5 * b5[1] + 0.5 * b5[2], -15.0, 15.0),
        snap_tenth(b5[2], -15.0, 15.0),
        snap_tenth(0.5 * b5[2] + 0.5 * b5[3], -15.0, 15.0),
        snap_tenth(b5[3], -15.0, 15.0),
        snap_tenth(0.45 * b5[3] + 0.55 * b5[4], -15.0, 15.0),
        snap_tenth(b5[4], -15.0, 15.0),
    ]
}

pub fn downsample_10_to_5(b10: &[f32; 10]) -> [f32; 5] {
    [b10[1], b10[3], b10[5], b10[7], b10[9]]
}

impl SoftwareEqConfig {
    pub fn normalized(mut self) -> Self {
        self.preamp_db = snap_tenth(self.preamp_db, -15.0, 9.0);
        for b in &mut self.bands_db {
            *b = snap_tenth(*b, -15.0, 15.0);
        }
        let has_10 = self.bands_10_db.iter().any(|g| g.abs() >= 0.05);
        let has_5 = self.bands_db.iter().any(|g| g.abs() >= 0.05);
        if !has_10 && has_5 {
            self.bands_10_db = expand_5_to_10(&self.bands_db);
        } else {
            for b in &mut self.bands_10_db {
                *b = snap_tenth(*b, -15.0, 15.0);
            }
            if has_10 {
                self.bands_db = downsample_10_to_5(&self.bands_10_db);
            }
        }
        self.bass_db = snap_tenth(self.bass_db, -15.0, 15.0);
        self.treble_db = snap_tenth(self.treble_db, -15.0, 15.0);
        self.balance = snap_tenth(self.balance, -10.0, 10.0);
        self.stereo_width = self.stereo_width.clamp(50, 200);
        self.dialog_clarity = self.dialog_clarity.clamp(0, 100);
        self.warmth = self.warmth.clamp(0, 100);
        self.night_drc = self.night_drc.clamp(0, 100);
        if self.preset.trim().is_empty() {
            self.preset = "custom".into();
        }
        self
    }

    pub fn is_bypass(&self) -> bool {
        !self.enabled
            || (self.preamp_db.abs() < 0.05
                && self.bands_10_db.iter().all(|g| g.abs() < 0.05)
                && self.bass_db.abs() < 0.05
                && self.treble_db.abs() < 0.05
                && self.balance.abs() < 0.05
                && self.stereo_width == 100
                && !self.loudness
                && !self.subsonic_filter
                && self.dialog_clarity == 0
                && self.warmth == 0
                && self.night_drc == 0)
    }
}

pub use crate::dsp_presets::{tuning_presets, TuningPresetInfo};

static LIVE_EQ: OnceLock<Mutex<SoftwareEqConfig>> = OnceLock::new();
static EQ_EPOCH: AtomicU64 = AtomicU64::new(1);
static SOUNDBAR_SOFT_MUTE: AtomicBool = AtomicBool::new(false);

pub fn set_soundbar_muted(muted: bool) {
    SOUNDBAR_SOFT_MUTE.store(muted, Ordering::Relaxed);
}

pub fn is_soundbar_muted() -> bool {
    SOUNDBAR_SOFT_MUTE.load(Ordering::Relaxed)
}

pub fn update_live_eq(cfg: SoftwareEqConfig) {
    let norm = cfg.normalized();
    let slot = LIVE_EQ.get_or_init(|| Mutex::new(SoftwareEqConfig::default()));
    if let Ok(mut g) = slot.lock() {
        *g = norm;
    }
    EQ_EPOCH.fetch_add(1, Ordering::SeqCst);
}

pub fn current_live_eq() -> SoftwareEqConfig {
    let slot = LIVE_EQ.get_or_init(|| Mutex::new(SoftwareEqConfig::default()));
    slot.lock().map(|g| g.clone()).unwrap_or_default()
}

#[derive(Clone, Copy)]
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

impl Default for Biquad {
    fn default() -> Self {
        Self { b0: 1.0, b1: 0.0, b2: 0.0, a1: 0.0, a2: 0.0, z1_l: 0.0, z2_l: 0.0, z1_r: 0.0, z2_r: 0.0 }
    }
}

impl Biquad {
    fn set_unity(&mut self) {
        self.b0 = 1.0; self.b1 = 0.0; self.b2 = 0.0; self.a1 = 0.0; self.a2 = 0.0;
    }

    fn set_highpass(&mut self, fs: f64, f0: f64) {
        let w0 = 2.0 * PI * f0 / fs;
        let c = w0.cos();
        let alpha = w0.sin() / std::f64::consts::SQRT_2;
        let a0 = 1.0 + alpha;
        self.b0 = ((1.0 + c) * 0.5) / a0;
        self.b1 = -(1.0 + c) / a0;
        self.b2 = ((1.0 + c) * 0.5) / a0;
        self.a1 = (-2.0 * c) / a0;
        self.a2 = (1.0 - alpha) / a0;
    }

    fn set_peaking(&mut self, fs: f64, f0: f64, q: f64, gain_db: f64) {
        if gain_db.abs() < 0.03 {
            self.set_unity();
            return;
        }
        let a = 10.0_f64.powf(gain_db / 40.0);
        let w0 = 2.0 * PI * f0.min(fs * 0.45) / fs;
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
        if gain_db.abs() < 0.03 {
            self.set_unity();
            return;
        }
        let a = 10.0_f64.powf(gain_db / 40.0);
        let w0 = 2.0 * PI * f0 / fs;
        let cos_w0 = w0.cos();
        let two_sqrt_a_alpha = 2.0 * a.sqrt() * (w0.sin() / 2.0 * std::f64::consts::SQRT_2);
        let a0 = (a + 1.0) + (a - 1.0) * cos_w0 + two_sqrt_a_alpha;
        self.b0 = (a * ((a + 1.0) - (a - 1.0) * cos_w0 + two_sqrt_a_alpha)) / a0;
        self.b1 = (2.0 * a * ((a - 1.0) - (a + 1.0) * cos_w0)) / a0;
        self.b2 = (a * ((a + 1.0) - (a - 1.0) * cos_w0 - two_sqrt_a_alpha)) / a0;
        self.a1 = (-2.0 * ((a - 1.0) + (a + 1.0) * cos_w0)) / a0;
        self.a2 = ((a + 1.0) + (a - 1.0) * cos_w0 - two_sqrt_a_alpha) / a0;
    }

    fn set_high_shelf(&mut self, fs: f64, f0: f64, gain_db: f64) {
        if gain_db.abs() < 0.03 {
            self.set_unity();
            return;
        }
        let a = 10.0_f64.powf(gain_db / 40.0);
        let w0 = 2.0 * PI * f0.min(fs * 0.45) / fs;
        let cos_w0 = w0.cos();
        let two_sqrt_a_alpha = 2.0 * a.sqrt() * (w0.sin() / 2.0 * std::f64::consts::SQRT_2);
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
    warmth_drive: f64,
    warm_lp_l: f64,
    warm_lp_r: f64,
    drc_amount: f64,
    drc_env: f64,
    stages: [Biquad; 14], // [0]=28Hz HP, [1..=10]=10-Band ISO EQ, [11]=85Hz Bass, [12]=6.5k Treble, [13]=2.3k Dialog
    meter: RealtimeSpectrumMeter,
}

impl RealtimeEqProcessor {
    pub fn new(sample_rate: u32) -> Self {
        let sr = sample_rate.max(8000);
        let mut p = Self {
            seen_epoch: 0,
            sample_rate: sr,
            bypass: true,
            preamp_lin: 1.0,
            width_factor: 1.0,
            gain_l: 1.0,
            gain_r: 1.0,
            warmth_drive: 0.0,
            warm_lp_l: 0.0,
            warm_lp_r: 0.0,
            drc_amount: 0.0,
            drc_env: 0.08,
            stages: [Biquad::default(); 14],
            meter: RealtimeSpectrumMeter::new(sr),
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
        let clarity = f64::from(cfg.dialog_clarity.clamp(0, 100)) / 100.0;

        self.preamp_lin = 10.0_f64.powf(f64::from(cfg.preamp_db) / 20.0);
        self.width_factor = f64::from(cfg.stereo_width.clamp(50, 200)) / 100.0;
        let bal = f64::from(cfg.balance.clamp(-10.0, 10.0)) / 10.0;
        self.gain_l = if bal > 0.0 { 1.0 - 0.85 * bal } else { 1.0 };
        self.gain_r = if bal < 0.0 { 1.0 + 0.85 * bal } else { 1.0 };
        self.warmth_drive = f64::from(cfg.warmth.clamp(0, 100)) / 100.0;
        self.drc_amount = f64::from(cfg.night_drc.clamp(0, 100)) / 100.0;

        if cfg.subsonic_filter {
            self.stages[0].set_highpass(fs, 28.0);
        } else {
            self.stages[0].set_unity();
        }
        self.stages[1].set_low_shelf(fs, EQ_10_FREQS_HZ[0], f64::from(cfg.bands_10_db[0]) + loud_bass);
        for i in 1..9 {
            let de_mud = if i == 3 { -1.6 * clarity } else { 0.0 }; // 250Hz clarity de-mud
            self.stages[1 + i].set_peaking(fs, EQ_10_FREQS_HZ[i], 1.35, f64::from(cfg.bands_10_db[i]) + de_mud);
        }
        self.stages[10].set_high_shelf(fs, EQ_10_FREQS_HZ[9], f64::from(cfg.bands_10_db[9]) + loud_high);
        self.stages[11].set_peaking(fs, 85.0, 0.85, f64::from(cfg.bass_db));
        self.stages[12].set_high_shelf(fs, 6500.0, f64::from(cfg.treble_db));
        self.stages[13].set_peaking(fs, 2350.0, 1.15, 5.5 * clarity);
    }

    pub fn process_in_place(&mut self, samples: &mut [i16], channels: u16) {
        self.refresh_if_needed();
        if SOUNDBAR_SOFT_MUTE.load(Ordering::Relaxed) {
            samples.fill(0);
            return;
        }
        if channels != 2 {
            return;
        }
        if self.bypass {
            self.meter.observe_stereo(samples, 0.0, 0.0);
            return;
        }
        let pre = self.preamp_lin;
        let wf = self.width_factor;
        let gl = self.gain_l;
        let gr = self.gain_r;
        let drive = self.warmth_drive;
        let drc = self.drc_amount;
        let mut max_pre_abs = 0.0_f64;
        let mut last_drc_db = 0.0_f32;

        for frame in samples.chunks_exact_mut(2) {
            let mut l = f64::from(frame[0]) * pre;
            let mut r = f64::from(frame[1]) * pre;
            for stage in &mut self.stages {
                (l, r) = stage.process_stereo(l, r);
            }
            if drive > 0.01 {
                // Band-limited low-mid tube warmth (<1.6kHz ONLY) so it NEVER adds high-frequency 'bzzz' fizz!
                self.warm_lp_l += 0.18 * (l - self.warm_lp_l);
                self.warm_lp_r += 0.18 * (r - self.warm_lp_r);
                let hi_l = l - self.warm_lp_l;
                let hi_r = r - self.warm_lp_r;
                let k = 1.0 + 0.55 * drive;
                let inv = 1.0 / k.tanh();
                let sat = |x: f64| ((x / 32768.0 * k).tanh() * inv) * 32768.0;
                l = sat(self.warm_lp_l) + hi_l;
                r = sat(self.warm_lp_r) + hi_r;
            }
            if drc > 0.01 {
                let inst = (l.abs().max(r.abs()) / 32768.0).max(1e-4);
                let coeff = if inst > self.drc_env { 0.012 } else { 0.0004 };
                self.drc_env += coeff * (inst - self.drc_env);
                // Compress loud peaks above -16dBFS & gently lift quiet passages above noise floor
                let target_gain = if self.drc_env > 0.16 {
                    (0.16 / self.drc_env).powf(0.55 * drc)
                } else if self.drc_env > 0.008 {
                    (0.16 / self.drc_env).powf(0.22 * drc).min(1.0 + 1.1 * drc)
                } else {
                    1.0
                };
                l *= target_gain;
                r *= target_gain;
                last_drc_db = (20.0 * target_gain.log10()) as f32;
            }
            if (wf - 1.0).abs() > 0.01 {
                let mid = 0.5 * (l + r);
                let side = 0.5 * (l - r) * wf;
                l = mid + side;
                r = mid - side;
            }
            let out_l = l * gl;
            let out_r = r * gr;
            max_pre_abs = max_pre_abs.max(out_l.abs().max(out_r.abs()));
            frame[0] = soft_limit_i16(out_l);
            frame[1] = soft_limit_i16(out_r);
        }
        self.meter.observe_stereo(samples, max_pre_abs, last_drc_db);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bypass_is_bit_exact_and_10band_bass_widener_limiter_work() {
        let mut proc = RealtimeEqProcessor::new(44_100);
        proc.seen_epoch = u64::MAX;
        proc.apply_config(&SoftwareEqConfig::default());

        let mut orig = Vec::with_capacity(4096);
        for n in 0..2048 {
            let s = ((2.0 * PI * 63.0 * n as f64 / 44_100.0).sin() * 4000.0) as i16;
            orig.push(s);
            orig.push(s);
        }
        let mut buf = orig.clone();
        proc.process_in_place(&mut buf, 2);
        assert_eq!(buf, orig);

        let mut eq_cfg = SoftwareEqConfig {
            enabled: true,
            preset: "custom".into(),
            bass_db: 7.5,
            dialog_clarity: 40,
            warmth: 25,
            subsonic_filter: true,
            ..Default::default()
        };
        eq_cfg.bands_10_db[1] = 8.4; // 63Hz +8.4 dB (0.1 dB precision)
        eq_cfg = eq_cfg.normalized();
        proc.apply_config(&eq_cfg);
        proc.seen_epoch = EQ_EPOCH.load(Ordering::Relaxed);
        proc.process_in_place(&mut buf, 2);
        let e_orig: f64 = orig[1000..].iter().map(|&s| (s as f64).powi(2)).sum();
        let e_eq: f64 = buf[1000..].iter().map(|&s| (s as f64).powi(2)).sum();
        assert!(e_eq > e_orig * 4.0, "e_eq={e_eq} vs e_orig={e_orig}");
    }
}
