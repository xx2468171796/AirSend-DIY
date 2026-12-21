//! Dynamic Windows CoreAudio topology & virtual audio enhancer tracer (`pc_topology.rs`).

use crate::win_scanner::{ComScope, ProcInfo};
use serde::Serialize;
use std::fs;
use std::path::Path;
use windows::{
    core::{Interface, GUID, HRESULT, HSTRING},
    Win32::{
        Media::Audio::*,
        System::Com::{CoCreateInstance, CLSCTX_ALL, STGM_READ},
        UI::Shell::PropertiesSystem::PROPERTYKEY,
    },
};

#[derive(Debug, Clone, Serialize)]
pub struct SyncTopology {
    pub kind: &'static str,
    pub physical_id: String,
    pub physical_name: String,
    pub default_id: String,
    pub default_name: String,
    pub system_capture_id: Option<String>,
    pub has_virtual_front: bool,
    pub bridge_pid: Option<u32>,
    pub bridge_exe: Option<String>,
    pub summary: String,
}

pub const KNOWN_ENHANCER_EXES: &[&str] = &[
    "fxsound.exe",
    "sonar.exe",
    "steelseriessonar.exe",
    "voicemeeter.exe",
    "voicemeeterpro.exe",
    "voicemeeter8.exe",
    "voicemeeter8x64.exe",
    "thxhelper.exe",
    "nahimicservice.exe",
    "wavesmaxxaudiopro.exe",
];

const NON_BRIDGE_APPS: &[&str] = &[
    "airsend-diy.exe",
    "conexion-airplay.exe",
    "scrcpy.exe",
    "qqmusic.exe",
    "cloudmusic.exe",
    "spotify.exe",
    "chrome.exe",
    "msedge.exe",
    "firefox.exe",
    "wechat.exe",
    "weixin.exe",
    "kook.exe",
    "start_client.exe",
];

pub(crate) fn device_friendly_name(dev: &IMMDevice) -> String {
    read_device_prop(dev, 14).unwrap_or_else(|| "Windows Audio".into())
}

fn device_enumerator_name(dev: &IMMDevice) -> String {
    read_device_prop(dev, 24).unwrap_or_default().to_ascii_uppercase()
}

fn read_device_prop(dev: &IMMDevice, pid: u32) -> Option<String> {
    let pkey = PROPERTYKEY {
        fmtid: GUID::from_u128(0xa45c254e_df1c_4efd_8020_67d146a850e0),
        pid,
    };
    unsafe {
        let store = dev.OpenPropertyStore(STGM_READ).ok()?;
        let pv = store.GetValue(&pkey).ok()?;
        let raw = pv.to_string();
        (!raw.trim().is_empty()).then(|| raw)
    }
}

pub(crate) fn is_virtual_audio_endpoint(dev: &IMMDevice, name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    if lower.contains("fxsound")
        || lower.contains("vb-audio")
        || lower.contains("cable ")
        || lower.contains("voicemeeter")
        || lower.contains("steelseries sonar")
        || lower.contains("virtual audio")
        || lower.contains("thx spatial")
    {
        return true;
    }
    device_enumerator_name(dev) == "ROOT"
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

fn trace_enhancer_target_endpoint(
    en: &IMMDeviceEnumerator,
    virtual_default_id: &str,
) -> Option<(IMMDevice, String, String, u32, String)> {
    unsafe {
        let col = en.EnumAudioEndpoints(eRender, DEVICE_STATE_ACTIVE).ok()?;
        let mut fallback_hit: Option<(IMMDevice, String, String, u32, String)> = None;

        for idx in 0..col.GetCount().unwrap_or(0) {
            let Ok(dev) = col.Item(idx) else { continue };
            let id = dev.GetId().ok().and_then(|p| p.to_string().ok()).unwrap_or_default();
            if id.is_empty() || id == virtual_default_id {
                continue;
            }
            let name = device_friendly_name(&dev);
            if is_virtual_audio_endpoint(&dev, &name) {
                continue;
            }
            let Ok(mgr) = dev.Activate::<IAudioSessionManager2>(CLSCTX_ALL, None) else { continue };
            let Ok(list) = mgr.GetSessionEnumerator() else { continue };
            for s_idx in 0..list.GetCount().unwrap_or(0) {
                let Ok(sess) = list.GetSession(s_idx) else { continue };
                let state = sess.GetState().unwrap_or(AudioSessionStateInactive);
                let Ok(ctrl2) = sess.cast::<IAudioSessionControl2>() else { continue };
                let mut pid = 0u32;
                if (ctrl2.vtable().GetProcessId)(ctrl2.as_raw(), &mut pid) != HRESULT(0) || pid == 0 {
                    continue;
                }
                let Some(info) = ProcInfo::open(pid) else { continue };
                let exe = info.exe_name.to_ascii_lowercase();
                if KNOWN_ENHANCER_EXES.contains(&exe.as_str()) {
                    if state == AudioSessionStateActive {
                        return Some((dev, id, name, pid, exe));
                    }
                    if fallback_hit.is_none() {
                        fallback_hit = Some((dev.clone(), id.clone(), name.clone(), pid, exe));
                    }
                } else if state == AudioSessionStateActive
                    && !NON_BRIDGE_APPS.contains(&exe.as_str())
                    && fallback_hit.is_none()
                {
                    fallback_hit = Some((dev.clone(), id.clone(), name.clone(), pid, exe));
                }
            }
        }
        fallback_hit
    }
}

pub fn resolve_sync_topology(
    preferred_id: Option<&str>,
    data_dir: Option<&Path>,
) -> Result<SyncTopology, String> {
    let _com = ComScope::enter();
    unsafe {
        let en: IMMDeviceEnumerator =
            CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL).map_err(|e| e.to_string())?;
        let def_dev = en
            .GetDefaultAudioEndpoint(eRender, eConsole)
            .map_err(|e| e.to_string())?;
        let def_id = def_dev.GetId().ok().and_then(|p| p.to_string().ok()).unwrap_or_default();
        let def_name = device_friendly_name(&def_dev);
        let def_is_virtual = is_virtual_audio_endpoint(&def_dev, &def_name);

        let explicit = preferred_id.filter(|s| !s.trim().is_empty()).map(ToOwned::to_owned);
        if let Some(ref pinned_id) = explicit {
            if let Ok(dev) = en.GetDevice(&HSTRING::from(pinned_id.as_str())) {
                let name = device_friendly_name(&dev);
                if !is_virtual_audio_endpoint(&dev, &name) {
                    let has_vf = !def_id.is_empty() && def_id != *pinned_id && def_is_virtual;
                    let bridge = if has_vf { trace_enhancer_target_endpoint(&en, &def_id) } else { None };
                    let b_exe = bridge.as_ref().map(|b| b.4.clone());
                    let b_pid = bridge.as_ref().map(|b| b.3);
                    let summary = if has_vf {
                        format!("虚拟调音桥接：{} → {}", def_name, name)
                    } else {
                        format!("物理声卡直连：{}", name)
                    };
                    return Ok(SyncTopology {
                        kind: if has_vf { "virtual_enhancer" } else { "direct_physical" },
                        physical_id: pinned_id.clone(),
                        physical_name: name,
                        default_id: def_id.clone(),
                        default_name: def_name,
                        system_capture_id: Some(if has_vf { def_id } else { pinned_id.clone() }),
                        has_virtual_front: has_vf,
                        bridge_pid: b_pid,
                        bridge_exe: b_exe,
                        summary,
                    });
                }
            }
        }

        if !def_is_virtual {
            let summary = format!("原生物理声卡直出：{}", def_name);
            return Ok(SyncTopology {
                kind: "direct_physical",
                physical_id: def_id.clone(),
                physical_name: def_name.clone(),
                default_id: def_id.clone(),
                default_name: def_name,
                system_capture_id: Some(def_id),
                has_virtual_front: false,
                bridge_pid: None,
                bridge_exe: None,
                summary,
            });
        }

        if let Some((_, phys_id, phys_name, b_pid, b_exe)) = trace_enhancer_target_endpoint(&en, &def_id) {
            let summary = format!("智能识别虚拟调音链路：{} ({}) → {}", def_name, b_exe, phys_name);
            return Ok(SyncTopology {
                kind: "virtual_enhancer",
                physical_id: phys_id,
                physical_name: phys_name,
                default_id: def_id.clone(),
                default_name: def_name,
                system_capture_id: Some(def_id),
                has_virtual_front: true,
                bridge_pid: Some(b_pid),
                bridge_exe: Some(b_exe),
                summary,
            });
        }

        if let Some(saved_id) = data_dir.and_then(preferred_from_settings) {
            if let Ok(dev) = en.GetDevice(&HSTRING::from(saved_id.as_str())) {
                let name = device_friendly_name(&dev);
                if !is_virtual_audio_endpoint(&dev, &name) {
                    let summary = format!("虚拟前端链路：{} → {}", def_name, name);
                    return Ok(SyncTopology {
                        kind: "virtual_enhancer",
                        physical_id: saved_id,
                        physical_name: name,
                        default_id: def_id.clone(),
                        default_name: def_name,
                        system_capture_id: Some(def_id),
                        has_virtual_front: true,
                        bridge_pid: None,
                        bridge_exe: None,
                        summary,
                    });
                }
            }
        }

        if let Ok(col) = en.EnumAudioEndpoints(eRender, DEVICE_STATE_ACTIVE) {
            for idx in 0..col.GetCount().unwrap_or(0) {
                let Ok(dev) = col.Item(idx) else { continue };
                let name = device_friendly_name(&dev);
                if is_virtual_audio_endpoint(&dev, &name) {
                    continue;
                }
                let id = dev.GetId().ok().and_then(|p| p.to_string().ok()).unwrap_or_default();
                let summary = format!("虚拟前端回退链路：{} → {}", def_name, name);
                return Ok(SyncTopology {
                    kind: "virtual_enhancer",
                    physical_id: id,
                    physical_name: name,
                    default_id: def_id.clone(),
                    default_name: def_name,
                    system_capture_id: Some(def_id),
                    has_virtual_front: true,
                    bridge_pid: None,
                    bridge_exe: None,
                    summary,
                });
            }
        }

        Ok(SyncTopology {
            kind: "direct_physical",
            physical_id: def_id.clone(),
            physical_name: def_name.clone(),
            default_id: def_id.clone(),
            default_name: def_name.clone(),
            system_capture_id: Some(def_id),
            has_virtual_front: false,
            bridge_pid: None,
            bridge_exe: None,
            summary: format!("默认声卡：{}", def_name),
        })
    }
}
