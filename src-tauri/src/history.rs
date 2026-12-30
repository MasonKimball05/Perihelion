//! Local History: every version of a file Loom has seen (your saves, the
//! local model's edits, changes from outside to open files), kept outside the
//! project and outside git, so any of them can be looked at and restored.
//!
//! One folder per project under ~/.loom/history/ (named like the session
//! files): `index.jsonl`, one line per version, and `blobs/<hash>`, each
//! distinct content once. The webview decides what to record and when
//! (src/history.ts); this file stores, lists and prunes.

use crate::sessions::file_name;
use serde::{Deserialize, Serialize};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

/// Bigger files aren't kept (logs, data dumps).
const MAX_FILE: usize = 2 * 1024 * 1024;
/// Kept per file, newest first; older ones go at the next prune.
const KEEP_PER_FILE: usize = 100;
const KEEP_DAYS: u64 = 30;

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    /// Milliseconds since 1970.
    pub t: u64,
    /// Relative to the project, with "/".
    pub path: String,
    /// The content's hash; "" when the file didn't exist (deleted, or not yet created).
    pub hash: String,
    /// "save", "local-ai", "outside", "restore", "before".
    pub source: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub label: String,
    /// Groups the edits of one local-model message ("<conversation>:<message>").
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub tag: String,
    #[serde(default)]
    pub size: u64,
}

#[derive(Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Record {
    /// Absolute.
    pub path: String,
    /// The new content; None: read it from disk now (missing: record a deletion).
    pub text: Option<String>,
    /// What it was just before, when the caller knows (None in `before_known` means "didn't exist").
    #[serde(default)]
    pub before: Option<String>,
    #[serde(default)]
    pub before_known: bool,
    pub source: String,
    #[serde(default)]
    pub label: String,
    #[serde(default)]
    pub tag: String,
}

fn history_root() -> PathBuf {
    dirs::home_dir().unwrap_or_else(|| PathBuf::from("/")).join(".loom/history")
}

pub fn project_dir(base: &Path, root: &str) -> PathBuf {
    base.join(file_name(root).trim_end_matches(".json"))
}

/// FNV-1a over the bytes, plus the length: a content address (not security-sensitive).
pub fn hash(text: &str) -> String {
    format!("{:016x}{:x}", crate::sessions::fnv1a(text), text.len())
}

fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

fn rel(root: &str, path: &str) -> Option<String> {
    let root = root.trim_end_matches(['/', '\\']).replace('\\', "/");
    let p = path.replace('\\', "/");
    p.strip_prefix(&format!("{root}/")).map(String::from)
}

pub fn read_index(dir: &Path) -> Vec<Entry> {
    let Ok(text) = fs::read_to_string(dir.join("index.jsonl")) else { return Vec::new() };
    text.lines().filter_map(|l| serde_json::from_str(l).ok()).collect()
}

fn last_for(index: &[Entry], path: &str) -> Option<Entry> {
    index.iter().rev().find(|e| e.path == path).cloned()
}

fn store_blob(dir: &Path, text: &str) -> Result<String, String> {
    let h = hash(text);
    let blobs = dir.join("blobs");
    let file = blobs.join(&h);
    if !file.exists() {
        fs::create_dir_all(&blobs).map_err(|e| e.to_string())?;
        let tmp = file.with_extension("tmp");
        fs::write(&tmp, text).map_err(|e| e.to_string())?;
        fs::rename(&tmp, &file).map_err(|e| e.to_string())?;
    }
    Ok(h)
}

/// Records versions; skips one that's the same as the file's last. Returns how many were added.
pub fn record(base: &Path, root: &str, records: Vec<Record>) -> Result<usize, String> {
    let dir = project_dir(base, root);
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let mut index = read_index(&dir);
    let mut lines = String::new();
    let mut added = 0;
    for r in records {
        let Some(path) = rel(root, &r.path) else { continue };
        if path.starts_with(".git/") || path.contains("/node_modules/") || path.starts_with("node_modules/") {
            continue;
        }
        let text = match r.text {
            Some(t) => Some(t),
            None => match fs::read(&r.path) {
                Ok(bytes) => match crate::encoding::decode(bytes) {
                    Some((t, _)) => Some(t),
                    None => continue, // binary: not kept
                },
                Err(_) => None, // gone
            },
        };
        if text.as_ref().is_some_and(|t| t.len() > MAX_FILE) {
            continue;
        }
        let t = now_ms();
        let push = |e: Entry, index: &mut Vec<Entry>, lines: &mut String| -> Result<(), String> {
            lines.push_str(&serde_json::to_string(&e).map_err(|e| e.to_string())?);
            lines.push('\n');
            index.push(e);
            Ok(())
        };
        // The version before, if this file has no history yet: so it can be restored.
        if r.before_known && last_for(&index, &path).is_none() {
            let before_hash = match &r.before {
                Some(b) if b.len() <= MAX_FILE => store_blob(&dir, b)?,
                Some(_) => String::new(),
                None => String::new(),
            };
            let size = r.before.as_ref().map(|b| b.len() as u64).unwrap_or(0);
            push(Entry { t: t.saturating_sub(1), path: path.clone(), hash: before_hash, source: "before".into(), label: String::new(), tag: String::new(), size }, &mut index, &mut lines)?;
        }
        let new_hash = match &text {
            Some(t) => store_blob(&dir, t)?,
            None => String::new(),
        };
        if last_for(&index, &path).is_some_and(|l| l.hash == new_hash) {
            continue;
        }
        let size = text.as_ref().map(|t| t.len() as u64).unwrap_or(0);
        push(Entry { t, path, hash: new_hash, source: r.source, label: r.label, tag: r.tag, size }, &mut index, &mut lines)?;
        added += 1;
    }
    if !lines.is_empty() {
        let mut f = fs::OpenOptions::new().create(true).append(true).open(dir.join("index.jsonl")).map_err(|e| e.to_string())?;
        f.write_all(lines.as_bytes()).map_err(|e| e.to_string())?;
    }
    Ok(added)
}

/// Newest first; one file's (`path` relative or absolute), or every file's since `since`.
pub fn list(base: &Path, root: &str, path: Option<&str>, since: Option<u64>) -> Vec<Entry> {
    let dir = project_dir(base, root);
    let want = path.map(|p| rel(root, p).unwrap_or_else(|| p.replace('\\', "/")));
    let mut out: Vec<Entry> = read_index(&dir)
        .into_iter()
        .filter(|e| want.as_ref().is_none_or(|w| &e.path == w) && since.is_none_or(|s| e.t >= s))
        .collect();
    out.reverse();
    out
}

pub fn read_blob(base: &Path, root: &str, hash: &str) -> Result<String, String> {
    if hash.is_empty() || !hash.chars().all(|c| c.is_ascii_hexdigit()) {
        return Err("not a version".into());
    }
    fs::read_to_string(project_dir(base, root).join("blobs").join(hash)).map_err(|e| format!("that version is gone: {e}"))
}

/// Drops entries older than KEEP_DAYS or beyond KEEP_PER_FILE per file (the
/// newest is always kept), and blobs nothing points at any more.
pub fn prune(base: &Path, root: &str, now: u64) -> Result<usize, String> {
    let dir = project_dir(base, root);
    let index = read_index(&dir);
    if index.is_empty() {
        return Ok(0);
    }
    let cutoff = now.saturating_sub(KEEP_DAYS * 24 * 3600 * 1000);
    let mut per_file: std::collections::HashMap<&str, usize> = std::collections::HashMap::new();
    let mut keep = vec![false; index.len()];
    for (i, e) in index.iter().enumerate().rev() {
        let n = per_file.entry(&e.path).or_insert(0);
        *n += 1;
        keep[i] = *n == 1 || (*n <= KEEP_PER_FILE && e.t >= cutoff);
    }
    let kept: Vec<&Entry> = index.iter().zip(&keep).filter(|(_, k)| **k).map(|(e, _)| e).collect();
    let dropped = index.len() - kept.len();
    if dropped == 0 {
        return Ok(0);
    }
    let mut text = String::new();
    for e in &kept {
        text.push_str(&serde_json::to_string(e).map_err(|e| e.to_string())?);
        text.push('\n');
    }
    let tmp = dir.join("index.jsonl.tmp");
    fs::write(&tmp, text).map_err(|e| e.to_string())?;
    fs::rename(&tmp, dir.join("index.jsonl")).map_err(|e| e.to_string())?;
    let live: std::collections::HashSet<&str> = kept.iter().map(|e| e.hash.as_str()).collect();
    if let Ok(rd) = fs::read_dir(dir.join("blobs")) {
        for f in rd.flatten() {
            if !live.contains(f.file_name().to_string_lossy().as_ref()) {
                let _ = fs::remove_file(f.path());
            }
        }
    }
    Ok(dropped)
}

#[tauri::command]
pub async fn history_record(root: String, records: Vec<Record>) -> Result<usize, String> {
    tauri::async_runtime::spawn_blocking(move || record(&history_root(), &root, records)).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn history_list(root: String, path: Option<String>, since: Option<u64>) -> Result<Vec<Entry>, String> {
    tauri::async_runtime::spawn_blocking(move || Ok(list(&history_root(), &root, path.as_deref(), since))).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn history_read(root: String, hash: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || read_blob(&history_root(), &root, &hash)).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn history_prune(root: String) -> Result<usize, String> {
    tauri::async_runtime::spawn_blocking(move || prune(&history_root(), &root, now_ms())).await.map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rec(path: &str, text: Option<&str>, source: &str) -> Record {
        Record { path: path.into(), text: text.map(String::from), before: None, before_known: false, source: source.into(), label: String::new(), tag: String::new() }
    }

    #[test]
    fn records_versions_once_and_lists_newest_first() {
        let base = tempfile::tempdir().unwrap();
        let root = "/proj";
        assert_eq!(record(base.path(), root, vec![rec("/proj/a.py", Some("x = 1\n"), "save")]).unwrap(), 1);
        // The same content again: nothing new.
        assert_eq!(record(base.path(), root, vec![rec("/proj/a.py", Some("x = 1\n"), "save")]).unwrap(), 0);
        record(base.path(), root, vec![rec("/proj/a.py", Some("x = 2\n"), "local-ai")]).unwrap();
        let l = list(base.path(), root, Some("/proj/a.py"), None);
        assert_eq!(l.iter().map(|e| e.source.as_str()).collect::<Vec<_>>(), vec!["local-ai", "save"]);
        assert_eq!(read_blob(base.path(), root, &l[1].hash).unwrap(), "x = 1\n");
        // Outside the project, .git and node_modules are skipped.
        assert_eq!(record(base.path(), root, vec![rec("/elsewhere/b.py", Some("y"), "save"), rec("/proj/.git/HEAD", Some("ref"), "outside")]).unwrap(), 0);
    }

    #[test]
    fn keeps_the_version_before_the_first_one() {
        let base = tempfile::tempdir().unwrap();
        let mut r = rec("/proj/new.py", Some("print(1)\n"), "local-ai");
        r.before_known = true; // and before is None: the file didn't exist
        record(base.path(), "/proj", vec![r]).unwrap();
        let l = list(base.path(), "/proj", Some("new.py"), None);
        assert_eq!(l.len(), 2);
        assert_eq!((l[1].source.as_str(), l[1].hash.as_str()), ("before", ""));
    }

    #[test]
    fn reads_the_disk_and_notices_deletions() {
        let base = tempfile::tempdir().unwrap();
        let proj = tempfile::tempdir().unwrap();
        let root = proj.path().to_string_lossy().to_string();
        let f = proj.path().join("a.txt");
        fs::write(&f, "hello").unwrap();
        record(base.path(), &root, vec![rec(&f.to_string_lossy(), None, "outside")]).unwrap();
        fs::remove_file(&f).unwrap();
        record(base.path(), &root, vec![rec(&f.to_string_lossy(), None, "outside")]).unwrap();
        let l = list(base.path(), &root, Some("a.txt"), None);
        assert_eq!(l.iter().map(|e| e.hash.is_empty()).collect::<Vec<_>>(), vec![true, false]);
    }

    #[test]
    fn prunes_old_and_extra_versions_but_keeps_the_newest() {
        let base = tempfile::tempdir().unwrap();
        for i in 0..(KEEP_PER_FILE + 5) {
            record(base.path(), "/proj", vec![rec("/proj/a.py", Some(&format!("v{i}")), "save")]).unwrap();
        }
        assert_eq!(prune(base.path(), "/proj", now_ms()).unwrap(), 5);
        assert_eq!(list(base.path(), "/proj", Some("a.py"), None).len(), KEEP_PER_FILE);
        let blobs = fs::read_dir(project_dir(base.path(), "/proj").join("blobs")).unwrap().count();
        assert_eq!(blobs, KEEP_PER_FILE);
        // Far in the future: everything is too old, but the newest stays.
        prune(base.path(), "/proj", now_ms() + 365 * 24 * 3600 * 1000).unwrap();
        assert_eq!(list(base.path(), "/proj", Some("a.py"), None).len(), 1);
    }
}
