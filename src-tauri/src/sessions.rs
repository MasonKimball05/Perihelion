//! Session restore: what a workspace looked like when you left it (open tabs,
//! editor groups, cursor positions, layout, terminals), one JSON file per
//! folder in ~/.loom/sessions/. The webview decides what goes in the JSON;
//! Rust only picks the file name and reads/writes it.
//!
//! Not localStorage: WebKit storage is shared by every Loom build on the
//! machine (dev and release), and it's awkward to inspect or delete.

use crate::pty::Terminals;
use std::path::{Path, PathBuf};
use tauri::State;

/// A session file bigger than this is a bug, not a session.
const MAX_BYTES: usize = 2 * 1024 * 1024;

/// FNV-1a, 64-bit. Written out (instead of std's DefaultHasher) because the
/// file name must stay the same across Rust releases, or every saved session
/// would be orphaned by a compiler upgrade.
pub fn fnv1a(text: &str) -> u64 {
    let mut h: u64 = 0xcbf2_9ce4_8422_2325;
    for b in text.as_bytes() {
        h ^= u64::from(*b);
        h = h.wrapping_mul(0x0000_0100_0000_01b3);
    }
    h
}

/// `~/code/My App` → `My-App-1a2b3c4d5e6f7a8b.json`: the folder's name so a
/// person can find it, the hash so two folders called `app` don't collide.
pub fn file_name(folder: &str) -> String {
    let folder = folder.trim_end_matches('/');
    let base: String = Path::new(folder)
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default()
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' || c == '.' { c } else { '-' })
        .take(40)
        .collect();
    let base = base.trim_start_matches('.');
    format!("{}-{:016x}.json", if base.is_empty() { "root" } else { base }, fnv1a(folder))
}

fn sessions_dir() -> PathBuf {
    dirs::home_dir().unwrap_or_else(|| PathBuf::from("/")).join(".loom/sessions")
}

pub fn load_from(dir: &Path, folder: &str) -> Result<Option<String>, String> {
    match std::fs::read_to_string(dir.join(file_name(folder))) {
        Ok(text) => Ok(Some(text)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e.to_string()),
    }
}

pub fn save_to(dir: &Path, folder: &str, data: &str) -> Result<(), String> {
    save_limited(dir, folder, data, MAX_BYTES)
}

pub(crate) fn save_limited(dir: &Path, folder: &str, data: &str, max: usize) -> Result<(), String> {
    if data.len() > max {
        return Err("too large to save".into());
    }
    serde_json::from_str::<serde_json::Value>(data).map_err(|e| format!("not JSON: {e}"))?;
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    // Write then rename, so a crash mid-write never leaves half a file.
    let path = dir.join(file_name(folder));
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, data).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, &path).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn session_load(folder: String) -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(move || load_from(&sessions_dir(), &folder)).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn session_save(folder: String, data: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || save_to(&sessions_dir(), &folder, &data)).await.map_err(|e| e.to_string())?
}

/// The Local AI conversation for each folder, in ~/.loom/local-ai/ (same file
/// names as the sessions). Separate from the session file because it's much
/// bigger (the model's whole history) and changes at a different pace.
const LOCAL_AI_MAX_BYTES: usize = 24 * 1024 * 1024;

fn local_ai_dir() -> PathBuf {
    dirs::home_dir().unwrap_or_else(|| PathBuf::from("/")).join(".loom/local-ai")
}

#[tauri::command]
pub async fn local_ai_load(folder: String) -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(move || load_from(&local_ai_dir(), &folder)).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn local_ai_save(folder: String, data: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || save_limited(&local_ai_dir(), &folder, &data, LOCAL_AI_MAX_BYTES)).await.map_err(|e| e.to_string())?
}

/// The folder a terminal's shell is in right now (after any `cd`), so a
/// restored terminal opens where you left it. macOS has no /proc; `lsof`
/// reports a process's working directory as its `cwd` file descriptor.
#[tauri::command]
pub async fn pty_cwd(terms: State<'_, Terminals>, id: u32) -> Result<Option<String>, String> {
    let Some(pid) = terms.pid(id) else { return Ok(None) };
    // Windows has no lsof: a restored terminal opens in the folder it started in.
    if cfg!(windows) {
        let _ = pid;
        return Ok(None);
    }
    tauri::async_runtime::spawn_blocking(move || {
        let out = std::process::Command::new("lsof")
            .args(["-a", "-p", &pid.to_string(), "-d", "cwd", "-Fn"])
            .output()
            .map_err(|e| e.to_string())?;
        Ok(parse_lsof_cwd(&String::from_utf8_lossy(&out.stdout)))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// `lsof -F` prints one field per line, tagged by its first letter; `n` is the name.
pub fn parse_lsof_cwd(out: &str) -> Option<String> {
    out.lines().find_map(|l| l.strip_prefix('n')).map(String::from)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fnv_matches_the_reference_values() {
        assert_eq!(fnv1a(""), 0xcbf29ce484222325);
        assert_eq!(fnv1a("a"), 0xaf63dc4c8601ec8c);
        assert_eq!(fnv1a("foobar"), 0x85944171f73967e8);
    }

    #[test]
    fn file_names_are_readable_safe_and_distinct() {
        let a = file_name("/Users/me/code/app");
        let b = file_name("/Users/me/other/app");
        assert!(a.starts_with("app-") && a.ends_with(".json"));
        assert_ne!(a, b);
        assert_eq!(file_name("/Users/me/code/app/"), a, "a trailing slash is the same folder");
        assert!(file_name("/x/My App (old)").starts_with("My-App--old--"));
        assert!(file_name("/x/..").starts_with("root-"), "no name, no path separators");
        assert!(file_name("/").starts_with("root-"));
        assert!(file_name("/x/.hidden").starts_with("hidden-"));
    }

    #[test]
    fn saves_and_loads_by_folder() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(load_from(dir.path(), "/a").unwrap(), None);
        save_to(dir.path(), "/a", r#"{"tabs":[1]}"#).unwrap();
        save_to(dir.path(), "/b", r#"{"tabs":[2]}"#).unwrap();
        assert_eq!(load_from(dir.path(), "/a").unwrap().as_deref(), Some(r#"{"tabs":[1]}"#));
        assert_eq!(load_from(dir.path(), "/b").unwrap().as_deref(), Some(r#"{"tabs":[2]}"#));
        assert!(save_to(dir.path(), "/a", "not json").is_err());
        assert_eq!(load_from(dir.path(), "/a").unwrap().as_deref(), Some(r#"{"tabs":[1]}"#), "a bad save keeps the old file");
    }

    #[test]
    fn reads_the_cwd_out_of_lsof_output() {
        assert_eq!(parse_lsof_cwd("p4242\nfcwd\nn/Users/me/code\n").as_deref(), Some("/Users/me/code"));
        assert_eq!(parse_lsof_cwd(""), None);
    }
}
