//! Localhost AI Monitoring & Direct Fine-Tuning HTTP JSON API (`127.0.0.1:18960`, `ai_api.rs`).
//!
//! Gives any local AI agent (Claude Code, Codex, Cursor, Antigravity, Python, `curl`, or
//! `node diy/ai-ctl.mjs`) direct real-time read/write access to:
//! - `GET  /api/help`    : Self-describing AI schema, parameter ranges & example commands
//! - `GET  /api/monitor` : Real-time 10-band spectrum (`dBFS`), RMS/Peak, limiter reduction, AI acoustic diagnosis & full state
//! - `POST /api/tuning`  : Partial patch for 10-band `0.1dB` EQ (`bands_10_db` or `band_hz` map), clarity, warmth, DRC, subsonic, bass, treble, width
//! - `POST /api/channels`: Partial patch for 5 speaker-channel levels/mutes + LR4 subwoofer crossover (`60..180Hz`)
//! - `POST /api/action`  : Direct gateway to any `diy_dispatch` action (volume, sync delay, mic auto-calibrate, app routing, stream quality)

use crate::dsp_eq::{self, SoftwareEqConfig};
use crate::dsp_telemetry;
use crate::guard;
use crate::hooks;
use crate::multi_capture;
use crate::settings;
use crate::speaker_channels::SpeakerChannelsConfig;
use serde_json::{json, Value};
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::{
    atomic::{AtomicBool, AtomicU16, Ordering},
    Arc, Mutex, OnceLock,
};
use std::thread;
use std::time::Duration;

pub const DEFAULT_AI_API_PORT: u16 = 18960;

type UiEventCallback = Arc<dyn Fn(&str, &Value) + Send + Sync + 'static>;

static SERVER_STARTED: AtomicBool = AtomicBool::new(false);
static BOUND_PORT: AtomicU16 = AtomicU16::new(DEFAULT_AI_API_PORT);
static UI_NOTIFY: OnceLock<Mutex<Option<UiEventCallback>>> = OnceLock::new();

pub fn current_port() -> u16 {
    BOUND_PORT.load(Ordering::Relaxed)
}

pub fn register_ui_notifier(cb: UiEventCallback) {
    let slot = UI_NOTIFY.get_or_init(|| Mutex::new(None));
    if let Ok(mut guard) = slot.lock() {
        *guard = Some(cb);
    }
}

pub fn emit_ui_event(event: &str, payload: &Value) {
    if let Some(slot) = UI_NOTIFY.get() {
        if let Ok(guard) = slot.lock() {
            if let Some(cb) = guard.as_ref() {
                cb(event, payload);
            }
        }
    }
}

fn notify_ui(event: &str, payload: &Value) {
    emit_ui_event(event, payload);
}

pub fn start_server_once() {
    if SERVER_STARTED.swap(true, Ordering::SeqCst) {
        return;
    }
    let preferred = std::env::var("AIRSEND_AI_PORT")
        .ok()
        .and_then(|s| s.parse::<u16>().ok())
        .unwrap_or(DEFAULT_AI_API_PORT);

    let _ = thread::Builder::new()
        .name("diy-ai-http-api".into())
        .spawn(move || {
            let listener = TcpListener::bind(("127.0.0.1", preferred))
                .or_else(|_| TcpListener::bind(("127.0.0.1", preferred + 1)));
            let Ok(listener) = listener else {
                tracing::warn!(preferred, "AI control HTTP API port already in use");
                return;
            };
            if let Ok(addr) = listener.local_addr() {
                BOUND_PORT.store(addr.port(), Ordering::Relaxed);
                tracing::info!(
                    url = %format!("http://127.0.0.1:{}", addr.port()),
                    "Local AI monitoring & tuning HTTP API listening"
                );
            }
            for stream in listener.incoming().flatten() {
                let _ = handle_client(stream);
            }
        });
}

fn band_index_for_key(k: &str) -> Option<usize> {
    match k.trim().to_ascii_lowercase().trim_end_matches("hz") {
        "0" | "31" | "31.5" => Some(0),
        "1" | "62" | "63" => Some(1),
        "2" | "125" => Some(2),
        "3" | "250" => Some(3),
        "4" | "500" => Some(4),
        "5" | "1000" | "1k" => Some(5),
        "6" | "2000" | "2k" => Some(6),
        "7" | "4000" | "4k" => Some(7),
        "8" | "8000" | "8k" => Some(8),
        "9" | "16000" | "16k" => Some(9),
        _ => None,
    }
}

pub fn apply_partial_tuning(patch: &Value) -> Result<Value, String> {
    let dir = guard::data_dir();
    let mut cfg = settings::load_config(&dir);

    if let Some(preset_id) = patch.get("preset").and_then(Value::as_str) {
        if preset_id != "custom" {
            if let Some(found) = dsp_eq::tuning_presets().into_iter().find(|p| p.id == preset_id) {
                let bal = cfg.software_eq.balance;
                cfg.software_eq = SoftwareEqConfig {
                    enabled: true,
                    preset: found.id.into(),
                    preamp_db: found.preamp_db,
                    bands_db: found.bands_db,
                    bands_10_db: found.bands_10_db,
                    bass_db: found.bass_db,
                    treble_db: found.treble_db,
                    balance: bal,
                    stereo_width: found.stereo_width,
                    loudness: found.loudness,
                    subsonic_filter: found.subsonic_filter,
                    dialog_clarity: found.dialog_clarity,
                    warmth: found.warmth,
                    night_drc: found.night_drc,
                };
            }
        }
    }

    let mut modified_curve = false;
    let eq = &mut cfg.software_eq;
    if let Some(v) = patch.get("enabled").and_then(Value::as_bool) { eq.enabled = v; }
    if let Some(v) = patch.get("preamp_db").and_then(Value::as_f64) { eq.preamp_db = v as f32; modified_curve = true; }
    if let Some(v) = patch.get("bass_db").and_then(Value::as_f64) { eq.bass_db = v as f32; modified_curve = true; }
    if let Some(v) = patch.get("treble_db").and_then(Value::as_f64) { eq.treble_db = v as f32; modified_curve = true; }
    if let Some(v) = patch.get("balance").and_then(Value::as_f64) { eq.balance = v as f32; }
    if let Some(v) = patch.get("stereo_width").and_then(Value::as_i64) { eq.stereo_width = v as i32; modified_curve = true; }
    if let Some(v) = patch.get("loudness").and_then(Value::as_bool) { eq.loudness = v; modified_curve = true; }
    if let Some(v) = patch.get("subsonic_filter").and_then(Value::as_bool) { eq.subsonic_filter = v; modified_curve = true; }
    if let Some(v) = patch.get("dialog_clarity").and_then(Value::as_i64) { eq.dialog_clarity = v as i32; modified_curve = true; }
    if let Some(v) = patch.get("warmth").and_then(Value::as_i64) { eq.warmth = v as i32; modified_curve = true; }
    if let Some(v) = patch.get("night_drc").and_then(Value::as_i64) { eq.night_drc = v as i32; modified_curve = true; }

    if let Some(arr) = patch.get("bands_10_db").and_then(Value::as_array) {
        if arr.len() == 10 {
            for (i, item) in arr.iter().enumerate() {
                if let Some(g) = item.as_f64() {
                    eq.bands_10_db[i] = g as f32;
                }
            }
            modified_curve = true;
        }
    }
    if let Some(map) = patch.get("band_hz").and_then(Value::as_object) {
        for (k, v) in map {
            if let (Some(idx), Some(g)) = (band_index_for_key(k), v.as_f64()) {
                eq.bands_10_db[idx] = g as f32;
                modified_curve = true;
            }
        }
    }
    if modified_curve && patch.get("preset").is_none() {
        eq.preset = "custom".into();
        eq.enabled = true;
    }

    let saved = settings::save_config(&dir, cfg)?;
    multi_capture::notify_routing_changed(saved.clone());
    let out = json!({ "ok": true, "software_eq": saved.software_eq, "telemetry": dsp_telemetry::snapshot() });
    notify_ui("diy://routing-changed", &out);
    Ok(out)
}

pub fn apply_partial_channels(patch: &Value) -> Result<Value, String> {
    let dir = guard::data_dir();
    let mut cfg = settings::load_config(&dir);
    let mut ch: SpeakerChannelsConfig = cfg.speaker_channels.clone();
    if let Some(v) = patch.get("front_left_pct").and_then(Value::as_i64) { ch.front_left_pct = v as i32; }
    if let Some(v) = patch.get("front_left_muted").and_then(Value::as_bool) { ch.front_left_muted = v; }
    if let Some(v) = patch.get("center_pct").and_then(Value::as_i64) { ch.center_pct = v as i32; }
    if let Some(v) = patch.get("center_muted").and_then(Value::as_bool) { ch.center_muted = v; }
    if let Some(v) = patch.get("front_right_pct").and_then(Value::as_i64) { ch.front_right_pct = v as i32; }
    if let Some(v) = patch.get("front_right_muted").and_then(Value::as_bool) { ch.front_right_muted = v; }
    if let Some(v) = patch.get("subwoofer_pct").and_then(Value::as_i64) { ch.subwoofer_pct = v as i32; }
    if let Some(v) = patch.get("subwoofer_muted").and_then(Value::as_bool) { ch.subwoofer_muted = v; }
    if let Some(v) = patch.get("surround_pct").and_then(Value::as_i64) { ch.surround_pct = v as i32; }
    if let Some(v) = patch.get("surround_muted").and_then(Value::as_bool) { ch.surround_muted = v; }
    if let Some(v) = patch.get("crossover_hz").and_then(Value::as_i64) { ch.crossover_hz = v as i32; }
    if let Some(v) = patch.get("surround_deharsh").and_then(Value::as_i64) { ch.surround_deharsh = v as i32; }

    cfg.speaker_channels = ch;
    let saved = settings::save_config(&dir, cfg)?;
    multi_capture::notify_routing_changed(saved.clone());
    let out = json!({ "ok": true, "speaker_channels": saved.speaker_channels });
    notify_ui("diy://routing-changed", &out);
    Ok(out)
}

fn build_help_json() -> Value {
    let port = current_port();
    json!({
        "service": "AirSend-DIY Local AI Acoustic Monitor & Tuning API",
        "base_url": format!("http://127.0.0.1:{port}"),
        "cli_helper": "node diy/ai-ctl.mjs monitor | eq 125=-2.5 2k=+1.8 clarity=35 subsonic=on | channel sub=120 xover=110",
        "endpoints": {
            "GET /api/help": "Self-describing AI capability & schema guide",
            "GET /api/monitor": "Real-time 10-band spectrum (31Hz..16kHz dBFS), RMS/Peak dBFS, limiter reduction, AI acoustic diagnosis, and active EQ/channel/sync config",
            "GET /api/state": "Full application state (running audio apps, presets, microphones, PC & soundbar state)",
            "POST /api/tuning": "Partial patch 10-band 0.1dB EQ & Pro Shapers: { preset?, preamp_db (-15..9), bands_10_db: [f32;10], band_hz: {'125': -2.5, '2k': 1.8}, bass_db, treble_db, stereo_width (50..200), dialog_clarity (0..100), warmth (0..100), night_drc (0..100), subsonic_filter (bool), loudness (bool) }",
            "POST /api/channels": "Partial patch 9.1.4 sub-speaker faders: { front_left_pct, center_pct, front_right_pct (0..150), subwoofer_pct, surround_pct (0..180), *_muted (bool), crossover_hz (60..180) }",
            "POST /api/action": "Execute any IPC action: { action: 'soundbar_cmd' | 'pc_audio_set' | 'set_sync_delay' | 'auto_calibrate_sync' | 'set_stream_quality' | 'quick_mode' | 'test_speaker_unit', payload: {...} }"
        },
        "bands_10_hz": [31.5, 63.0, 125.0, 250.0, 500.0, 1000.0, 2000.0, 4000.0, 8000.0, 16000.0]
    })
}

fn route_request(method: &str, path: &str, body: &str) -> (u16, Value) {
    let clean_path = path.split('?').next().unwrap_or(path);
    match (method, clean_path) {
        ("OPTIONS", _) => (200, json!({ "ok": true })),
        ("GET", "/") | ("GET", "/api/help") => (200, build_help_json()),
        ("GET", "/api/monitor") => {
            let dir = guard::data_dir();
            let cfg = settings::load_config(&dir);
            #[cfg(windows)]
            let pc = crate::pc_audio::get_state(cfg.system_device_id.as_deref(), Some(&dir)).ok();
            #[cfg(not(windows))]
            let pc = Value::Null;
            (
                200,
                json!({
                    "ok": true,
                    "ai_api_port": current_port(),
                    "streaming_active": multi_capture::is_streaming_active(),
                    "telemetry": dsp_telemetry::snapshot(),
                    "software_eq": cfg.software_eq,
                    "speaker_channels": cfg.speaker_channels,
                    "stream_quality": cfg.stream_quality,
                    "local_output": cfg.local_output,
                    "sync_delay_ms": cfg.sync_delay_ms,
                    "airplay_latency_ms": hooks::current_active_airplay_latency_ms(),
                    "saved_soundbar_volume_pct": cfg.saved_hw_volume,
                    "pc_audio": pc,
                }),
            )
        }
        ("GET", "/api/state") => match hooks::dispatch_ipc("get_state", None) {
            Ok(v) => (200, v),
            Err(e) => (500, json!({ "ok": false, "error": e })),
        },
        ("GET", "/api/hardware") => match hooks::dispatch_ipc("takeover_status", Some(json!({ "refresh_ble": true }))) {
            Ok(v) => (200, json!({ "ok": true, "hardware": v })),
            Err(e) => (500, json!({ "ok": false, "error": e })),
        },
        ("POST", "/api/hardware") => match serde_json::from_str::<Value>(body) {
            Ok(v) => {
                let action = if v.get("scene").is_some() {
                    "takeover_scene"
                } else if v.get("auto_takeover_bypass").is_some()
                    || v.get("return_to_tv_on_stop").is_some()
                    || v.get("flatten_hw_channels_on_pc").is_some()
                    || v.get("preferred_tv_input").is_some()
                {
                    "takeover_policy"
                } else {
                    "ble_hw_cmd"
                };
                match hooks::dispatch_ipc(action, Some(v)) {
                    Ok(res) => (200, json!({ "ok": true, "hardware": res })),
                    Err(e) => (400, json!({ "ok": false, "error": e })),
                }
            }
            Err(e) => (400, json!({ "ok": false, "error": format!("invalid JSON: {e}") })),
        },
        ("POST", "/api/tuning") => match serde_json::from_str::<Value>(body) {
            Ok(v) => match apply_partial_tuning(&v) {
                Ok(res) => (200, res),
                Err(e) => (400, json!({ "ok": false, "error": e })),
            },
            Err(e) => (400, json!({ "ok": false, "error": format!("invalid JSON: {e}") })),
        },
        ("POST", "/api/channels") => match serde_json::from_str::<Value>(body) {
            Ok(v) => match apply_partial_channels(&v) {
                Ok(res) => (200, res),
                Err(e) => (400, json!({ "ok": false, "error": e })),
            },
            Err(e) => (400, json!({ "ok": false, "error": format!("invalid JSON: {e}") })),
        },
        ("POST", "/api/action") => match serde_json::from_str::<Value>(body) {
            Ok(v) => {
                let Some(act) = v.get("action").and_then(Value::as_str) else {
                    return (400, json!({ "ok": false, "error": "missing 'action' field" }));
                };
                match hooks::dispatch_ipc(act, v.get("payload").cloned()) {
                    Ok(res) => {
                        let ev = if act == "soundbar_cmd" { "diy://soundbar-updated" } else { "diy://routing-changed" };
                        notify_ui(ev, &res);
                        (200, json!({ "ok": true, "result": res }))
                    }
                    Err(e) => (400, json!({ "ok": false, "error": e })),
                }
            }
            Err(e) => (400, json!({ "ok": false, "error": format!("invalid JSON: {e}") })),
        },
        _ => (404, json!({ "ok": false, "error": "not found; GET /api/help for endpoints" })),
    }
}

fn handle_client(mut stream: TcpStream) -> std::io::Result<()> {
    let _ = stream.set_read_timeout(Some(Duration::from_secs(3)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(3)));
    let mut buf = vec![0u8; 65536];
    let mut total = 0usize;
    let mut header_end = None;
    let mut content_len = 0usize;

    loop {
        let n = stream.read(&mut buf[total..])?;
        if n == 0 {
            break;
        }
        total += n;
        if header_end.is_none() {
            if let Some(pos) = buf[..total].windows(4).position(|w| w == b"\r\n\r\n") {
                let h_end = pos + 4;
                header_end = Some(h_end);
                let head_str = String::from_utf8_lossy(&buf[..pos]);
                for line in head_str.lines() {
                    if let Some(rest) = line.to_ascii_lowercase().strip_prefix("content-length:") {
                        content_len = rest.trim().parse().unwrap_or(0);
                    }
                }
            }
        }
        if let Some(h_end) = header_end {
            if total >= h_end + content_len || total >= buf.len() {
                break;
            }
        }
    }

    let Some(h_end) = header_end else { return Ok(()) };
    let head_str = String::from_utf8_lossy(&buf[..h_end]);
    let mut first = head_str.lines().next().unwrap_or("").split_whitespace();
    let method = first.next().unwrap_or("GET");
    let path = first.next().unwrap_or("/");
    let body_end = (h_end + content_len).min(total);
    let body_str = String::from_utf8_lossy(&buf[h_end..body_end]);

    if method == "GET" && path.starts_with("/oidc/callback") {
        let query = path.split_once('?').map(|(_, q)| q).unwrap_or("");
        let (status, html) = match crate::cloud_profiles::handle_oidc_callback(&guard::data_dir(), query) {
            Ok(user_name) => (
                200,
                format!(
                    "<!doctype html><html lang=\"zh-CN\"><head><meta charset=\"utf-8\"><title>堡垒机登录成功</title></head><body style=\"font-family:system-ui,sans-serif;background:#0f172a;color:#f8fafc;display:flex;align-items:center;justify-content:center;height:100vh;margin:0\"><div style=\"background:#1e293b;padding:32px 40px;border-radius:16px;border:1px solid #334155;max-width:460px;text-align:center\"><h2 style=\"margin:0 0 12px;color:#38bdf8\">堡垒机账号登录成功</h2><p style=\"margin:0 0 8px;font-size:15px\">欢迎回来，<b>{user_name}</b>！</p><p style=\"margin:0;color:#94a3b8;font-size:13px\">云端声学配置存档已自动同步至 AirSend-DIY，您可以直接关闭此网页返回桌面端。</p></div><script>setTimeout(()=>window.close(),1800);</script></body></html>"
                ),
            ),
            Err(err) => (
                400,
                format!(
                    "<!doctype html><html lang=\"zh-CN\"><head><meta charset=\"utf-8\"><title>登录未完成</title></head><body style=\"font-family:system-ui,sans-serif;background:#0f172a;color:#f8fafc;display:flex;align-items:center;justify-content:center;height:100vh;margin:0\"><div style=\"background:#1e293b;padding:32px 40px;border-radius:16px;border:1px solid #7f1d1d;max-width:460px;text-align:center\"><h2 style=\"margin:0 0 12px;color:#f87171\">堡垒机登录未完成</h2><p style=\"margin:0;color:#cbd5e1;font-size:14px\">{err}</p></div></body></html>"
                ),
            ),
        };
        let reason = if status == 200 { "OK" } else { "Bad Request" };
        let hdr = format!(
            "HTTP/1.1 {status} {reason}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
            html.len()
        );
        stream.write_all(hdr.as_bytes())?;
        stream.write_all(html.as_bytes())?;
        return Ok(());
    }

    let (status, json_body) = route_request(method, path, &body_str);
    let payload = serde_json::to_vec_pretty(&json_body).unwrap_or_else(|_| b"{}".to_vec());
    let reason = match status {
        200 => "OK",
        400 => "Bad Request",
        404 => "Not Found",
        _ => "Internal Server Error",
    };
    let header = format!(
        "HTTP/1.1 {status} {reason}\r\nContent-Type: application/json; charset=utf-8\r\nContent-Length: {}\r\nAccess-Control-Allow-Origin: *\r\nAccess-Control-Allow-Methods: GET, POST, OPTIONS\r\nAccess-Control-Allow-Headers: Content-Type\r\nConnection: close\r\n\r\n",
        payload.len()
    );
    stream.write_all(header.as_bytes())?;
    stream.write_all(&payload)?;
    Ok(())
}
