pub mod guard;
pub mod hooks;
pub mod latency;
pub mod multi_capture;
pub mod settings;
pub mod soundbar_control;
#[cfg(feature = "tauri-host")]
pub mod tauri_host;
#[cfg(windows)]
pub mod win_loopback;
#[cfg(windows)]
pub mod win_scanner;
