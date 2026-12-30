//! The menu bar: at the top of the screen on macOS, under the title bar on
//! Windows. The webview decides what's in it (src/menuSpec.ts, so items follow
//! Perihelion's commands and the user's keybindings); Rust only builds the native
//! menu and reports clicks back. A click on "cmd:<id>" becomes a
//! `menu-command` event to the focused window, which runs command <id>.
//! "Roles" are the system's own items (Copy, Paste, Minimize, Quit…).

use serde::Deserialize;
use tauri::menu::{AboutMetadata, IsMenuItem, Menu, MenuEvent, MenuItem, PredefinedMenuItem, Submenu};
use tauri::{AppHandle, Emitter, Manager, Runtime};

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Item {
    Command { id: String, label: String, accelerator: Option<String> },
    Separator,
    Role { role: String, label: Option<String> },
    Submenu { label: String, items: Vec<Item> },
}

#[derive(Deserialize)]
pub struct TopMenu {
    label: String,
    items: Vec<Item>,
    /// "window" or "help": macOS gives these menus their extras.
    special: Option<String>,
}

const PREFIX: &str = "cmd:";
#[cfg(not(target_os = "macos"))]
const QUIT: &str = "quit";

fn role<R: Runtime>(app: &AppHandle<R>, role: &str, label: Option<&str>) -> tauri::Result<Option<PredefinedMenuItem<R>>> {
    Ok(Some(match role {
        "about" => PredefinedMenuItem::about(app, label, Some(AboutMetadata { name: Some("Perihelion".into()), ..Default::default() }))?,
        "services" => PredefinedMenuItem::services(app, label)?,
        "hide" => PredefinedMenuItem::hide(app, label)?,
        "hideOthers" => PredefinedMenuItem::hide_others(app, label)?,
        "showAll" => PredefinedMenuItem::show_all(app, label)?,
        // On macOS the system asks the app first (unsaved.rs). Elsewhere it would just end.
        #[cfg(target_os = "macos")]
        "quit" => PredefinedMenuItem::quit(app, label)?,
        "undo" => PredefinedMenuItem::undo(app, label)?,
        "redo" => PredefinedMenuItem::redo(app, label)?,
        "cut" => PredefinedMenuItem::cut(app, label)?,
        "copy" => PredefinedMenuItem::copy(app, label)?,
        "paste" => PredefinedMenuItem::paste(app, label)?,
        "selectAll" => PredefinedMenuItem::select_all(app, label)?,
        "minimize" => PredefinedMenuItem::minimize(app, label)?,
        "maximize" => PredefinedMenuItem::maximize(app, label)?,
        "fullscreen" => PredefinedMenuItem::fullscreen(app, label)?,
        "closeWindow" => PredefinedMenuItem::close_window(app, label)?,
        _ => return Ok(None),
    }))
}

fn fill<R: Runtime>(app: &AppHandle<R>, menu: &Submenu<R>, items: &[Item]) -> tauri::Result<()> {
    for item in items {
        match item {
            Item::Separator => menu.append(&PredefinedMenuItem::separator(app)?)?,
            #[cfg(not(target_os = "macos"))]
            Item::Role { role: r, label } if r == "quit" => {
                menu.append(&MenuItem::with_id(app, QUIT, label.as_deref().unwrap_or("Exit"), true, None::<&str>)?)?;
            }
            Item::Role { role: r, label } => {
                if let Some(it) = role(app, r, label.as_deref())? {
                    menu.append(&it)?;
                }
            }
            Item::Command { id, label, accelerator } => {
                let id = format!("{PREFIX}{id}");
                // A shortcut the platform can't parse shouldn't cost the item.
                let it = match accelerator.as_deref().map(|a| MenuItem::with_id(app, &id, label, true, Some(a))) {
                    Some(Ok(it)) => it,
                    _ => MenuItem::with_id(app, &id, label, true, None::<&str>)?,
                };
                menu.append(&it)?;
            }
            Item::Submenu { label, items } => {
                let sub = Submenu::new(app, label, true)?;
                fill(app, &sub, items)?;
                menu.append(&sub as &dyn IsMenuItem<R>)?;
            }
        }
    }
    Ok(())
}

/// Replaces the menu bar. Each window sends the same menus, so whichever
/// called last wins and nothing is lost.
#[tauri::command]
pub fn set_menu(app: AppHandle, menus: Vec<TopMenu>) -> Result<(), String> {
    let build = || -> tauri::Result<Menu<tauri::Wry>> {
        let bar = Menu::new(&app)?;
        for m in &menus {
            let sub = Submenu::new(&app, &m.label, true)?;
            fill(&app, &sub, &m.items)?;
            #[cfg(target_os = "macos")]
            match m.special.as_deref() {
                Some("window") => sub.set_as_windows_menu_for_nsapp()?,
                Some("help") => sub.set_as_help_menu_for_nsapp()?,
                _ => {}
            }
            #[cfg(not(target_os = "macos"))]
            let _ = &m.special;
            bar.append(&sub)?;
        }
        Ok(bar)
    };
    let bar = build().map_err(|e| e.to_string())?;
    app.set_menu(bar).map_err(|e| e.to_string())?;
    Ok(())
}

/// Full screen on and off (Windows has no system menu item for it).
#[tauri::command]
pub fn window_toggle_fullscreen(window: tauri::WebviewWindow) -> Result<(), String> {
    let on = window.is_fullscreen().map_err(|e| e.to_string())?;
    window.set_fullscreen(!on).map_err(|e| e.to_string())
}

/// A menu click: tell the focused window (or the first one) which command to run.
pub fn on_event(app: &AppHandle, event: MenuEvent) {
    #[cfg(not(target_os = "macos"))]
    if event.id().0 == QUIT {
        if crate::unsaved::may_quit(app) {
            app.exit(0);
        }
        return;
    }
    let Some(id) = event.id().0.strip_prefix(PREFIX) else { return };
    let windows = app.webview_windows();
    let target = windows.values().find(|w| w.is_focused().unwrap_or(false)).or_else(|| windows.values().next());
    if let Some(w) = target {
        let _ = w.emit_to(w.label(), "menu-command", id.to_string());
    }
}
