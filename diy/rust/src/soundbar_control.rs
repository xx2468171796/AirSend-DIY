//! Direct LAN controller for StreamUnlimited StreamSDK soundbars (TCL Q95K / Q85H / B&O).
//!
//! Talks directly to `http://<ip>:8080/api/getData` and `POST /api/setData` over raw TCP/HTTP
//! with zero external HTTP crate dependencies and <5 ms LAN round-trip latency.

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::io::{Read, Write};
use std::net::{IpAddr, SocketAddr, TcpStream};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

const NSDK_PORT: u16 = 8080;
const IO_TIMEOUT: Duration = Duration::from_millis(1200);
static VOL_GUARD_EPOCH: AtomicU64 = AtomicU64::new(1);

pub fn bump_volume_guard_epoch() -> u64 {
    VOL_GUARD_EPOCH.fetch_add(1, Ordering::SeqCst) + 1
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SoundbarStatus {
    pub ip: String,
    pub reachable: bool,
    pub model: String,
    /// `"online"` or `"networkStandby"`
    pub power: String,
    /// Hardware master volume `0..=100` (matches front LED display)
    pub volume: i32,
    pub max_volume: i32,
    pub muted: bool,
    /// Bass `-10.0 ..= 10.0` dB (step 0.5)
    pub bass: f64,
    /// Treble `-10.0 ..= 10.0` dB (step 0.5)
    pub treble: f64,
    /// Balance `-10.0 ..= 10.0`
    pub balance: f64,
    pub loudness: bool,
    pub eq_enabled: bool,
    pub postprocessing: bool,
    /// Front LED brightness: `0` (Off), `25` (Low), `50` (Med), `100` (High)
    pub display_brightness: i32,
    pub standby_display: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "cmd", rename_all = "snake_case")]
pub enum SoundbarCommand {
    SetPower { online: bool },
    SetVolume { volume: i32 },
    StepVolume { delta: i32 },
    SetMute { muted: bool },
    SetBass { bass: f64 },
    SetTreble { treble: f64 },
    SetBalance { balance: f64 },
    SetLoudness { enabled: bool },
    SetEq { enabled: bool },
    SetPostprocessing { enabled: bool },
    SetDisplayBrightness { brightness: i32 },
    SetStandbyDisplay { enabled: bool },
    SetMaxVolume { max_volume: i32 },
    MediaTransport { action: String },
}

fn http_request(ip: IpAddr, method: &str, path_and_query: &str, body: Option<&str>) -> Result<String, String> {
    let addr = SocketAddr::new(ip, NSDK_PORT);
    let mut stream = TcpStream::connect_timeout(&addr, IO_TIMEOUT)
        .map_err(|e| format!("connect {addr}: {e}"))?;
    let _ = stream.set_read_timeout(Some(IO_TIMEOUT));
    let _ = stream.set_write_timeout(Some(IO_TIMEOUT));

    let payload = body.unwrap_or("");
    let req = if method == "POST" {
        format!(
            "POST {path_and_query} HTTP/1.1\r\nHost: {ip}:{NSDK_PORT}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{payload}",
            payload.len()
        )
    } else {
        format!(
            "GET {path_and_query} HTTP/1.1\r\nHost: {ip}:{NSDK_PORT}\r\nConnection: close\r\n\r\n"
        )
    };
    stream.write_all(req.as_bytes()).map_err(|e| format!("write: {e}"))?;

    let mut raw = Vec::with_capacity(2048);
    stream.read_to_end(&mut raw).map_err(|e| format!("read: {e}"))?;
    let text = String::from_utf8_lossy(&raw);
    let (headers, rest) = text.split_once("\r\n\r\n").ok_or_else(|| "malformed HTTP response".to_string())?;
    let status_ok = headers.lines().next().is_some_and(|l| l.contains(" 200 "));
    let decoded_body = if headers.to_ascii_lowercase().contains("transfer-encoding: chunked") {
        decode_chunked(rest)
    } else {
        rest.to_string()
    };
    if !status_ok {
        return Err(format!("HTTP error from soundbar: {headers} | {decoded_body}"));
    }
    Ok(decoded_body)
}

fn decode_chunked(mut input: &str) -> String {
    let mut out = String::new();
    while let Some((len_hex, after_len)) = input.split_once("\r\n") {
        let trimmed = len_hex.split(';').next().unwrap_or("").trim();
        let Ok(size) = usize::from_str_radix(trimmed, 16) else {
            break;
        };
        if size == 0 {
            break;
        }
        if after_len.len() < size {
            out.push_str(after_len);
            break;
        }
        out.push_str(&after_len[..size]);
        input = after_len[size..].strip_prefix("\r\n").unwrap_or(&after_len[size..]);
    }
    out
}

fn percent_encode(s: &str) -> String {
    let mut out = String::with_capacity(s.len() + 8);
    for b in s.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

pub fn nsdk_get_value(ip: IpAddr, node_path: &str) -> Result<Value, String> {
    let query = format!("/api/getData?path={}&roles=value", percent_encode(node_path));
    let body = http_request(ip, "GET", &query, None)?;
    let parsed: Value = serde_json::from_str(&body).map_err(|e| format!("parse {node_path}: {e}"))?;
    Ok(parsed.as_array().and_then(|a| a.first().cloned()).unwrap_or(parsed))
}

pub fn nsdk_set_value(ip: IpAddr, node_path: &str, role: &str, value: Value) -> Result<(), String> {
    let payload = serde_json::to_string(&json!({
        "path": node_path,
        "role": role,
        "value": value,
    }))
    .map_err(|e| e.to_string())?;
    http_request(ip, "POST", "/api/setData", Some(&payload)).map(|_| ())
}

/// Comfortable default hardware volume (20 %) when no remembered volume exists yet.
pub const DEFAULT_HW_VOLUME: i32 = 20;
/// The owner never listens above 60 % on the soundbar; anything above is clamped.
pub const USER_MAX_HW_VOLUME: i32 = 60;

fn read_i32_node(ip: IpAddr, node: &str) -> Option<i32> {
    nsdk_get_value(ip, node)
        .ok()
        .and_then(|v| v.get("i32_").and_then(Value::as_i64))
        .map(|v| v as i32)
}

fn set_hw_volume(ip: IpAddr, vol: i32) -> Result<(), String> {
    nsdk_set_value(ip, "player:volume", "value", json!({ "type": "i32_", "i32_": vol }))
}

/// Converts a desired Q95K hardware volume into the AirPlay linear scalar (`0.0..=1.0`)
/// whose `20 * log10(v)` dB value maps back onto `vol` under TCL Q95K's measured `-24 dB .. 0 dB -> 0 .. 100` curve
/// (previously `-30 dB` sent `-23.7 dB` for `21%`, which Q95K mapped to `player:volume = 1%`!).
pub fn airplay_scalar_for_hw_volume_capped(vol: i32, cap: i32) -> f32 {
    let clamped = vol.clamp(0, cap.clamp(1, 100));
    if clamped <= 0 {
        return 0.0;
    }
    let target_db = -24.0_f32 * (1.0 - (clamped as f32 / 100.0));
    10.0_f32.powf(target_db / 20.0).clamp(0.001, 1.0)
}

pub fn airplay_scalar_for_hw_volume(vol: i32) -> f32 {
    airplay_scalar_for_hw_volume_capped(vol, USER_MAX_HW_VOLUME)
}

/// Picks the hardware volume to apply on connect: prefers the user's remembered volume,
/// falling back to `DEFAULT_HW_VOLUME` (20 %), never exceeding `user_cap` or `maxVolume`.
pub fn pick_stream_volume_with_cap(remembered: Option<i32>, max_volume: i32, allow_full: bool) -> i32 {
    let user_cap = if allow_full { 100 } else { USER_MAX_HW_VOLUME };
    let cap = user_cap.min(max_volume.max(1));
    match remembered {
        Some(v) if (0..=user_cap).contains(&v) => v.min(cap),
        _ => DEFAULT_HW_VOLUME.min(cap),
    }
}

pub fn pick_stream_volume(remembered: Option<i32>, max_volume: i32) -> i32 {
    pick_stream_volume_with_cap(remembered, max_volume, false)
}

/// Wakes the soundbar and applies the remembered (or 20 % default) hardware volume before AirPlay starts.
///
/// Also returns the exact inverse-dB AirPlay scalar so RTSP `SET_PARAMETER volume` lands on the
/// exact same hardware volume instead of jumping to ~80 %.
pub fn ensure_awake_for_streaming_with_cap(
    ip: IpAddr,
    remembered_vol: Option<i32>,
    allow_full: bool,
) -> Option<f32> {
    let power_val = nsdk_get_value(ip, "powermanager:target").ok()?;
    let target = power_val
        .get("powerTarget")
        .and_then(|p| p.get("target"))
        .and_then(Value::as_str)
        .unwrap_or("");
    if target != "online" {
        tracing::info!(%ip, previous_state = target, "Waking StreamSDK soundbar from standby");
        let _ = nsdk_set_value(ip, "powermanager:goOnline", "activate", json!(true));
        std::thread::sleep(Duration::from_millis(350));
    }
    let max_volume = read_i32_node(ip, "player:maxVolume").unwrap_or(100).max(1);
    let current = read_i32_node(ip, "player:volume");
    let vol = pick_stream_volume_with_cap(remembered_vol, max_volume, allow_full);
    if current != Some(vol) {
        let _ = set_hw_volume(ip, vol);
    }
    let user_cap = if allow_full { 100 } else { USER_MAX_HW_VOLUME };
    let ap_scalar = airplay_scalar_for_hw_volume_capped(vol, user_cap);
    tracing::info!(%ip, ?current, ?remembered_vol, vol, max_volume, ap_scalar, "Soundbar hardware volume prepared for streaming");
    Some(ap_scalar)
}

/// Anchors hardware volume restoration strictly *after* AirPlay RTSP `RECORD` and `SET_PARAMETER volume`
/// actually start (called from `start_hot_switch_capture`), so slow `connect_pair` handshakes (2.5s..5s)
/// never outlast the volume guard! Cancels immediately if the user manually changes volume or stops streaming.
pub fn enforce_volume_after_stream_live(ip: IpAddr, remembered_vol: Option<i32>, allow_full: bool) {
    let my_epoch = bump_volume_guard_epoch();
    std::thread::spawn(move || {
        let max_volume = read_i32_node(ip, "player:maxVolume").unwrap_or(100).max(1);
        let vol = pick_stream_volume_with_cap(remembered_vol, max_volume, allow_full);
        for wait_ms in [180u64, 420, 800, 1200] {
            std::thread::sleep(Duration::from_millis(wait_ms));
            if !crate::multi_capture::is_streaming_active()
                || VOL_GUARD_EPOCH.load(Ordering::SeqCst) != my_epoch
            {
                return;
            }
            if read_i32_node(ip, "player:volume").is_some_and(|now| (now - vol).abs() >= 2) {
                let _ = set_hw_volume(ip, vol);
            }
        }
    });
}

pub fn ensure_awake_for_streaming(ip: IpAddr, remembered_vol: Option<i32>) -> Option<f32> {
    ensure_awake_for_streaming_with_cap(ip, remembered_vol, false)
}

pub fn query_full_status(ip: IpAddr) -> SoundbarStatus {
    let power_res = nsdk_get_value(ip, "powermanager:target");
    if power_res.is_err() {
        return SoundbarStatus {
            ip: ip.to_string(),
            reachable: false,
            model: "TCL Soundbar".into(),
            power: "offline".into(),
            volume: 0,
            max_volume: 100,
            muted: false,
            bass: 0.0,
            treble: 0.0,
            balance: 0.0,
            loudness: false,
            eq_enabled: true,
            postprocessing: true,
            display_brightness: 100,
            standby_display: true,
        };
    }

    let power = power_res
        .ok()
        .and_then(|v| v.get("powerTarget")?.get("target")?.as_str().map(ToOwned::to_owned))
        .unwrap_or_else(|| "online".into());
    let read_i32 = |path: &str, def: i32| -> i32 {
        nsdk_get_value(ip, path)
            .ok()
            .and_then(|v| v.get("i32_")?.as_i64())
            .map(|n| n as i32)
            .unwrap_or(def)
    };
    let read_f64 = |path: &str, def: f64| -> f64 {
        nsdk_get_value(ip, path)
            .ok()
            .and_then(|v| v.get("double_").and_then(Value::as_f64).or_else(|| v.get("i32_")?.as_f64()))
            .unwrap_or(def)
    };
    let read_bool = |path: &str, def: bool| -> bool {
        nsdk_get_value(ip, path)
            .ok()
            .and_then(|v| v.get("bool_")?.as_bool())
            .unwrap_or(def)
    };
    let model = nsdk_get_value(ip, "settings:/system/modelName")
        .ok()
        .and_then(|v| v.get("string_")?.as_str().map(ToOwned::to_owned))
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "Q95K".into());

    SoundbarStatus {
        ip: ip.to_string(),
        reachable: true,
        model: format!("TCL {model}"),
        power,
        volume: read_i32("player:volume", 25),
        max_volume: read_i32("player:maxVolume", 100),
        muted: read_bool("settings:/mediaPlayer/mute", false),
        bass: read_f64("settings:/mediaPlayer/bass", 0.0),
        treble: read_f64("settings:/mediaPlayer/treble", 0.0),
        balance: read_f64("settings:/mediaPlayer/balance", 0.0),
        loudness: read_bool("settings:/mediaPlayer/loudness", false),
        eq_enabled: read_bool("settings:/mediaPlayer/equalizerOnOff", true),
        postprocessing: read_bool("settings:/mediaPlayer/postprocessing", true),
        display_brightness: read_i32("settings:/ui/displayBrightness", 100),
        standby_display: read_bool("settings:/ui/standbyScreenEnable", true),
    }
}

pub fn execute_command(ip: IpAddr, cmd: SoundbarCommand) -> Result<SoundbarStatus, String> {
    let clamp_tone = |v: f64| ((v.clamp(-10.0, 10.0) * 2.0).round()) / 2.0;
    match cmd {
        SoundbarCommand::SetPower { online } => {
            if online {
                let _ = ensure_awake_for_streaming(ip, None);
            } else {
                nsdk_set_value(ip, "powermanager:goNetworkStandby", "activate", json!(true))?;
            }
        }
        SoundbarCommand::SetVolume { volume } => {
            let _ = bump_volume_guard_epoch();
            let v = volume.clamp(0, 100);
            let cur_max = read_i32_node(ip, "player:maxVolume").unwrap_or(100).clamp(1, 100);
            if v > cur_max {
                let raised = v.max(USER_MAX_HW_VOLUME).clamp(20, 100);
                let _ = nsdk_set_value(ip, "player:maxVolume", "value", json!({ "type": "i32_", "i32_": raised }));
            }
            nsdk_set_value(ip, "player:volume", "value", json!({ "type": "i32_", "i32_": v }))?;
            let _ = nsdk_set_value(ip, "settings:/mediaPlayer/volume", "value", json!({ "type": "i32_", "i32_": v }));
        }
        SoundbarCommand::StepVolume { delta } => {
            let _ = bump_volume_guard_epoch();
            let cur = read_i32_node(ip, "player:volume").unwrap_or(20);
            let next = (cur + delta).clamp(0, 100);
            let cur_max = read_i32_node(ip, "player:maxVolume").unwrap_or(100).clamp(1, 100);
            if next > cur_max {
                let raised = next.max(USER_MAX_HW_VOLUME).clamp(20, 100);
                let _ = nsdk_set_value(ip, "player:maxVolume", "value", json!({ "type": "i32_", "i32_": raised }));
            }
            nsdk_set_value(ip, "player:volume", "value", json!({ "type": "i32_", "i32_": next }))?;
            let _ = nsdk_set_value(ip, "settings:/mediaPlayer/volume", "value", json!({ "type": "i32_", "i32_": next }));
        }
        SoundbarCommand::SetMute { muted } => {
            crate::dsp_eq::set_soundbar_muted(muted);
            nsdk_set_value(ip, "settings:/mediaPlayer/mute", "value", json!({ "type": "bool_", "bool_": muted }))?;
        }
        SoundbarCommand::SetBass { bass } => {
            let b = clamp_tone(bass);
            nsdk_set_value(ip, "settings:/mediaPlayer/bass", "value", json!({ "type": "double_", "double_": b }))?;
        }
        SoundbarCommand::SetTreble { treble } => {
            let t = clamp_tone(treble);
            nsdk_set_value(ip, "settings:/mediaPlayer/treble", "value", json!({ "type": "double_", "double_": t }))?;
        }
        SoundbarCommand::SetBalance { balance } => {
            let bal = clamp_tone(balance);
            nsdk_set_value(ip, "settings:/mediaPlayer/balance", "value", json!({ "type": "double_", "double_": bal }))?;
        }
        SoundbarCommand::SetLoudness { enabled } => {
            nsdk_set_value(ip, "settings:/mediaPlayer/loudness", "value", json!({ "type": "bool_", "bool_": enabled }))?;
        }
        SoundbarCommand::SetEq { enabled } => {
            nsdk_set_value(ip, "settings:/mediaPlayer/equalizerOnOff", "value", json!({ "type": "bool_", "bool_": enabled }))?;
        }
        SoundbarCommand::SetPostprocessing { enabled } => {
            nsdk_set_value(ip, "settings:/mediaPlayer/postprocessing", "value", json!({ "type": "bool_", "bool_": enabled }))?;
        }
        SoundbarCommand::SetDisplayBrightness { brightness } => {
            let b = match brightness {
                0 => 0,
                1..=35 => 25,
                36..=75 => 50,
                _ => 100,
            };
            nsdk_set_value(ip, "settings:/ui/displayBrightness", "value", json!({ "type": "i32_", "i32_": b }))?;
        }
        SoundbarCommand::SetStandbyDisplay { enabled } => {
            nsdk_set_value(ip, "settings:/ui/standbyScreenEnable", "value", json!({ "type": "bool_", "bool_": enabled }))?;
        }
        SoundbarCommand::SetMaxVolume { max_volume } => {
            let m = max_volume.clamp(20, 100);
            nsdk_set_value(ip, "player:maxVolume", "value", json!({ "type": "i32_", "i32_": m }))?;
        }
        SoundbarCommand::MediaTransport { action } => {
            nsdk_set_value(ip, "player:player/control", "activate", json!({ "control": action }))?;
        }
    }
    Ok(query_full_status(ip))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stream_volume_defaults_to_20_remembers_user_choice_and_inverts_airplay_db() {
        assert_eq!(pick_stream_volume(None, 55), 20);
        assert_eq!(pick_stream_volume(Some(80), 100), 20);
        assert_eq!(pick_stream_volume(Some(20), 55), 20);
        assert_eq!(pick_stream_volume(Some(35), 100), 35);
        assert_eq!(pick_stream_volume(Some(58), 55), 55);
        assert_eq!(pick_stream_volume(None, 15), 15);

        for target in [10, 20, 25, 35, 55, 60] {
            let scalar = airplay_scalar_for_hw_volume(target);
            let db = 20.0 * scalar.log10();
            let q95k_mapped = ((24.0 + db) / 24.0 * 100.0).round() as i32;
            assert_eq!(q95k_mapped, target);
        }
    }
}

#[cfg(test)]
mod http_tests {
    use super::*;

    #[test]
    fn chunked_decoder_reassembles_http_payloads() {
        let raw = "4\r\n{\"a\"\r\n6\r\n:true}\r\n0\r\n\r\n";
        assert_eq!(decode_chunked(raw), "{\"a\":true}");
    }
}
