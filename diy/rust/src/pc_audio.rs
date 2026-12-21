//! Windows PC hardware output volume, mute & crash-safe FxSound bridge restorer (`pc_audio.rs`).

pub(crate) use crate::pc_topology::device_friendly_name;
pub use crate::pc_topology::{resolve_sync_topology, SyncTopology};
use crate::pc_topology::KNOWN_ENHANCER_EXES;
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
    core::{Interface, HRESULT, HSTRING},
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
    pub endpoint_name: String,
    pub topology_kind: String,
    pub default_endpoint_name: String,
    pub bridge_app_name: Option<String>,
    pub topology_summary: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
struct BridgeMuteRecord {
    endpoint_id: String,
    exe_name: String,
}

static MUTED_ENDPOINTS: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();
static MUTED_BRIDGES: OnceLock<Mutex<Vec<BridgeMuteRecord>>> = OnceLock::new();
static BRIDGE_MUTED_ACTIVE: AtomicBool = AtomicBool::new(false);

fn muted_endpoints() -> &'static Mutex<HashSet<String>> {
    MUTED_ENDPOINTS.get_or_init(|| Mutex::new(HashSet::new()))
}

fn muted_bridges() -> &'static Mutex<Vec<BridgeMuteRecord>> {
    MUTED_BRIDGES.get_or_init(|| Mutex::new(Vec::new()))
}

pub fn journal_file(data_dir: &Path) -> PathBuf {
    data_dir.join("diy-pc-endpoint-mute.json")
}

fn bridge_journal_file(data_dir: &Path) -> PathBuf {
    data_dir.join("diy-bridge-session-mute.json")
}

fn save_endpoint_journal(data_dir: &Path, ids: &HashSet<String>) {
    let path = journal_file(data_dir);
    if ids.is_empty() {
        let _ = fs::remove_file(path);
    } else if let Ok(json) = serde_json::to_string(&ids.iter().collect::<Vec<_>>()) {
        let _ = fs::write(path, json);
    }
}

fn save_bridge_journal(data_dir: &Path, recs: &[BridgeMuteRecord]) {
    let path = bridge_journal_file(data_dir);
    if recs.is_empty() {
        let _ = fs::remove_file(path);
    } else if let Ok(json) = serde_json::to_string(recs) {
        let _ = fs::write(path, json);
    }
}

pub fn set_enhancer_bridge_mute(
    physical_id: &str,
    bridge_exe_hint: Option<&str>,
    muted: bool,
    data_dir: &Path,
) -> bool {
    let _com = ComScope::enter();
    BRIDGE_MUTED_ACTIVE.store(muted, Ordering::SeqCst);
    let mut touched = false;
    let mut records = muted_bridges().lock().unwrap_or_else(|e| e.into_inner());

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
            let exe = info.exe_name.to_ascii_lowercase();
            let matches_bridge = KNOWN_ENHANCER_EXES.contains(&exe.as_str())
                || bridge_exe_hint.is_some_and(|h| h.eq_ignore_ascii_case(&exe));
            if !matches_bridge {
                continue;
            }
            if let Ok(vol) = ctrl2.cast::<ISimpleAudioVolume>() {
                if muted {
                    let already_muted = vol.GetMute().is_ok_and(|m| m.as_bool());
                    let ok = already_muted || vol.SetMute(true, ptr::null()).is_ok();
                    if ok {
                        if !already_muted {
                            touched = true;
                        }
                        if !records.iter().any(|r| r.endpoint_id == physical_id && r.exe_name == exe) {
                            records.push(BridgeMuteRecord {
                                endpoint_id: physical_id.to_string(),
                                exe_name: exe,
                            });
                        }
                    }
                } else if vol.SetMute(false, ptr::null()).is_ok() {
                    touched = true;
                }
            }
        }
    }
    if !muted {
        records.retain(|r| r.endpoint_id != physical_id);
    }
    save_bridge_journal(data_dir, &records);
    touched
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
                let mut pid = 0u32;
                let _ = (ctrl2.vtable().GetProcessId)(ctrl2.as_raw(), &mut pid);
                if keep_enhancer_muted && pid != 0 {
                    if let Some(info) = ProcInfo::open(pid) {
                        let lower_exe = info.exe_name.to_ascii_lowercase();
                        if KNOWN_ENHANCER_EXES.contains(&lower_exe.as_str()) {
                            continue;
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

fn activate_volume(dev: &IMMDevice) -> Result<IAudioEndpointVolume, String> {
    unsafe { dev.Activate(CLSCTX_ALL, None).map_err(|e| e.to_string()) }
}

fn set_endpoint_mute_by_id(id: &str, muted: bool) -> Result<(), String> {
    unsafe {
        let en: IMMDeviceEnumerator =
            CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL).map_err(|e| e.to_string())?;
        let dev = en.GetDevice(&HSTRING::from(id)).map_err(|e| e.to_string())?;
        activate_volume(&dev)?.SetMute(muted, ptr::null()).map_err(|e| e.to_string())
    }
}

pub fn get_state(preferred_id: Option<&str>, data_dir: Option<&Path>) -> Result<PcAudioState, String> {
    let _com = ComScope::enter();
    let topo = resolve_sync_topology(preferred_id, data_dir)?;
    unsafe {
        let en: IMMDeviceEnumerator =
            CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL).map_err(|e| e.to_string())?;
        let dev = en.GetDevice(&HSTRING::from(topo.physical_id.as_str())).map_err(|e| e.to_string())?;
        let vol = activate_volume(&dev)?;
        let scalar = vol.GetMasterVolumeLevelScalar().map_err(|e| e.to_string())?;
        let muted = vol.GetMute().map_err(|e| e.to_string())?.as_bool();
        Ok(PcAudioState {
            volume_pct: (scalar.clamp(0.0, 1.0) * 100.0).round() as i32,
            muted,
            endpoint_id: topo.physical_id,
            endpoint_name: topo.physical_name,
            topology_kind: topo.kind.into(),
            default_endpoint_name: topo.default_name,
            bridge_app_name: topo.bridge_exe,
            topology_summary: topo.summary,
        })
    }
}

pub fn set_volume(preferred_id: Option<&str>, volume_pct: i32, data_dir: Option<&Path>) -> Result<PcAudioState, String> {
    let _com = ComScope::enter();
    let topo = resolve_sync_topology(preferred_id, data_dir)?;
    let scalar = (volume_pct.clamp(0, 100) as f32) / 100.0;
    unsafe {
        let en: IMMDeviceEnumerator =
            CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL).map_err(|e| e.to_string())?;
        let dev = en.GetDevice(&HSTRING::from(topo.physical_id.as_str())).map_err(|e| e.to_string())?;
        activate_volume(&dev)?.SetMasterVolumeLevelScalar(scalar, ptr::null()).map_err(|e| e.to_string())?;
    }
    get_state(preferred_id, data_dir)
}

pub fn set_mute(preferred_id: Option<&str>, muted: bool, data_dir: &Path) -> Result<PcAudioState, String> {
    let _com = ComScope::enter();
    let topo = resolve_sync_topology(preferred_id, Some(data_dir))?;
    let mut tracked = muted_endpoints().lock().unwrap_or_else(|e| e.into_inner());
    let _ = set_endpoint_mute_by_id(&topo.physical_id, muted);
    if muted {
        tracked.insert(topo.physical_id);
    } else {
        tracked.remove(&topo.physical_id);
        for old_id in tracked.drain() {
            let _ = set_endpoint_mute_by_id(&old_id, false);
        }
    }
    save_endpoint_journal(data_dir, &tracked);
    drop(tracked);
    get_state(preferred_id, Some(data_dir))
}

pub fn emergency_restore_all(data_dir: &Path) {
    let _com = ComScope::enter();
    BRIDGE_MUTED_ACTIVE.store(false, Ordering::SeqCst);

    for fname in ["diy-bridge-session-mute.json", "diy-bridge-session-mute.txt"] {
        let b_path = data_dir.join(fname);
        if let Ok(raw) = fs::read_to_string(&b_path) {
            if let Ok(recs) = serde_json::from_str::<Vec<BridgeMuteRecord>>(&raw) {
                for r in recs {
                    set_enhancer_bridge_mute(&r.endpoint_id, Some(&r.exe_name), false, data_dir);
                }
            } else if !raw.trim().is_empty() {
                set_enhancer_bridge_mute(raw.trim(), None, false, data_dir);
            }
            let _ = fs::remove_file(&b_path);
        }
    }
    if let Ok(mut in_mem) = muted_bridges().lock() {
        let copy = in_mem.drain(..).collect::<Vec<_>>();
        drop(in_mem);
        for r in copy {
            set_enhancer_bridge_mute(&r.endpoint_id, Some(&r.exe_name), false, data_dir);
        }
    }

    let ep_path = journal_file(data_dir);
    if let Ok(raw) = fs::read_to_string(&ep_path) {
        if let Ok(ids) = serde_json::from_str::<Vec<String>>(&raw) {
            for id in ids {
                let _ = set_endpoint_mute_by_id(&id, false);
            }
        }
        let _ = fs::remove_file(&ep_path);
    }
    if let Ok(mut tracked) = muted_endpoints().lock() {
        for id in tracked.drain() {
            let _ = set_endpoint_mute_by_id(&id, false);
        }
    }

    if let Ok(topo) = resolve_sync_topology(None, Some(data_dir)) {
        set_enhancer_bridge_mute(&topo.physical_id, topo.bridge_exe.as_deref(), false, data_dir);
        let _ = set_endpoint_mute_by_id(&topo.physical_id, false);
        if topo.default_id != topo.physical_id {
            let _ = set_endpoint_mute_by_id(&topo.default_id, false);
        }
    }
    unmute_all_app_sessions();
}

pub fn restore_on_startup(data_dir: &Path) {
    emergency_restore_all(data_dir);
}

pub fn release_stream_mute(data_dir: &Path) {
    emergency_restore_all(data_dir);
}
