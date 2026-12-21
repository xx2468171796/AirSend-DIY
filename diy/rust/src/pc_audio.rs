//! Real-time Windows PC hardware output volume, mute & FxSound bridge controller (`pc_audio.rs`).
//!
//! Supports zero-echo synchronized PC + Soundbar playback:
//! When Windows Default Render Endpoint is a virtual audio enhancer (such as `FxSound Speakers`)
//! forwarding to a physical endpoint (such as `Headphones (QCC3095-HIFI Audio)`), muting ONLY the
//! enhancer's session on the physical endpoint silences direct un-delayed PC leak while keeping
//! `PROCESS_LOOPBACK` and `FxSound Speakers` loopback 100% full-scale, allowing `local_sync`
//! to render time-aligned + EQ-processed audio directly onto the physical endpoint!

use crate::win_scanner::{ComScope, ProcInfo};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::ptr;
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Mutex, OnceLock,
};
use windows::{
    core::{Interface, GUID, HRESULT, HSTRING},
    Win32::{
        Media::Audio::{Endpoints::IAudioEndpointVolume, *},
        System::Com::{CoCreateInstance, CLSCTX_ALL, STGM_READ},
        UI::Shell::PropertiesSystem::PROPERTYKEY,
    },
};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PcAudioState {
    pub volume_pct: i32,
    pub muted: bool,
    pub endpoint_id: String,
    pub endpoint_name: String,
}

#[derive(Debug, Clone)]
pub struct SyncTopology {
    /// Physical render device ID where `local_sync` outputs delayed audio.
    pub physical_id: String,
    pub physical_name: String,
    /// Endpoint ID for `SystemAll` capture (`None` = Windows Default `eConsole`).
    pub system_capture_id: Option<String>,
    /// True when Windows default `eConsole` is separate from `physical_id` (e.g. `FxSound Speakers`).
    pub has_virtual_front: bool,
}

static MUTED_BY_US: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();
static BRIDGE_MUTED_ACTIVE: AtomicBool = AtomicBool::new(false);

const ENHANCER_EXES: &[&str] = &["fxsound.exe", "sonar.exe", "steelseriessonar.exe"];

fn muted_set() -> &'static Mutex<HashSet<String>> {
    MUTED_BY_US.get_or_init(|| Mutex::new(HashSet::new()))
}

pub fn journal_file(data_dir: &Path) -> PathBuf {
    data_dir.join("diy-pc-endpoint-mute.json")
}

fn bridge_journal_file(data_dir: &Path) -> PathBuf {
    data_dir.join("diy-bridge-session-mute.txt")
}

fn save_journal(data_dir: &Path, ids: &HashSet<String>) {
    let path = journal_file(data_dir);
    if ids.is_empty() {
        let _ = fs::remove_file(path);
    } else if let Ok(json) = serde_json::to_string(&ids.iter().collect::<Vec<_>>()) {
        let _ = fs::write(path, json);
    }
}

pub fn restore_on_startup(data_dir: &Path) {
    let _com = ComScope::enter();
    BRIDGE_MUTED_ACTIVE.store(false, Ordering::SeqCst);
    let _ = fs::remove_file(bridge_journal_file(data_dir));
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

pub fn unmute_all_app_sessions() {
    let _com = ComScope::enter();
    let keep_enhancer_muted = BRIDGE_MUTED_ACTIVE.load(Ordering::SeqCst);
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
                if keep_enhancer_muted {
                    let mut pid = 0u32;
                    if (ctrl2.vtable().GetProcessId)(ctrl2.as_raw(), &mut pid) == HRESULT(0) {
                        if let Some(info) = ProcInfo::open(pid) {
                            if ENHANCER_EXES.contains(&info.exe_name.as_str()) {
                                continue;
                            }
                        }
                    }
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

pub(crate) fn device_friendly_name(dev: &IMMDevice) -> String {
    let pkey = PROPERTYKEY {
        fmtid: GUID::from_u128(0xa45c254e_df1c_4efd_8020_67d146a850e0),
        pid: 14,
    };
    unsafe {
        let Ok(store) = dev.OpenPropertyStore(STGM_READ) else {
            return "Windows Audio".into();
        };
        let Ok(pv) = store.GetValue(&pkey) else {
            return "Windows Audio".into();
        };
        let raw = pv.to_string();
        if raw.trim().is_empty() {
            "Windows Audio".into()
        } else {
            raw
        }
    }
}

fn is_virtual_device_name(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    lower.contains("fxsound") || lower.contains("vb-audio") || lower.contains("cable ")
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

fn resolve_target_endpoint(
    preferred_id: Option<&str>,
    data_dir: Option<&Path>,
) -> Result<(IMMDevice, String, String), String> {
    let candidate = preferred_id
        .filter(|s| !s.trim().is_empty())
        .map(ToOwned::to_owned)
        .or_else(|| data_dir.and_then(preferred_from_settings));
    unsafe {
        let en: IMMDeviceEnumerator =
            CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL).map_err(|e| e.to_string())?;
        if let Some(id) = candidate {
            if let Ok(dev) = en.GetDevice(&HSTRING::from(id.as_str())) {
                let name = device_friendly_name(&dev);
                if !is_virtual_device_name(&name) {
                    return Ok((dev, id, name));
                }
            }
        }
        let def_dev = en
            .GetDefaultAudioEndpoint(eRender, eConsole)
            .map_err(|e| e.to_string())?;
        let def_id = def_dev.GetId().ok().and_then(|p| p.to_string().ok()).unwrap_or_default();
        let def_name = device_friendly_name(&def_dev);
        if !is_virtual_device_name(&def_name) {
            return Ok((def_dev, def_id, def_name));
        }
        if let Ok(col) = en.EnumAudioEndpoints(eRender, DEVICE_STATE_ACTIVE) {
            for idx in 0..col.GetCount().unwrap_or(0) {
                let Ok(dev) = col.Item(idx) else { continue };
                let name = device_friendly_name(&dev);
                if is_virtual_device_name(&name) {
                    continue;
                }
                let id = dev.GetId().ok().and_then(|p| p.to_string().ok()).unwrap_or_default();
                return Ok((dev, id, name));
            }
        }
        Ok((def_dev, def_id, def_name))
    }
}

pub fn resolve_sync_topology(preferred_id: Option<&str>, data_dir: &Path) -> Result<SyncTopology, String> {
    let _com = ComScope::enter();
    let (_, physical_id, physical_name) = resolve_target_endpoint(preferred_id, Some(data_dir))?;
    let def_id = unsafe {
        CoCreateInstance::<_, IMMDeviceEnumerator>(&MMDeviceEnumerator, None, CLSCTX_ALL)
            .ok()
            .and_then(|en| en.GetDefaultAudioEndpoint(eRender, eConsole).ok())
            .and_then(|d| d.GetId().ok())
            .and_then(|p| p.to_string().ok())
            .unwrap_or_default()
    };
    let has_virtual_front = !def_id.is_empty() && def_id != physical_id;
    let system_capture_id = if has_virtual_front {
        Some(def_id)
    } else {
        Some(physical_id.clone())
    };
    Ok(SyncTopology {
        physical_id,
        physical_name,
        system_capture_id,
        has_virtual_front,
    })
}

/// Mutes or unmutes `FxSound.exe` (or similar virtual enhancer) on `physical_id` so un-delayed
/// audio does not leak to the physical speakers while `local_sync` renders delayed audio on `physical_id`.
pub fn set_enhancer_bridge_mute(physical_id: &str, muted: bool, data_dir: &Path) -> bool {
    let _com = ComScope::enter();
    BRIDGE_MUTED_ACTIVE.store(muted, Ordering::SeqCst);
    let mut touched = false;
    unsafe {
        let Ok(en) = CoCreateInstance::<_, IMMDeviceEnumerator>(&MMDeviceEnumerator, None, CLSCTX_ALL)
        else {
            return false;
        };
        let Ok(dev) = en.GetDevice(&HSTRING::from(physical_id)) else {
            return false;
        };
        let Ok(mgr) = dev.Activate::<IAudioSessionManager2>(CLSCTX_ALL, None) else {
            return false;
        };
        let Ok(list) = mgr.GetSessionEnumerator() else {
            return false;
        };
        for idx in 0..list.GetCount().unwrap_or(0) {
            let Ok(sess) = list.GetSession(idx) else { continue };
            let Ok(ctrl2) = sess.cast::<IAudioSessionControl2>() else { continue };
            let mut pid = 0u32;
            if (ctrl2.vtable().GetProcessId)(ctrl2.as_raw(), &mut pid) != HRESULT(0) || pid == 0 {
                continue;
            }
            let Some(info) = ProcInfo::open(pid) else { continue };
            if ENHANCER_EXES.contains(&info.exe_name.as_str()) {
                if let Ok(vol) = ctrl2.cast::<ISimpleAudioVolume>() {
                    if vol.SetMute(muted, ptr::null()).is_ok() {
                        touched = true;
                    }
                }
            }
        }
    }
    if muted && touched {
        let _ = fs::write(bridge_journal_file(data_dir), physical_id);
    } else if !muted {
        let _ = fs::remove_file(bridge_journal_file(data_dir));
    }
    touched
}

fn activate_volume(dev: &IMMDevice) -> Result<IAudioEndpointVolume, String> {
    unsafe { dev.Activate(CLSCTX_ALL, None).map_err(|e| e.to_string()) }
}

fn set_endpoint_mute_by_id(id: &str, muted: bool) -> Result<(), String> {
    unsafe {
        let en: IMMDeviceEnumerator =
            CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL).map_err(|e| e.to_string())?;
        let dev = en.GetDevice(&HSTRING::from(id)).map_err(|e| e.to_string())?;
        activate_volume(&dev)?
            .SetMute(muted, ptr::null())
            .map_err(|e| e.to_string())
    }
}

pub fn get_state(preferred_id: Option<&str>, data_dir: Option<&Path>) -> Result<PcAudioState, String> {
    let _com = ComScope::enter();
    let (primary, id, name) = resolve_target_endpoint(preferred_id, data_dir)?;
    let vol = activate_volume(&primary)?;
    unsafe {
        let scalar = vol.GetMasterVolumeLevelScalar().map_err(|e| e.to_string())?;
        let muted = vol.GetMute().map_err(|e| e.to_string())?.as_bool();
        Ok(PcAudioState {
            volume_pct: (scalar.clamp(0.0, 1.0) * 100.0).round() as i32,
            muted,
            endpoint_id: id,
            endpoint_name: name,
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
    let (primary, _, _) = resolve_target_endpoint(preferred_id, data_dir)?;
    unsafe {
        activate_volume(&primary)?
            .SetMasterVolumeLevelScalar(scalar, ptr::null())
            .map_err(|e| e.to_string())?;
    }
    get_state(preferred_id, data_dir)
}

pub fn set_mute(preferred_id: Option<&str>, muted: bool, data_dir: &Path) -> Result<PcAudioState, String> {
    let _com = ComScope::enter();
    let (primary, primary_id, _) = resolve_target_endpoint(preferred_id, Some(data_dir))?;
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

pub fn release_stream_mute(data_dir: &Path) {
    let _com = ComScope::enter();
    if let Ok(topo) = resolve_sync_topology(None, data_dir) {
        set_enhancer_bridge_mute(&topo.physical_id, false, data_dir);
    }
    BRIDGE_MUTED_ACTIVE.store(false, Ordering::SeqCst);
    unmute_all_app_sessions();
    let mut tracked = muted_set().lock().unwrap_or_else(|e| e.into_inner());
    for id in tracked.drain() {
        let _ = set_endpoint_mute_by_id(&id, false);
    }
    save_journal(data_dir, &tracked);
}
