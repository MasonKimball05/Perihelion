//! Copies of unsaved edits, so a crash doesn't lose them: one file per edited
//! file, in ~/.loom/unsaved/, written shortly after you type (src/backup.ts)
//! and removed once the edits are saved or thrown away. What's still there
//! when a folder opens comes back as unsaved edits.
//!
//! Each window owns the copies it wrote, so a second window on the same
//! folder doesn't pick up edits the first still has.

use crate::sessions;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};
use tauri::{AppHandle, Manager, State};

/// The editor opens files of up to 5 MB; JSON's escapes can double that.
const MAX_BYTES: usize = 16 * 1024 * 1024;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Backup {
    pub path: String,
    /// The folder that was open, or "" for none.
    pub root: String,
    /// What the file on disk was then, as a hash; empty if there was no file.
    pub disk: String,
    pub text: String,
}

#[derive(Default)]
struct Inner {
    /// Edited file → the window whose copy it is.
    owners: HashMap<String, String>,
    /// Loom is quitting and you chose not to save: write nothing more.
    done: bool,
}

#[derive(Default)]
pub struct Backups(Mutex<Inner>);

impl Backups {
    fn lock(&self) -> MutexGuard<'_, Inner> {
        self.0.lock().unwrap_or_else(|e| e.into_inner())
    }
}

fn dir() -> PathBuf {
    dirs::home_dir().unwrap_or_else(|| PathBuf::from("/")).join(".loom/unsaved")
}

fn write(dir: &Path, b: &Backup) -> Result<(), String> {
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    // Unsaved text can be anything, a .env included: for you alone.
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700));
    }
    sessions::save_limited(dir, &b.path, &serde_json::to_string(b).map_err(|e| e.to_string())?, MAX_BYTES)
}

fn remove(dir: &Path, path: &str) {
    let _ = std::fs::remove_file(dir.join(sessions::file_name(path)));
}

/// The copies made in this folder. One that can't be read is left where it is.
fn read_all(dir: &Path, root: &str) -> Vec<Backup> {
    let Ok(entries) = std::fs::read_dir(dir) else { return Vec::new() };
    let mut out: Vec<Backup> = entries
        .flatten()
        .filter(|e| e.path().extension().is_some_and(|x| x == "json"))
        .filter_map(|e| serde_json::from_str::<Backup>(&std::fs::read_to_string(e.path()).ok()?).ok())
        .filter(|b| b.root == root)
        .collect();
    out.sort_by(|a, b| a.path.cmp(&b.path));
    out
}

#[tauri::command(async)]
pub fn backup_save(window: tauri::Window, state: State<Backups>, backup: Backup) -> Result<(), String> {
    // Held while writing, so a copy can't land just after it was thrown away.
    let mut inner = state.lock();
    if inner.done {
        return Ok(());
    }
    write(&dir(), &backup)?;
    inner.owners.insert(backup.path, window.label().to_string());
    Ok(())
}

/// These files' edits were saved or thrown away in this window.
#[tauri::command(async)]
pub fn backup_drop(window: tauri::Window, state: State<Backups>, paths: Vec<String>) {
    let mut inner = state.lock();
    for path in paths {
        if inner.owners.get(&path).is_none_or(|w| w == window.label()) {
            inner.owners.remove(&path);
            remove(&dir(), &path);
        }
    }
}

/// The edits left over in a folder, except those another window has open now.
#[tauri::command(async)]
pub fn backup_list(window: tauri::Window, state: State<Backups>, root: String) -> Vec<Backup> {
    let mut inner = state.lock();
    let mut found = read_all(&dir(), &root);
    found.retain(|b| inner.owners.get(&b.path).is_none_or(|w| w == window.label()));
    for b in &found {
        inner.owners.insert(b.path.clone(), window.label().to_string());
    }
    found
}

/// Quitting without saving: throw away every window's copies.
pub fn discard(app: &AppHandle) {
    let state = app.state::<Backups>();
    let mut inner = state.lock();
    inner.done = true;
    for (path, _) in inner.owners.drain() {
        remove(&dir(), &path);
    }
}

/// A window has gone. Copies it still had (it crashed) can be opened by another.
pub fn closed(app: &AppHandle, label: &str) {
    app.state::<Backups>().lock().owners.retain(|_, w| w != label);
}

#[cfg(test)]
mod tests {
    use super::*;

    fn backup(path: &str, root: &str) -> Backup {
        Backup { path: path.into(), root: root.into(), disk: "1".into(), text: "naïve\n\"text\"".into() }
    }

    #[test]
    fn comes_back_for_its_folder_only_until_removed() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path().join("unsaved");
        assert!(read_all(&dir, "/a").is_empty());
        for b in [backup("/a/y.ts", "/a"), backup("/a/x.ts", "/a"), backup("/b/x.ts", "/b"), backup("/tmp/n.txt", "")] {
            write(&dir, &b).unwrap();
        }
        std::fs::write(dir.join("broken.json"), "{").unwrap();
        assert_eq!(read_all(&dir, "/a"), vec![backup("/a/x.ts", "/a"), backup("/a/y.ts", "/a")]);
        assert_eq!(read_all(&dir, "").len(), 1);
        remove(&dir, "/a/x.ts");
        assert_eq!(read_all(&dir, "/a").len(), 1);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(std::fs::metadata(&dir).unwrap().permissions().mode() & 0o777, 0o700);
        }
    }
}
