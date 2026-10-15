//! Blame: who last changed each line of a file, for the editor's blame gutter
//! and the current-line annotation.
//!
//! `git blame --porcelain` is parsed here and handed to the UI as runs of
//! consecutive lines from the same commit, with each commit listed once.
//! Results are cached per file, keyed by HEAD and the file's size and mtime,
//! so toggling the gutter or switching tabs costs nothing, and saving (which
//! changes the mtime) or committing (which moves HEAD) re-runs it.

use crate::scm::{check_path, read};
use serde::Serialize;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::SystemTime;

#[derive(Serialize, Debug, Clone, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct BlameCommit {
    pub sha: String,
    pub author: String,
    pub email: String,
    /// Unix seconds.
    pub time: i64,
    pub summary: String,
    /// The line isn't committed yet (git reports the all-zero SHA).
    pub uncommitted: bool,
    /// For "show this commit" on a renamed file: the path in the parent.
    pub previous_path: Option<String>,
}

#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct BlameRun {
    /// 1-based first line.
    pub start: u32,
    pub count: u32,
    /// Index into `commits`.
    pub commit: u32,
}

#[derive(Serialize, Debug, Clone, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct Blame {
    pub commits: Vec<BlameCommit>,
    pub runs: Vec<BlameRun>,
}

fn is_sha(s: &str) -> bool {
    (s.len() == 40 || s.len() == 64) && s.bytes().all(|b| b.is_ascii_hexdigit())
}

/// Parses `git blame --porcelain`.
///
/// Each line of the file is a header (`<sha> <orig line> <final line>
/// [<lines in group>]`), then, the first time a commit appears, its
/// `key value` lines (author, author-time, summary, previous, ...), then the
/// line's content prefixed by a tab.
pub fn parse_porcelain(raw: &str) -> Blame {
    let mut out = Blame::default();
    let mut index: HashMap<String, u32> = HashMap::new();
    let mut current: Option<u32> = None;
    for line in raw.split('\n') {
        if line.starts_with('\t') {
            continue;
        }
        let mut words = line.split(' ');
        let first = words.next().unwrap_or("");
        if is_sha(first) {
            let nums: Vec<u32> = words.filter_map(|w| w.parse().ok()).collect();
            let Some(&final_line) = nums.get(1) else { continue };
            let next = index.len() as u32;
            let c = *index.entry(first.to_string()).or_insert_with(|| {
                out.commits.push(BlameCommit { sha: first.to_string(), uncommitted: first.bytes().all(|b| b == b'0'), ..Default::default() });
                next
            });
            current = Some(c);
            // Extend the previous run if it's the same commit and the next line.
            match out.runs.last_mut() {
                Some(r) if r.commit == c && r.start + r.count == final_line => r.count += 1,
                _ => out.runs.push(BlameRun { start: final_line, count: 1, commit: c }),
            }
            continue;
        }
        let Some(c) = current else { continue };
        let commit = &mut out.commits[c as usize];
        let (key, value) = line.split_once(' ').unwrap_or((line, ""));
        match key {
            "author" => commit.author = value.to_string(),
            "author-mail" => commit.email = value.trim_start_matches('<').trim_end_matches('>').to_string(),
            "author-time" => commit.time = value.parse().unwrap_or(0),
            "summary" => commit.summary = value.to_string(),
            // "previous <sha> <path>": the path may contain spaces.
            "previous" => commit.previous_path = value.split_once(' ').map(|(_, p)| p.to_string()),
            _ => {}
        }
    }
    out
}

type Key = (PathBuf, String);
struct Entry {
    head: String,
    stamp: (u64, Option<SystemTime>),
    blame: Blame,
}

static CACHE: Mutex<Option<HashMap<Key, Entry>>> = Mutex::new(None);
const CACHE_LIMIT: usize = 64;

/// Blame for `path` as it is on disk. Lines you haven't committed show as
/// `uncommitted`.
pub fn blame(top: &Path, path: &str) -> Result<Blame, String> {
    let path = check_path(path)?;
    let head = read(top, &["rev-parse", "--verify", "--quiet", "HEAD"]).map_err(|_| "Nothing is committed yet.".to_string())?.trim().to_string();
    let meta = std::fs::metadata(top.join(path)).map_err(|e| e.to_string())?;
    let stamp = (meta.len(), meta.modified().ok());
    let key = (top.to_path_buf(), path.to_string());
    if let Some(e) = CACHE.lock().unwrap_or_else(|e| e.into_inner()).as_ref().and_then(|m| m.get(&key)) {
        if e.head == head && e.stamp == stamp {
            return Ok(e.blame.clone());
        }
    }
    let raw = read(top, &["blame", "--porcelain", "--", path]).map_err(|e| {
        if e.contains("no such path") {
            "This file isn't committed yet.".to_string()
        } else {
            e
        }
    })?;
    let b = parse_porcelain(&raw);
    let mut guard = CACHE.lock().unwrap_or_else(|e| e.into_inner());
    let map = guard.get_or_insert_with(HashMap::new);
    if map.len() >= CACHE_LIMIT {
        map.clear();
    }
    map.insert(key, Entry { head, stamp, blame: b.clone() });
    Ok(b)
}

#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CommitDetails {
    pub sha: String,
    pub author: String,
    pub email: String,
    pub time: i64,
    /// The whole message, subject and body.
    pub message: String,
}

/// A full 40/64-character SHA, as blame reports them. Anything else is refused
/// (it could otherwise be an option or a range).
pub fn check_sha(sha: &str) -> Result<&str, String> {
    if is_sha(sha) {
        Ok(sha)
    } else {
        Err(format!("{sha:?} isn't a commit SHA"))
    }
}

pub fn commit_details(top: &Path, sha: &str) -> Result<CommitDetails, String> {
    let sha = check_sha(sha)?;
    let out = read(top, &["show", "-s", "--format=%H%x00%an%x00%ae%x00%at%x00%B", sha])?;
    let mut f = out.splitn(5, '\0');
    let mut next = || f.next().unwrap_or("").to_string();
    Ok(CommitDetails { sha: next(), author: next(), email: next(), time: next().parse().unwrap_or(0), message: next().trim_end().to_string() })
}

/// One file before and after a commit (its first parent → the commit), for
/// "Show this commit" when the History tab can't show it. `previous_path` is
/// where the file was in the parent if the commit renamed it.
pub fn commit_versions(top: &Path, sha: &str, path: &str, previous_path: Option<&str>) -> Result<crate::scm::Versions, String> {
    let sha = check_sha(sha)?;
    let path = check_path(path)?;
    let before = check_path(previous_path.unwrap_or(path))?;
    let parent = crate::scm::blob(top, &format!("{sha}^:{before}"))?;
    let after = crate::scm::blob(top, &format!("{sha}:{path}"))?;
    Ok(match (crate::scm::as_text(parent), crate::scm::as_text(after)) {
        (Ok(original), Ok(modified)) => crate::scm::Versions { original, modified, note: None },
        (Err(why), _) | (_, Err(why)) => crate::scm::Versions { original: String::new(), modified: String::new(), note: Some(format!("This file is {why}.")) },
    })
}

// ---------------- commands ----------------

async fn blocking<T: Send + 'static>(f: impl FnOnce() -> Result<T, String> + Send + 'static) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(f).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn scm_blame(top: String, path: String) -> Result<Blame, String> {
    blocking(move || blame(Path::new(&top), &path)).await
}

#[tauri::command]
pub async fn scm_commit_details(top: String, sha: String) -> Result<CommitDetails, String> {
    blocking(move || commit_details(Path::new(&top), &sha)).await
}

#[tauri::command]
pub async fn scm_commit_versions(top: String, sha: String, path: String, previous_path: Option<String>) -> Result<crate::scm::Versions, String> {
    blocking(move || commit_versions(Path::new(&top), &sha, &path, previous_path.as_deref())).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::scm::git;
    use std::fs;

    fn repo() -> (tempfile::TempDir, PathBuf) {
        let t = tempfile::tempdir().unwrap();
        for args in [
            vec!["init", "-q", "-b", "main"],
            vec!["config", "user.email", "test@example.com"],
            vec!["config", "commit.gpgsign", "false"],
        ] {
            git(t.path(), &args, true, None).unwrap();
        }
        let top = crate::scm::toplevel(t.path()).unwrap();
        (t, top)
    }

    fn commit_as(top: &Path, who: &str, file: &str, text: &str, msg: &str) {
        fs::write(top.join(file), text).unwrap();
        git(top, &["add", "-A"], true, None).unwrap();
        git(top, &["-c", &format!("user.name={who}"), "commit", "-q", "-m", msg], true, None).unwrap();
    }

    #[test]
    fn parses_porcelain_groups_and_metadata() {
        let a = "a".repeat(40);
        let b = "b".repeat(40);
        let z = "0".repeat(40);
        let raw = format!(
            "{a} 1 1 2\nauthor Ada\nauthor-mail <ada@x.org>\nauthor-time 100\nauthor-tz +0000\nsummary First one\nboundary\nfilename f.txt\n\tline 1\n\
{a} 2 2\n\tline 2\n\
{b} 3 3 1\nauthor Bob Smith\nauthor-mail <bob@x.org>\nauthor-time 200\nsummary Second\nprevious {a} old name.txt\nfilename f.txt\n\tline 3\n\
{a} 3 4 1\nfilename f.txt\n\tline 4\n\
{z} 5 5 1\nauthor Not Committed Yet\nauthor-mail <not.committed.yet>\nauthor-time 300\nsummary Version of f.txt from f.txt\nfilename f.txt\n\tline 5\n"
        );
        let bl = parse_porcelain(&raw);
        assert_eq!(bl.commits.len(), 3);
        assert_eq!((bl.commits[0].author.as_str(), bl.commits[0].email.as_str(), bl.commits[0].time), ("Ada", "ada@x.org", 100));
        assert_eq!(bl.commits[1].summary, "Second");
        assert_eq!(bl.commits[1].previous_path.as_deref(), Some("old name.txt"));
        assert!(bl.commits[2].uncommitted && !bl.commits[0].uncommitted);
        let runs: Vec<(u32, u32, u32)> = bl.runs.iter().map(|r| (r.start, r.count, r.commit)).collect();
        assert_eq!(runs, vec![(1, 2, 0), (3, 1, 1), (4, 1, 0), (5, 1, 2)]);
    }

    #[test]
    fn blames_a_real_file_and_reruns_after_a_change() {
        let (_t, top) = repo();
        commit_as(&top, "Ada", "f.txt", "one\ntwo\nthree\n", "add f");
        commit_as(&top, "Bob", "f.txt", "one\nTWO\nthree\n", "shout two");
        let bl = blame(&top, "f.txt").unwrap();
        let who: Vec<&str> = bl.runs.iter().map(|r| bl.commits[r.commit as usize].author.as_str()).collect();
        assert_eq!(who, vec!["Ada", "Bob", "Ada"]);
        assert_eq!(bl.commits[bl.runs[1].commit as usize].summary, "shout two");

        // Cached: same answer. Then an unsaved-to-git edit on disk shows as uncommitted.
        assert_eq!(blame(&top, "f.txt").unwrap(), bl);
        fs::write(top.join("f.txt"), "one\nTWO\nthree\nfour, longer\n").unwrap();
        let bl2 = blame(&top, "f.txt").unwrap();
        let last = bl2.runs.last().unwrap();
        assert_eq!((last.start, last.count), (4, 1));
        assert!(bl2.commits[last.commit as usize].uncommitted);

        let sha = bl.commits[bl.runs[1].commit as usize].sha.clone();
        let d = commit_details(&top, &sha).unwrap();
        assert_eq!((d.author.as_str(), d.message.as_str()), ("Bob", "shout two"));
        assert!(commit_details(&top, "HEAD").is_err(), "only full SHAs");
        assert!(commit_details(&top, "--all").is_err());
        let v = commit_versions(&top, &sha, "f.txt", None).unwrap();
        assert_eq!((v.original.as_str(), v.modified.as_str()), ("one\ntwo\nthree\n", "one\nTWO\nthree\n"));
        let first = &bl.commits[bl.runs[0].commit as usize].sha;
        assert_eq!(commit_versions(&top, first, "f.txt", None).unwrap().original, "", "a root commit has no parent");

        fs::write(top.join("new.txt"), "x\n").unwrap();
        assert!(blame(&top, "new.txt").is_err());
        assert!(blame(&top, "../etc/passwd").is_err());
    }
}
