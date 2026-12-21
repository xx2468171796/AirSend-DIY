//! Single-line hook entry points called by upstream files + unified IPC dispatcher (`hooks.rs`).

use crate::dsp_eq::{self, SoftwareEqConfig};
use crate::guard::{self, guarded_active};
use crate::latency;
use crate::multi_capture;
use crate::settings::{self, AppTarget, DiyRoutingConfig, LocalOutput, RoutingMode};
use crate::soundbar_control::{self, SoundbarCommand};
use ap2rs_audio::LiveStreamOptions;
use ap2rs_core::stream::TimingProtocol;
use audio_capture::{Capture, CaptureError, CaptureFormat, CapturePolicy, CaptureReceiver};
use serde_json::{json, Value};
use std::net::IpAddr;
use std::path::{Path, PathBuf};
use std::sync::{
    atomic::{AtomicU32, Ordering},
    Mutex, OnceLock,
};
use std::time::Duration;

static LAST_SOUNDBAR_IP: OnceLock<Mutex<Option<IpAddr>>> = OnceLock::new();
static ACTIVE_AIRPLAY_LATENCY_MS: AtomicU32 = AtomicU32::new(latency::DIY_DEFAULT_LATENCY_MS);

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
        remember_soundbar_ip(ip);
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

pub fn activate(data_dir: Option<PathBuf>) {
    guard::activate_runtime(data_dir);
    let dir = guard::data_dir();
    let cfg = settings::load_config(&dir);
    dsp_eq::update_live_eq(cfg.software_eq);
    #[cfg(windows)]
    {
        crate::local_sync::set_delay_ms(cfg.sync_delay_ms);
        let journal = crate::session_mute::journal_path(&dir);
        std::thread::spawn(move || {
            crate::session_mute::restore_from_journal(&journal);
            crate::pc_audio::restore_on_startup(&dir);
        });
    }
}

pub fn select_timing_protocol(_ptp_capable: bool, _legacy: bool) -> Option<TimingProtocol> {
    guarded_active("select_timing_protocol", || Some(TimingProtocol::Ntp))
}

pub fn before_connect_receiver(ip: IpAddr, _initial_volume: Option<f32>) -> Option<f32> {
    if !guard::is_active() {
        return None;
    }
    remember_soundbar_ip(ip);
    dsp_eq::set_soundbar_muted(false);
    let cfg = settings::load_config(&guard::data_dir());
    soundbar_control::ensure_awake_for_streaming_with_cap(
        ip,
        cfg.saved_hw_volume,
        cfg.allow_full_volume,
    )
}

pub fn recommended_render_delay_ms(latency_ms: Option<u32>) -> Option<u32> {
    guarded_active("recommended_render_delay_ms", || {
        let clamped = latency_ms.unwrap_or(latency::DIY_DEFAULT_LATENCY_MS).clamp(250, 2000);
        ACTIVE_AIRPLAY_LATENCY_MS.store(clamped, Ordering::Relaxed);
        let dir = guard::data_dir();
        let mut cfg = settings::load_config(&dir);
        if cfg.auto_sync_track {
            let tracked = (clamped as i32 + cfg.sync_offset_ms).clamp(0, 1200) as u32;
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

fn handle_pc_audio_set(dir: &Path, payload: Option<Value>) -> Result<Value, String> {
    let raw = payload.ok_or_else(|| "missing pc_audio_set payload".to_string())?;
    let mut cfg = settings::load_config(dir);
    let dev_override = raw
        .get("device_id")
        .and_then(Value::as_str)
        .map(ToOwned::to_owned)
        .or_else(|| cfg.system_device_id.clone());
    #[cfg(windows)]
    {
        let mut state = crate::pc_audio::get_state(dev_override.as_deref(), Some(dir))?;
        if let Some(vol) = raw.get("volume_pct").and_then(Value::as_i64) {
            state = crate::pc_audio::set_volume(dev_override.as_deref(), vol as i32, Some(dir))?;
        }
        if let Some(muted) = raw.get("muted").and_then(Value::as_bool) {
            if multi_capture::is_streaming_active() {
                cfg.local_output = if muted {
                    LocalOutput::SoundbarOnly
                } else {
                    LocalOutput::Sync
                };
                if let Ok(saved) = settings::save_config(dir, cfg) {
                    multi_capture::notify_routing_changed(saved);
                }
            }
            state = crate::pc_audio::set_mute(dev_override.as_deref(), muted, dir)?;
        }
        Ok(json!({ "pc_audio": state }))
    }
    #[cfg(not(windows))]
    {
        let _ = (&raw, &mut cfg, &dev_override);
        Err("pc_audio_set is only supported on Windows".into())
    }
}

fn handle_apply_tuning_preset(dir: &Path, payload: Option<Value>) -> Result<Value, String> {
    let raw = payload.ok_or_else(|| "missing preset payload".to_string())?;
    let preset_id = raw
        .get("preset")
        .and_then(Value::as_str)
        .ok_or_else(|| "missing preset id".to_string())?;
    let presets = dsp_eq::tuning_presets();
    let found = presets
        .iter()
        .find(|p| p.id == preset_id)
        .ok_or_else(|| format!("unknown tuning preset: {preset_id}"))?;

    let mut cfg = settings::load_config(dir);
    let current_bal = cfg.software_eq.balance;
    cfg.software_eq = SoftwareEqConfig {
        enabled: true,
        preset: found.id.to_string(),
        preamp_db: found.preamp_db,
        bands_db: found.bands_db,
        bass_db: found.bass_db,
        treble_db: found.treble_db,
        balance: current_bal,
        stereo_width: found.stereo_width,
        loudness: found.loudness,
    };
    let saved = settings::save_config(dir, cfg)?;
    multi_capture::notify_routing_changed(saved.clone());
    Ok(json!({ "config": saved }))
}

fn handle_set_sync_delay(dir: &Path, payload: Option<Value>) -> Result<Value, String> {
    let raw = payload.ok_or_else(|| "missing set_sync_delay payload".to_string())?;
    let mut cfg = settings::load_config(dir);
    let lat = raw
        .get("airplay_latency_ms")
        .and_then(Value::as_u64)
        .map(|v| v as u32)
        .unwrap_or_else(|| ACTIVE_AIRPLAY_LATENCY_MS.load(Ordering::Relaxed));
    if let Some(ms) = raw.get("sync_delay_ms").and_then(Value::as_u64) {
        let clamped = (ms as u32).min(settings::MAX_SYNC_DELAY_MS);
        cfg.sync_delay_ms = clamped;
        cfg.sync_offset_ms = clamped as i32 - lat as i32;
        cfg.sync_calibrated = true;
    }
    if let Some(auto_track) = raw.get("auto_sync_track").and_then(Value::as_bool) {
        cfg.auto_sync_track = auto_track;
    }
    if let Some(mic) = raw.get("calibration_mic_id").and_then(Value::as_str) {
        cfg.calibration_mic_id = (!mic.trim().is_empty()).then(|| mic.to_string());
    }
    let saved = settings::save_config(dir, cfg)?;
    multi_capture::notify_routing_changed(saved.clone());
    Ok(json!({ "config": saved }))
}

fn handle_auto_calibrate(dir: &Path, payload: Option<Value>) -> Result<Value, String> {
    #[cfg(windows)]
    {
        let mut cfg = settings::load_config(dir);
        let mic_override = payload
            .as_ref()
            .and_then(|v| v.get("mic_id"))
            .and_then(Value::as_str)
            .filter(|s| !s.trim().is_empty())
            .map(ToOwned::to_owned)
            .or_else(|| cfg.calibration_mic_id.clone());
        let lat = payload
            .as_ref()
            .and_then(|v| v.get("airplay_latency_ms"))
            .and_then(Value::as_u64)
            .map(|v| v as u32)
            .unwrap_or_else(|| ACTIVE_AIRPLAY_LATENCY_MS.load(Ordering::Relaxed));

        if cfg.local_output != LocalOutput::Sync {
            cfg.local_output = LocalOutput::Sync;
            cfg = settings::save_config(dir, cfg)?;
            multi_capture::notify_routing_changed(cfg.clone());
            std::thread::sleep(Duration::from_millis(280));
        }

        let pc_name = crate::pc_audio::get_state(cfg.system_device_id.as_deref(), Some(dir))
            .map(|s| s.endpoint_name)
            .unwrap_or_else(|_| "Headphones".into());
        let report = crate::auto_calibrate::run_auto_calibration(
            mic_override.as_deref(),
            lat,
            &pc_name,
        );
        cfg.sync_delay_ms = report.sync_delay_ms;
        cfg.sync_offset_ms = report.sync_offset_ms;
        cfg.sync_calibrated = true;
        if mic_override.is_some() {
            cfg.calibration_mic_id = mic_override;
        }
        let saved = settings::save_config(dir, cfg)?;
        multi_capture::notify_routing_changed(saved.clone());
        Ok(json!({ "config": saved, "report": report }))
    }
    #[cfg(not(windows))]
    {
        let _ = (dir, payload);
        Err("auto_calibrate_sync is only supported on Windows".into())
    }
}

pub fn dispatch_ipc(action: &str, payload: Option<Value>) -> Result<Value, String> {
    let dir = guard::data_dir();
    match action {
        "get_state" => {
            let config = settings::load_config(&dir);
            #[cfg(windows)]
            let apps = crate::win_loopback::list_running_audio_apps();
            #[cfg(not(windows))]
            let apps: Vec<Value> = Vec::new();
            #[cfg(windows)]
            let pc_audio =
                crate::pc_audio::get_state(config.system_device_id.as_deref(), Some(&dir)).ok();
            #[cfg(not(windows))]
            let pc_audio: Option<Value> = None;
            #[cfg(windows)]
            let mics = crate::auto_calibrate::list_microphones();
            #[cfg(not(windows))]
            let mics: Vec<Value> = Vec::new();
            #[cfg(windows)]
            let metronome = crate::auto_calibrate::is_metronome_active();
            #[cfg(not(windows))]
            let metronome = false;
            Ok(json!({
                "config": config,
                "running_apps": apps,
                "latency_presets": latency::presets(),
                "tuning_presets": dsp_eq::tuning_presets(),
                "pc_audio": pc_audio,
                "microphones": mics,
                "metronome_active": metronome,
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
        "pc_audio_get" => {
            let cfg = settings::load_config(&dir);
            #[cfg(windows)]
            let st = crate::pc_audio::get_state(cfg.system_device_id.as_deref(), Some(&dir))?;
            #[cfg(not(windows))]
            let st = Value::Null;
            Ok(json!({ "pc_audio": st }))
        }
        "pc_audio_set" => handle_pc_audio_set(&dir, payload),
        "set_eq" => {
            let raw = payload.ok_or_else(|| "missing eq payload".to_string())?;
            let eq: SoftwareEqConfig =
                serde_json::from_value(raw).map_err(|e| format!("invalid eq config: {e}"))?;
            let mut cfg = settings::load_config(&dir);
            cfg.software_eq = eq;
            let saved = settings::save_config(&dir, cfg)?;
            multi_capture::notify_routing_changed(saved.clone());
            Ok(json!({ "config": saved }))
        }
        "apply_tuning_preset" => handle_apply_tuning_preset(&dir, payload),
        "set_sync_delay" => handle_set_sync_delay(&dir, payload),
        "auto_calibrate_sync" => handle_auto_calibrate(&dir, payload),
        "toggle_sync_metronome" => {
            let enabled = payload
                .as_ref()
                .and_then(|v| v.get("enabled"))
                .and_then(Value::as_bool)
                .unwrap_or(false);
            #[cfg(windows)]
            crate::auto_calibrate::set_metronome(enabled);
            Ok(json!({ "metronome_active": enabled }))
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
        "soundbar_status" => {
            let ip_str = payload.as_ref().and_then(|v| v.get("ip")).and_then(Value::as_str);
            let ip = active_soundbar_ip(ip_str)?;
            let status = soundbar_control::query_full_status(ip);
            serde_json::to_value(status).map_err(|e| e.to_string())
        }
        "soundbar_cmd" => {
            let raw = payload.ok_or_else(|| "missing soundbar command".to_string())?;
            let ip_str = raw.get("ip").and_then(Value::as_str);
            let ip = active_soundbar_ip(ip_str)?;
            let cmd: SoundbarCommand =
                serde_json::from_value(raw).map_err(|e| format!("invalid soundbar cmd: {e}"))?;
            let is_vol_cmd = matches!(
                cmd,
                SoundbarCommand::SetVolume { .. } | SoundbarCommand::StepVolume { .. }
            );
            let status = soundbar_control::execute_command(ip, cmd)?;
            if is_vol_cmd && status.reachable {
                let mut cfg = settings::load_config(&dir);
                let cap = if cfg.allow_full_volume {
                    100
                } else {
                    soundbar_control::USER_MAX_HW_VOLUME
                };
                cfg.saved_hw_volume = Some(status.volume.clamp(0, cap));
                let _ = settings::save_config(&dir, cfg);
            }
            serde_json::to_value(status).map_err(|e| e.to_string())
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
        assert!(select_timing_protocol(true, false).is_none());
    }

    #[test]
    fn active_hooks_enable_ntp_and_auto_track_sync_delay() {
        let tmp = std::env::temp_dir().join("airsend-diy-unit-test");
        let _ = std::fs::remove_dir_all(&tmp);
        guard::with_active_for_test(tmp.clone(), || {
            assert_eq!(select_timing_protocol(true, false), Some(TimingProtocol::Ntp));
            assert_eq!(recommended_render_delay_ms(Some(320)), Some(320));
            assert_eq!(recommended_render_delay_ms(Some(450)), Some(450));
            let st = dispatch_ipc("get_state", None).unwrap();
            assert_eq!(st["config"]["sync_delay_ms"], 355);
            let res = dispatch_ipc(
                "apply_tuning_preset",
                Some(json!({ "preset": "super_bass" })),
            )
            .unwrap();
            assert_eq!(res["config"]["software_eq"]["preset"], "super_bass");
            assert_eq!(res["config"]["software_eq"]["bass_db"], 6.5);
        });
        let _ = std::fs::remove_dir_all(&tmp);
    }
}
