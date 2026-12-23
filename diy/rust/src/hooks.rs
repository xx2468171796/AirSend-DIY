//! Single-line hook entry points called by upstream files + unified IPC dispatcher (`hooks.rs`).

use crate::dsp_eq;
use crate::guard::{self, guarded_active};
use crate::latency;
use crate::multi_capture;
use crate::settings;
use crate::soundbar_control;
use ap2rs_audio::LiveStreamOptions;
use ap2rs_core::stream::TimingProtocol;
use audio_capture::{Capture, CaptureError, CaptureFormat, CapturePolicy, CaptureReceiver};
use serde_json::Value;
use std::net::IpAddr;
use std::path::PathBuf;
use std::sync::{
    atomic::{AtomicU32, Ordering},
    Mutex, OnceLock,
};
use std::time::Duration;

static LAST_SOUNDBAR_IP: OnceLock<Mutex<Option<IpAddr>>> = OnceLock::new();
static ACTIVE_AIRPLAY_LATENCY_MS: AtomicU32 = AtomicU32::new(latency::DIY_DEFAULT_LATENCY_MS);
static QUIT_HANDLER: OnceLock<std::sync::Arc<dyn Fn() + Send + Sync>> = OnceLock::new();

pub fn register_quit_handler(cb: std::sync::Arc<dyn Fn() + Send + Sync>) {
    let _ = QUIT_HANDLER.set(cb);
}

pub fn request_app_quit() {
    if let Some(cb) = QUIT_HANDLER.get() {
        cb();
    } else {
        on_app_exit();
        std::process::exit(0);
    }
}

pub fn current_active_airplay_latency_ms() -> u32 {
    ACTIVE_AIRPLAY_LATENCY_MS.load(Ordering::Relaxed)
}

pub fn remember_soundbar_ip(ip: IpAddr) {
    let slot = LAST_SOUNDBAR_IP.get_or_init(|| Mutex::new(None));
    if let Ok(mut guard) = slot.lock() {
        *guard = Some(ip);
    }
}

pub fn active_soundbar_ip(explicit: Option<&str>) -> Result<IpAddr, String> {
    if let Some(s) = explicit.filter(|s| !s.trim().is_empty()) {
        let host = s.split(':').next().unwrap_or(s).trim();
        let ip: IpAddr = host.parse().map_err(|e| format!("invalid soundbar IP '{s}': {e}"))?;
        if soundbar_control::query_full_status(ip).reachable {
            remember_soundbar_ip(ip);
        }
        return Ok(ip);
    }
    if let Some(slot) = LAST_SOUNDBAR_IP.get() {
        if let Ok(guard) = slot.lock() {
            if let Some(ip) = *guard {
                return Ok(ip);
            }
        }
    }
    "192.168.5.109".parse().map_err(|e: std::net::AddrParseError| e.to_string())
}

pub fn maybe_run_watchdog_cli() -> bool {
    crate::audio_watchdog::maybe_run_from_cli_args()
}

pub fn on_app_exit() {
    let dir = guard::data_dir();
    dsp_eq::set_soundbar_muted(true);
    #[cfg(windows)]
    {
        crate::local_sync::stop_now();
        crate::pc_audio::emergency_restore_all(&dir);
    }
    if let Ok(ip) = active_soundbar_ip(None) {
        let (tx, rx) = std::sync::mpsc::channel();
        let dir_clone = dir.clone();
        let _ = std::thread::Builder::new()
            .name("diy-exit-restore".into())
            .spawn(move || {
                crate::soundbar_takeover::on_app_exit_sync(&dir_clone, ip);
                let _ = tx.send(());
            });
        let _ = rx.recv_timeout(Duration::from_millis(950));
    }
}

pub fn activate(data_dir: Option<PathBuf>) {
    guard::activate_runtime(data_dir);
    let dir = guard::data_dir();
    let cfg = settings::load_config(&dir);
    dsp_eq::update_live_eq(cfg.software_eq);
    crate::pc_dsp::update_live_pc_dsp(cfg.pc_eq_mode, cfg.pc_software_eq);
    crate::speaker_channels::update_live_channels(cfg.speaker_channels);
    crate::stream_quality::set_live_quality(cfg.stream_quality);
    if std::env::var_os("AIRSEND_DISABLE_AI_API").is_none() {
        crate::ai_api::start_server_once();
        crate::audio_watchdog::ensure_watchdog_spawned(&dir);
    }
    #[cfg(windows)]
    {
        crate::local_sync::set_delay_ms(cfg.sync_delay_ms);
        let journal = crate::session_mute::journal_path(&dir);
        crate::session_mute::restore_from_journal(&journal);
        crate::pc_audio::restore_on_startup(&dir);
    }
}

pub fn select_timing_protocol(_ptp_capable: bool, _legacy: bool) -> Option<TimingProtocol> {
    guarded_active("select_timing_protocol", || Some(TimingProtocol::Ntp))
}

pub fn before_connect_receiver(ip: IpAddr, _initial_volume: Option<f32>) -> Option<f32> {
    if !guard::is_active() {
        return None;
    }
    dsp_eq::set_soundbar_muted(false);
    let dir = guard::data_dir();
    let cfg = settings::load_config(&dir);
    // Wake :8080 StreamSDK FIRST — this returns `Some(scalar)` ONLY if `ip:8080` is a real StreamSDK
    // soundbar (preventing non-soundbar AirPlay receivers like projectors from poisoning LAST_SOUNDBAR_IP
    // AND waking Q95K out of `networkStandby` before BLE snapshot/wakeup runs!).
    let scalar = soundbar_control::ensure_awake_for_streaming_with_cap(
        ip,
        cfg.saved_hw_volume,
        cfg.allow_full_volume,
    )?;
    remember_soundbar_ip(ip);
    crate::soundbar_takeover::pre_snapshot_wifi_before_stream(&dir, ip);
    Some(scalar)
}

pub fn recommended_render_delay_ms(latency_ms: Option<u32>) -> Option<u32> {
    guarded_active("recommended_render_delay_ms", || {
        let clamped = latency_ms.unwrap_or(latency::DIY_DEFAULT_LATENCY_MS).clamp(250, 2000);
        ACTIVE_AIRPLAY_LATENCY_MS.store(clamped, Ordering::Relaxed);
        let dir = guard::data_dir();
        let mut cfg = settings::load_config(&dir);
        if cfg.auto_sync_track {
            let tracked = (clamped as i32 + cfg.sync_offset_ms).clamp(0, 2000) as u32;
            if tracked != cfg.sync_delay_ms {
                cfg.sync_delay_ms = tracked;
                if let Ok(saved) = settings::save_config(&dir, cfg) {
                    multi_capture::notify_routing_changed(saved);
                }
            }
        }
        Some(clamped)
    })
}

pub fn validate_latency(latency_ms: u32) -> Option<Result<(), ()>> {
    guarded_active("validate_latency", || Some(latency::validate_latency_ms(latency_ms)))
}

pub fn latency_frames(latency_ms: u32) -> Option<Result<(u32, u32), ()>> {
    guarded_active("latency_frames", || Some(latency::latency_frames(latency_ms)))
}

pub fn local_buffer_options() -> Option<LiveStreamOptions> {
    guarded_active("local_buffer_options", || {
        let cfg = multi_capture::current_live_config(&guard::data_dir());
        Some(latency::ultra_low_stream_options(cfg.ultra_low_local_buffer))
    })
}

pub fn local_input_capacity() -> Option<usize> {
    guarded_active("local_input_capacity", || {
        let cfg = multi_capture::current_live_config(&guard::data_dir());
        Some(if cfg.ultra_low_local_buffer {
            latency::DIY_ULTRA_INPUT_BLOCKS
        } else {
            7
        })
    })
}

pub fn cooldown_override() -> Option<Duration> {
    guarded_active("cooldown_override", || Some(Duration::ZERO))
}

pub fn default_low_latency_buffer(stored: Option<Value>) -> Option<bool> {
    guarded_active("default_low_latency_buffer", || {
        Some(stored.and_then(|v| v.as_bool()).unwrap_or(true))
    })
}

pub fn resolve_saved_latency(stored: Option<Value>) -> Option<u32> {
    guarded_active("resolve_saved_latency", || {
        let ms = match stored {
            Some(v) => v
                .as_u64()
                .and_then(|n| u32::try_from(n).ok())
                .map(latency::normalize_stored_latency)
                .unwrap_or(latency::DIY_DEFAULT_LATENCY_MS),
            None => latency::DIY_DEFAULT_LATENCY_MS,
        };
        ACTIVE_AIRPLAY_LATENCY_MS.store(ms, Ordering::Relaxed);
        Some(ms)
    })
}

pub fn default_receiver_latency(fallback: Option<u32>) -> Option<u32> {
    guarded_active("default_receiver_latency", || {
        Some(fallback.unwrap_or(latency::DIY_DEFAULT_LATENCY_MS))
    })
}

pub fn normalize_stored_latency(ms: u32) -> Option<u32> {
    guarded_active("normalize_stored_latency", || {
        Some(latency::normalize_stored_latency(ms))
    })
}

pub fn start_diy_capture(
    format: CaptureFormat,
    policy: CapturePolicy,
    device_id: Option<String>,
) -> Option<Result<(Box<dyn Capture>, CaptureReceiver), CaptureError>> {
    guarded_active("start_diy_capture", || {
        Some(multi_capture::start_hot_switch_capture(
            format,
            policy,
            device_id,
            guard::data_dir(),
        ))
    })
}

pub fn tray_labels(lang: &str) -> Option<(&'static str, &'static str)> {
    match lang {
        "zh" => Some(("显示 / 隐藏主窗口", "退出 AirSend-DIY")),
        _ => None,
    }
}

pub fn dispatch_ipc(action: &str, payload: Option<Value>) -> Result<Value, String> {
    crate::ipc_actions::dispatch(action, payload)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn hooks_preserve_upstream_when_inactive_and_track_up_to_2000ms_when_active() {
        assert!(validate_latency(50).is_none());
        assert!(cooldown_override().is_none());
        assert!(select_timing_protocol(true, false).is_none());

        let tmp = std::env::temp_dir().join("airsend-diy-unit-test");
        let _ = std::fs::remove_dir_all(&tmp);
        guard::with_active_for_test(tmp.clone(), || {
            assert_eq!(select_timing_protocol(true, false), Some(TimingProtocol::Ntp));
            assert_eq!(recommended_render_delay_ms(Some(320)), Some(320));
            assert_eq!(recommended_render_delay_ms(Some(2000)), Some(2000));
            let st = dispatch_ipc("get_state", None).unwrap();
            assert_eq!(st["config"]["sync_delay_ms"], 1905);
            assert_eq!(st["quality_presets"].as_array().unwrap().len(), 4);
            let res = dispatch_ipc(
                "apply_tuning_preset",
                Some(json!({ "preset": "super_bass" })),
            )
            .unwrap();
            assert_eq!(res["config"]["software_eq"]["preset"], "super_bass");
            let q_res = dispatch_ipc(
                "set_stream_quality",
                Some(json!({ "quality": "balanced_wifi" })),
            )
            .unwrap();
            assert_eq!(q_res["config"]["stream_quality"], "balanced_wifi");
        });
        let _ = std::fs::remove_dir_all(&tmp);
    }
}
