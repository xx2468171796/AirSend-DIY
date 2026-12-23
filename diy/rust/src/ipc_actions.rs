//! Unified IPC action handlers called by `hooks::dispatch_ipc` (`ipc_actions.rs`).

use crate::dsp_eq::{self, SoftwareEqConfig};
use crate::guard;
use crate::hooks::{active_soundbar_ip, current_active_airplay_latency_ms};
use crate::latency;
use crate::multi_capture;
use crate::settings::{self, AppTarget, DiyRoutingConfig, LocalOutput, RoutingMode};
use crate::soundbar_control::{self, SoundbarCommand};
use crate::speaker_channels::{self, SpeakerChannelsConfig};
use crate::stream_quality::{self, StreamQualityMode};
use serde_json::{json, Value};
use std::path::Path;
use std::time::Duration;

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
        bands_10_db: found.bands_10_db,
        bass_db: found.bass_db,
        treble_db: found.treble_db,
        balance: current_bal,
        stereo_width: found.stereo_width,
        loudness: found.loudness,
        subsonic_filter: found.subsonic_filter,
        dialog_clarity: found.dialog_clarity,
        warmth: found.warmth,
        night_drc: found.night_drc,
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
        .unwrap_or_else(current_active_airplay_latency_ms);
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
            .unwrap_or_else(current_active_airplay_latency_ms);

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

pub fn dispatch(action: &str, payload: Option<Value>) -> Result<Value, String> {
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
                "quality_presets": stream_quality::quality_presets(),
                "pc_audio": pc_audio,
                "microphones": mics,
                "metronome_active": metronome,
                "telemetry": crate::dsp_telemetry::snapshot(),
                "ai_api_port": crate::ai_api::current_port(),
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
        "get_telemetry" => Ok(json!({
            "telemetry": crate::dsp_telemetry::snapshot(),
            "ai_api_port": crate::ai_api::current_port(),
        })),
        "pc_audio_set" => handle_pc_audio_set(&dir, payload),
        "quit_app" => {
            crate::hooks::request_app_quit();
            Ok(json!({ "ok": true, "quitting": true }))
        }
        "repair_pc_audio" => {
            #[cfg(windows)]
            {
                let cfg = settings::load_config(&dir);
                crate::pc_audio::emergency_restore_all(&dir);
                let st = crate::pc_audio::get_state(cfg.system_device_id.as_deref(), Some(&dir))?;
                let out = json!({ "ok": true, "pc_audio": st });
                crate::ai_api::emit_ui_event("diy://routing-changed", &out);
                Ok(out)
            }
            #[cfg(not(windows))]
            Ok(json!({ "ok": true }))
        }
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
        "set_pc_eq" => {
            let raw = payload.ok_or_else(|| "missing set_pc_eq payload".to_string())?;
            let mut cfg = settings::load_config(&dir);
            if let Some(m_val) = raw.get("pc_eq_mode") {
                cfg.pc_eq_mode = serde_json::from_value(m_val.clone())
                    .map_err(|e| format!("invalid pc_eq_mode: {e}"))?;
            }
            if let Some(eq_val) = raw.get("pc_software_eq") {
                cfg.pc_software_eq = serde_json::from_value(eq_val.clone())
                    .map_err(|e| format!("invalid pc_software_eq: {e}"))?;
            }
            if let Some(preset_id) = raw.get("preset").and_then(Value::as_str) {
                if let Some(found) = dsp_eq::tuning_presets().into_iter().find(|p| p.id == preset_id) {
                    let bal = cfg.pc_software_eq.balance;
                    cfg.pc_software_eq = SoftwareEqConfig {
                        enabled: true, preset: found.id.into(), preamp_db: found.preamp_db,
                        bands_db: found.bands_db, bands_10_db: found.bands_10_db,
                        bass_db: found.bass_db, treble_db: found.treble_db, balance: bal,
                        stereo_width: found.stereo_width, loudness: found.loudness,
                        subsonic_filter: found.subsonic_filter, dialog_clarity: found.dialog_clarity,
                        warmth: found.warmth, night_drc: found.night_drc,
                    };
                }
            }
            let saved = settings::save_config(&dir, cfg)?;
            multi_capture::notify_routing_changed(saved.clone());
            Ok(json!({ "config": saved }))
        }
        "profiles_overview" => {
            let ov = crate::cloud_profiles::get_overview(&dir);
            serde_json::to_value(ov).map_err(|e| e.to_string())
        }
        "profile_save_local" => {
            let raw = payload.ok_or_else(|| "missing profile_save_local payload".to_string())?;
            let name = raw.get("name").and_then(Value::as_str).unwrap_or("");
            let note = raw.get("note").and_then(Value::as_str).unwrap_or("");
            let ow = raw.get("overwrite_id").and_then(Value::as_str);
            let ov = crate::cloud_profiles::save_local_profile(&dir, name, note, ow)?;
            serde_json::to_value(ov).map_err(|e| e.to_string())
        }
        "profile_apply" => {
            let id = payload
                .as_ref()
                .and_then(|v| v.get("id"))
                .and_then(Value::as_str)
                .ok_or_else(|| "missing profile id".to_string())?;
            let ov = crate::cloud_profiles::apply_profile_by_id(&dir, id)?;
            serde_json::to_value(ov).map_err(|e| e.to_string())
        }
        "profile_delete" => {
            let raw = payload.ok_or_else(|| "missing profile_delete payload".to_string())?;
            let id = raw.get("id").and_then(Value::as_str).ok_or_else(|| "missing id".to_string())?;
            let also_cloud = raw.get("also_cloud").and_then(Value::as_bool).unwrap_or(true);
            let ov = crate::cloud_profiles::delete_profile_by_id(&dir, id, also_cloud)?;
            serde_json::to_value(ov).map_err(|e| e.to_string())
        }
        "profile_export_json" => {
            let id = payload.as_ref().and_then(|v| v.get("id")).and_then(Value::as_str);
            let raw_json = crate::cloud_profiles::export_profile_json(&dir, id)?;
            Ok(json!({ "json": raw_json }))
        }
        "profile_import_json" => {
            let raw = payload.ok_or_else(|| "missing profile_import_json payload".to_string())?;
            let text = raw.get("json").and_then(Value::as_str).ok_or_else(|| "missing json".to_string())?;
            let apply_now = raw.get("apply_now").and_then(Value::as_bool).unwrap_or(true);
            let ov = crate::cloud_profiles::import_profile_json(&dir, text, apply_now)?;
            serde_json::to_value(ov).map_err(|e| e.to_string())
        }
        "baolei_login_start" => {
            let hub = payload.as_ref().and_then(|v| v.get("hub_url")).and_then(Value::as_str);
            crate::cloud_profiles::start_baolei_login(hub, crate::ai_api::current_port())
        }
        "baolei_logout" => {
            let ov = crate::cloud_profiles::logout_baolei(&dir)?;
            serde_json::to_value(ov).map_err(|e| e.to_string())
        }
        "baolei_sync" => {
            let ov = crate::cloud_profiles::cloud_sync_bidirectional(&dir)?;
            serde_json::to_value(ov).map_err(|e| e.to_string())
        }
        "baolei_push_current" => {
            let raw = payload.ok_or_else(|| "missing baolei_push_current payload".to_string())?;
            let name = raw.get("name").and_then(Value::as_str).unwrap_or("");
            let note = raw.get("note").and_then(Value::as_str).unwrap_or("");
            let ow = raw.get("overwrite_id").and_then(Value::as_str);
            let ov = crate::cloud_profiles::cloud_push_current(&dir, name, note, ow)?;
            serde_json::to_value(ov).map_err(|e| e.to_string())
        }
        "set_speaker_channels" => {
            let raw = payload.ok_or_else(|| "missing speaker_channels payload".to_string())?;
            let ch_cfg: SpeakerChannelsConfig = serde_json::from_value(raw)
                .map_err(|e| format!("invalid speaker_channels: {e}"))?;
            let mut cfg = settings::load_config(&dir);
            cfg.speaker_channels = ch_cfg;
            let saved = settings::save_config(&dir, cfg)?;
            multi_capture::notify_routing_changed(saved.clone());
            Ok(json!({ "config": saved }))
        }
        "test_speaker_unit" => {
            let unit = payload
                .as_ref()
                .and_then(|v| v.get("unit"))
                .and_then(Value::as_str)
                .ok_or_else(|| "missing speaker unit".to_string())?;
            let message = speaker_channels::trigger_unit_test_tone(unit)?;
            Ok(json!({ "ok": true, "message": message }))
        }
        "set_stream_quality" => {
            let raw = payload.ok_or_else(|| "missing stream_quality payload".to_string())?;
            let val = raw.get("quality").cloned().unwrap_or(raw);
            let q: StreamQualityMode =
                serde_json::from_value(val).map_err(|e| format!("invalid stream_quality: {e}"))?;
            let mut cfg = settings::load_config(&dir);
            cfg.stream_quality = q;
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
            let out = json!({ "config": saved, "hot_switched": true });
            crate::ai_api::emit_ui_event("diy://routing-changed", &out);
            Ok(out)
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
        "takeover_status" => {
            let refresh_ble = payload.as_ref().and_then(|v| v.get("refresh_ble")).and_then(Value::as_bool).unwrap_or(true);
            let ip = active_soundbar_ip(None).ok();
            let ov = crate::soundbar_takeover::query_overview(&dir, ip, refresh_ble);
            serde_json::to_value(ov).map_err(|e| e.to_string())
        }
        "takeover_policy" => {
            let raw = payload.ok_or_else(|| "missing takeover_policy payload".to_string())?;
            let ip = active_soundbar_ip(raw.get("ip").and_then(Value::as_str))?;
            let cfg = settings::load_config(&dir);
            let vol = cfg.saved_hw_volume.unwrap_or(soundbar_control::DEFAULT_HW_VOLUME);
            let store = crate::soundbar_takeover::update_policy_and_sync_hw(&dir, ip, &raw, cfg.allow_full_volume, vol)?;
            let out = json!({ "store": store });
            crate::ai_api::emit_ui_event("diy://takeover-updated", &out);
            Ok(out)
        }
        "takeover_scene" => {
            let raw = payload.ok_or_else(|| "missing takeover_scene payload".to_string())?;
            let scene = raw.get("scene").and_then(Value::as_str).unwrap_or("pc_takeover");
            let ip = active_soundbar_ip(raw.get("ip").and_then(Value::as_str))?;
            let cfg = settings::load_config(&dir);
            let switch_in = raw.get("switch_to_tv_input").and_then(Value::as_bool).unwrap_or(true);
            let ov = match scene {
                "tv_native" => crate::soundbar_takeover::release_to_tv_native(&dir, ip, switch_in, cfg.allow_full_volume)?,
                "native_keep_input" => {
                    let _ = crate::soundbar_takeover::update_policy(&dir, &json!({ "auto_takeover_bypass": false }));
                    crate::soundbar_takeover::release_to_tv_native(&dir, ip, false, cfg.allow_full_volume)?
                }
                "factory_reset" => crate::soundbar_takeover::reset_to_factory_native(&dir, ip, switch_in, cfg.allow_full_volume)?,
                _ => {
                    let vol = cfg.saved_hw_volume.unwrap_or(soundbar_control::DEFAULT_HW_VOLUME);
                    crate::soundbar_takeover::enter_pc_takeover(&dir, ip, vol, cfg.allow_full_volume)?
                }
            };
            let out = serde_json::to_value(&ov).map_err(|e| e.to_string())?;
            crate::ai_api::emit_ui_event("diy://takeover-updated", &out);
            Ok(out)
        }
        "ble_hw_cmd" => {
            let raw = payload.ok_or_else(|| "missing ble_hw_cmd payload".to_string())?;
            let ip = active_soundbar_ip(raw.get("ip").and_then(Value::as_str))?;
            let ov = crate::soundbar_takeover::apply_hardware_command(&dir, ip, &raw)?;
            let out = serde_json::to_value(&ov).map_err(|e| e.to_string())?;
            crate::ai_api::emit_ui_event("diy://takeover-updated", &out);
            Ok(out)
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
