//! File watching: tells a window when files in its workspace change on disk
//! (another editor, `git checkout`, a code generator, a formatter run in the
//! terminal), so the explorer, git colours and open editors stay current.
//!
//! The `notify` crate wraps macOS's FSEvents. Events come in bursts (a
//! checkout touches hundreds of files, a save is write + rename), so they're
//! collected until things have been quiet for 150 ms and sent as one
//! `fs-changed` event listing every path that changed. Like terminals, each
//! watcher belongs to one window: events go only there, and the watcher stops
//! when that window closes, reloads or opens another folder.

use notify::{EventKind, RecursiveMode, Watcher};
use serde::Serialize;
use std::collections::{BTreeSet, HashMap};
use std::path::{Component, Path, PathBuf};
use std::sync::mpsc;
use std::sync::Mutex;
use std::time::Duration;
use tauri::{AppHandle, Emitter, State};

const QUIET: Duration = Duration::from_millis(150);

/// Folders whose churn nobody wants to hear about (and that can be huge).
const IGNORED_DIRS: &[&str] = &["node_modules", "target", "__pycache__", ".venv"];
/// Inside `.git`, only these matter: HEAD moves on checkout, index on stage/commit.
const GIT_FILES: &[&str] = &["HEAD", "index"];

/// Should a change at `path` be reported for a workspace at `root`?
/// Pure, so the rules are unit-tested below.
pub fn should_report(root: &Path, path: &Path) -> bool {
    let Ok(rel) = path.strip_prefix(root) else { return false };
    let parts: Vec<String> = rel
        .components()
        .filter_map(|c| match c {
            Component::Normal(s) => Some(s.to_string_lossy().into_owned()),
            _ => None,
        })
        .collect();
    // `.name.perihelion-save` is Perihelion's own write-then-rename temp file (workspace.rs).
    if parts.iter().any(|p| IGNORED_DIRS.contains(&p.as_str()) || p == ".DS_Store" || p.ends_with(".perihelion-save")) {
        return false;
    }
    match parts.iter().position(|p| p == ".git") {
        // .git/HEAD and .git/index (not index.lock, not .git itself, not objects/…)
        Some(i) => parts.len() == i + 2 && GIT_FILES.contains(&parts[i + 1].as_str()),
        None => true,
    }
}

/// What just happened to `path`, in a language server's numbers: 1 created, 2
/// changed, 3 deleted. The events themselves can't say: macOS merges them, and
/// a save that renames a new file into place looks like both.
pub fn change_kind(path: &Path) -> u8 {
    let Ok(meta) = std::fs::symlink_metadata(path) else { return 3 };
    let new = meta.created().ok().and_then(|t| t.elapsed().ok()).is_some_and(|age| age < Duration::from_secs(5));
    if new { 1 } else { 2 }
}

/// The repository's own folder when it isn't `root/.git` (`root` is a folder
/// inside a repository, or a linked worktree): it needs watching too, for commits.
fn git_dir_elsewhere(root: &Path) -> Option<PathBuf> {
    let git = root.ancestors().map(|d| d.join(".git")).find(|g| g.exists())?;
    if git.is_dir() {
        return (git.parent() != Some(root)).then_some(git);
    }
    // A worktree's .git is a file that says where: "gitdir: /repo/.git/worktrees/x".
    let text = std::fs::read_to_string(&git).ok()?;
    let dir = git.parent()?.join(text.strip_prefix("gitdir:")?.trim());
    std::fs::canonicalize(dir).ok()
}

#[derive(Clone, Serialize)]
struct FsChanged {
    root: String,
    paths: Vec<String>,
}

struct Active {
    root: String,
    // Dropping the watcher stops FSEvents and closes the channel, which ends
    // the debounce thread.
    _watcher: notify::RecommendedWatcher,
}

#[derive(Default)]
pub struct Watchers {
    open: Mutex<HashMap<String, Active>>,
}

impl Watchers {
    /// Starts watching `root` for the window `owner`, replacing whatever it watched before.
    pub fn start(&self, app: AppHandle, owner: &str, root: &str) -> Result<(), String> {
        if self.open.lock().unwrap().get(owner).is_some_and(|a| a.root == root) {
            return Ok(());
        }
        self.stop(owner);
        // FSEvents reports real paths (/private/var/…, resolved symlinks), but
        // the UI knows the folder by the path it opened. Match on the real one,
        // report with the UI's.
        let shown = PathBuf::from(root);
        let real = std::fs::canonicalize(&shown).map_err(|e| format!("{root}: {e}"))?;
        let (tx, rx) = mpsc::channel::<PathBuf>();
        let mut watcher = notify::recommended_watcher(move |res: notify::Result<notify::Event>| {
            if let Ok(ev) = res {
                if matches!(ev.kind, EventKind::Access(_)) {
                    return;
                }
                for p in ev.paths {
                    let _ = tx.send(p);
                }
            }
        })
        .map_err(|e| e.to_string())?;
        watcher.watch(&real, RecursiveMode::Recursive).map_err(|e| e.to_string())?;
        let git = git_dir_elsewhere(&real);
        if let Some(g) = &git {
            let _ = watcher.watch(g, RecursiveMode::NonRecursive);
        }

        let target = owner.to_string();
        let root_s = root.to_string();
        std::thread::spawn(move || {
            // Block for the first path of a burst, then gather until it's quiet.
            while let Ok(first) = rx.recv() {
                let mut batch = BTreeSet::new();
                batch.insert(first);
                loop {
                    match rx.recv_timeout(QUIET) {
                        Ok(p) => {
                            batch.insert(p);
                        }
                        Err(mpsc::RecvTimeoutError::Timeout) => break,
                        Err(mpsc::RecvTimeoutError::Disconnected) => return,
                    }
                }
                // A commit in a repository kept elsewhere is reported as if it were in root/.git.
                let as_ours = |p: PathBuf| match &git {
                    Some(g) if p.parent() == Some(g) => real.join(".git").join(p.file_name().unwrap_or_default()),
                    _ => p,
                };
                let paths: Vec<String> = batch
                    .into_iter()
                    .map(as_ours)
                    .filter(|p| should_report(&real, p))
                    .map(|p| crate::platform::web_path(shown.join(p.strip_prefix(&real).unwrap_or(&p))).trim_end_matches('/').to_string())
                    .collect();
                if !paths.is_empty() {
                    let _ = app.emit_to(target.as_str(), "fs-changed", FsChanged { root: root_s.clone(), paths });
                }
            }
        });
        self.open.lock().unwrap().insert(owner.to_string(), Active { root: root.to_string(), _watcher: watcher });
        Ok(())
    }

    pub fn stop(&self, owner: &str) {
        self.open.lock().unwrap().remove(owner);
    }
}

#[tauri::command]
pub fn watch_start(app: AppHandle, window: tauri::Webview, watchers: State<Watchers>, root: String) -> Result<(), String> {
    watchers.start(app, window.label(), &root)
}

#[tauri::command]
pub fn watch_stop(window: tauri::Webview, watchers: State<Watchers>) {
    watchers.stop(window.label())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ok(p: &str) -> bool {
        should_report(Path::new("/ws"), Path::new(p))
    }

    #[test]
    fn reports_ordinary_files_and_folders() {
        assert!(ok("/ws/src/main.rs"));
        assert!(ok("/ws/README.md"));
        assert!(ok("/ws/src"));
        assert!(ok("/ws/.gitignore"));
        assert!(ok("/ws/.github/workflows/ci.yml"));
    }

    #[test]
    fn ignores_build_and_dependency_folders_at_any_depth() {
        assert!(!ok("/ws/node_modules/react/index.js"));
        assert!(!ok("/ws/node_modules"));
        assert!(!ok("/ws/src-tauri/target/debug/perihelion"));
        assert!(!ok("/ws/app/__pycache__/views.cpython-312.pyc"));
        assert!(!ok("/ws/.venv/lib/site.py"));
        assert!(!ok("/ws/src/.DS_Store"));
        assert!(!ok("/ws/src/.main.rs.perihelion-save"));
        // A name that merely contains one is fine.
        assert!(ok("/ws/src/target_list.py"));
    }

    #[test]
    fn inside_git_only_head_and_index_count() {
        assert!(ok("/ws/.git/HEAD"));
        assert!(ok("/ws/.git/index"));
        assert!(!ok("/ws/.git/index.lock"));
        assert!(!ok("/ws/.git"));
        assert!(!ok("/ws/.git/objects/ab/cdef"));
        assert!(!ok("/ws/.git/refs/heads/HEAD"));
        assert!(!ok("/ws/.git/logs/HEAD"));
        // A nested repo's HEAD is still a HEAD; one in node_modules isn't.
        assert!(ok("/ws/vendor/lib/.git/HEAD"));
        assert!(!ok("/ws/node_modules/x/.git/HEAD"));
    }

    #[test]
    fn finds_a_repository_kept_elsewhere() {
        let dir = tempfile::tempdir().unwrap();
        let repo = std::fs::canonicalize(dir.path()).unwrap();
        std::fs::create_dir_all(repo.join(".git/worktrees/w")).unwrap();
        std::fs::create_dir_all(repo.join("app/web")).unwrap();
        std::fs::create_dir_all(repo.join("tree/src")).unwrap();
        std::fs::write(repo.join("tree/.git"), "gitdir: ../.git/worktrees/w\n").unwrap();
        assert_eq!(git_dir_elsewhere(&repo), None); // watched with the folder
        assert_eq!(git_dir_elsewhere(&repo.join("app/web")), Some(repo.join(".git")));
        assert_eq!(git_dir_elsewhere(&repo.join("tree")), Some(repo.join(".git/worktrees/w")));
        assert_eq!(git_dir_elsewhere(&repo.join("tree/src")), Some(repo.join(".git/worktrees/w")));
    }

    #[test]
    fn says_what_happened_to_a_file() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("a.txt");
        assert_eq!(change_kind(&file), 3);
        std::fs::write(&file, "a").unwrap();
        assert_eq!(change_kind(&file), 1);
    }

    #[test]
    fn ignores_paths_outside_the_root() {
        assert!(!ok("/elsewhere/file.txt"));
        assert!(!ok("/wsx/file.txt"));
    }

    #[test]
    fn reports_real_changes_debounced_into_one_batch() {
        // Exercises FSEvents itself: write a few files quickly, expect them
        // in one batch, and nothing from node_modules.
        let dir = tempfile::tempdir().unwrap();
        let real = std::fs::canonicalize(dir.path()).unwrap();
        std::fs::create_dir(real.join("node_modules")).unwrap();
        let (tx, rx) = mpsc::channel();
        let mut w = notify::recommended_watcher(move |res: notify::Result<notify::Event>| {
            if let Ok(ev) = res {
                for p in ev.paths {
                    let _ = tx.send(p);
                }
            }
        })
        .unwrap();
        w.watch(&real, RecursiveMode::Recursive).unwrap();
        std::thread::sleep(Duration::from_millis(300));
        std::fs::write(real.join("a.txt"), "a").unwrap();
        std::fs::write(real.join("b.txt"), "b").unwrap();
        std::fs::write(real.join("node_modules/x.js"), "x").unwrap();
        let mut seen = BTreeSet::new();
        let deadline = std::time::Instant::now() + Duration::from_secs(5);
        while std::time::Instant::now() < deadline && !(seen.contains(&real.join("a.txt")) && seen.contains(&real.join("b.txt"))) {
            if let Ok(p) = rx.recv_timeout(Duration::from_millis(200)) {
                if should_report(&real, &p) {
                    seen.insert(p);
                }
            }
        }
        assert!(seen.contains(&real.join("a.txt")), "{seen:?}");
        assert!(seen.contains(&real.join("b.txt")), "{seen:?}");
        assert!(!seen.iter().any(|p| p.starts_with(real.join("node_modules"))));
    }
}
