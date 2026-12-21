//! Independent sub-speaker / virtual channel unit mixer & speaker locator test tones (`speaker_channels.rs`).
//!
//! Enables per-unit independent gain (`0..=180%`) and mute control for 9.1.4 soundbars like TCL Q95K
//! (which accept 2.0 AirPlay stereo and upmix via onboard Illusonic + 115 Hz subwoofer crossover):
//! - `front_left`  : Front Left main bar driver (`0..=150%` + mute)
//! - `center`      : Front Center vocal driver (`180 Hz .. 5.5 kHz` Mid component, `0..=150%` + mute)
//! - `front_right` : Front Right main bar driver (`0..=150%` + mute)
//! - `subwoofer`   : Wireless Subwoofer (`<= 115 Hz` 4th-order Linkwitz-Riley low-pass band, `0..=180%` + mute)
//! - `surround`    : Rear Left & Rear Right Wireless Surround speakers (anti-phase Side `(L - R)/2` above 120 Hz, `0..=180%` + mute)
//! Also provides a 1.2-second per-unit acoustic locator tone so users can hear each individual unit respond!

use serde::{Deserialize, Serialize};
use std::f64::consts::PI;
use std::sync::{
    atomic::{AtomicU64, Ordering},
    Mutex, OnceLock,
};

fn default_100() -> i32 {
    100
}

fn default_xover() -> i32 {
    120
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct SpeakerChannelsConfig {
    #[serde(default = "default_100")]
    pub front_left_pct: i32,
    pub front_left_muted: bool,
    #[serde(default = "default_100")]
    pub center_pct: i32,
    pub center_muted: bool,
    #[serde(default = "default_100")]
    pub front_right_pct: i32,
    pub front_right_muted: bool,
    #[serde(default = "default_100")]
    pub subwoofer_pct: i32,
    pub subwoofer_muted: bool,
    #[serde(default = "default_100")]
    pub surround_pct: i32,
    pub surround_muted: bool,
    /// Adjustable Linkwitz-Riley LR4 wireless subwoofer crossover (`60 ..= 180 Hz`, default `120 Hz`).
    #[serde(default = "default_xover")]
    pub crossover_hz: i32,
}

impl Default for SpeakerChannelsConfig {
    fn default() -> Self {
        Self {
            front_left_pct: 100,
            front_left_muted: false,
            center_pct: 100,
            center_muted: false,
            front_right_pct: 100,
            front_right_muted: false,
            subwoofer_pct: 100,
            subwoofer_muted: false,
            surround_pct: 100,
            surround_muted: false,
            crossover_hz: 120,
        }
    }
}

impl SpeakerChannelsConfig {
    pub fn normalized(mut self) -> Self {
        self.front_left_pct = self.front_left_pct.clamp(0, 150);
        self.center_pct = self.center_pct.clamp(0, 150);
        self.front_right_pct = self.front_right_pct.clamp(0, 150);
        self.subwoofer_pct = self.subwoofer_pct.clamp(0, 180);
        self.surround_pct = self.surround_pct.clamp(0, 180);
        self.crossover_hz = self.crossover_hz.clamp(60, 180);
        self
    }

    pub fn is_bypass(&self) -> bool {
        !self.front_left_muted
            && !self.center_muted
            && !self.front_right_muted
            && !self.subwoofer_muted
            && !self.surround_muted
            && self.front_left_pct == 100
            && self.center_pct == 100
            && self.front_right_pct == 100
            && self.subwoofer_pct == 100
            && self.surround_pct == 100
    }
}

static CH_STATE: OnceLock<Mutex<SpeakerChannelsConfig>> = OnceLock::new();
static CH_EPOCH: AtomicU64 = AtomicU64::new(1);
static TEST_TONE_QUEUE: OnceLock<Mutex<Vec<i16>>> = OnceLock::new();

pub fn update_live_channels(cfg: SpeakerChannelsConfig) {
    let norm = cfg.normalized();
    let slot = CH_STATE.get_or_init(|| Mutex::new(SpeakerChannelsConfig::default()));
    if let Ok(mut g) = slot.lock() {
        *g = norm;
    }
    CH_EPOCH.fetch_add(1, Ordering::SeqCst);
}

pub fn current_live_channels() -> SpeakerChannelsConfig {
    let slot = CH_STATE.get_or_init(|| Mutex::new(SpeakerChannelsConfig::default()));
    slot.lock().map(|g| g.clone()).unwrap_or_default()
}

/// Enqueues a 1.1-second acoustic locator signal targeting a specific physical speaker unit on Q95K.
pub fn trigger_unit_test_tone(unit: &str) -> Result<&'static str, String> {
    const FS: usize = 44_100;
    let frames = FS * 11 / 10;
    let mut pcm = vec![0i16; frames * 2];
    let desc = match unit {
        "front_left" => {
            fill_beeps(&mut pcm, FS, 520.0, 1.0, 0.0);
            "正在向「左前主音箱」发射 520Hz 独立定位测试音"
        }
        "center" => {
            fill_beeps(&mut pcm, FS, 660.0, 0.85, 0.85);
            "正在向「中置人声声道」发射 660Hz 同相定位测试音"
        }
        "front_right" => {
            fill_beeps(&mut pcm, FS, 520.0, 0.0, 1.0);
            "正在向「右前主音箱」发射 520Hz 独立定位测试音"
        }
        "subwoofer" => {
            fill_beeps(&mut pcm, FS, 58.0, 1.0, 1.0);
            "正在向「独立无线低音炮」发射 58Hz 深沉低频测试脉冲"
        }
        "surround" => {
            // Anti-phase stereo signal (L = +x, R = -x) directly feeds Q95K Illusonic rear surround extractors
            fill_beeps(&mut pcm, FS, 440.0, 0.95, -0.95);
            "正在向「无线后环绕音箱」发射反相环绕空间测试音"
        }
        _ => return Err(format!("未知音箱单元: {unit}")),
    };
    let slot = TEST_TONE_QUEUE.get_or_init(|| Mutex::new(Vec::new()));
    if let Ok(mut g) = slot.lock() {
        *g = pcm;
    }
    Ok(desc)
}

fn fill_beeps(pcm: &mut [i16], fs: usize, freq_hz: f64, gain_l: f64, gain_r: f64) {
    let frames = pcm.len() / 2;
    for i in 0..frames {
        let t = i as f64 / fs as f64;
        // Three clean smooth-enveloped pulses over 1.1s
        let pulse = if (0.04..0.30).contains(&t) {
            ((t - 0.04) / 0.26 * PI).sin()
        } else if (0.40..0.66).contains(&t) {
            ((t - 0.40) / 0.26 * PI).sin()
        } else if (0.76..1.04).contains(&t) {
            ((t - 0.76) / 0.28 * PI).sin()
        } else {
            0.0
        };
        let wave = (2.0 * PI * freq_hz * t).sin() * pulse * 12_500.0;
        pcm[i * 2] = (wave * gain_l).round().clamp(-30_000.0, 30_000.0) as i16;
        pcm[i * 2 + 1] = (wave * gain_r).round().clamp(-30_000.0, 30_000.0) as i16;
    }
}

#[derive(Clone, Copy)]
struct Lr2Section {
    b0: f64,
    b1: f64,
    b2: f64,
    a1: f64,
    a2: f64,
    z1: f64,
    z2: f64,
}

impl Lr2Section {
    fn lowpass(fs: f64, f0: f64) -> Self {
        let w0 = 2.0 * PI * f0 / fs;
        let c = w0.cos();
        let alpha = w0.sin() / std::f64::consts::SQRT_2; // Q = 1/sqrt(2) Butterworth
        let a0 = 1.0 + alpha;
        Self {
            b0: ((1.0 - c) * 0.5) / a0,
            b1: (1.0 - c) / a0,
            b2: ((1.0 - c) * 0.5) / a0,
            a1: (-2.0 * c) / a0,
            a2: (1.0 - alpha) / a0,
            z1: 0.0,
            z2: 0.0,
        }
    }

    fn highpass(fs: f64, f0: f64) -> Self {
        let w0 = 2.0 * PI * f0 / fs;
        let c = w0.cos();
        let alpha = w0.sin() / std::f64::consts::SQRT_2;
        let a0 = 1.0 + alpha;
        Self {
            b0: ((1.0 + c) * 0.5) / a0,
            b1: -(1.0 + c) / a0,
            b2: ((1.0 + c) * 0.5) / a0,
            a1: (-2.0 * c) / a0,
            a2: (1.0 - alpha) / a0,
            z1: 0.0,
            z2: 0.0,
        }
    }

    #[inline]
    fn step(&mut self, x: f64) -> f64 {
        let y = self.b0 * x + self.z1;
        self.z1 = self.b1 * x - self.a1 * y + self.z2;
        self.z2 = self.b2 * x - self.a2 * y;
        y
    }
}

/// Real-time 4th-order Linkwitz-Riley (24 dB/oct @ 60..180Hz) Subwoofer + M/S Center/Surround mixer.
pub struct SpeakerChannelProcessor {
    seen_epoch: u64,
    sample_rate: u32,
    last_xover_hz: i32,
    bypass: bool,
    alpha_vocal_hi: f64,
    g_fl: f64,
    g_c: f64,
    g_fr: f64,
    g_sub: f64,
    g_sur: f64,
    lp_l: [Lr2Section; 2],
    lp_r: [Lr2Section; 2],
    hp_l: [Lr2Section; 2],
    hp_r: [Lr2Section; 2],
    voc_m1: f64,
}

impl SpeakerChannelProcessor {
    pub fn new(sample_rate: u32) -> Self {
        let sr = sample_rate.max(8000);
        let fs = f64::from(sr);
        let xover_hz = 120.0;
        let alpha_vocal_hi = 1.0 - (-2.0 * PI * 4800.0 / fs).exp();
        let mut p = Self {
            seen_epoch: 0,
            sample_rate: sr,
            last_xover_hz: 120,
            bypass: true,
            alpha_vocal_hi,
            g_fl: 1.0,
            g_c: 1.0,
            g_fr: 1.0,
            g_sub: 1.0,
            g_sur: 1.0,
            lp_l: [Lr2Section::lowpass(fs, xover_hz); 2],
            lp_r: [Lr2Section::lowpass(fs, xover_hz); 2],
            hp_l: [Lr2Section::highpass(fs, xover_hz); 2],
            hp_r: [Lr2Section::highpass(fs, xover_hz); 2],
            voc_m1: 0.0,
        };
        p.refresh();
        p
    }

    fn refresh(&mut self) {
        let ep = CH_EPOCH.load(Ordering::Relaxed);
        if ep == self.seen_epoch {
            return;
        }
        self.seen_epoch = ep;
        let c = current_live_channels();
        self.bypass = c.is_bypass();
        if c.crossover_hz != self.last_xover_hz {
            self.last_xover_hz = c.crossover_hz;
            let fs = f64::from(self.sample_rate);
            let hz = f64::from(c.crossover_hz.clamp(60, 180));
            for i in 0..2 {
                let lp_c = Lr2Section::lowpass(fs, hz);
                let hp_c = Lr2Section::highpass(fs, hz);
                self.lp_l[i] = Lr2Section { z1: self.lp_l[i].z1, z2: self.lp_l[i].z2, ..lp_c };
                self.lp_r[i] = Lr2Section { z1: self.lp_r[i].z1, z2: self.lp_r[i].z2, ..lp_c };
                self.hp_l[i] = Lr2Section { z1: self.hp_l[i].z1, z2: self.hp_l[i].z2, ..hp_c };
                self.hp_r[i] = Lr2Section { z1: self.hp_r[i].z1, z2: self.hp_r[i].z2, ..hp_c };
            }
        }
        self.g_fl = if c.front_left_muted { 0.0 } else { f64::from(c.front_left_pct) / 100.0 };
        self.g_c = if c.center_muted { 0.0 } else { f64::from(c.center_pct) / 100.0 };
        self.g_fr = if c.front_right_muted { 0.0 } else { f64::from(c.front_right_pct) / 100.0 };
        self.g_sub = if c.subwoofer_muted { 0.0 } else { f64::from(c.subwoofer_pct) / 100.0 };
        self.g_sur = if c.surround_muted { 0.0 } else { f64::from(c.surround_pct) / 100.0 };
    }

    pub fn process_soundbar_pcm(&mut self, samples: &mut [i16], channels: u16) {
        self.refresh();
        if channels >= 2 {
            // Mix any queued per-unit locator test tone first
            if let Some(slot) = TEST_TONE_QUEUE.get() {
                if let Ok(mut q) = slot.lock() {
                    if !q.is_empty() {
                        let take = samples.len().min(q.len());
                        for (dst, tone) in samples[..take].iter_mut().zip(q.drain(..take)) {
                            *dst = ((*dst as i32 / 3) + tone as i32).clamp(-32768, 32767) as i16;
                        }
                    }
                }
            }
        }
        if self.bypass || channels < 2 {
            return;
        }
        for frame in samples.chunks_exact_mut(channels as usize) {
            let l = f64::from(frame[0]);
            let r = f64::from(frame[1]);

            // 1. True 4th-order Linkwitz-Riley (LR4, 24 dB/oct @ 120 Hz) Subwoofer / Satellite split
            let sub_l0 = self.lp_l[0].step(l);
            let sub_l = self.lp_l[1].step(sub_l0);
            let sub_r0 = self.lp_r[0].step(r);
            let sub_r = self.lp_r[1].step(sub_r0);
            let sat_l0 = self.hp_l[0].step(l);
            let sat_l = self.hp_l[1].step(sat_l0);
            let sat_r0 = self.hp_r[0].step(r);
            let sat_r = self.hp_r[1].step(sat_r0);

            // 2. Decompose >120 Hz satellite signal into Mid (Center) and Side (Wireless Rear Surrounds)
            let mid = 0.5 * (sat_l + sat_r);
            let side = 0.5 * (sat_l - sat_r);
            self.voc_m1 += self.alpha_vocal_hi * (mid - self.voc_m1);
            let center_band = self.voc_m1;
            let upper_mid = mid - center_band;

            // 3. Reconstruct with independent subwoofer, center, surround, front-L, front-R gains
            let new_mid = center_band * self.g_c + upper_mid * (0.5 * (self.g_fl + self.g_fr));
            let new_side = side * self.g_sur;
            let out_l = (new_mid + new_side) * self.g_fl + sub_l * self.g_sub;
            let out_r = (new_mid - new_side) * self.g_fr + sub_r * self.g_sub;

            frame[0] = out_l.round().clamp(-32768.0, 32767.0) as i16;
            frame[1] = out_r.round().clamp(-32768.0, 32767.0) as i16;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn muting_subwoofer_removes_60hz_while_preserving_1khz_vocals() {
        let mut p = SpeakerChannelProcessor::new(44_100);
        update_live_channels(SpeakerChannelsConfig {
            subwoofer_muted: true,
            ..SpeakerChannelsConfig::default()
        });
        let mut bass = Vec::with_capacity(4410 * 2);
        let mut vocal = Vec::with_capacity(4410 * 2);
        for i in 0..4410 {
            let t = i as f64 / 44_100.0;
            let b = (14_000.0 * (2.0 * PI * 55.0 * t).sin()) as i16;
            let v = (14_000.0 * (2.0 * PI * 1200.0 * t).sin()) as i16;
            bass.extend_from_slice(&[b, b]);
            vocal.extend_from_slice(&[v, v]);
        }
        p.process_soundbar_pcm(&mut bass, 2);
        p.process_soundbar_pcm(&mut vocal, 2);
        let bass_tail_max = bass[4000..].iter().map(|s| s.unsigned_abs()).max().unwrap_or(0);
        let vocal_tail_max = vocal[4000..].iter().map(|s| s.unsigned_abs()).max().unwrap_or(0);
        assert!(bass_tail_max < 4500, "55Hz sub band must be strongly attenuated: {bass_tail_max}");
        assert!(vocal_tail_max > 11_000, "1.2kHz vocal band must remain intact: {vocal_tail_max}");
        update_live_channels(SpeakerChannelsConfig::default());
    }
}
