//! Perihelion was called Loom until January 2027. The first time it starts, it
//! copies what Loom left on this computer:
//!
//!   ~/.loom                      → ~/.perihelion (settings, sessions, history…)
//!   the web view's own storage   → the same, under Perihelion's ID (breakpoints,
//!                                  recent folders…; src/oldName.ts renames its keys)
//!
//! Loom's own copies are left as they were. Each copy is made beside its place
//! and renamed into it once whole, so one that stops halfway is never taken for
//! the real thing: the next start begins it again.

use std::path::{Path, PathBuf};

const OLD_ID: &str = "com.masonkimball.loom";

/// ~/.perihelion, where everything of yours lives.
pub fn data_dir() -> PathBuf {
    dirs::home_dir().unwrap_or_else(|| PathBuf::from("/")).join(".perihelion")
}

/// Where the system's web view keeps what a page stores, for an app with this ID.
fn web_storage(id: &str) -> Option<PathBuf> {
    if cfg!(target_os = "macos") {
        Some(dirs::home_dir()?.join("Library/WebKit").join(id))
    } else {
        Some(dirs::data_local_dir()?.join(id))
    }
}

/// Copies what's still to be copied. Call it before the first window opens: the web view makes its storage then.
pub fn bring_over(id: &str) {
    let mut jobs = vec![(dirs::home_dir().map(|h| h.join(".loom")), Some(data_dir()))];
    if id != OLD_ID {
        jobs.push((web_storage(OLD_ID), web_storage(id)));
    }
    for (old, new) in jobs {
        let (Some(old), Some(new)) = (old, new) else { continue };
        if let Err(e) = copy_once(&old, &new) {
            eprintln!("Couldn't copy {} to {}: {e}", old.display(), new.display());
        }
    }
}

/// Copies a folder to a place that doesn't exist yet. True if it did.
fn copy_once(old: &Path, new: &Path) -> std::io::Result<bool> {
    if new.symlink_metadata().is_ok() || !old.is_dir() {
        return Ok(false);
    }
    let name = new.file_name().unwrap_or_default().to_string_lossy();
    let part = new.with_file_name(format!("{name}.copying"));
    if part.symlink_metadata().is_ok() {
        std::fs::remove_dir_all(&part)?;
    }
    copy_folder(old, &part)?;
    std::fs::rename(&part, new)?;
    Ok(true)
}

fn copy_folder(from: &Path, to: &Path) -> std::io::Result<()> {
    std::fs::create_dir_all(to)?;
    for entry in std::fs::read_dir(from)? {
        let entry = entry?;
        let (path, there) = (entry.path(), to.join(entry.file_name()));
        let kind = entry.file_type()?;
        if kind.is_dir() {
            copy_folder(&path, &there)?;
        } else if kind.is_symlink() {
            copy_link(&path, &there)?;
        } else if kind.is_file() {
            std::fs::copy(&path, &there)?; // with its permissions
        }
    }
    std::fs::set_permissions(to, std::fs::metadata(from)?.permissions())
}

/// A link stays a link (settings.json kept in a dotfiles folder, say).
#[cfg(unix)]
fn copy_link(link: &Path, there: &Path) -> std::io::Result<()> {
    std::os::unix::fs::symlink(std::fs::read_link(link)?, there)
}

/// Making links needs a special right on Windows, so what it points to is copied.
#[cfg(not(unix))]
fn copy_link(link: &Path, there: &Path) -> std::io::Result<()> {
    if link.is_dir() {
        copy_folder(link, there)
    } else {
        std::fs::copy(link, there).map(|_| ())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn loom(top: &Path) -> (PathBuf, PathBuf) {
        let old = top.join(".loom");
        std::fs::create_dir_all(old.join("sessions/deep")).unwrap();
        std::fs::write(old.join("settings.json"), "{ \"tabSize\": 3 }").unwrap();
        std::fs::write(old.join("sessions/deep/a.json"), "a").unwrap();
        (old, top.join(".perihelion"))
    }

    fn read(dir: &Path, file: &str) -> String {
        std::fs::read_to_string(dir.join(file)).unwrap()
    }

    #[test]
    fn copies_everything_and_leaves_the_old_folder() {
        let t = tempfile::tempdir().unwrap();
        let (old, new) = loom(t.path());
        assert!(copy_once(&old, &new).unwrap());
        assert_eq!((read(&new, "settings.json"), read(&new, "sessions/deep/a.json")), (read(&old, "settings.json"), "a".into()));
        assert!(!t.path().join(".perihelion.copying").exists());
    }

    #[test]
    fn does_nothing_without_loom_or_a_second_time() {
        let t = tempfile::tempdir().unwrap();
        assert!(!copy_once(&t.path().join(".loom"), &t.path().join(".perihelion")).unwrap());
        assert!(!t.path().join(".perihelion").exists());

        let (old, new) = loom(t.path());
        assert!(copy_once(&old, &new).unwrap());
        std::fs::write(new.join("settings.json"), "mine now").unwrap();
        assert!(!copy_once(&old, &new).unwrap());
        assert_eq!(read(&new, "settings.json"), "mine now");
    }

    #[test]
    fn a_copy_that_stopped_halfway_starts_again() {
        let t = tempfile::tempdir().unwrap();
        let (old, new) = loom(t.path());
        let part = t.path().join(".perihelion.copying");
        std::fs::create_dir_all(&part).unwrap();
        std::fs::write(part.join("settings.json"), "{ \"tab").unwrap();
        std::fs::write(part.join("stray"), "").unwrap();
        assert!(copy_once(&old, &new).unwrap());
        assert_eq!(read(&new, "settings.json"), "{ \"tabSize\": 3 }");
        assert!(!new.join("stray").exists() && !part.exists());
    }

    #[cfg(unix)]
    #[test]
    fn keeps_links_and_permissions_and_never_half_copies() {
        use std::os::unix::fs::PermissionsExt;
        let t = tempfile::tempdir().unwrap();
        let (old, new) = loom(t.path());
        std::os::unix::fs::symlink("/elsewhere/style.css", old.join("style.css")).unwrap();
        let mode = |p: &Path, m| std::fs::set_permissions(p, std::fs::Permissions::from_mode(m)).unwrap();
        mode(&old.join("settings.json"), 0o600);
        // A folder that can't be read: nothing is put in place, so the next start tries again.
        mode(&old.join("sessions"), 0o000);
        assert!(copy_once(&old, &new).is_err() && !new.exists());
        mode(&old.join("sessions"), 0o700);
        assert!(copy_once(&old, &new).unwrap());
        let bits = |p: PathBuf| std::fs::metadata(p).unwrap().permissions().mode() & 0o777;
        assert_eq!((bits(new.join("settings.json")), bits(new.join("sessions"))), (0o600, 0o700));
        assert_eq!(std::fs::read_link(new.join("style.css")).unwrap(), Path::new("/elsewhere/style.css"));
    }
}
