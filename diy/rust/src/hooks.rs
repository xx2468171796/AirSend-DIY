//! Single-line hook entry points called by upstream files + unified IPC dispatcher.
//!
//! Every hook checks `guard::is_active()` and catches panics via `guarded_active`,
//! guaranteeing zero impact on upstream unit tests and safe fallback on any error.

use crate::guard::{self, guarded_active};
use crate::latency;
use crate::multi_capture;
use crate::settings::{self, AppTarget, DiyRoutingConfig, RoutingMode};
use ap2rs_audio::LiveStreamOptions;
use audio_capture::{Capture, CaptureError, CaptureFormat, CapturePolicy, CaptureReceiver};
use serde_json::{json, Value};
use std::path::PathBuf;
use std::time::Duration;

pub fn activate(data_dir: Option<PathBuf>) {
    guard::activate_runtime(data_dir);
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

/// Unified IPC gateway called by frontend (`invoke("diy_dispatch", { action, payload })`)
/// and system tray quick-switch items.
pub fn dispatch_ipc(action: &str, payload: Option<Value>) -> Result<Value, String> {
    let dir = guard::data_dir();
    match action {
        "get_state" => {
            let config = settings::load_config(&dir);
            #[cfg(windows)]
            let apps = crate::win_loopback::list_running_audio_apps();
            #[cfg(not(windows))]
            let apps: Vec<Value> = Vec::new();
            Ok(json!({
                "config": config,
                "running_apps": apps,
                "latency_presets": latency::presets(),
                "default_latency_ms": latency::DIY_DEFAULT_LATENCY_MS,
                "min_latency_ms": latency::DIY_MIN_LATENCY_MS,
            }))
        }
        "list_apps" => {
            #[cfg(windows)]
            let apps = crate::win_loopback::list_running_audio_apps();
            #[cfg(not(windows))]
            let apps: Vec<Value> = Vec::new();
            Ok(json!({ "running_apps": apps }))
        }
        "set_routing" => {
            let raw = payload.ok_or_else(|| "missing routing payload".to_string())?;
            let cfg: DiyRoutingConfig =
                serde_json::from_value(raw).map_err(|e| format!("invalid routing config: {e}"))?;
            let saved = settings::save_config(&dir, cfg)?;
            multi_capture::notify_routing_changed(saved.clone());
            Ok(json!({ "config": saved, "hot_switched": true }))
        }
        "quick_mode" => {
            let mode_str = payload
                .as_ref()
                .and_then(|v| v.get("mode"))
                .and_then(|v| v.as_str())
                .ok_or_else(|| "missing mode".to_string())?;
            let mut cfg = settings::load_config(&dir);
            cfg.mode = match mode_str {
                "system_all" => RoutingMode::SystemAll,
                "selected_apps" => RoutingMode::SelectedApps,
                "exclude_apps" => RoutingMode::ExcludeApps,
                other => return Err(format!("unknown routing mode: {other}")),
            };
            if let Some(exe) = payload
                .as_ref()
                .and_then(|v| v.get("ensure_exe"))
                .and_then(|v| v.as_str())
            {
                let target = AppTarget::from_exe_or_path(exe, None);
                if !cfg.selected_apps.iter().any(|a| a.exe_name == target.exe_name) {
                    cfg.selected_apps.push(target);
                }
            }
            let saved = settings::save_config(&dir, cfg)?;
            multi_capture::notify_routing_changed(saved.clone());
            Ok(json!({ "config": saved, "hot_switched": true }))
        }
        _ => Err(format!("unknown diy action: {action}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn inactive_hooks_return_none_to_preserve_upstream_tests() {
        assert!(validate_latency(50).is_none());
        assert!(cooldown_override().is_none());
    }

    #[test]
    fn active_hooks_unlock_ultra_low_latency_and_persist_routing() {
        let tmp = std::env::temp_dir().join("airsend-diy-unit-test");
        let _ = std::fs::remove_dir_all(&tmp);
        guard::with_active_for_test(tmp.clone(), || {
            assert_eq!(validate_latency(50), Some(Ok(())));
            assert_eq!(cooldown_override(), Some(Duration::ZERO));
            assert_eq!(resolve_saved_latency(None), Some(80));
            let res = dispatch_ipc(
                "quick_mode",
                Some(json!({ "mode": "selected_apps", "ensure_exe": "QQMusic.exe" })),
            )
            .unwrap();
            assert_eq!(res["config"]["mode"], "selected_apps");
        });
        let _ = std::fs::remove_dir_all(&tmp);
    }
}
