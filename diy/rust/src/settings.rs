//! Audio routing configuration and persistence (`diy-routing.json`).
//!
//! Supports three live-switchable modes:
//! - `SystemAll`: stream all Windows audio on the selected output endpoint.
//! - `SelectedApps`: stream ONLY the checked apps (1 or N apps mixed together, e.g. QQMusic + Chrome).
//! - `ExcludeApps`: stream all Windows audio EXCEPT noisy apps (e.g. WeChat / DingTalk notifications).

use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum RoutingMode {
    #[default]
    SystemAll,
    SelectedApps,
    ExcludeApps,
}

/// Which speakers play while streaming: soundbar only (PC muted) or PC + soundbar in sync.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum LocalOutput {
    #[default]
    SoundbarOnly,
    Sync,
}

pub const DEFAULT_SYNC_DELAY_MS: u32 = 225;
pub const MAX_SYNC_DELAY_MS: u32 = 2000;
pub const DEFAULT_SYNC_OFFSET_MS: i32 = -95;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AppTarget {
    /// Lowercase executable file name, e.g. `qqmusic.exe` (survives app version updates).
    pub exe_name: String,
    /// Friendly label shown in UI, e.g. `QQ 音乐`.
    pub display_name: String,
    /// Optional last known full path.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_path: Option<String>,
}

impl AppTarget {
    pub fn from_exe_or_path(raw: &str, custom_label: Option<&str>) -> Self {
        let exe_name = extract_exe_name(raw);
        let display_name = custom_label
            .filter(|s| !s.trim().is_empty())
            .map(ToOwned::to_owned)
            .unwrap_or_else(|| friendly_app_name(&exe_name));
        let last_path = (raw.contains('\\') || raw.contains('/')).then(|| raw.to_string());
        Self {
            exe_name,
            display_name,
            last_path,
        }
    }

    pub fn matches_process_path(&self, process_path: &str) -> bool {
        let candidate_exe = extract_exe_name(process_path);
        if !self.exe_name.is_empty() && candidate_exe == self.exe_name {
            return true;
        }
        self.last_path
            .as_deref()
            .is_some_and(|p| p.eq_ignore_ascii_case(process_path))
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct DiyRoutingConfig {
    pub mode: RoutingMode,
    pub selected_apps: Vec<AppTarget>,
    pub excluded_apps: Vec<AppTarget>,
    /// Ultra-low local buffer (8 ms startup / 32 ms max) for unobstructed LAN environments.
    pub ultra_low_local_buffer: bool,
    /// Optional WASAPI output endpoint id used when `mode == SystemAll`.
    pub system_device_id: Option<String>,
    /// Soundbar only, or PC speakers delayed to play in sync with the soundbar.
    pub local_output: LocalOutput,
    /// When `true` in `Sync` mode, never mutes `FxSound` / native Windows enhancer (keeps 100% of FxSound's live tuning).
    #[serde(default)]
    pub preserve_native_fx: bool,
    /// How long PC speakers are delayed in `Sync` mode (`0..=2000` ms).
    pub sync_delay_ms: u32,
    /// Automatically adjust `sync_delay_ms` when AirPlay `latency_ms` changes.
    #[serde(default = "default_true")]
    pub auto_sync_track: bool,
    /// Calibrated acoustic delta (`sync_delay_ms - airplay_latency_ms`), e.g. `-95` ms for Bluetooth PC speakers.
    #[serde(default = "default_sync_offset")]
    pub sync_offset_ms: i32,
    /// True once auto-calibrated or manually adjusted by the user.
    pub sync_calibrated: bool,
    /// Optional preferred microphone endpoint id for acoustic auto-calibration.
    pub calibration_mic_id: Option<String>,
    /// Remembered soundbar hardware volume (`0..=60` by default, or `0..=100` when `allow_full_volume` is enabled).
    pub saved_hw_volume: Option<i32>,
    /// Allow adjusting soundbar volume above the default 60% safety cap up to 100%.
    pub allow_full_volume: bool,
    /// Real-time 10-band digital equalizer & preamp settings for the wireless soundbar.
    pub software_eq: crate::dsp_eq::SoftwareEqConfig,
    /// How the PC local DAC (e.g. `QCC3095-HIFI Audio`) is tuned during Sync playback (`bypass_pc` / `shared` / `independent_pc`).
    #[serde(default)]
    pub pc_eq_mode: crate::pc_dsp::PcEqMode,
    /// Dedicated independent 10-band digital equalizer specifically for the PC local DAC (`QCC3095-HIFI Audio`).
    #[serde(default)]
    pub pc_software_eq: crate::dsp_eq::SoftwareEqConfig,
    /// Wireless ALAC audio quality & weak-Wi-Fi packet-size adaptive tier.
    #[serde(default)]
    pub stream_quality: crate::stream_quality::StreamQualityMode,
    /// Independent per-unit faders & mutes for Soundbar sub-speakers (FL / Center / FR / Subwoofer / Rear Surround).
    #[serde(default)]
    pub speaker_channels: crate::speaker_channels::SpeakerChannelsConfig,
}

fn default_true() -> bool {
    true
}

fn default_sync_offset() -> i32 {
    DEFAULT_SYNC_OFFSET_MS
}

impl Default for DiyRoutingConfig {
    fn default() -> Self {
        Self {
            mode: RoutingMode::SystemAll,
            selected_apps: vec![AppTarget::from_exe_or_path("QQMusic.exe", Some("QQ 音乐"))],
            excluded_apps: vec![
                AppTarget::from_exe_or_path("WeChat.exe", Some("微信")),
                AppTarget::from_exe_or_path("Weixin.exe", Some("微信新版")),
            ],
            ultra_low_local_buffer: true,
            system_device_id: None,
            local_output: LocalOutput::SoundbarOnly,
            preserve_native_fx: false,
            sync_delay_ms: DEFAULT_SYNC_DELAY_MS,
            auto_sync_track: true,
            sync_offset_ms: DEFAULT_SYNC_OFFSET_MS,
            sync_calibrated: false,
            calibration_mic_id: None,
            saved_hw_volume: Some(20),
            allow_full_volume: false,
            software_eq: crate::dsp_eq::SoftwareEqConfig::default(),
            pc_eq_mode: crate::pc_dsp::PcEqMode::BypassPc,
            pc_software_eq: crate::dsp_eq::SoftwareEqConfig::default(),
            stream_quality: crate::stream_quality::StreamQualityMode::Lossless,
            speaker_channels: crate::speaker_channels::SpeakerChannelsConfig::default(),
        }
    }
}

impl DiyRoutingConfig {
    pub fn normalized(mut self) -> Self {
        self.selected_apps = dedup_targets(self.selected_apps);
        self.excluded_apps = dedup_targets(self.excluded_apps);
        if !self.sync_calibrated && self.sync_delay_ms == 100 {
            self.sync_delay_ms = DEFAULT_SYNC_DELAY_MS;
        }
        self.sync_delay_ms = self.sync_delay_ms.min(MAX_SYNC_DELAY_MS);
        self.sync_offset_ms = self.sync_offset_ms.clamp(-2000, 2000);
        let cap = if self.allow_full_volume { 100 } else { 60 };
        self.saved_hw_volume = Some(self.saved_hw_volume.unwrap_or(20).clamp(0, cap));
        self.software_eq = self.software_eq.normalized();
        self.pc_software_eq = self.pc_software_eq.normalized();
        self.speaker_channels = self.speaker_channels.normalized();
        self
    }
}

fn dedup_targets(items: Vec<AppTarget>) -> Vec<AppTarget> {
    let mut out: Vec<AppTarget> = Vec::new();
    for mut item in items {
        item.exe_name = extract_exe_name(
            item.last_path
                .as_deref()
                .filter(|_| item.exe_name.is_empty())
                .unwrap_or(&item.exe_name),
        );
        if item.exe_name.is_empty() {
            continue;
        }
        if item.display_name.trim().is_empty() {
            item.display_name = friendly_app_name(&item.exe_name);
        }
        if let Some(existing) = out.iter_mut().find(|x| x.exe_name == item.exe_name) {
            if item.last_path.is_some() {
                existing.last_path = item.last_path;
            }
        } else {
            out.push(item);
        }
    }
    out
}

pub fn extract_exe_name(path_or_name: &str) -> String {
    let trimmed = path_or_name.trim();
    let base = trimmed
        .rsplit(['\\', '/'])
        .next()
        .unwrap_or(trimmed)
        .to_ascii_lowercase();
    if base.is_empty() {
        String::new()
    } else if base.ends_with(".exe") {
        base
    } else {
        format!("{base}.exe")
    }
}

pub fn friendly_app_name(exe_lower: &str) -> String {
    match exe_lower {
        "qqmusic.exe" => "QQ 音乐".into(),
        "cloudmusic.exe" => "网易云音乐".into(),
        "kugou.exe" => "酷狗音乐".into(),
        "kuwomusic.exe" => "酷我音乐".into(),
        "applemusic.exe" => "Apple Music".into(),
        "spotify.exe" => "Spotify".into(),
        "foobar2000.exe" => "foobar2000".into(),
        "potplayermini64.exe" | "potplayermini.exe" | "potplayer.exe" => "PotPlayer".into(),
        "vlc.exe" => "VLC 播放器".into(),
        "mpv.exe" => "mpv 播放器".into(),
        "bilibili.exe" => "哔哩哔哩".into(),
        "chrome.exe" => "Google Chrome".into(),
        "msedge.exe" => "Microsoft Edge".into(),
        "firefox.exe" => "Firefox".into(),
        "wechat.exe" | "weixin.exe" => "微信".into(),
        "wxwork.exe" => "企业微信".into(),
        "dingtalk.exe" => "钉钉".into(),
        "qq.exe" => "QQ".into(),
        _ => exe_lower.strip_suffix(".exe").unwrap_or(exe_lower).to_string(),
    }
}

static CONFIG_CACHE: OnceLock<Mutex<Option<DiyRoutingConfig>>> = OnceLock::new();

fn config_file(dir: &Path) -> PathBuf {
    dir.join("diy-routing.json")
}

pub fn load_config(dir: &Path) -> DiyRoutingConfig {
    let cache = CONFIG_CACHE.get_or_init(|| Mutex::new(None));
    if let Ok(guard) = cache.lock() {
        if let Some(cfg) = guard.clone() {
            return cfg;
        }
    }
    let path = config_file(dir);
    let loaded = fs::read_to_string(&path)
        .ok()
        .and_then(|raw| serde_json::from_str::<DiyRoutingConfig>(&raw).ok())
        .unwrap_or_default()
        .normalized();
    if let Ok(mut guard) = cache.lock() {
        *guard = Some(loaded.clone());
    }
    loaded
}

pub fn save_config(dir: &Path, cfg: DiyRoutingConfig) -> Result<DiyRoutingConfig, String> {
    let normalized = cfg.normalized();
    fs::create_dir_all(dir).map_err(|e| format!("create config dir: {e}"))?;
    let path = config_file(dir);
    let tmp = dir.join("diy-routing.json.tmp");
    let json = serde_json::to_string_pretty(&normalized).map_err(|e| e.to_string())?;
    fs::write(&tmp, json).map_err(|e| format!("write temp config: {e}"))?;
    fs::rename(&tmp, &path).map_err(|e| format!("commit config: {e}"))?;
    let cache = CONFIG_CACHE.get_or_init(|| Mutex::new(None));
    if let Ok(mut guard) = cache.lock() {
        *guard = Some(normalized.clone());
    }
    Ok(normalized)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn matches_app_across_versioned_install_directories() {
        let target = AppTarget::from_exe_or_path(
            r"C:\Program Files\Tencent\QQMusic\19.51.0\QQMusic.exe",
            None,
        );
        assert_eq!(target.exe_name, "qqmusic.exe");
        assert_eq!(target.display_name, "QQ 音乐");
        assert!(target.matches_process_path(r"D:\Apps\QQMusic\20.1.0\qqmusic.exe"));
        assert!(!target.matches_process_path(r"C:\Program Files\WeChat\WeChat.exe"));
    }
}
