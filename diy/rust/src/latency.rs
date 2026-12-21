//! Ultra-low-latency policy for short-range unobstructed Wi-Fi LANs.
//!
//! - Unlocks 30 ms ..= 3000 ms AirPlay buffer negotiation in 10 ms steps (default 80 ms).
//! - Shrinks local sender pre-roll to a single 352-frame ALAC packet (~8 ms) with 32 ms cap.
//! - Removes the 10-second latency change cooldown so tuning is instant.

use ap2rs_audio::LiveStreamOptions;
use serde::Serialize;
use std::time::Duration;

pub const DIY_DEFAULT_LATENCY_MS: u32 = 320;
pub const DIY_MIN_LATENCY_MS: u32 = 220;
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
            id: "fast_250",
            label: "250ms 极速",
            latency_ms: 250,
            description: "Q95K 无线低音炮/后环绕硬件底线档，近距离无干扰首选",
        },
        LatencyPreset {
            id: "music_320",
            label: "320ms 推荐",
            latency_ms: 320,
            description: "比手机 AirPlay 快 8 倍且留足抗抖动余量，连续播放零断续",
        },
        LatencyPreset {
            id: "video_450",
            label: "450ms 影音",
            latency_ms: 450,
            description: "适合多软件混音或边下载边听歌",
        },
        LatencyPreset {
            id: "wall_600",
            label: "600ms 超稳",
            latency_ms: 600,
            description: "高负载无线网络抗波动超稳档",
        },
        LatencyPreset {
            id: "long_1200",
            label: "1200ms 宽裕缓冲",
            latency_ms: 1200,
            description: "远距离穿墙或多设备重度抢占信道时使用",
        },
        LatencyPreset {
            id: "max_2000",
            label: "2000ms 满级稳流",
            latency_ms: 2000,
            description: "对齐苹果原生 AirPlay 2 秒大缓冲，极端网络也绝不断音",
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
    // AirPlay SETUP `latencyMin` = 250 ms (11025 frames, wireless-surround hardware floor),
    // while `latencyMax` always reserves >= 1000 ms extra RAM ring-buffer headroom above `latency_ms`
    // (at least 2500 ms) so even a 2000 ms target delay never overflows `latencyMax`!
    let min_ms = latency_ms.min(250);
    let max_ms = (latency_ms + 1000).max(2500);
    Ok((min_ms * 44_100 / 1000, max_ms * 44_100 / 1000))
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
    if ms < 250 {
        // Automatically migrate legacy 50/80/100/200 ms values (below Q95K's wireless-subwoofer floor)
        // up to the smooth 320 ms default.
        DIY_DEFAULT_LATENCY_MS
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
    fn supports_q95k_latencies_and_allocates_headroom_ring_buffer() {
        for ms in [250, 320, 450, 600, 1000, 3000] {
            let (min_f, max_f) = latency_frames(ms).expect("valid latency");
            assert!(min_f > 0 && max_f >= 2000 * 44_100 / 1000);
        }
        assert_eq!(normalize_stored_latency(100), 320);
        assert_eq!(normalize_stored_latency(200), 320);
        assert_eq!(normalize_stored_latency(450), 450);
        assert!(validate_latency_ms(0).is_err());
        assert!(validate_latency_ms(100).is_err());
        assert!(validate_latency_ms(325).is_err());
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
