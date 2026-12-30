//! Quitting with unsaved files. Each window says which of its files have
//! unsaved changes (src/unsaved.ts); quitting asks about all of them once,
//! here and not in a page, so a page that hangs can't stop you from quitting.
//! Closing one window is asked in that window (src/session.ts).

use std::collections::{BTreeMap, HashSet};
use std::sync::{Mutex, MutexGuard};
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind, MessageDialogResult};

#[derive(Default)]
struct Inner {
    /// Each window's files with unsaved changes, by name.
    files: BTreeMap<String, Vec<String>>,
    /// The question is on screen.
    asking: bool,
    /// Windows still saving before Perihelion quits.
    saving: Option<HashSet<String>>,
}

#[derive(Default)]
pub struct Unsaved(Mutex<Inner>);

impl Unsaved {
    fn lock(&self) -> MutexGuard<'_, Inner> {
        self.0.lock().unwrap_or_else(|e| e.into_inner())
    }
}

const SAVE: &str = "Save All";
const DISCARD: &str = "Don't Save";
const CANCEL: &str = "Cancel";

/// What the question says about these files.
fn question(names: &[String]) -> String {
    const SHOWN: usize = 8;
    if let [one] = names {
        return format!("{one} has unsaved changes. If you don't save, you'll lose them.");
    }
    let mut list: Vec<String> = names.iter().take(SHOWN).cloned().collect();
    if names.len() > SHOWN {
        list.push(format!("and {} more", names.len() - SHOWN));
    }
    format!("{} files have unsaved changes. If you don't save, you'll lose them.\n\n{}", names.len(), list.join("\n"))
}

/// Whether Perihelion can quit right now. If not, it asks, and quits by itself after a yes.
pub fn may_quit(app: &AppHandle) -> bool {
    let state = app.state::<Unsaved>();
    let names: Vec<String> = {
        let mut inner = state.lock();
        let names: Vec<String> = inner.files.values().flatten().cloned().collect();
        if names.is_empty() {
            return true;
        }
        if inner.asking {
            return false;
        }
        inner.asking = true;
        // Asked again while saving: that save was stuck, so start over.
        inner.saving = None;
        names
    };
    let asked = app.clone();
    let mut dialog = app
        .dialog()
        .message(question(&names))
        .title("Quit Perihelion?")
        .kind(MessageDialogKind::Warning)
        .buttons(MessageDialogButtons::YesNoCancelCustom(SAVE.into(), DISCARD.into(), CANCEL.into()));
    // On a window it's Perihelion's own dialog; on none, macOS shows a bare notice that isn't.
    if let Some(w) = window_to_ask_on(app) {
        let _ = w.set_focus();
        dialog = dialog.parent(&w);
    }
    dialog.show_with_result(move |answer| answered(&asked, &answer));
    false
}

/// The window in front, or any that can be seen.
fn window_to_ask_on(app: &AppHandle) -> Option<tauri::WebviewWindow> {
    let seen: Vec<_> = app.webview_windows().into_values().filter(|w| w.is_visible().unwrap_or(false) && !w.is_minimized().unwrap_or(false)).collect();
    seen.iter().find(|w| w.is_focused().unwrap_or(false)).or(seen.first()).cloned()
}

fn answered(app: &AppHandle, answer: &MessageDialogResult) {
    let state = app.state::<Unsaved>();
    let mut inner = state.lock();
    inner.asking = false;
    match answer {
        MessageDialogResult::Custom(s) if s == DISCARD => {
            drop(inner);
            crate::backups::discard(app);
            app.exit(0);
        }
        MessageDialogResult::Custom(s) if s == SAVE => {
            let windows: HashSet<String> = inner.files.iter().filter(|(_, f)| !f.is_empty()).map(|(w, _)| w.clone()).collect();
            let none = windows.is_empty();
            inner.saving = (!none).then(|| windows.clone());
            drop(inner);
            for w in &windows {
                let _ = app.emit_to(w.as_str(), "save-and-quit", ());
            }
            if none {
                app.exit(0);
            }
        }
        _ => {}
    }
}

/// A window's files with unsaved changes, whenever they change.
#[tauri::command]
pub fn unsaved_files(window: tauri::Window, state: State<Unsaved>, names: Vec<String>) {
    state.lock().files.insert(window.label().to_string(), names);
}

/// A window's answer to `save-and-quit`. One that couldn't save keeps Perihelion open.
#[tauri::command]
pub fn unsaved_saved(app: AppHandle, window: tauri::Window, ok: bool) {
    done(&app, window.label(), ok);
}

/// Takes a window off those still saving; true once that was the last.
fn finished(inner: &mut Inner, label: &str, ok: bool) -> bool {
    let Some(waiting) = inner.saving.as_mut() else { return false };
    if !ok {
        inner.saving = None;
        return false;
    }
    waiting.remove(label);
    let all = waiting.is_empty();
    if all {
        inner.saving = None;
    }
    all
}

fn done(app: &AppHandle, label: &str, ok: bool) {
    let quit = finished(&mut app.state::<Unsaved>().lock(), label, ok);
    if quit {
        app.exit(0);
    }
}

/// A window has gone, and its unsaved files with it.
pub fn closed(app: &AppHandle, label: &str) {
    app.state::<Unsaved>().lock().files.remove(label);
    done(app, label, true);
}

/// ⌘Q, the Dock's Quit and logging out all ask the app's delegate, and tao's
/// always says yes. This gives it an answer of our own.
#[cfg(target_os = "macos")]
pub fn install(app: &AppHandle) {
    use objc2::runtime::{AnyClass, AnyObject, Imp, Sel};
    use objc2::sel;
    use std::sync::OnceLock;

    static APP: OnceLock<AppHandle> = OnceLock::new();
    const CANCEL: usize = 0; // NSTerminateCancel
    const NOW: usize = 1; // NSTerminateNow

    extern "C-unwind" fn should_terminate(_: *mut AnyObject, _: Sel, _: *mut AnyObject) -> usize {
        match APP.get() {
            Some(app) if !may_quit(app) => CANCEL,
            _ => NOW,
        }
    }

    if APP.set(app.clone()).is_err() {
        return;
    }
    let Some(class) = AnyClass::get(c"TaoAppDelegateParent") else {
        return eprintln!("Perihelion can't ask about unsaved files when it quits: tao's delegate has another name now");
    };
    // SAFETY: the function has applicationShouldTerminate:'s signature (an
    // NSUInteger back, the application in), which the type string repeats.
    let added = unsafe {
        let imp: Imp = std::mem::transmute(should_terminate as extern "C-unwind" fn(*mut AnyObject, Sel, *mut AnyObject) -> usize);
        objc2::ffi::class_addMethod((class as *const AnyClass).cast_mut(), sel!(applicationShouldTerminate:), imp, c"Q@:@".as_ptr())
    };
    if !added.as_bool() {
        eprintln!("Perihelion can't ask about unsaved files when it quits: tao answers for itself now");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_question_names_the_files_and_stays_short() {
        let names = |n: usize| (1..=n).map(|i| format!("f{i}.rs")).collect::<Vec<_>>();
        assert!(question(&names(1)).starts_with("f1.rs has unsaved changes."));
        assert!(question(&names(8)).ends_with("f7.rs\nf8.rs"));
        let many = question(&names(30));
        assert!(many.starts_with("30 files have") && many.ends_with("f8.rs\nand 22 more"), "{many}");
    }

    #[test]
    fn perihelion_quits_once_every_window_has_saved() {
        let mut i = Inner { saving: Some(["main".to_string(), "main-1".to_string()].into()), ..Default::default() };
        assert!(!finished(&mut i, "main", true));
        assert!(!finished(&mut i, "main", true));
        assert!(finished(&mut i, "main-1", true));
        assert!(!finished(&mut i, "main-1", true), "only once");
        // One that couldn't save calls it off, whatever the others say.
        i.saving = Some(["main".to_string(), "main-1".to_string()].into());
        assert!(!finished(&mut i, "main", false));
        assert!(!finished(&mut i, "main-1", true));
    }
}
