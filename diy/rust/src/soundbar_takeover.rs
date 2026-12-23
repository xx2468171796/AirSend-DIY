//! PC Exclusive Bypass Takeover & TV Native Snapshot Engine (`soundbar_takeover.rs`).

use crate::settings;
use crate::soundbar_control::{self, SoundbarCommand};
use crate::tcl_ble::{self, BleAction, BleChannelTrims, BleHardwareStatus};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::fs;
use std::net::IpAddr;
use std::path::{Path, PathBuf};
use std::sync::{
    atomic::{AtomicU64, Ordering},
    Mutex, OnceLock,
};

const SNAPSHOT_FILE: &str = "diy-tv-snapshot.json";
static STATE_LOCK: OnceLock<Mutex<()>> = OnceLock::new();
static TAKEOVER_EPOCH: AtomicU64 = AtomicU64::new(1);

pub fn bump_takeover_epoch() -> u64 {
    TAKEOVER_EPOCH.fetch_add(1, Ordering::SeqCst) + 1
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct TvNativeSnapshot {
    pub wifi_volume: i32,
    pub wifi_postprocessing: bool,
    pub wifi_eq_enabled: bool,
    pub wifi_loudness: bool,
    pub ble_captured: bool,
    pub ble_input_code: u8,
    pub ble_sound_mode: u8,
    pub ble_tone_level: i8,
    pub ble_night_mode: bool,
    pub ble_voice_enhance: bool,
    pub ble_channels: BleChannelTrims,
}

impl Default for TvNativeSnapshot {
    fn default() -> Self {
        Self {
            wifi_volume: 25, wifi_postprocessing: true, wifi_eq_enabled: true, wifi_loudness: false,
            ble_captured: false, ble_input_code: 1, ble_sound_mode: 3, ble_tone_level: 0,
            ble_night_mode: false, ble_voice_enhance: false,
            ble_channels: BleChannelTrims {
                front: 3, center: 1, subwoofer: 1, rear: 2, side: 1,
                wide: 1, front_top: 3, height: 3, surround_state: 1,
            },
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct TakeoverStore {
    pub ble_addr: Option<u64>,
    pub ble_name: String,
    pub auto_takeover_bypass: bool,
    pub flatten_hw_channels_on_pc: bool,
    pub return_to_tv_on_stop: bool,
    pub preferred_tv_input: u8,
    pub takeover_active: bool,
    pub tv_snapshot: TvNativeSnapshot,
}

impl Default for TakeoverStore {
    fn default() -> Self {
        Self {
            ble_addr: Some(0xFF61_4615_4954), ble_name: "tcl_B14Q95K0_4954".into(),
            auto_takeover_bypass: true, flatten_hw_channels_on_pc: true,
            return_to_tv_on_stop: true, preferred_tv_input: 1,
            takeover_active: false, tv_snapshot: TvNativeSnapshot::default(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TakeoverOverview {
    pub store: TakeoverStore,
    pub ble: Option<BleHardwareStatus>,
    pub ble_error: Option<String>,
}

fn is_poisoned_flat_snapshot(snap: &TvNativeSnapshot) -> bool {
    snap.ble_sound_mode == 0 && snap.ble_channels == BleChannelTrims::default()
}

fn heal_snapshot_if_poisoned(store: &mut TakeoverStore) -> bool {
    if !is_poisoned_flat_snapshot(&store.tv_snapshot) {
        return false;
    }
    let def = TvNativeSnapshot::default();
    let tv_in = if (1..=7).contains(&store.preferred_tv_input) { store.preferred_tv_input } else { 1 };
    store.tv_snapshot.ble_input_code = tv_in;
    store.tv_snapshot.ble_sound_mode = def.ble_sound_mode;
    store.tv_snapshot.ble_tone_level = 0;
    store.tv_snapshot.ble_night_mode = false;
    store.tv_snapshot.ble_voice_enhance = false;
    store.tv_snapshot.ble_channels = def.ble_channels;
    store.tv_snapshot.wifi_postprocessing = true;
    store.tv_snapshot.wifi_eq_enabled = true;
    store.tv_snapshot.wifi_volume = store.tv_snapshot.wifi_volume.clamp(20, 45);
    true
}

pub fn load_store(dir: &Path) -> TakeoverStore {
    let mut store: TakeoverStore = fs::read_to_string(dir.join(SNAPSHOT_FILE))
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default();
    if heal_snapshot_if_poisoned(&mut store) {
        let _ = save_store(dir, &store);
    }
    if let Some(addr) = store.ble_addr {
        tcl_ble::set_cached_ble_addr(addr);
    }
    store
}

fn save_store(dir: &Path, store: &TakeoverStore) -> Result<(), String> {
    let _ = fs::create_dir_all(dir);
    let raw = serde_json::to_string_pretty(store).map_err(|e| e.to_string())?;
    fs::write(dir.join(SNAPSHOT_FILE), raw).map_err(|e| e.to_string())
}

fn parse_hex_addr(hex: &str) -> Option<u64> {
    u64::from_str_radix(hex.trim().trim_start_matches("0x"), 16).ok()
}

fn sync_tv_snapshot_from_ble(store: &mut TakeoverStore, ble: &BleHardwareStatus) {
    if let Some(addr) = parse_hex_addr(&ble.ble_addr_hex) {
        store.ble_addr = Some(addr);
    }
    if !ble.ble_name.is_empty() {
        store.ble_name = ble.ble_name.clone();
    }
    if !ble.status_valid || store.takeover_active {
        return;
    }
    // Never overwrite the TV native snapshot with PC Takeover's own flattened Wi-Fi bypass state!
    let is_pc_flat = ble.sound_mode_code == 0 && ble.channels == BleChannelTrims::default();
    if ble.input_code == 8 && is_pc_flat {
        return;
    }
    store.tv_snapshot.ble_captured = true;
    if (1..=7).contains(&ble.input_code) {
        store.preferred_tv_input = ble.input_code;
        store.tv_snapshot.ble_input_code = ble.input_code;
    }
    if !is_pc_flat {
        store.tv_snapshot.ble_sound_mode = ble.sound_mode_code;
        store.tv_snapshot.ble_tone_level = ble.tone_level;
        store.tv_snapshot.ble_night_mode = ble.night_mode;
        store.tv_snapshot.ble_voice_enhance = ble.voice_enhance;
        store.tv_snapshot.ble_channels = ble.channels;
    }
}

fn ensure_wifi_online_for_ble(ip: IpAddr) -> soundbar_control::SoundbarStatus {
    let sb = soundbar_control::query_full_status(ip);
    if sb.reachable && sb.power != "online" {
        let _ = soundbar_control::execute_command(ip, SoundbarCommand::SetPower { online: true });
        std::thread::sleep(std::time::Duration::from_millis(950));
        return soundbar_control::query_full_status(ip);
    }
    sb
}

fn finish_overview(store: TakeoverStore, ble_res: Result<BleHardwareStatus, String>) -> TakeoverOverview {
    match ble_res {
        Ok(ble) => TakeoverOverview { store, ble: Some(ble), ble_error: None },
        Err(e) => TakeoverOverview { store, ble: None, ble_error: Some(e) },
    }
}

pub fn query_overview(dir: &Path, ip: Option<IpAddr>, refresh_ble: bool) -> TakeoverOverview {
    let mut store = load_store(dir);
    if !refresh_ble {
        return TakeoverOverview { store, ble: None, ble_error: None };
    }
    if let Some(sb_ip) = ip {
        let _ = ensure_wifi_online_for_ble(sb_ip);
    }
    match tcl_ble::query_ble_status(store.ble_addr) {
        Ok(ble) => {
            sync_tv_snapshot_from_ble(&mut store, &ble);
            let _ = save_store(dir, &store);
            TakeoverOverview { store, ble: Some(ble), ble_error: None }
        }
        Err(e) => TakeoverOverview { store, ble: None, ble_error: Some(e) },
    }
}

pub fn enter_pc_takeover(dir: &Path, ip: IpAddr, pc_vol: i32, allow_full: bool) -> Result<TakeoverOverview, String> {
    let lock = STATE_LOCK.get_or_init(|| Mutex::new(()));
    let _guard = lock.lock().unwrap_or_else(|e| e.into_inner());
    let mut store = load_store(dir);
    let sb = soundbar_control::query_full_status(ip);

    if !store.takeover_active {
        if sb.reachable {
            store.tv_snapshot.wifi_postprocessing = sb.postprocessing;
            store.tv_snapshot.wifi_eq_enabled = sb.eq_enabled;
            store.tv_snapshot.wifi_loudness = sb.loudness;
            store.tv_snapshot.wifi_volume = sb.volume.clamp(5, 60);
        }
        if let Ok(ble_now) = tcl_ble::query_ble_status(store.ble_addr) {
            sync_tv_snapshot_from_ble(&mut store, &ble_now);
        }
    }
    if sb.reachable {
        let cap = if allow_full { 100 } else { soundbar_control::USER_MAX_HW_VOLUME };
        let _ = soundbar_control::execute_command(ip, SoundbarCommand::SetPostprocessing { enabled: false });
        let _ = soundbar_control::execute_command(ip, SoundbarCommand::SetEq { enabled: false });
        let _ = soundbar_control::execute_command(ip, SoundbarCommand::SetLoudness { enabled: false });
        let _ = soundbar_control::execute_command(ip, SoundbarCommand::SetVolume { volume: pc_vol.clamp(0, cap) });
    }
    // Wakeup happens strictly BEFORE RTSP RECORD; never toggle power (`0x06`) post-RECORD.
    let mut actions = vec![
        BleAction::SetMute(false), BleAction::SetSoundMode(0),
        BleAction::SetNightMode(false), BleAction::SetVoiceEnhance(false), BleAction::SetToneLevel(0),
    ];
    if store.flatten_hw_channels_on_pc {
        actions.push(BleAction::SetAllChannels(BleChannelTrims::default()));
    } else {
        actions.push(BleAction::SetChannelTrim { idx: 8, val: 0 });
    }
    let ble_res = tcl_ble::execute_ble_actions(store.ble_addr, &actions);
    store.takeover_active = true;
    save_store(dir, &store)?;
    Ok(finish_overview(store, ble_res))
}

pub fn release_to_tv_native(dir: &Path, ip: IpAddr, switch_to_tv_input: bool, allow_full: bool) -> Result<TakeoverOverview, String> {
    let _ = bump_takeover_epoch();
    let lock = STATE_LOCK.get_or_init(|| Mutex::new(()));
    let _guard = lock.lock().unwrap_or_else(|e| e.into_inner());
    let mut store = load_store(dir);
    let _ = heal_snapshot_if_poisoned(&mut store);
    let snap = store.tv_snapshot.clone();
    let cap = if allow_full { 100 } else { soundbar_control::USER_MAX_HW_VOLUME };

    let sb = ensure_wifi_online_for_ble(ip);
    if sb.reachable {
        let _ = soundbar_control::execute_command(ip, SoundbarCommand::SetPostprocessing { enabled: snap.wifi_postprocessing });
        let _ = soundbar_control::execute_command(ip, SoundbarCommand::SetEq { enabled: snap.wifi_eq_enabled });
        let _ = soundbar_control::execute_command(ip, SoundbarCommand::SetLoudness { enabled: snap.wifi_loudness });
        if switch_to_tv_input {
            let _ = soundbar_control::execute_command(ip, SoundbarCommand::SetVolume { volume: snap.wifi_volume.clamp(5, cap) });
        }
    }

    let mut actions = vec![
        BleAction::SetPower(true),
        BleAction::SetMute(false),
        BleAction::SetSoundMode(snap.ble_sound_mode),
        BleAction::SetToneLevel(snap.ble_tone_level),
        BleAction::SetNightMode(snap.ble_night_mode),
        BleAction::SetVoiceEnhance(snap.ble_voice_enhance),
        BleAction::SetAllChannels(snap.ble_channels),
    ];
    if switch_to_tv_input {
        let tv_in = if (1..=7).contains(&store.preferred_tv_input) { store.preferred_tv_input } else { 1 };
        actions.push(BleAction::SetInput(tv_in));
    }
    let ble_res = tcl_ble::execute_ble_actions(store.ble_addr, &actions);
    if ble_res.is_ok() || !switch_to_tv_input {
        store.takeover_active = false;
    }
    save_store(dir, &store)?;
    Ok(finish_overview(store, ble_res))
}

pub fn reset_to_factory_native(
    dir: &Path,
    ip: IpAddr,
    switch_to_tv_input: bool,
    allow_full: bool,
) -> Result<TakeoverOverview, String> {
    {
        let mut store = load_store(dir);
        let tv_in = if (1..=7).contains(&store.preferred_tv_input) { store.preferred_tv_input } else { 1 };
        store.tv_snapshot = TvNativeSnapshot {
            ble_input_code: tv_in,
            ble_captured: true,
            ..TvNativeSnapshot::default()
        };
        if !switch_to_tv_input {
            store.auto_takeover_bypass = false;
        }
        save_store(dir, &store)?;
    }
    release_to_tv_native(dir, ip, switch_to_tv_input, allow_full)
}

pub fn update_policy_and_sync_hw(
    dir: &Path,
    ip: IpAddr,
    patch: &Value,
    allow_full: bool,
    pc_vol: i32,
) -> Result<TakeoverStore, String> {
    let prev = load_store(dir);
    let store = update_policy(dir, patch)?;
    if prev.auto_takeover_bypass && !store.auto_takeover_bypass && prev.takeover_active {
        let _ = release_to_tv_native(dir, ip, false, allow_full);
        return Ok(load_store(dir));
    }
    if !prev.auto_takeover_bypass && store.auto_takeover_bypass && crate::multi_capture::is_streaming_active() {
        let _ = enter_pc_takeover(dir, ip, pc_vol, allow_full);
        return Ok(load_store(dir));
    }
    Ok(store)
}

pub fn update_policy(dir: &Path, patch: &Value) -> Result<TakeoverStore, String> {
    let mut store = load_store(dir);
    if let Some(v) = patch.get("auto_takeover_bypass").and_then(Value::as_bool) { store.auto_takeover_bypass = v; }
    if let Some(v) = patch.get("flatten_hw_channels_on_pc").and_then(Value::as_bool) { store.flatten_hw_channels_on_pc = v; }
    if let Some(v) = patch.get("return_to_tv_on_stop").and_then(Value::as_bool) { store.return_to_tv_on_stop = v; }
    if let Some(v) = patch.get("preferred_tv_input").and_then(Value::as_u64) {
        if (1..=7).contains(&(v as u8)) {
            store.preferred_tv_input = v as u8;
            store.tv_snapshot.ble_input_code = v as u8;
        }
    }
    if let Some(v) = patch.get("tv_volume").and_then(Value::as_i64) {
        store.tv_snapshot.wifi_volume = (v as i32).clamp(5, 80);
    }
    save_store(dir, &store)?;
    Ok(store)
}

pub fn apply_hardware_command(dir: &Path, ip: IpAddr, patch: &Value) -> Result<TakeoverOverview, String> {
    let _ = ensure_wifi_online_for_ble(ip);
    let mut store = load_store(dir);
    let mut actions: Vec<BleAction> = Vec::new();
    let mut switched_to_tv = false;

    actions.push(BleAction::SetPower(patch.get("power_on").and_then(Value::as_bool).unwrap_or(true)));
    if let Some(m) = patch.get("muted").and_then(Value::as_bool) { actions.push(BleAction::SetMute(m)); }
    if let Some(inp) = patch.get("input") {
        let code = inp.as_u64().map(|n| n as u8).or_else(|| inp.as_str().and_then(tcl_ble::parse_input_code))
            .ok_or_else(|| "无效输入源（支持 earc / hdmi1 / hdmi2 / optical / bt / usb）".to_string())?;
        actions.push(BleAction::SetInput(code));
        if (1..=7).contains(&code) {
            switched_to_tv = true;
            store.preferred_tv_input = code;
        }
    }
    if let Some(sm) = patch.get("sound_mode") {
        let code = sm.as_u64().map(|n| n as u8).or_else(|| sm.as_str().and_then(tcl_ble::parse_sound_mode))
            .ok_or_else(|| "无效硬件音效模式（支持 standard / movie / music / voice / game / sports / custom）".to_string())?;
        actions.push(BleAction::SetSoundMode(code));
    }
    if let Some(t) = patch.get("tone_level").and_then(Value::as_i64) { actions.push(BleAction::SetToneLevel(t as i8)); }
    if let Some(n) = patch.get("night_mode").and_then(Value::as_bool) { actions.push(BleAction::SetNightMode(n)); }
    if let Some(ve) = patch.get("voice_enhance").and_then(Value::as_bool) { actions.push(BleAction::SetVoiceEnhance(ve)); }
    if let Some(ch_obj) = patch.get("channels").and_then(Value::as_object) {
        for (k, v) in ch_obj {
            if let (Some(idx), Some(val)) = (tcl_ble::channel_idx_by_name(k), v.as_i64()) {
                actions.push(BleAction::SetChannelTrim { idx, val: val as i8 });
            }
        }
    }

    let ble = tcl_ble::execute_ble_actions(store.ble_addr, &actions)?;
    if switched_to_tv {
        store.takeover_active = false;
    }
    sync_tv_snapshot_from_ble(&mut store, &ble);
    save_store(dir, &store)?;
    Ok(TakeoverOverview { store, ble: Some(ble), ble_error: None })
}

/// Wakes the Q95K main amplifier MCU via BLE *before* AirPlay RTSP SETUP/RECORD if the MCU is in
/// standby (`status_valid && !power_on`), waiting ~1.3s for MCU boot so RTSP RECORD switches cleanly
/// to `input = 8 (Wi-Fi AirPlay)` instead of booting onto `HDMI eARC (1)`.
pub fn pre_snapshot_wifi_before_stream(dir: &Path, ip: IpAddr) {
    let _ = bump_takeover_epoch();
    let lock = STATE_LOCK.get_or_init(|| Mutex::new(()));
    let _guard = lock.lock().unwrap_or_else(|e| e.into_inner());
    let mut store = load_store(dir);

    if let Ok(ble_now) = tcl_ble::query_ble_status(store.ble_addr) {
        if store.auto_takeover_bypass && !store.takeover_active {
            sync_tv_snapshot_from_ble(&mut store, &ble_now);
        }
        if ble_now.status_valid && !ble_now.power_on {
            let _ = tcl_ble::execute_ble_actions(
                store.ble_addr,
                &[BleAction::SetPower(true), BleAction::SetMute(false)],
            );
            std::thread::sleep(std::time::Duration::from_millis(1350));
        }
    }

    if !store.auto_takeover_bypass || store.takeover_active {
        let _ = save_store(dir, &store);
        return;
    }
    let sb = soundbar_control::query_full_status(ip);
    if sb.reachable {
        store.tv_snapshot.wifi_postprocessing = sb.postprocessing;
        store.tv_snapshot.wifi_eq_enabled = sb.eq_enabled;
        store.tv_snapshot.wifi_loudness = sb.loudness;
        store.tv_snapshot.wifi_volume = sb.volume.clamp(5, 60);
    }
    let _ = save_store(dir, &store);
}

pub fn on_stream_starting_async(dir: PathBuf, ip: IpAddr) {
    let my_epoch = bump_takeover_epoch();
    let store = load_store(&dir);
    if !store.auto_takeover_bypass {
        return;
    }
    let cfg = settings::load_config(&dir);
    let pc_vol = cfg.saved_hw_volume.unwrap_or(soundbar_control::DEFAULT_HW_VOLUME);
    let allow_full = cfg.allow_full_volume;
    let _ = std::thread::Builder::new().name("diy-takeover-enter".into()).spawn(move || {
        // Called from `start_hot_switch_capture` (after RTSP RECORD); wait 550ms for SET_PARAMETER volume to settle.
        std::thread::sleep(std::time::Duration::from_millis(550));
        if !crate::multi_capture::is_streaming_active()
            || TAKEOVER_EPOCH.load(Ordering::SeqCst) != my_epoch
        {
            return;
        }
        if let Ok(res) = enter_pc_takeover(&dir, ip, pc_vol, allow_full) {
            if let Ok(val) = serde_json::to_value(&res) {
                crate::ai_api::emit_ui_event("diy://takeover-updated", &val);
            }
        }
    });
}

pub fn on_stream_stopped_async(dir: PathBuf, ip: IpAddr) {
    let stop_epoch = TAKEOVER_EPOCH.load(Ordering::SeqCst);
    let store = load_store(&dir);
    if !store.auto_takeover_bypass || !store.takeover_active {
        return;
    }
    let cfg = settings::load_config(&dir);
    let switch_tv = store.return_to_tv_on_stop;
    let allow_full = cfg.allow_full_volume;
    let _ = std::thread::Builder::new().name("diy-takeover-restore".into()).spawn(move || {
        // Debounce 650ms: if a reconnect / new stream starts right after stopping, abort TV HDMI restore
        // so we NEVER yank the soundbar away from Wi-Fi (8) onto HDMI eARC (1) mid-stream!
        std::thread::sleep(std::time::Duration::from_millis(650));
        if crate::multi_capture::is_streaming_active()
            || TAKEOVER_EPOCH.load(Ordering::SeqCst) != stop_epoch
        {
            return;
        }
        if let Ok(res) = release_to_tv_native(&dir, ip, switch_tv, allow_full) {
            if let Ok(val) = serde_json::to_value(&res) {
                crate::ai_api::emit_ui_event("diy://takeover-updated", &val);
            }
        }
    });
}

pub fn on_app_exit_sync(dir: &Path, ip: IpAddr) {
    let store = load_store(dir);
    if !store.auto_takeover_bypass || !store.takeover_active {
        return;
    }
    let cfg = settings::load_config(dir);
    let _ = release_to_tv_native(dir, ip, store.return_to_tv_on_stop, cfg.allow_full_volume);
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn policy_persists_and_heals_poisoned_flat_snapshot() {
        let tmp = std::env::temp_dir().join("airsend-takeover-test");
        let _ = fs::remove_dir_all(&tmp);
        let updated = update_policy(&tmp, &json!({ "return_to_tv_on_stop": false, "preferred_tv_input": 6, "tv_volume": 32 })).unwrap();
        assert!(!updated.return_to_tv_on_stop);
        assert_eq!(updated.preferred_tv_input, 6);
        assert_eq!(load_store(&tmp).tv_snapshot.wifi_volume, 32);

        let mut poisoned = load_store(&tmp);
        poisoned.tv_snapshot.ble_sound_mode = 0;
        poisoned.tv_snapshot.ble_night_mode = true;
        poisoned.tv_snapshot.ble_channels = BleChannelTrims::default();
        save_store(&tmp, &poisoned).unwrap();
        let healed = load_store(&tmp);
        assert_eq!(healed.tv_snapshot.ble_sound_mode, 3);
        assert!(!healed.tv_snapshot.ble_night_mode);
        assert_eq!(healed.tv_snapshot.ble_channels.surround_state, 1);
        let _ = fs::remove_dir_all(&tmp);
    }
}
