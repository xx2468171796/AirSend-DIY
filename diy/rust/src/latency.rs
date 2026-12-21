//! Ultra-low-latency policy for short-range unobstructed Wi-Fi LANs.
//!
//! - Unlocks 30 ms ..= 3000 ms AirPlay buffer negotiation in 10 ms steps (default 80 ms).
//! - Shrinks local sender pre-roll to a single 352-frame ALAC packet (~8 ms) with 32 ms cap.
//! - Removes the 10-second latency change cooldown so tuning is instant.

use ap2rs_audio::LiveStreamOptions;
use serde::Serialize;
use std::time::Duration;

pub const DIY_DEFAULT_LATENCY_MS: u32 = 100;
pub const DIY_MIN_LATENCY_MS: u32 = 30;
pub const DIY_MAX_LATENCY_MS: u32 = 3000;
pub const DIY_LATENCY_STEP_MS: u32 = 10;
pub const DIY_ULTRA_INPUT_BLOCKS: usize = 8; // ~64 ms headroom; steady-state occupancy stays 0..1

#[derive(Debug, Clone, Serialize)]
pub struct LatencyPreset {
    pub id: &'static str,
    pub label: &'static str,
    pub latency_ms: u32,
    pub description: &'static str,
}

pub fn presets() -> Vec<LatencyPreset> {
    vec![
        LatencyPreset {
            id: "ultra_50",
            label: "极速直连 (50 ms)",
            latency_ms: 50,
            description: "同房间几米无遮挡 Wi-Fi 6 首选，切歌/看视频近乎有线零延迟",
        },
        LatencyPreset {
            id: "music_80",
            label: "音乐低延迟 (80 ms · 推荐)",
            latency_ms: 80,
            description: "兼顾秒切歌响应与后台高负载抗抖动，比苹果原生 AirPlay 快 25 倍",
        },
        LatencyPreset {
            id: "video_120",
            label: "影音均衡 (120 ms)",
            latency_ms: 120,
            description: "适合边下载大文件边播放音频或看视频",
        },
        LatencyPreset {
            id: "wall_250",
            label: "隔墙稳流 (250 ms)",
            latency_ms: 250,
            description: "跨房间或 2.4GHz 拥挤频段抗丢包档",
        },
    ]
}

pub fn validate_latency_ms(latency_ms: u32) -> Result<(), ()> {
    if (DIY_MIN_LATENCY_MS..=DIY_MAX_LATENCY_MS).contains(&latency_ms)
        && latency_ms % DIY_LATENCY_STEP_MS == 0
    {
        Ok(())
    } else {
        Err(())
    }
}

pub fn latency_frames(latency_ms: u32) -> Result<(u32, u32), ()> {
    validate_latency_ms(latency_ms)?;
    // Keep min_ms proportional for <100 ms targets so AirPlay 2 receivers like TCL Q95K
    // do not clamp the playback buffer back up to 100-500 ms.
    let min_ms = if latency_ms < 100 {
        (latency_ms / 2).max(20)
    } else {
        (latency_ms / 4).clamp(40, 400).min(latency_ms)
    };
    Ok((min_ms * 44_100 / 1000, latency_ms * 44_100 / 1000))
}

pub fn ultra_low_stream_options(ultra_enabled: bool) -> LiveStreamOptions {
    if ultra_enabled {
        // INVARIANT 1: resume_ms <= refill_ms (otherwise Buffering deadlocks forever).
        // INVARIANT 2: startup_ms >= (sender_capacity + 3) * 8 ms so filling the bounded
        // sender channel never drains `encoder_buffer` to 0 against WASAPI's 10 ms cadence.
        LiveStreamOptions {
            buffer_ms: 128,
            startup_ms: 56,
            refill_ms: 56,
            resume_ms: 40,
            startup_timeout: Duration::from_millis(500),
            sender_capacity: 2,
            max_age: Some(Duration::from_millis(200)),
        }
    } else {
        LiveStreamOptions::low_latency()
    }
}

pub fn normalize_stored_latency(ms: u32) -> u32 {
    if ms == 0 {
        DIY_DEFAULT_LATENCY_MS
    } else if ms < DIY_MIN_LATENCY_MS {
        DIY_MIN_LATENCY_MS
    } else if ms > DIY_MAX_LATENCY_MS {
        DIY_MAX_LATENCY_MS
    } else {
        (ms / DIY_LATENCY_STEP_MS) * DIY_LATENCY_STEP_MS
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn supports_sub_100ms_lan_latencies_and_maps_frames_monotonically() {
        for ms in [30, 40, 50, 80, 100, 150, 250, 1000, 3000] {
            let (min_f, max_f) = latency_frames(ms).expect("valid latency");
            assert!(min_f > 0 && max_f >= min_f);
        }
        assert_eq!(latency_frames(50).unwrap(), (25 * 44_100 / 1000, 50 * 44_100 / 1000));
        assert_eq!(latency_frames(80).unwrap(), (40 * 44_100 / 1000, 80 * 44_100 / 1000));
        assert!(validate_latency_ms(0).is_err());
        assert!(validate_latency_ms(20).is_err());
        assert!(validate_latency_ms(85).is_err());
    }

    #[test]
    fn ultra_buffer_policy_can_always_leave_buffering() {
        for enabled in [true, false] {
            let o = ultra_low_stream_options(enabled);
            assert!(o.resume_ms <= o.refill_ms, "resume must not exceed refill (deadlock)");
            assert!(o.startup_ms <= o.buffer_ms && o.refill_ms <= o.buffer_ms);
        }
        let u = ultra_low_stream_options(true);
        assert!(
            u.startup_ms as usize >= (u.sender_capacity + 3) * 8,
            "startup_ms must leave cushion in encoder_buffer after filling sender_tx"
        );
    }
}
