//! Dedicated 64-bit DSP routing for the PC local USB/Bluetooth DAC (e.g. `QCC3095-HIFI Audio`, `pc_dsp.rs`).
//!
//! Decouples PC soundcard tuning from TCL Q95K soundbar tuning via three live modes:
//! - `BypassPc`: PC DAC outputs 100% bit-exact pure original sound (soundbar EQ never colors PC headphones/DAC).
//! - `Shared`: PC DAC shares the same 10-band mastering EQ as the soundbar.
//! - `IndependentPc`: PC DAC runs its own dedicated 64-bit 14-stage 10-band `0.1 dB` mastering processor.

use crate::dsp_eq::{self, RealtimeEqProcessor, SoftwareEqConfig};
use serde::{Deserialize, Serialize};
use std::sync::{
    atomic::{AtomicU64, Ordering},
    Mutex, OnceLock,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum PcEqMode {
    /// Soundbar EQ applies ONLY to TCL Q95K; QCC3095 / PC DAC receives pure uncolored original PCM.
    #[default]
    BypassPc,
    /// Both PC DAC and Soundbar share the primary `software_eq`.
    Shared,
    /// PC DAC runs its own independent 10-band `pc_software_eq`.
    IndependentPc,
}

#[derive(Clone)]
struct LivePcState {
    mode: PcEqMode,
    eq: SoftwareEqConfig,
}

static LIVE_PC_DSP: OnceLock<Mutex<LivePcState>> = OnceLock::new();
static PC_DSP_EPOCH: AtomicU64 = AtomicU64::new(1);

pub fn update_live_pc_dsp(mode: PcEqMode, eq: SoftwareEqConfig) {
    let normalized = eq.normalized();
    let slot = LIVE_PC_DSP.get_or_init(|| {
        Mutex::new(LivePcState {
            mode: PcEqMode::BypassPc,
            eq: SoftwareEqConfig::default(),
        })
    });
    if let Ok(mut guard) = slot.lock() {
        *guard = LivePcState {
            mode,
            eq: normalized,
        };
    }
    PC_DSP_EPOCH.fetch_add(1, Ordering::SeqCst);
}

fn current_live_pc_state() -> LivePcState {
    let slot = LIVE_PC_DSP.get_or_init(|| {
        Mutex::new(LivePcState {
            mode: PcEqMode::BypassPc,
            eq: SoftwareEqConfig::default(),
        })
    });
    slot.lock()
        .map(|g| g.clone())
        .unwrap_or(LivePcState {
            mode: PcEqMode::BypassPc,
            eq: SoftwareEqConfig::default(),
        })
}

pub struct PcDacProcessor {
    seen_pc_epoch: u64,
    seen_sb_epoch: u64,
    mode: PcEqMode,
    inner: RealtimeEqProcessor,
}

impl PcDacProcessor {
    pub fn new(sample_rate: u32) -> Self {
        let mut p = Self {
            seen_pc_epoch: 0,
            seen_sb_epoch: 0,
            mode: PcEqMode::BypassPc,
            inner: RealtimeEqProcessor::new_standalone(sample_rate),
        };
        p.refresh();
        p
    }

    fn refresh(&mut self) {
        let pc_ep = PC_DSP_EPOCH.load(Ordering::Relaxed);
        let sb_ep = dsp_eq::current_eq_epoch();
        if pc_ep == self.seen_pc_epoch && (self.mode != PcEqMode::Shared || sb_ep == self.seen_sb_epoch) {
            return;
        }
        self.seen_pc_epoch = pc_ep;
        self.seen_sb_epoch = sb_ep;
        let st = current_live_pc_state();
        self.mode = st.mode;
        match st.mode {
            PcEqMode::BypassPc => {}
            PcEqMode::Shared => self.inner.apply_config(&dsp_eq::current_live_eq()),
            PcEqMode::IndependentPc => self.inner.apply_config(&st.eq),
        }
    }

    pub fn process_pc_pcm(&mut self, samples: &mut [i16], channels: u16) {
        self.refresh();
        if self.mode == PcEqMode::BypassPc {
            return;
        }
        self.inner.process_in_place(samples, channels);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bypass_leaves_qcc3095_bit_exact_while_independent_boosts_pc_only() {
        let mut proc = PcDacProcessor::new(44_100);
        let mut custom = SoftwareEqConfig {
            enabled: true,
            preset: "custom".into(),
            bass_db: 9.0,
            ..SoftwareEqConfig::default()
        };
        custom.bands_10_db[1] = 8.0;

        update_live_pc_dsp(PcEqMode::BypassPc, custom.clone());
        let orig: Vec<i16> = (0..1024)
            .flat_map(|i| {
                let s = ((2.0 * std::f64::consts::PI * 63.0 * i as f64 / 44_100.0).sin() * 4000.0) as i16;
                [s, s]
            })
            .collect();
        let mut buf = orig.clone();
        proc.process_pc_pcm(&mut buf, 2);
        assert_eq!(buf, orig, "BypassPc must keep QCC3095 PCM bit-exact");

        update_live_pc_dsp(PcEqMode::IndependentPc, custom);
        proc.process_pc_pcm(&mut buf, 2);
        let e0: f64 = orig[400..].iter().map(|&x| (x as f64).powi(2)).sum();
        let e1: f64 = buf[400..].iter().map(|&x| (x as f64).powi(2)).sum();
        assert!(e1 > e0 * 3.0, "IndependentPc must apply dedicated PC DAC EQ");
        update_live_pc_dsp(PcEqMode::BypassPc, SoftwareEqConfig::default());
    }
}
