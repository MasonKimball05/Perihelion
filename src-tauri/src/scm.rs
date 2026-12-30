//! Source control: the git side of the Source Control panel.
//!
//! Reads (status, file contents for diffs) run with GIT_OPTIONAL_LOCKS=0 like
//! the rest of Perihelion, so refreshing never fights a commit you're making in a
//! terminal. Writes (stage, unstage, discard, commit) must take git's index
//! lock, so they go through one mutex: two quick clicks can't race each other.
//!
//! Every path from the webview is relative to the repository root and is
//! checked (no absolute paths, no `..`) before it reaches git, always after
//! a `--` so a file named `--force` is just a file.

use serde::Serialize;
use std::io::Write;
use std::path::{Component, Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::Mutex;

static WRITE_LOCK: Mutex<()> = Mutex::new(());

/// Files bigger than this aren't shown in the diff view.
const MAX_DIFF_BYTES: usize = 5 * 1024 * 1024;

pub(crate) fn git(top: &Path, args: &[&str], write: bool, stdin: Option<&str>) -> Result<Vec<u8>, String> {
    git_env(top, args, write, stdin, &[])
}

/// Runs git with extra environment variables (no editor for rebase --continue,
/// batch-mode SSH for network operations...).
pub(crate) fn git_env(top: &Path, args: &[&str], write: bool, stdin: Option<&str>, env: &[(&str, &str)]) -> Result<Vec<u8>, String> {
    let mut cmd = Command::new("git");
    cmd.arg("-C").arg(top).args(["-c", "core.quotepath=off"]).args(args);
    cmd.env("GIT_TERMINAL_PROMPT", "0");
    for (k, v) in env {
        cmd.env(k, v);
    }
    if !write {
        cmd.env("GIT_OPTIONAL_LOCKS", "0");
    }
    cmd.stdin(if stdin.is_some() { Stdio::piped() } else { Stdio::null() });
    cmd.stdout(Stdio::piped()).stderr(Stdio::piped());
    let mut child = cmd.spawn().map_err(|e| format!("couldn't run git: {e}"))?;
    if let Some(input) = stdin {
        child.stdin.take().unwrap().write_all(input.as_bytes()).map_err(|e| e.to_string())?;
    }
    let out = child.wait_with_output().map_err(|e| e.to_string())?;
    if out.status.success() {
        Ok(out.stdout)
    } else {
        let err = String::from_utf8_lossy(&out.stderr).trim().to_string();
        Err(if err.is_empty() { format!("git {} failed", args.first().unwrap_or(&"")) } else { err })
    }
}

pub(crate) fn read(top: &Path, args: &[&str]) -> Result<String, String> {
    git(top, args, false, None).map(|b| String::from_utf8_lossy(&b).into_owned())
}

pub(crate) fn write_op(top: &Path, args: &[&str], stdin: Option<&str>) -> Result<String, String> {
    write_op_env(top, args, stdin, &[])
}

pub(crate) fn write_op_env(top: &Path, args: &[&str], stdin: Option<&str>, env: &[(&str, &str)]) -> Result<String, String> {
    let _guard = WRITE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    git_env(top, args, true, stdin, env).map(|b| String::from_utf8_lossy(&b).into_owned())
}

/// A repo-relative path from the UI: no absolute paths, no `..`, no NUL.
pub fn check_path(p: &str) -> Result<&str, String> {
    let ok = !p.is_empty()
        && !p.contains('\0')
        && Path::new(p).components().all(|c| matches!(c, Component::Normal(_) | Component::CurDir));
    if ok {
        Ok(p)
    } else {
        Err(format!("not a path inside the repository: {p:?}"))
    }
}

fn check_paths(paths: &[String]) -> Result<Vec<&str>, String> {
    paths.iter().map(|p| check_path(p)).collect()
}

/// The repository containing `folder`, or None if it isn't in one.
pub fn toplevel(folder: &Path) -> Option<PathBuf> {
    read(folder, &["rev-parse", "--show-toplevel"]).ok().map(|s| PathBuf::from(s.trim())).filter(|p| !p.as_os_str().is_empty())
}

#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Change {
    /// Relative to the repository root.
    pub path: String,
    /// For renames: where it came from.
    pub orig_path: Option<String>,
    /// One letter: M modified, A added, D deleted, R renamed, C copied,
    /// T type change, U untracked (in `changes`) or unmerged (in `conflicts`).
    pub status: String,
}

#[derive(Serialize, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    pub top: String,
    /// None when HEAD is detached.
    pub branch: Option<String>,
    pub upstream: Option<String>,
    pub ahead: u32,
    pub behind: u32,
    /// True before the first commit (no HEAD yet).
    pub initial: bool,
    pub staged: Vec<Change>,
    /// Unstaged changes to tracked files, then untracked files.
    pub changes: Vec<Change>,
    pub conflicts: Vec<Change>,
    /// A merge / rebase / cherry-pick in progress, if any.
    pub operation: Option<crate::git_ops::Operation>,
}

/// Parses `git status --porcelain=v2 -z --branch --untracked-files=all`.
///
/// Records are NUL-separated. "1" is an ordinary change, "2" a rename/copy
/// (followed by an extra NUL-terminated original path), "u" unmerged, "?"
/// untracked. The two-letter XY field is index (staged) then worktree.
pub fn parse_status(raw: &str) -> Status {
    let mut st = Status::default();
    let mut fields = raw.split('\0').filter(|f| !f.is_empty());
    while let Some(rec) = fields.next() {
        if let Some(h) = rec.strip_prefix("# ") {
            if let Some(v) = h.strip_prefix("branch.head ") {
                st.branch = (v != "(detached)").then(|| v.to_string());
            } else if let Some(v) = h.strip_prefix("branch.upstream ") {
                st.upstream = Some(v.to_string());
            } else if let Some(v) = h.strip_prefix("branch.ab ") {
                let mut it = v.split(' ');
                st.ahead = it.next().and_then(|a| a.trim_start_matches('+').parse().ok()).unwrap_or(0);
                st.behind = it.next().and_then(|b| b.trim_start_matches('-').parse().ok()).unwrap_or(0);
            } else if h == "branch.oid (initial)" {
                st.initial = true;
            }
            continue;
        }
        let kind = rec.as_bytes()[0];
        match kind {
            b'1' | b'2' => {
                // 1 XY sub mH mI mW hH hI path            (8 fields before the path)
                // 2 XY sub mH mI mW hH hI Xscore path     (9 fields before the path)
                let n = if kind == b'1' { 8 } else { 9 };
                let parts: Vec<&str> = rec.splitn(n + 1, ' ').collect();
                let (Some(xy), Some(path)) = (parts.get(1), parts.get(n)) else { continue };
                let orig = if kind == b'2' { fields.next().map(String::from) } else { None };
                let (x, y) = (&xy[0..1], &xy[1..2]);
                if x != "." {
                    st.staged.push(Change { path: path.to_string(), orig_path: orig.clone(), status: x.into() });
                }
                if y != "." {
                    // A rename shows up as staged; its unstaged side is a plain edit.
                    st.changes.push(Change { path: path.to_string(), orig_path: None, status: y.into() });
                }
            }
            b'u' => {
                // u XY sub m1 m2 m3 mW h1 h2 h3 path       (10 fields before the path)
                if let Some(path) = rec.splitn(11, ' ').nth(10) {
                    st.conflicts.push(Change { path: path.to_string(), orig_path: None, status: "U".into() });
                }
            }
            b'?' => st.changes.push(Change { path: rec[2..].to_string(), orig_path: None, status: "U".into() }),
            _ => {} // "!" ignored files: not asked for
        }
    }
    st
}

pub fn status(folder: &Path) -> Result<Option<Status>, String> {
    let Some(top) = toplevel(folder) else { return Ok(None) };
    let raw = read(&top, &["status", "--porcelain=v2", "-z", "--branch", "--untracked-files=all"])?;
    let mut st = parse_status(&raw);
    st.top = crate::platform::web_path(&top);
    st.operation = crate::git_ops::operation(&top);
    Ok(Some(st))
}

pub fn stage(top: &Path, paths: &[String]) -> Result<(), String> {
    let paths = check_paths(paths)?;
    // `add -A` also stages deletions of the named paths.
    let mut args = vec!["add", "-A", "--"];
    args.extend(paths);
    write_op(top, &args, None).map(|_| ())
}

pub fn stage_all(top: &Path) -> Result<(), String> {
    write_op(top, &["add", "-A"], None).map(|_| ())
}

pub fn unstage(top: &Path, paths: &[String], initial: bool) -> Result<(), String> {
    let paths = check_paths(paths)?;
    // Before the first commit there's no HEAD to restore from: just drop
    // the files from the index (they stay on disk).
    let mut args = if initial { vec!["rm", "--cached", "-r", "-q", "--"] } else { vec!["restore", "--staged", "--"] };
    args.extend(paths);
    write_op(top, &args, None).map(|_| ())
}

pub fn unstage_all(top: &Path, initial: bool) -> Result<(), String> {
    if initial {
        write_op(top, &["rm", "--cached", "-r", "-q", "--", "."], None).map(|_| ())
    } else {
        write_op(top, &["reset", "-q"], None).map(|_| ())
    }
}

/// Throws away unstaged edits to tracked files (back to the staged version).
/// Untracked files aren't touched here; the UI moves those to the Trash.
pub fn discard(top: &Path, paths: &[String]) -> Result<(), String> {
    let paths = check_paths(paths)?;
    let mut args = vec!["restore", "--worktree", "--"];
    args.extend(paths);
    write_op(top, &args, None).map(|_| ())
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Committed {
    pub sha: String,
    pub summary: String,
}

pub fn commit(top: &Path, message: &str, amend: bool) -> Result<Committed, String> {
    if message.trim().is_empty() {
        return Err("Write a commit message first.".into());
    }
    // The message goes in on stdin (-F -), so quotes and newlines need no escaping.
    let mut args = vec!["commit", "-F", "-"];
    if amend {
        args.push("--amend");
    }
    write_op(top, &args, Some(message))?;
    let sha = read(top, &["rev-parse", "--short", "HEAD"])?.trim().to_string();
    let summary = message.lines().next().unwrap_or("").trim().to_string();
    Ok(Committed { sha, summary })
}

/// The last commit's message, for "Amend".
pub fn last_message(top: &Path) -> Result<String, String> {
    read(top, &["log", "-1", "--format=%B"]).map(|s| s.trim_end().to_string())
}

/// What a commit message gets written from: the diff about to be committed
/// (the staged one, or every change when nothing is staged, the way Commit
/// stages everything then), the new files' names, and recent subjects so the
/// message matches the project's style.
#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CommitContext {
    pub diff: String,
    pub new_files: Vec<String>,
    pub recent: Vec<String>,
    /// The diff was cut short at MAX_MESSAGE_DIFF.
    pub truncated: bool,
}

const MAX_MESSAGE_DIFF: usize = 60 * 1024;

pub fn commit_context(top: &Path, staged: bool) -> Result<CommitContext, String> {
    let has_head = read(top, &["rev-parse", "--verify", "-q", "HEAD"]).is_ok();
    let diff = if staged {
        read(top, &["diff", "--cached", "--no-color", "--no-ext-diff", "-M"])?
    } else if has_head {
        read(top, &["diff", "HEAD", "--no-color", "--no-ext-diff", "-M"])?
    } else {
        String::new()
    };
    let new_files = if staged {
        Vec::new()
    } else {
        read(top, &["ls-files", "--others", "--exclude-standard", "-z"])?.split('\0').filter(|s| !s.is_empty()).map(String::from).collect()
    };
    let recent = if has_head { read(top, &["log", "-8", "--format=%s"])?.lines().map(String::from).collect() } else { Vec::new() };
    let truncated = diff.len() > MAX_MESSAGE_DIFF;
    let diff = if truncated {
        let mut cut = MAX_MESSAGE_DIFF;
        while !diff.is_char_boundary(cut) {
            cut -= 1;
        }
        diff[..cut].to_string()
    } else {
        diff
    };
    Ok(CommitContext { diff, new_files, recent, truncated })
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Versions {
    pub original: String,
    pub modified: String,
    /// Binary or too big: the UI says so instead of showing a diff.
    pub note: Option<String>,
}

pub(crate) fn blob(top: &Path, spec: &str) -> Result<Option<Vec<u8>>, String> {
    // A missing object (a new file has nothing in HEAD) is an empty side, not an error.
    match git(top, &["cat-file", "-e", spec], false, None) {
        Err(_) => Ok(None),
        Ok(_) => git(top, &["cat-file", "blob", spec], false, None).map(Some),
    }
}

pub(crate) fn as_text(bytes: Option<Vec<u8>>) -> Result<String, &'static str> {
    let Some(b) = bytes else { return Ok(String::new()) };
    if b.len() > MAX_DIFF_BYTES {
        return Err("too big to diff");
    }
    if b.iter().take(8000).any(|&c| c == 0) {
        return Err("binary");
    }
    String::from_utf8(b).map_err(|_| "binary")
}

/// Both sides of a diff. `staged`: HEAD → index. Otherwise: index → working tree.
pub fn versions(top: &Path, path: &str, staged: bool) -> Result<Versions, String> {
    let path = check_path(path)?;
    let (original, modified) = if staged {
        (blob(top, &format!("HEAD:{path}"))?, blob(top, &format!(":{path}"))?)
    } else {
        let index = blob(top, &format!(":{path}"))?;
        let file = top.join(path);
        let work = if file.is_file() { Some(std::fs::read(&file).map_err(|e| e.to_string())?) } else { None };
        (index, work)
    };
    Ok(match (as_text(original), as_text(modified)) {
        (Ok(original), Ok(modified)) => Versions { original, modified, note: None },
        (Err(why), _) | (_, Err(why)) => Versions { original: String::new(), modified: String::new(), note: Some(format!("This file is {why}.")) },
    })
}

pub fn init(folder: &Path) -> Result<(), String> {
    write_op(folder, &["init", "-q"], None).map(|_| ())
}

// ---------------- commands ----------------

async fn blocking<T: Send + 'static>(f: impl FnOnce() -> Result<T, String> + Send + 'static) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(f).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn scm_status(root: String) -> Result<Option<Status>, String> {
    blocking(move || status(Path::new(&root))).await
}

#[tauri::command]
pub async fn scm_stage(top: String, paths: Vec<String>) -> Result<(), String> {
    blocking(move || if paths.is_empty() { stage_all(Path::new(&top)) } else { stage(Path::new(&top), &paths) }).await
}

#[tauri::command]
pub async fn scm_unstage(top: String, paths: Vec<String>, initial: bool) -> Result<(), String> {
    blocking(move || if paths.is_empty() { unstage_all(Path::new(&top), initial) } else { unstage(Path::new(&top), &paths, initial) }).await
}

#[tauri::command]
pub async fn scm_discard(top: String, paths: Vec<String>) -> Result<(), String> {
    blocking(move || discard(Path::new(&top), &paths)).await
}

#[tauri::command]
pub async fn scm_commit(top: String, message: String, amend: bool) -> Result<Committed, String> {
    blocking(move || commit(Path::new(&top), &message, amend)).await
}

#[tauri::command]
pub async fn scm_last_message(top: String) -> Result<String, String> {
    blocking(move || last_message(Path::new(&top))).await
}

#[tauri::command]
pub async fn scm_versions(top: String, path: String, staged: bool) -> Result<Versions, String> {
    blocking(move || versions(Path::new(&top), &path, staged)).await
}

#[tauri::command]
pub async fn scm_commit_context(top: String, staged: bool) -> Result<CommitContext, String> {
    blocking(move || commit_context(Path::new(&top), staged)).await
}

#[tauri::command]
pub async fn scm_init(root: String) -> Result<(), String> {
    blocking(move || init(Path::new(&root))).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    /// A throwaway repo with a fixed identity, so commits work on any machine.
    fn repo() -> tempfile::TempDir {
        let t = tempfile::tempdir().unwrap();
        let p = t.path();
        for args in [
            vec!["init", "-q", "-b", "main"],
            vec!["config", "user.email", "test@example.com"],
            vec!["config", "user.name", "Test"],
            vec!["config", "commit.gpgsign", "false"],
            // Git for Windows turns on autocrlf by default; the tests compare exact bytes.
            vec!["config", "core.autocrlf", "false"],
        ] {
            git(p, &args, true, None).unwrap();
        }
        t
    }

    fn top(t: &tempfile::TempDir) -> PathBuf {
        toplevel(t.path()).unwrap()
    }

    #[test]
    fn commit_context_is_what_would_be_committed() {
        let t = repo();
        let p = t.path();
        fs::write(p.join("a.txt"), "one\n").unwrap();
        git(p, &["add", "."], true, None).unwrap();
        git(p, &["commit", "-qm", "Add a"], true, None).unwrap();
        fs::write(p.join("a.txt"), "one\ntwo\n").unwrap();
        fs::write(p.join("new.txt"), "new\n").unwrap();
        // Nothing staged: every change, plus the new files by name.
        let all = commit_context(&top(&t), false).unwrap();
        assert!(all.diff.contains("+two"));
        assert_eq!(all.new_files, vec!["new.txt"]);
        assert_eq!(all.recent, vec!["Add a"]);
        // Staged: only that.
        git(p, &["add", "new.txt"], true, None).unwrap();
        let staged = commit_context(&top(&t), true).unwrap();
        assert!(staged.diff.contains("+new") && !staged.diff.contains("+two"));
        assert!(staged.new_files.is_empty() && !staged.truncated);
    }

    #[test]
    fn parses_porcelain_v2() {
        let raw = "# branch.oid abc\0# branch.head main\0# branch.upstream origin/main\0# branch.ab +2 -1\0\
1 M. N... 100644 100644 100644 a b src/staged.rs\0\
1 .M N... 100644 100644 100644 a b src/edited.rs\0\
1 MM N... 100644 100644 100644 a b both.rs\0\
2 R. N... 100644 100644 100644 a b R100 new name.md\0old name.md\0\
u UU N... 100644 100644 100644 100644 a b c conflict.txt\0\
? notes/new file.txt\0";
        let st = parse_status(raw);
        assert_eq!(st.branch.as_deref(), Some("main"));
        assert_eq!(st.upstream.as_deref(), Some("origin/main"));
        assert_eq!((st.ahead, st.behind), (2, 1));
        assert!(!st.initial);
        let names = |v: &[Change]| v.iter().map(|c| format!("{} {}", c.status, c.path)).collect::<Vec<_>>();
        assert_eq!(names(&st.staged), vec!["M src/staged.rs", "M both.rs", "R new name.md"]);
        assert_eq!(st.staged[2].orig_path.as_deref(), Some("old name.md"));
        assert_eq!(names(&st.changes), vec!["M src/edited.rs", "M both.rs", "U notes/new file.txt"]);
        assert_eq!(names(&st.conflicts), vec!["U conflict.txt"]);
        let det = parse_status("# branch.oid (initial)\0# branch.head (detached)\0");
        assert!(det.initial && det.branch.is_none());
    }

    #[test]
    fn rejects_paths_outside_the_repo() {
        assert!(check_path("src/a.rs").is_ok());
        assert!(check_path("./a").is_ok());
        for bad in ["", "/etc/passwd", "../x", "a/../../x", "a\0b"] {
            assert!(check_path(bad).is_err(), "{bad:?}");
        }
        let t = repo();
        assert!(stage(&top(&t), &["../outside".into()]).is_err());
    }

    #[test]
    fn first_commit_flow_stage_unstage_commit() {
        let t = repo();
        let top = top(&t);
        fs::write(top.join("a.txt"), "one\n").unwrap();
        fs::write(top.join("b.txt"), "two\n").unwrap();
        let st = status(&top).unwrap().unwrap();
        assert!(st.initial);
        assert_eq!(st.changes.len(), 2);

        stage(&top, &["a.txt".into(), "b.txt".into()]).unwrap();
        // Unstaging before the first commit can't use HEAD.
        unstage(&top, &["b.txt".into()], true).unwrap();
        let st = status(&top).unwrap().unwrap();
        assert_eq!(st.staged.iter().map(|c| c.path.as_str()).collect::<Vec<_>>(), vec!["a.txt"]);
        assert!(top.join("b.txt").exists(), "unstaging must never delete the file");

        let c = commit(&top, "First commit\n\nWith a body \"quoted\".", false).unwrap();
        assert_eq!(c.summary, "First commit");
        assert_eq!(last_message(&top).unwrap(), "First commit\n\nWith a body \"quoted\".");
        let st = status(&top).unwrap().unwrap();
        assert!(!st.initial && st.staged.is_empty());
        assert_eq!(st.changes.len(), 1); // b.txt, still untracked
        assert!(commit(&top, "   ", false).is_err());
    }

    #[test]
    fn diff_versions_and_discard() {
        let t = repo();
        let top = top(&t);
        fs::write(top.join("f.py"), "x = 1\n").unwrap();
        stage_all(&top).unwrap();
        commit(&top, "init", false).unwrap();

        fs::write(top.join("f.py"), "x = 2\n").unwrap();
        stage(&top, &["f.py".into()]).unwrap();
        fs::write(top.join("f.py"), "x = 3\n").unwrap();

        let staged = versions(&top, "f.py", true).unwrap();
        assert_eq!((staged.original.as_str(), staged.modified.as_str()), ("x = 1\n", "x = 2\n"));
        let work = versions(&top, "f.py", false).unwrap();
        assert_eq!((work.original.as_str(), work.modified.as_str()), ("x = 2\n", "x = 3\n"));

        // A brand-new untracked file: nothing on the left.
        fs::write(top.join("new.py"), "hi\n").unwrap();
        assert_eq!(versions(&top, "new.py", false).unwrap().original, "");

        discard(&top, &["f.py".into()]).unwrap();
        assert_eq!(fs::read_to_string(top.join("f.py")).unwrap(), "x = 2\n");

        unstage_all(&top, false).unwrap();
        let st = status(&top).unwrap().unwrap();
        assert!(st.staged.is_empty());
        assert_eq!(st.changes.iter().map(|c| c.path.as_str()).collect::<Vec<_>>(), vec!["f.py", "new.py"]);

        fs::write(top.join("bin.dat"), [0u8, 1, 2, 0]).unwrap();
        assert!(versions(&top, "bin.dat", false).unwrap().note.unwrap().contains("binary"));
    }

    #[test]
    fn amend_replaces_the_last_commit() {
        let t = repo();
        let top = top(&t);
        fs::write(top.join("a"), "1").unwrap();
        stage_all(&top).unwrap();
        commit(&top, "typo mesage", false).unwrap();
        commit(&top, "fixed message", true).unwrap();
        assert_eq!(read(&top, &["rev-list", "--count", "HEAD"]).unwrap().trim(), "1");
        assert_eq!(last_message(&top).unwrap(), "fixed message");
    }

    #[test]
    fn a_folder_outside_git_has_no_status() {
        let t = tempfile::tempdir().unwrap();
        assert!(status(t.path()).unwrap().is_none());
        init(t.path()).unwrap();
        assert!(status(t.path()).unwrap().unwrap().initial);
    }
}
