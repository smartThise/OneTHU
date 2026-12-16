//! Windows 系统托盘：常驻图标 + 菜单（显示主窗口 / 隐藏或显示 OH 悬浮球 / 退出）。
//!
//! 与 `desktop_lifecycle` 的分工：
//! - 托盘创建成功后把 Lifecycle 置为「托盘常驻」：关闭主窗口只隐藏到托盘，
//!   隐藏 OH 悬浮球也不会顺带退出进程，只有托盘菜单里显式「退出 OneTHU」才结束进程。
//! - 悬浮球可见性变化由 `overlay_win::visibility_changed` 回调 `sync_overlay_visible`，
//!   这里的菜单文案与主窗口里的「已关闭」偏好始终跟随真实可见状态。

use std::sync::Mutex;

use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager};

const TRAY_ID: &str = "onethu-tray";
const MENU_SHOW_MAIN: &str = "tray-show-main";
const MENU_TOGGLE_OVERLAY: &str = "tray-toggle-overlay";
const MENU_QUIT: &str = "tray-quit";
const LABEL_SHOW_OVERLAY: &str = "显示 OH 悬浮球";
const LABEL_HIDE_OVERLAY: &str = "隐藏 OH 悬浮球";

static OVERLAY_TOGGLE_ITEM: Mutex<Option<MenuItem<tauri::Wry>>> = Mutex::new(None);

fn log(line: &str) {
    crate::debug_log_line(&format!("[TRAY] {line}"));
}

pub fn setup(app: &AppHandle) -> Result<(), String> {
    let show_main = MenuItem::with_id(app, MENU_SHOW_MAIN, "显示主窗口", true, None::<&str>)
        .map_err(|e| format!("创建托盘菜单项失败：{e}"))?;
    let toggle_item = MenuItem::with_id(
        app,
        MENU_TOGGLE_OVERLAY,
        LABEL_HIDE_OVERLAY,
        true,
        None::<&str>,
    )
    .map_err(|e| format!("创建托盘菜单项失败：{e}"))?;
    let separator =
        PredefinedMenuItem::separator(app).map_err(|e| format!("创建托盘分隔线失败：{e}"))?;
    let quit = MenuItem::with_id(app, MENU_QUIT, "退出 OneTHU", true, None::<&str>)
        .map_err(|e| format!("创建托盘菜单项失败：{e}"))?;
    let menu = Menu::with_items(app, &[&show_main, &toggle_item, &separator, &quit])
        .map_err(|e| format!("创建托盘菜单失败：{e}"))?;

    let mut builder = TrayIconBuilder::with_id(TRAY_ID)
        .menu(&menu)
        .tooltip("OneTHU")
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            MENU_SHOW_MAIN => show_main_window(app),
            MENU_TOGGLE_OVERLAY => toggle_ball(app),
            MENU_QUIT => {
                log("托盘菜单：退出 OneTHU");
                app.exit(0);
            }
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                show_main_window(tray.app_handle());
            }
        });
    if let Some(icon) = app.default_window_icon().cloned() {
        builder = builder.icon(icon);
    } else {
        log("没有默认窗口图标，托盘将不显示图标");
    }

    let _tray = builder
        .build(app)
        .map_err(|e| format!("创建托盘图标失败：{e}"))?;
    *OVERLAY_TOGGLE_ITEM
        .lock()
        .unwrap_or_else(|e| e.into_inner()) = Some(toggle_item);
    app.state::<crate::desktop_lifecycle::Lifecycle>()
        .set_tray_resident(true);
    let visible = crate::overlay_win::is_visible(app);
    sync_overlay_visible(app, visible);
    log("托盘已创建");
    Ok(())
}

fn show_main_window(app: &AppHandle) {
    if let Err(error) = crate::desktop_lifecycle::activate_main(app) {
        log(&format!("显示主窗口失败：{error}"));
    }
}

fn toggle_ball(app: &AppHandle) {
    if crate::overlay_win::is_visible(app) {
        log("托盘菜单：隐藏 OH 悬浮球");
        if let Err(error) = crate::overlay_win::overlay_hide(app.clone()) {
            log(&format!("隐藏悬浮球失败：{error}"));
            sync_overlay_visible(app, true);
        }
    } else {
        log("托盘菜单：显示 OH 悬浮球");
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            if let Err(error) = crate::overlay_win::overlay_show(app.clone()).await {
                log(&format!("显示悬浮球失败：{error}"));
                sync_overlay_visible(&app, false);
            }
        });
    }
}

/// 根据悬浮球真实可见性更新托盘菜单文案（「隐藏 OH 悬浮球」/「显示 OH 悬浮球」）。
pub fn sync_overlay_visible(app: &AppHandle, visible: bool) {
    let _ = app;
    let label = if visible {
        LABEL_HIDE_OVERLAY
    } else {
        LABEL_SHOW_OVERLAY
    };
    let item = OVERLAY_TOGGLE_ITEM
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone();
    if let Some(item) = item {
        if let Err(error) = item.set_text(label) {
            log(&format!("更新悬浮球菜单文案失败：{error}"));
        }
    }
}
