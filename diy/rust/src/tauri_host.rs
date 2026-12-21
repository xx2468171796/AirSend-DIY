//! Tauri host integration: runtime activation, STA-safe clean exit & soundbar tray controls.

use crate::hooks;
use serde_json::json;
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc,
};
use std::time::Duration;
use tauri::menu::{MenuBuilder, MenuItemBuilder};
use tauri::{AppHandle, Emitter, Manager, WindowEvent};

static EXITING: AtomicBool = AtomicBool::new(false);

pub fn trigger_clean_exit(app: &AppHandle) {
    if EXITING.swap(true, Ordering::SeqCst) {
        return;
    }
    // 1. Hide window in <1 ms so the user gets instant visual close feedback.
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.hide();
    }
    // 2. Hard OS failsafe watchdog: guarantees the process terminates within 1.5s under ALL conditions.
    let _ = std::thread::Builder::new()
        .name("diy-exit-watchdog".into())
        .spawn(|| {
            std::thread::sleep(Duration::from_millis(1500));
            std::process::exit(0);
        });
    // 3. Dedicated MTA cleanup thread: NEVER blocks Tauri's main Win32 STA UI message pump!
    let handle = app.clone();
    let _ = std::thread::Builder::new()
        .name("diy-clean-exit".into())
        .spawn(move || {
            hooks::on_app_exit();
            handle.exit(0);
            std::thread::sleep(Duration::from_millis(120));
            std::process::exit(0);
        });
}

pub fn install(app: &AppHandle) -> tauri::Result<()> {
    let dir = app.path().app_data_dir().ok();
    let app_for_ai = app.clone();
    crate::ai_api::register_ui_notifier(Arc::new(move |event, payload| {
        let _ = app_for_ai.emit(event, payload.clone());
    }));
    let app_for_quit = app.clone();
    hooks::register_quit_handler(Arc::new(move || {
        trigger_clean_exit(&app_for_quit);
    }));
    hooks::activate(dir);

    // Make Alt+F4 / Taskbar "关闭窗口" actually quit cleanly instead of staying trapped in tray!
    if let Some(win) = app.get_webview_window("main") {
        let app_for_close = app.clone();
        win.on_window_event(move |event| {
            if matches!(event, WindowEvent::CloseRequested { .. }) {
                trigger_clean_exit(&app_for_close);
            }
        });
    }

    if let Some(tray) = app.tray_by_id("main") {
        let _ = tray.set_tooltip(Some("AirSend-DIY · 超低延迟推流 & 回音壁直控"));
        let show = MenuItemBuilder::with_id("diy_show", "显示 / 隐藏主窗口").build(app)?;
        let sb_wake = MenuItemBuilder::with_id("diy_sb_wake", "回音壁：唤醒开机").build(app)?;
        let sb_mute = MenuItemBuilder::with_id("diy_sb_mute", "回音壁：静音 / 取消静音").build(app)?;
        let sb_tv = MenuItemBuilder::with_id("diy_sb_tv", "回音壁：一键释放归还给电视 (HDMI eARC)").build(app)?;
        let sb_standby = MenuItemBuilder::with_id("diy_sb_standby", "回音壁：待机休眠").build(app)?;
        let mode_all = MenuItemBuilder::with_id("diy_mode_all", "音源：整机全部声音").build(app)?;
        let mode_apps =
            MenuItemBuilder::with_id("diy_mode_apps", "音源：仅已选软件 (QQ 音乐等)").build(app)?;
        let mode_excl =
            MenuItemBuilder::with_id("diy_mode_excl", "音源：整机声音 (排除微信等)").build(app)?;
        let repair_pc =
            MenuItemBuilder::with_id("diy_repair_pc", "本机声音：一键恢复电脑 / FxSound 发声").build(app)?;
        let quit = MenuItemBuilder::with_id("diy_quit", "退出 AirSend-DIY（自动还原声卡与电视）").build(app)?;

        let menu = MenuBuilder::new(app)
            .item(&show)
            .separator()
            .item(&sb_wake)
            .item(&sb_mute)
            .item(&sb_tv)
            .item(&sb_standby)
            .separator()
            .item(&mode_all)
            .item(&mode_apps)
            .item(&mode_excl)
            .separator()
            .item(&repair_pc)
            .item(&quit)
            .build()?;

        let _ = tray.set_menu(Some(menu));
        tray.on_menu_event(|app_handle, event| match event.id().as_ref() {
            "diy_show" => {
                if let Some(win) = app_handle.get_webview_window("main") {
                    if win.is_visible().unwrap_or(false) {
                        let _ = win.hide();
                    } else {
                        let _ = win.show();
                        let _ = win.set_focus();
                    }
                }
            }
            "diy_sb_wake" => run_tray_soundbar(app_handle, json!({ "cmd": "set_power", "online": true })),
            "diy_sb_standby" => run_tray_soundbar(app_handle, json!({ "cmd": "set_power", "online": false })),
            "diy_sb_mute" => toggle_tray_mute(app_handle),
            "diy_sb_tv" => {
                let handle = app_handle.clone();
                std::thread::spawn(move || {
                    if let Ok(res) = hooks::dispatch_ipc(
                        "takeover_scene",
                        Some(json!({ "scene": "tv_native", "switch_to_tv_input": true })),
                    ) {
                        let _ = handle.emit("diy://takeover-updated", res);
                    }
                });
            }
            "diy_mode_all" => apply_tray_mode(app_handle, "system_all"),
            "diy_mode_apps" => apply_tray_mode(app_handle, "selected_apps"),
            "diy_mode_excl" => apply_tray_mode(app_handle, "exclude_apps"),
            "diy_repair_pc" => {
                #[cfg(windows)]
                crate::pc_audio::emergency_restore_all(&crate::guard::data_dir());
                let _ = app_handle.emit("diy://routing-changed", json!({ "repaired": true }));
            }
            "diy_quit" => trigger_clean_exit(app_handle),
            _ => {}
        });
    }
    Ok(())
}

fn apply_tray_mode(app: &AppHandle, mode: &str) {
    if let Ok(state) = hooks::dispatch_ipc("quick_mode", Some(json!({ "mode": mode }))) {
        let _ = app.emit("diy://routing-changed", state);
    }
}

fn run_tray_soundbar(app: &AppHandle, cmd: serde_json::Value) {
    let handle = app.clone();
    std::thread::spawn(move || {
        if let Ok(status) = hooks::dispatch_ipc("soundbar_cmd", Some(cmd)) {
            let _ = handle.emit("diy://soundbar-updated", status);
        }
    });
}

fn toggle_tray_mute(app: &AppHandle) {
    let handle = app.clone();
    std::thread::spawn(move || {
        let cur_muted = hooks::dispatch_ipc("soundbar_status", None)
            .ok()
            .and_then(|v| v.get("muted")?.as_bool())
            .unwrap_or(false);
        if let Ok(status) =
            hooks::dispatch_ipc("soundbar_cmd", Some(json!({ "cmd": "set_mute", "muted": !cur_muted })))
        {
            let _ = handle.emit("diy://soundbar-updated", status);
        }
    });
}
