pub mod ai_api;
pub mod audio_watchdog;
#[cfg(windows)]
pub mod auto_calibrate;
pub mod baolei_http;
pub mod cloud_profiles;
pub mod dsp_eq;
pub mod dsp_presets;
pub mod dsp_telemetry;
pub mod guard;
pub mod hooks;
pub mod ipc_actions;
pub mod latency;
#[cfg(windows)]
pub mod local_sync;
pub mod multi_capture;
#[cfg(windows)]
pub mod pc_audio;
pub mod pc_dsp;
#[cfg(windows)]
pub mod pc_topology;
#[cfg(windows)]
pub mod session_mute;
pub mod settings;
pub mod soundbar_control;
pub mod soundbar_takeover;
pub mod speaker_channels;
pub mod stream_quality;
#[cfg(feature = "tauri-host")]
pub mod tauri_host;
pub mod tcl_ble;
pub mod tcl_ble_proto;
#[cfg(windows)]
pub mod win_loopback;
#[cfg(windows)]
pub mod win_scanner;
