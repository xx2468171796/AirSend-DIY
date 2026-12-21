//! Real-time Windows PC hardware output volume & mute controller (`pc_audio.rs`).
//!
//! Controls `IAudioEndpointVolume` directly so the user can switch between
//! "电脑 + 回音壁 同时播放" and "只让回音壁响（电脑静音）" or drag PC volume `0..=100%`
//! live during streaming without triggering `stop_before_source_change` or muting app sessions.

use crate::win_scanner::ComScope;
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::ptr;
use std::sync::{Mutex, OnceLock};
use windows::{
    core::{Interface, HSTRING, HRESULT},
    Win32::{
        Media::Audio::{Endpoints::IAudioEndpointVolume, *},
        System::Com::{CoCreateInstance, CLSCTX_ALL},
    },
};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PcAudioState {
    pub volume_pct: i32,
    pub muted: bool,
    pub endpoint_id: String,
}

static MUTED_BY_US: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();

fn muted_set() -> &'static Mutex<HashSet<String>> {
    MUTED_BY_US.get_or_init(|| Mutex::new(HashSet::new()))
}

pub fn journal_file(data_dir: &Path) -> PathBuf {
    data_dir.join("diy-pc-endpoint-mute.json")
}

fn save_journal(data_dir: &Path, ids: &HashSet<String>) {
    let path = journal_file(data_dir);
    if ids.is_empty() {
        let _ = fs::remove_file(path);
    } else if let Ok(json) = serde_json::to_string(&ids.iter().collect::<Vec<_>>()) {
        let _ = fs::write(path, json);
    }
}

/// Restores any Windows render endpoints muted by a previous run AND unmutes any app sessions
/// that were left muted by older builds.
pub fn restore_on_startup(data_dir: &Path) {
    let _com = ComScope::enter();
    let path = journal_file(data_dir);
    if let Ok(raw) = fs::read_to_string(&path) {
        if let Ok(ids) = serde_json::from_str::<Vec<String>>(&raw) {
            for id in ids {
                let _ = set_endpoint_mute_by_id(&id, false);
            }
        }
        let _ = fs::remove_file(&path);
    }
    unmute_all_app_sessions();
}

/// Ensures no user media app (`QQMusic.exe`, browsers, etc.) remains stuck with a muted Windows session.
pub fn unmute_all_app_sessions() {
    let _com = ComScope::enter();
    unsafe {
        let Ok(en) = CoCreateInstance::<_, IMMDeviceEnumerator>(&MMDeviceEnumerator, None, CLSCTX_ALL)
        else {
            return;
        };
        let Ok(outputs) = en.EnumAudioEndpoints(eRender, DEVICE_STATE_ACTIVE) else {
            return;
        };
        for idx in 0..outputs.GetCount().unwrap_or(0) {
            let Ok(dev) = outputs.Item(idx) else { continue };
            let Ok(mgr) = dev.Activate::<IAudioSessionManager2>(CLSCTX_ALL, None) else { continue };
            let Ok(list) = mgr.GetSessionEnumerator() else { continue };
            for s_idx in 0..list.GetCount().unwrap_or(0) {
                let Ok(sess) = list.GetSession(s_idx) else { continue };
                let Ok(ctrl2) = sess.cast::<IAudioSessionControl2>() else { continue };
                if ctrl2.IsSystemSoundsSession() != HRESULT(1) {
                    continue;
                }
                if let Ok(vol) = ctrl2.cast::<ISimpleAudioVolume>() {
                    if vol.GetMute().is_ok_and(|m| m.as_bool()) {
                        let _ = vol.SetMute(false, ptr::null());
                    }
                }
            }
        }
    }
}

fn preferred_from_settings(data_dir: &Path) -> Option<String> {
    let raw = fs::read_to_string(data_dir.join("settings.json")).ok()?;
    let val: serde_json::Value = serde_json::from_str(&raw).ok()?;
    val.get("audio_options")?
        .get("device_id")?
        .as_str()
        .filter(|s| !s.trim().is_empty())
        .map(ToOwned::to_owned)
}

fn resolve_target_endpoint(preferred_id: Option<&str>, data_dir: Option<&Path>) -> Result<(IMMDevice, String), String> {
    let fallback = preferred_id
        .filter(|s| !s.trim().is_empty())
        .map(ToOwned::to_owned)
        .or_else(|| data_dir.and_then(preferred_from_settings));
    unsafe {
        let en: IMMDeviceEnumerator =
            CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL).map_err(|e| e.to_string())?;
        if let Some(id) = fallback {
            if let Ok(dev) = en.GetDevice(&HSTRING::from(id.as_str())) {
                return Ok((dev, id));
            }
        }
        let def_dev = en
            .GetDefaultAudioEndpoint(eRender, eConsole)
            .map_err(|e| e.to_string())?;
        let def_id = def_dev
            .GetId()
            .ok()
            .and_then(|p| p.to_string().ok())
            .unwrap_or_default();
        Ok((def_dev, def_id))
    }
}

fn activate_volume(dev: &IMMDevice) -> Result<IAudioEndpointVolume, String> {
    unsafe { dev.Activate(CLSCTX_ALL, None).map_err(|e| e.to_string()) }
}

fn set_endpoint_mute_by_id(id: &str, muted: bool) -> Result<(), String> {
    unsafe {
        let en: IMMDeviceEnumerator =
            CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL).map_err(|e| e.to_string())?;
        let dev = en.GetDevice(&HSTRING::from(id)).map_err(|e| e.to_string())?;
        let vol = activate_volume(&dev)?;
        vol.SetMute(muted, ptr::null()).map_err(|e| e.to_string())
    }
}

pub fn get_state(preferred_id: Option<&str>, data_dir: Option<&Path>) -> Result<PcAudioState, String> {
    let _com = ComScope::enter();
    let (primary, id) = resolve_target_endpoint(preferred_id, data_dir)?;
    let vol = activate_volume(&primary)?;
    unsafe {
        let scalar = vol.GetMasterVolumeLevelScalar().map_err(|e| e.to_string())?;
        let muted = vol.GetMute().map_err(|e| e.to_string())?.as_bool();
        Ok(PcAudioState {
            volume_pct: (scalar.clamp(0.0, 1.0) * 100.0).round() as i32,
            muted,
            endpoint_id: id,
        })
    }
}

pub fn set_volume(
    preferred_id: Option<&str>,
    volume_pct: i32,
    data_dir: Option<&Path>,
) -> Result<PcAudioState, String> {
    let _com = ComScope::enter();
    let scalar = (volume_pct.clamp(0, 100) as f32) / 100.0;
    let (primary, _) = resolve_target_endpoint(preferred_id, data_dir)?;
    unsafe {
        activate_volume(&primary)?
            .SetMasterVolumeLevelScalar(scalar, ptr::null())
            .map_err(|e| e.to_string())?;
    }
    get_state(preferred_id, data_dir)
}

/// Mutes or unmutes ONLY the target physical output endpoint (never virtual enhancers like FxSound),
/// so WASAPI endpoint loopback and process loopback keep receiving 100% digital signal.
pub fn set_mute(preferred_id: Option<&str>, muted: bool, data_dir: &Path) -> Result<PcAudioState, String> {
    let _com = ComScope::enter();
    let (primary, primary_id) = resolve_target_endpoint(preferred_id, Some(data_dir))?;
    let mut tracked = muted_set().lock().unwrap_or_else(|e| e.into_inner());
    unsafe {
        activate_volume(&primary)?
            .SetMute(muted, ptr::null())
            .map_err(|e| e.to_string())?;
        if muted {
            tracked.insert(primary_id);
        } else {
            tracked.remove(&primary_id);
            for old_id in tracked.drain() {
                let _ = set_endpoint_mute_by_id(&old_id, false);
            }
        }
    }
    save_journal(data_dir, &tracked);
    drop(tracked);
    get_state(preferred_id, Some(data_dir))
}

/// Restores all endpoints muted by AirSend-DIY when streaming stops.
pub fn release_stream_mute(data_dir: &Path) {
    let _com = ComScope::enter();
    let mut tracked = muted_set().lock().unwrap_or_else(|e| e.into_inner());
    for id in tracked.drain() {
        let _ = set_endpoint_mute_by_id(&id, false);
    }
    save_journal(data_dir, &tracked);
}
