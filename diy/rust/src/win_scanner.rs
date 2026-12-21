//! Windows process tree & WASAPI audio session scanner (`win_scanner.rs`).

use crate::settings::{extract_exe_name, friendly_app_name, AppTarget, RoutingMode};
use serde::Serialize;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::mem::size_of;
use windows::{
    core::{Interface, HRESULT, PWSTR},
    Win32::{
        Foundation::{CloseHandle, FILETIME, HANDLE, RPC_E_CHANGED_MODE, WAIT_TIMEOUT},
        Media::Audio::*,
        System::{
            Com::{
                CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_ALL, COINIT_MULTITHREADED,
            },
            Diagnostics::ToolHelp::*,
            Threading::{
                GetProcessTimes, OpenProcess, QueryFullProcessImageNameW, WaitForSingleObject,
                PROCESS_NAME_FORMAT, PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_SYNCHRONIZE,
            },
        },
    },
};

const KNOWN_MEDIA_EXES: &[&str] = &[
    "qqmusic.exe",
    "cloudmusic.exe",
    "kugou.exe",
    "kuwomusic.exe",
    "applemusic.exe",
    "spotify.exe",
    "foobar2000.exe",
    "potplayermini64.exe",
    "potplayer.exe",
    "vlc.exe",
    "mpv.exe",
    "bilibili.exe",
    "chrome.exe",
    "msedge.exe",
    "firefox.exe",
    "wechat.exe",
    "weixin.exe",
    "wxwork.exe",
    "dingtalk.exe",
];

#[derive(Debug, Clone, Serialize)]
pub struct RunningAudioApp {
    pub exe_name: String,
    pub display_name: String,
    pub path: String,
    pub is_playing: bool,
}

pub(crate) struct ComScope(bool);
impl ComScope {
    pub(crate) fn enter() -> Self {
        let hr = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) };
        Self(hr.is_ok() && hr != RPC_E_CHANGED_MODE)
    }
}
impl Drop for ComScope {
    fn drop(&mut self) {
        if self.0 {
            unsafe { CoUninitialize() };
        }
    }
}

pub(crate) struct OwnedHandle(pub(crate) HANDLE);
impl Drop for OwnedHandle {
    fn drop(&mut self) {
        let _ = unsafe { CloseHandle(self.0) };
    }
}

pub(crate) struct ProcInfo {
    pub(crate) handle: OwnedHandle,
    pub(crate) path: String,
    pub(crate) exe_name: String,
    pub(crate) created: u64,
}

impl ProcInfo {
    pub(crate) fn open(pid: u32) -> Option<Self> {
        if pid == 0 || pid == std::process::id() {
            return None;
        }
        Self::open_any(pid)
    }

    /// Like `open` but also allows our own process (used to exclude AirSend's own playback).
    pub(crate) fn open_any(pid: u32) -> Option<Self> {
        if pid == 0 {
            return None;
        }
        let raw = unsafe {
            OpenProcess(
                PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_SYNCHRONIZE,
                false,
                pid,
            )
        }
        .ok()?;
        let handle = OwnedHandle(raw);
        let mut buf = vec![0u16; 4096];
        let mut len = buf.len() as u32;
        let (mut c, mut e, mut k, mut u) = (
            FILETIME::default(),
            FILETIME::default(),
            FILETIME::default(),
            FILETIME::default(),
        );
        unsafe {
            QueryFullProcessImageNameW(
                handle.0,
                PROCESS_NAME_FORMAT(0),
                PWSTR(buf.as_mut_ptr()),
                &mut len,
            )
            .ok()?;
            GetProcessTimes(handle.0, &mut c, &mut e, &mut k, &mut u).ok()?;
        }
        let path = String::from_utf16(&buf[..len as usize]).ok()?;
        let exe_name = extract_exe_name(&path);
        let info = Self {
            handle,
            path,
            exe_name,
            created: (u64::from(c.dwHighDateTime) << 32) | u64::from(c.dwLowDateTime),
        };
        info.alive().then_some(info)
    }

    pub(crate) fn alive(&self) -> bool {
        unsafe { WaitForSingleObject(self.handle.0, 0) == WAIT_TIMEOUT }
    }
}

fn scan_audio_sessions() -> HashMap<u32, bool> {
    let mut map = HashMap::new();
    unsafe {
        let Ok(enumerator) =
            CoCreateInstance::<_, IMMDeviceEnumerator>(&MMDeviceEnumerator, None, CLSCTX_ALL)
        else {
            return map;
        };
        let Ok(outputs) = enumerator.EnumAudioEndpoints(eRender, DEVICE_STATE_ACTIVE) else {
            return map;
        };
        for idx in 0..outputs.GetCount().unwrap_or(0) {
            let Ok(dev) = outputs.Item(idx) else { continue };
            let Ok(mgr) = dev.Activate::<IAudioSessionManager2>(CLSCTX_ALL, None) else { continue };
            let Ok(sessions) = mgr.GetSessionEnumerator() else { continue };
            for s_idx in 0..sessions.GetCount().unwrap_or(0) {
                let Ok(sess) = sessions.GetSession(s_idx) else { continue };
                let state = sess.GetState().ok();
                if state != Some(AudioSessionStateActive)
                    && state != Some(AudioSessionStateInactive)
                {
                    continue;
                }
                let Ok(ctrl2) = sess.cast::<IAudioSessionControl2>() else { continue };
                if ctrl2.IsSystemSoundsSession() != HRESULT(1) {
                    continue;
                }
                let mut pid = 0u32;
                if (ctrl2.vtable().GetProcessId)(ctrl2.as_raw(), &mut pid) == HRESULT(0)
                    && pid != 0
                    && pid != std::process::id()
                {
                    let active = state == Some(AudioSessionStateActive);
                    let entry = map.entry(pid).or_insert(false);
                    *entry |= active;
                }
            }
        }
    }
    map
}

fn snapshot_parents() -> (HashMap<u32, u32>, Vec<u32>) {
    let mut parents = HashMap::new();
    let mut all_pids = Vec::new();
    let Ok(snap) = (unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) }) else {
        return (parents, all_pids);
    };
    let handle = OwnedHandle(snap);
    let mut entry = PROCESSENTRY32W {
        dwSize: size_of::<PROCESSENTRY32W>() as u32,
        ..Default::default()
    };
    unsafe {
        if Process32FirstW(handle.0, &mut entry).is_ok() {
            loop {
                parents.insert(entry.th32ProcessID, entry.th32ParentProcessID);
                all_pids.push(entry.th32ProcessID);
                if Process32NextW(handle.0, &mut entry).is_err() {
                    break;
                }
            }
        }
    }
    (parents, all_pids)
}

pub fn list_running_audio_apps() -> Vec<RunningAudioApp> {
    let _com = ComScope::enter();
    let sessions = scan_audio_sessions();
    let (_, all_pids) = snapshot_parents();
    let mut by_exe: BTreeMap<String, RunningAudioApp> = BTreeMap::new();

    for (&pid, &active) in &sessions {
        let Some(info) = ProcInfo::open(pid) else { continue };
        let entry = by_exe.entry(info.exe_name.clone()).or_insert_with(|| RunningAudioApp {
            display_name: friendly_app_name(&info.exe_name),
            exe_name: info.exe_name,
            path: info.path,
            is_playing: false,
        });
        entry.is_playing |= active;
    }

    for pid in all_pids {
        if sessions.contains_key(&pid) {
            continue;
        }
        let Some(info) = ProcInfo::open(pid) else { continue };
        if KNOWN_MEDIA_EXES.contains(&info.exe_name.as_str()) {
            by_exe.entry(info.exe_name.clone()).or_insert_with(|| RunningAudioApp {
                display_name: friendly_app_name(&info.exe_name),
                exe_name: info.exe_name,
                path: info.path,
                is_playing: false,
            });
        }
    }

    let mut list: Vec<RunningAudioApp> = by_exe.into_values().collect();
    list.sort_by(|a, b| {
        b.is_playing
            .cmp(&a.is_playing)
            .then_with(|| a.display_name.cmp(&b.display_name))
    });
    list
}

#[derive(Clone, Copy, PartialEq, Eq, Hash)]
pub(crate) struct StreamKey {
    pub(crate) pid: u32,
    pub(crate) exclude: bool,
}

pub(crate) fn resolve_target_streams(
    mode: RoutingMode,
    selected: &[AppTarget],
    excluded: &[AppTarget],
    exclude_self: bool,
) -> HashMap<StreamKey, ProcInfo> {
    let self_stream = || {
        let pid = std::process::id();
        ProcInfo::open_any(pid)
            .map(|info| HashMap::from([(StreamKey { pid, exclude: true }, info)]))
            .unwrap_or_default()
    };
    if exclude_self && mode == RoutingMode::SystemAll {
        return self_stream();
    }
    let sessions = scan_audio_sessions();
    let (parents, all_pids) = snapshot_parents();
    let mut candidates: Vec<u32> = sessions.keys().copied().collect();
    if mode == RoutingMode::SelectedApps {
        for pid in all_pids {
            if !sessions.contains_key(&pid) {
                candidates.push(pid);
            }
        }
    }

    let matches_any = |rules: &[AppTarget], path: &str| rules.iter().any(|r| r.matches_process_path(path));
    let climb_root = |start_pid: u32, start_info: ProcInfo| -> (u32, ProcInfo) {
        let mut cur_pid = start_pid;
        let mut cur_info = start_info;
        while let Some(&p_pid) = parents.get(&cur_pid) {
            let Some(p_info) = ProcInfo::open(p_pid) else { break };
            if p_info.created >= cur_info.created || p_info.exe_name != cur_info.exe_name {
                break;
            }
            cur_pid = p_pid;
            cur_info = p_info;
        }
        (cur_pid, cur_info)
    };

    let mut roots: HashMap<u32, ProcInfo> = HashMap::new();
    match mode {
        RoutingMode::SystemAll => HashMap::new(),
        RoutingMode::SelectedApps => {
            for pid in candidates {
                let Some(info) = ProcInfo::open(pid) else { continue };
                if !matches_any(selected, &info.path) {
                    continue;
                }
                let (r_pid, r_info) = climb_root(pid, info);
                roots.entry(r_pid).or_insert(r_info);
            }
            prune_nested_roots(&mut roots, &parents);
            roots
                .into_iter()
                .map(|(pid, info)| (StreamKey { pid, exclude: false }, info))
                .collect()
        }
        RoutingMode::ExcludeApps => {
            let mut excluded_roots: HashMap<u32, ProcInfo> = HashMap::new();
            for pid in &candidates {
                let Some(info) = ProcInfo::open(*pid) else { continue };
                if matches_any(excluded, &info.path) {
                    let (r_pid, r_info) = climb_root(*pid, info);
                    excluded_roots.entry(r_pid).or_insert(r_info);
                }
            }
            prune_nested_roots(&mut excluded_roots, &parents);
            if excluded_roots.is_empty() && exclude_self {
                return self_stream();
            }
            if excluded_roots.len() == 1 && !exclude_self {
                let (pid, info) = excluded_roots.into_iter().next().unwrap();
                return HashMap::from([(StreamKey { pid, exclude: true }, info)]);
            }
            for (pid, active) in sessions {
                if !active {
                    continue;
                }
                let Some(info) = ProcInfo::open(pid) else { continue };
                if matches_any(excluded, &info.path) {
                    continue;
                }
                let (r_pid, r_info) = climb_root(pid, info);
                roots.entry(r_pid).or_insert(r_info);
            }
            prune_nested_roots(&mut roots, &parents);
            roots
                .into_iter()
                .map(|(pid, info)| (StreamKey { pid, exclude: false }, info))
                .collect()
        }
    }
}

fn prune_nested_roots(roots: &mut HashMap<u32, ProcInfo>, parents: &HashMap<u32, u32>) {
    let times: HashMap<u32, u64> = roots.iter().map(|(&pid, p)| (pid, p.created)).collect();
    let mut nested = HashSet::new();
    for (&pid, &created) in &times {
        let mut cur = pid;
        let mut cur_t = created;
        while let Some(&parent) = parents.get(&cur) {
            let Some(p_info) = ProcInfo::open(parent) else { break };
            if p_info.created >= cur_t {
                break;
            }
            if times.get(&parent) == Some(&p_info.created) {
                nested.insert(pid);
                break;
            }
            cur = parent;
            cur_t = p_info.created;
        }
    }
    for pid in nested {
        roots.remove(&pid);
    }
}
