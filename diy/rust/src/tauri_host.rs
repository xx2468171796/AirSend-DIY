//! Tauri host integration: runtime activation & system tray quick audio-routing menu.

use crate::hooks;
use serde_json::json;
use tauri::menu::{MenuBuilder, MenuItemBuilder};
use tauri::{AppHandle, Emitter, Manager};

pub fn install(app: &AppHandle) -> tauri::Result<()> {
    let dir = app.path().app_data_dir().ok();
    hooks::activate(dir);

    if let Some(tray) = app.tray_by_id("main") {
        let _ = tray.set_tooltip(Some("AirSend-DIY · 超低延迟无线音频"));
        let show = MenuItemBuilder::with_id("diy_show", "显示 / 隐藏主窗口").build(app)?;
        let mode_all = MenuItemBuilder::with_id("diy_mode_all", "🖥 音源：整机全部声音").build(app)?;
        let mode_apps =
            MenuItemBuilder::with_id("diy_mode_apps", "🎵 音源：仅已选软件 (QQ 音乐等)").build(app)?;
        let mode_excl =
            MenuItemBuilder::with_id("diy_mode_excl", "🔇 音源：整机声音 (排除微信等)").build(app)?;
        let quit = MenuItemBuilder::with_id("diy_quit", "退出 AirSend-DIY").build(app)?;

        let menu = MenuBuilder::new(app)
            .item(&show)
            .separator()
            .item(&mode_all)
            .item(&mode_apps)
            .item(&mode_excl)
            .separator()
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
            "diy_mode_all" => apply_tray_mode(app_handle, "system_all"),
            "diy_mode_apps" => apply_tray_mode(app_handle, "selected_apps"),
            "diy_mode_excl" => apply_tray_mode(app_handle, "exclude_apps"),
            "diy_quit" => app_handle.exit(0),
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
