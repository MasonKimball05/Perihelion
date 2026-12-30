//! Git beyond staging and committing: branches, remotes (fetch / pull / push),
//! stashes, merges and rebases, including the "in progress" state when one
//! stops on a conflict.
//!
//! Like scm.rs, there is no "run any git command" bridge: the webview can only
//! call these functions, and every name it passes (branch, ref, stash) is
//! validated first. That matters because git options can run programs
//! (`-c core.sshCommand=...`), so a free-form argument list would hand the
//! page a shell.

use crate::scm::{read, write_op, write_op_env};
use serde::Serialize;
use std::path::{Path, PathBuf};

/// Never sit waiting for a password nobody can type. HTTPS uses your
/// credential helper (the macOS keychain); SSH uses your agent.
fn network_env(top: &Path) -> Vec<(&'static str, &'static str)> {
    let mut env = vec![("GIT_TERMINAL_PROMPT", "0")];
    // Respect your own SSH command if you've set one.
    let configured = std::env::var_os("GIT_SSH_COMMAND").is_some() || read(top, &["config", "--get", "core.sshCommand"]).is_ok_and(|s| !s.trim().is_empty());
    if !configured {
        env.push(("GIT_SSH_COMMAND", "ssh -o BatchMode=yes -o ConnectTimeout=20"));
    }
    env
}

/// Continuing a rebase or concluding a merge would normally open an editor
/// for the message; keep git's default message instead.
const NO_EDITOR: &[(&str, &str)] = &[("GIT_EDITOR", "true"), ("GIT_MERGE_AUTOEDIT", "no"), ("GIT_SEQUENCE_EDITOR", "true")];

/// A branch name git would accept, that can't be mistaken for an option.
pub fn check_branch(top: &Path, name: &str) -> Result<(), String> {
    if name.is_empty() || name.starts_with('-') || name.contains(char::is_whitespace) {
        return Err(format!("{name:?} isn't a valid branch name"));
    }
    read(top, &["check-ref-format", "--branch", name]).map(|_| ()).map_err(|_| format!("{name:?} isn't a valid branch name"))
}

/// Something git can resolve to a commit (a branch, tag, `origin/main`, a SHA).
fn check_ref(top: &Path, r: &str) -> Result<(), String> {
    if r.is_empty() || r.starts_with('-') {
        return Err(format!("{r:?} isn't a valid ref"));
    }
    read(top, &["rev-parse", "--verify", "--quiet", &format!("{r}^{{commit}}")]).map(|_| ()).map_err(|_| format!("{r} doesn't exist"))
}

// ---------------- branches ----------------

#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Branch {
    /// "main", or "origin/main" for a remote branch.
    pub name: String,
    pub remote: bool,
    pub current: bool,
    pub upstream: Option<String>,
    pub ahead: u32,
    pub behind: u32,
    /// The upstream branch was deleted on the remote.
    pub gone: bool,
    pub sha: String,
    pub subject: String,
    /// Unix seconds of the last commit.
    pub date: i64,
}

/// Parses `for-each-ref` output: NUL-separated fields, one ref per line.
pub fn parse_branches(raw: &str) -> Vec<Branch> {
    let mut out = Vec::new();
    for line in raw.lines() {
        let f: Vec<&str> = line.split('\0').collect();
        if f.len() < 8 {
            continue;
        }
        let (refname, short, head, upstream, track, sha, date, subject) = (f[0], f[1], f[2], f[3], f[4], f[5], f[6], f[7]);
        // "origin/HEAD" is a pointer, not a branch.
        if refname.ends_with("/HEAD") {
            continue;
        }
        let mut ahead = 0;
        let mut behind = 0;
        for part in track.split(", ") {
            if let Some(n) = part.strip_prefix("ahead ") {
                ahead = n.parse().unwrap_or(0);
            } else if let Some(n) = part.strip_prefix("behind ") {
                behind = n.parse().unwrap_or(0);
            }
        }
        out.push(Branch {
            name: short.to_string(),
            remote: refname.starts_with("refs/remotes/"),
            current: head == "*",
            upstream: Some(upstream.to_string()).filter(|u| !u.is_empty()),
            ahead,
            behind,
            gone: track == "gone",
            sha: sha.to_string(),
            subject: subject.to_string(),
            date: date.parse().unwrap_or(0),
        });
    }
    out
}

pub fn branches(top: &Path) -> Result<Vec<Branch>, String> {
    let format = "%(refname)%00%(refname:short)%00%(HEAD)%00%(upstream:short)%00%(upstream:track,nobracket)%00%(objectname:short)%00%(committerdate:unix)%00%(subject)";
    let raw = read(top, &["for-each-ref", "--sort=-committerdate", &format!("--format={format}"), "refs/heads", "refs/remotes"])?;
    Ok(parse_branches(&raw))
}

pub fn create_branch(top: &Path, name: &str, from: Option<&str>, switch: bool) -> Result<(), String> {
    check_branch(top, name)?;
    let mut args = if switch { vec!["switch", "-c", name] } else { vec!["branch", name] };
    if let Some(f) = from.filter(|f| !f.is_empty()) {
        check_ref(top, f)?;
        args.push(f);
    }
    write_op(top, &args, None).map(|_| ())
}

/// Switches to a local branch, or creates a tracking branch for a remote one
/// ("origin/feature" → local "feature" tracking it).
pub fn switch_branch(top: &Path, name: &str, remote: bool) -> Result<(), String> {
    if remote {
        check_ref(top, name)?;
        let local = name.split_once('/').map(|(_, b)| b).unwrap_or(name);
        let exists = read(top, &["rev-parse", "--verify", "--quiet", &format!("refs/heads/{local}")]).is_ok();
        if exists {
            check_branch(top, local)?;
            return write_op(top, &["switch", local], None).map(|_| ());
        }
        return write_op(top, &["switch", "--track", name], None).map(|_| ());
    }
    check_branch(top, name)?;
    write_op(top, &["switch", name], None).map(|_| ())
}

pub fn rename_branch(top: &Path, from: &str, to: &str) -> Result<(), String> {
    check_branch(top, from)?;
    check_branch(top, to)?;
    write_op(top, &["branch", "-m", from, to], None).map(|_| ())
}

pub fn delete_branch(top: &Path, name: &str, force: bool) -> Result<(), String> {
    check_branch(top, name)?;
    write_op(top, &["branch", if force { "-D" } else { "-d" }, name], None).map(|_| ())
}

/// Merges `name` into the current branch. A conflict leaves the merge in
/// progress (see [`operation`]); the error says so.
pub fn merge(top: &Path, name: &str) -> Result<String, String> {
    check_ref(top, name)?;
    write_op_env(top, &["merge", "--no-edit", name], None, NO_EDITOR)
}

/// Replays the current branch's commits on top of `onto`.
pub fn rebase(top: &Path, onto: &str) -> Result<String, String> {
    check_ref(top, onto)?;
    write_op_env(top, &["rebase", onto], None, NO_EDITOR)
}

// ---------------- in-progress operations ----------------

#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Operation {
    /// "merge", "rebase", "cherry-pick" or "revert".
    pub kind: String,
    /// What's being merged / the branch being rebased.
    pub head: Option<String>,
    /// For a rebase: the commit it's replaying onto.
    pub onto: Option<String>,
    /// That commit as a branch name if it is one ("main"), for wording.
    pub onto_name: Option<String>,
    /// The branch you're on (a merge goes *into* it).
    pub branch: Option<String>,
    /// For a rebase: "step 2 of 5".
    pub step: Option<u32>,
    pub total: Option<u32>,
}

fn git_dir(top: &Path) -> Option<PathBuf> {
    read(top, &["rev-parse", "--absolute-git-dir"]).ok().map(|s| PathBuf::from(s.trim()))
}

fn file(dir: &Path, name: &str) -> Option<String> {
    std::fs::read_to_string(dir.join(name)).ok().map(|s| s.trim().to_string()).filter(|s| !s.is_empty())
}

/// Reads the markers git leaves in .git while a merge or rebase is paused.
pub fn operation(top: &Path) -> Option<Operation> {
    let g = git_dir(top)?;
    let short = |sha: Option<String>| sha.map(|s| read(top, &["rev-parse", "--short", &s]).map(|x| x.trim().to_string()).unwrap_or(s));
    for dir in ["rebase-merge", "rebase-apply"] {
        let d = g.join(dir);
        if d.is_dir() {
            let interactive = dir == "rebase-merge";
            let (mut step, mut total) = if interactive { (file(&d, "msgnum"), file(&d, "end")) } else { (file(&d, "next"), file(&d, "last")) };
            // Count commits, not todo lines: an interactive rebase's `exec` lines
            // (Perihelion's rebase editor uses them to set messages) aren't steps you see.
            if interactive {
                if let (Some(done), Some(todo)) = (std::fs::read_to_string(d.join("done")).ok(), std::fs::read_to_string(d.join("git-rebase-todo")).ok()) {
                    let commits = |t: &str| t.lines().filter(|l| { let w = l.split_whitespace().next().unwrap_or(""); !w.is_empty() && !w.starts_with('#') && !matches!(w, "exec" | "x" | "label" | "l" | "reset" | "t" | "update-ref" | "u" | "break" | "b" | "noop") }).count();
                    let n = commits(&done);
                    step = Some(n.to_string());
                    total = Some((n + commits(&todo)).to_string());
                }
            }
            let onto = file(&d, "onto");
            return Some(Operation {
                kind: "rebase".into(),
                head: file(&d, "head-name").map(|h| h.trim_start_matches("refs/heads/").to_string()),
                onto_name: onto.as_deref().and_then(|o| branch_name_of(top, o)),
                onto: short(onto),
                branch: None,
                step: step.and_then(|s| s.parse().ok()),
                total: total.and_then(|s| s.parse().ok()),
            });
        }
    }
    let branch = read(top, &["symbolic-ref", "--quiet", "--short", "HEAD"]).ok().map(|s| s.trim().to_string());
    let simple = |kind: &str, marker: &str| {
        file(&g, marker).map(|sha| Operation {
            kind: kind.into(),
            // What's coming in, by name: "feature/x" from MERGE_MSG, else the branch
            // that commit is on, else its short SHA.
            head: file(&g, "MERGE_MSG")
                .and_then(|m| merged_name(m.lines().next().unwrap_or("")))
                .or_else(|| branch_name_of(top, &sha))
                .or(short(Some(sha))),
            onto: None,
            onto_name: None,
            branch: branch.clone(),
            step: None,
            total: None,
        })
    };
    simple("merge", "MERGE_HEAD").or_else(|| simple("cherry-pick", "CHERRY_PICK_HEAD")).or_else(|| simple("revert", "REVERT_HEAD"))
}

/// Continue / skip / abort whatever is in progress.
pub fn resolve_operation(top: &Path, action: &str) -> Result<String, String> {
    let op = operation(top).ok_or("Nothing is in progress.")?;
    let flag = format!("--{action}");
    let args: Vec<&str> = match (op.kind.as_str(), action) {
        ("merge", "continue") => vec!["commit", "--no-edit"],
        ("merge", "abort") => vec!["merge", "--abort"],
        (k, "continue" | "skip" | "abort") if k != "merge" => vec![k, flag.as_str()],
        (k, a) => return Err(format!("can't {a} a {k}")),
    };
    write_op_env(top, &args, None, NO_EDITOR)
}

/// "Merge branch 'feature/x' into main" → "feature/x";
/// "Merge remote-tracking branch 'origin/main'" → "origin/main".
pub fn merged_name(msg: &str) -> Option<String> {
    let start = msg.find('\'')? + 1;
    let end = start + msg[start..].find('\'')?;
    Some(msg[start..end].to_string()).filter(|s| !s.is_empty())
}

/// The branch a commit is the tip of (or on), like "main", if any.
fn branch_name_of(top: &Path, sha: &str) -> Option<String> {
    let n = read(top, &["name-rev", "--name-only", "--no-undefined", "--refs=refs/heads/*", "--refs=refs/remotes/*", sha]).ok()?;
    let n = n.trim().trim_start_matches("remotes/").to_string();
    // "main~2" means "two commits back on main": still worth saying "main".
    Some(n.split(['~', '^']).next().unwrap_or(&n).to_string()).filter(|s| !s.is_empty() && s != "undefined")
}

// ---------------- what each side of a conflict is ----------------

#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CommitInfo {
    pub sha: String,
    pub subject: String,
    pub author: String,
    /// Unix seconds.
    pub date: i64,
}

#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Side {
    /// The branch this side's code comes from, if known.
    pub branch: Option<String>,
    /// The last commit on this side that changed the file.
    pub commit: Option<CommitInfo>,
}

#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ConflictSides {
    /// "merge", "rebase", "cherry-pick", "revert", or "none" (markers from a
    /// stash pop or a hand edit: only the marker labels are known).
    pub kind: String,
    /// The `<<<<<<<` half. In a merge: your branch. In a rebase: the branch
    /// you're rebasing onto (git has switched to it and is replaying your commits).
    pub current: Side,
    /// The `>>>>>>>` half. In a merge: the branch coming in. In a rebase: your
    /// commit being replayed.
    pub incoming: Side,
}

fn last_commit(top: &Path, rev: &str, path: &str) -> Option<CommitInfo> {
    let out = read(top, &["log", "-1", "--format=%h%x00%s%x00%an%x00%ct", rev, "--", path]).ok()?;
    let mut f = out.trim_end().split('\0');
    Some(CommitInfo { sha: f.next()?.into(), subject: f.next()?.into(), author: f.next()?.into(), date: f.next()?.parse().unwrap_or(0) })
}

pub fn conflict_sides(top: &Path, path: &str) -> Result<ConflictSides, String> {
    let path = crate::scm::check_path(path)?;
    let Some(op) = operation(top) else {
        return Ok(ConflictSides { kind: "none".into(), current: Side { branch: None, commit: None }, incoming: Side { branch: None, commit: None } });
    };
    let incoming_rev = match op.kind.as_str() {
        "merge" => "MERGE_HEAD",
        "rebase" => "REBASE_HEAD",
        "cherry-pick" => "CHERRY_PICK_HEAD",
        _ => "REVERT_HEAD",
    };
    let (current_branch, incoming_branch) = match op.kind.as_str() {
        // HEAD is the onto branch with your earlier commits already replayed.
        "rebase" => (op.onto_name.clone().or(op.onto.clone()), op.head.clone()),
        _ => (op.branch.clone(), op.head.clone()),
    };
    Ok(ConflictSides {
        kind: op.kind,
        current: Side { branch: current_branch, commit: last_commit(top, "HEAD", path) },
        incoming: Side {
            branch: incoming_branch,
            // A rebase stops *on* the commit it's replaying: that commit is the change.
            commit: last_commit(top, incoming_rev, path).or_else(|| last_commit(top, &format!("{incoming_rev}^!"), path)),
        },
    })
}

// ---------------- remotes ----------------

pub fn remotes(top: &Path) -> Result<Vec<String>, String> {
    Ok(read(top, &["remote"])?.lines().map(String::from).filter(|r| !r.is_empty()).collect())
}

pub fn fetch(top: &Path) -> Result<String, String> {
    write_op_env(top, &["fetch", "--all", "--prune"], None, &network_env(top))
}

/// `rebase`: Some(true) = --rebase, Some(false) = merge, None = your git config.
pub fn pull(top: &Path, rebase: Option<bool>) -> Result<String, String> {
    let mut env = network_env(top);
    env.extend_from_slice(NO_EDITOR);
    let mut args = vec!["pull"];
    match rebase {
        Some(true) => args.push("--rebase"),
        Some(false) => args.push("--no-rebase"),
        None => {}
    }
    write_op_env(top, &args, None, &env).map_err(|e| {
        if e.contains("no tracking information") {
            "This branch isn't connected to a remote branch yet. Push it first.".to_string()
        } else {
            e
        }
    })
}

/// Pushes the current branch. The first push of a new branch sets its
/// upstream (to "origin" if there is one). `force` uses --force-with-lease,
/// which refuses if someone else pushed in the meantime.
pub fn push(top: &Path, force: bool) -> Result<String, String> {
    let env = network_env(top);
    let has_upstream = read(top, &["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"]).is_ok();
    let mut args = vec!["push"];
    if force {
        args.push("--force-with-lease");
    }
    let remote;
    if !has_upstream {
        let all = remotes(top)?;
        remote = if all.iter().any(|r| r == "origin") { "origin".to_string() } else { all.first().cloned().ok_or("This repository has no remote to push to.")? };
        args.extend(["-u", &remote, "HEAD"]);
    }
    // git prints push progress on stderr even when it succeeds.
    write_op_env(top, &args, None, &env)
}

// ---------------- stashes ----------------

#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Stash {
    /// "stash@{0}"
    pub id: String,
    pub message: String,
    /// "2 hours ago"
    pub when: String,
}

pub fn parse_stashes(raw: &str) -> Vec<Stash> {
    raw.lines()
        .filter_map(|l| {
            let mut f = l.split('\0');
            Some(Stash { id: f.next()?.into(), message: f.next()?.into(), when: f.next().unwrap_or("").into() })
        })
        .collect()
}

pub fn stashes(top: &Path) -> Result<Vec<Stash>, String> {
    Ok(parse_stashes(&read(top, &["stash", "list", "--format=%gd%x00%s%x00%cr"])?))
}

fn check_stash(id: &str) -> Result<(), String> {
    let ok = id.strip_prefix("stash@{").and_then(|r| r.strip_suffix('}')).is_some_and(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()));
    if ok {
        Ok(())
    } else {
        Err(format!("{id:?} isn't a stash"))
    }
}

pub fn stash_push(top: &Path, message: &str, include_untracked: bool) -> Result<String, String> {
    let mut args = vec!["stash", "push"];
    if include_untracked {
        args.push("--include-untracked");
    }
    if !message.trim().is_empty() {
        args.extend(["-m", message]);
    }
    write_op(top, &args, None)
}

pub fn stash_apply(top: &Path, id: &str, pop: bool) -> Result<String, String> {
    check_stash(id)?;
    write_op(top, &["stash", if pop { "pop" } else { "apply" }, id], None)
}

pub fn stash_drop(top: &Path, id: &str) -> Result<String, String> {
    check_stash(id)?;
    write_op(top, &["stash", "drop", id], None)
}

/// Undoes the last commit but keeps its changes staged (`reset --soft HEAD~1`).
pub fn undo_last_commit(top: &Path) -> Result<String, String> {
    read(top, &["rev-parse", "--verify", "--quiet", "HEAD~1"]).map_err(|_| "The first commit can't be undone this way.".to_string())?;
    write_op(top, &["reset", "--soft", "HEAD~1"], None)
}

// ---------------- commands ----------------

async fn blocking<T: Send + 'static>(f: impl FnOnce() -> Result<T, String> + Send + 'static) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(f).await.map_err(|e| e.to_string())?
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RepoInfo {
    branches: Vec<Branch>,
    stashes: Vec<Stash>,
    remotes: Vec<String>,
}

#[tauri::command]
pub async fn git_info(top: String) -> Result<RepoInfo, String> {
    blocking(move || {
        let t = Path::new(&top);
        Ok(RepoInfo { branches: branches(t)?, stashes: stashes(t)?, remotes: remotes(t)? })
    })
    .await
}

#[tauri::command]
pub async fn git_branch_create(top: String, name: String, from: Option<String>, switch: bool) -> Result<(), String> {
    blocking(move || create_branch(Path::new(&top), &name, from.as_deref(), switch)).await
}

#[tauri::command]
pub async fn git_branch_switch(top: String, name: String, remote: bool) -> Result<(), String> {
    blocking(move || switch_branch(Path::new(&top), &name, remote)).await
}

#[tauri::command]
pub async fn git_branch_rename(top: String, from: String, to: String) -> Result<(), String> {
    blocking(move || rename_branch(Path::new(&top), &from, &to)).await
}

#[tauri::command]
pub async fn git_branch_delete(top: String, name: String, force: bool) -> Result<(), String> {
    blocking(move || delete_branch(Path::new(&top), &name, force)).await
}

#[tauri::command]
pub async fn git_merge(top: String, name: String) -> Result<String, String> {
    blocking(move || merge(Path::new(&top), &name)).await
}

#[tauri::command]
pub async fn git_rebase(top: String, onto: String) -> Result<String, String> {
    blocking(move || rebase(Path::new(&top), &onto)).await
}

#[tauri::command]
pub async fn git_operation(top: String, action: String) -> Result<String, String> {
    blocking(move || resolve_operation(Path::new(&top), &action)).await
}

#[tauri::command]
pub async fn git_conflict_sides(top: String, path: String) -> Result<ConflictSides, String> {
    blocking(move || conflict_sides(Path::new(&top), &path)).await
}

#[tauri::command]
pub async fn git_fetch(top: String) -> Result<String, String> {
    blocking(move || fetch(Path::new(&top))).await
}

#[tauri::command]
pub async fn git_pull(top: String, rebase: Option<bool>) -> Result<String, String> {
    blocking(move || pull(Path::new(&top), rebase)).await
}

#[tauri::command]
pub async fn git_push(top: String, force: bool) -> Result<String, String> {
    blocking(move || push(Path::new(&top), force)).await
}

#[tauri::command]
pub async fn git_stash(top: String, message: String, include_untracked: bool) -> Result<String, String> {
    blocking(move || stash_push(Path::new(&top), &message, include_untracked)).await
}

#[tauri::command]
pub async fn git_stash_apply(top: String, id: String, pop: bool) -> Result<String, String> {
    blocking(move || stash_apply(Path::new(&top), &id, pop)).await
}

#[tauri::command]
pub async fn git_stash_drop(top: String, id: String) -> Result<String, String> {
    blocking(move || stash_drop(Path::new(&top), &id)).await
}

#[tauri::command]
pub async fn git_undo_commit(top: String) -> Result<String, String> {
    blocking(move || undo_last_commit(Path::new(&top))).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::scm::{commit, stage_all, status};
    use std::fs;

    fn sh(dir: &Path, args: &[&str]) -> String {
        let out = std::process::Command::new("git").arg("-C").arg(dir).args(args).output().unwrap();
        assert!(out.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&out.stderr));
        String::from_utf8_lossy(&out.stdout).into_owned()
    }

    /// A repo with one commit on "main", plus a bare "origin" it can push to.
    fn setup() -> (tempfile::TempDir, PathBuf) {
        let t = tempfile::tempdir().unwrap();
        let origin = t.path().join("origin.git");
        let work = t.path().join("work");
        fs::create_dir_all(&work).unwrap();
        sh(t.path(), &["init", "-q", "--bare", "-b", "main", origin.to_str().unwrap()]);
        for a in [
            vec!["init", "-q", "-b", "main"],
            vec!["config", "user.email", "t@example.com"],
            vec!["config", "user.name", "T"],
            vec!["config", "commit.gpgsign", "false"],
            // Git for Windows turns on autocrlf by default; the tests compare exact bytes.
            vec!["config", "core.autocrlf", "false"],
            vec!["remote", "add", "origin", origin.to_str().unwrap()],
        ] {
            sh(&work, &a);
        }
        fs::write(work.join("f.txt"), "base\n").unwrap();
        stage_all(&work).unwrap();
        commit(&work, "base", false).unwrap();
        let top = crate::scm::toplevel(&work).unwrap();
        (t, top)
    }

    fn commit_file(top: &Path, name: &str, text: &str, msg: &str) {
        fs::write(top.join(name), text).unwrap();
        stage_all(top).unwrap();
        commit(top, msg, false).unwrap();
    }

    #[test]
    fn validates_branch_names_and_refs() {
        let (_t, top) = setup();
        assert!(check_branch(&top, "feature/login").is_ok());
        for bad in ["", "-delete", "has space", "a..b", "x~1", "end."] {
            assert!(check_branch(&top, bad).is_err(), "{bad:?}");
        }
        assert!(create_branch(&top, "x", Some("--upload-pack=evil"), false).is_err());
        assert!(merge(&top, "no-such-branch").is_err());
        assert!(stash_apply(&top, "stash@{0}; rm -rf /", false).is_err());
    }

    #[test]
    fn branch_lifecycle_create_switch_rename_delete() {
        let (_t, top) = setup();
        create_branch(&top, "feature", None, true).unwrap();
        commit_file(&top, "g.txt", "g\n", "feature work");
        let b = branches(&top).unwrap();
        let cur = b.iter().find(|x| x.current).unwrap();
        assert_eq!(cur.name, "feature");
        assert_eq!(cur.subject, "feature work");
        switch_branch(&top, "main", false).unwrap();
        rename_branch(&top, "feature", "feature-2").unwrap();
        // Unmerged: a plain delete refuses, a forced one works.
        assert!(delete_branch(&top, "feature-2", false).is_err());
        delete_branch(&top, "feature-2", true).unwrap();
        assert_eq!(branches(&top).unwrap().iter().filter(|b| !b.remote).count(), 1);
    }

    #[test]
    fn push_sets_upstream_then_tracks_ahead_and_behind() {
        let (_t, top) = setup();
        push(&top, false).unwrap();
        let main = branches(&top).unwrap().into_iter().find(|b| b.name == "main").unwrap();
        assert_eq!(main.upstream.as_deref(), Some("origin/main"));
        assert!(branches(&top).unwrap().iter().any(|b| b.remote && b.name == "origin/main"));

        commit_file(&top, "f.txt", "local\n", "local change");
        let main = branches(&top).unwrap().into_iter().find(|b| b.name == "main").unwrap();
        assert_eq!((main.ahead, main.behind), (1, 0));
        push(&top, false).unwrap();
        fetch(&top).unwrap();
        pull(&top, Some(false)).unwrap();
        let main = branches(&top).unwrap().into_iter().find(|b| b.name == "main").unwrap();
        assert_eq!((main.ahead, main.behind), (0, 0));
    }

    #[test]
    fn a_merge_conflict_pauses_then_aborts_or_continues() {
        let (_t, top) = setup();
        create_branch(&top, "other", None, true).unwrap();
        commit_file(&top, "f.txt", "theirs\n", "other side");
        switch_branch(&top, "main", false).unwrap();
        commit_file(&top, "f.txt", "ours\n", "our side");

        assert!(merge(&top, "other").is_err());
        let st = status(&top).unwrap().unwrap();
        assert_eq!(st.operation.as_ref().unwrap().kind, "merge");
        assert_eq!(st.conflicts.len(), 1);
        resolve_operation(&top, "abort").unwrap();
        assert!(status(&top).unwrap().unwrap().operation.is_none());

        // Again, and this time resolve it.
        assert!(merge(&top, "other").is_err());
        fs::write(top.join("f.txt"), "ours\ntheirs\n").unwrap();
        stage_all(&top).unwrap();
        resolve_operation(&top, "continue").unwrap();
        assert!(status(&top).unwrap().unwrap().operation.is_none());
        assert!(sh(&top, &["log", "-1", "--format=%s"]).starts_with("Merge branch 'other'"));
    }

    #[test]
    fn names_each_side_of_a_conflict() {
        assert_eq!(merged_name("Merge branch 'feature/x' into main").as_deref(), Some("feature/x"));
        assert_eq!(merged_name("Merge remote-tracking branch 'origin/main'").as_deref(), Some("origin/main"));
        assert_eq!(merged_name("no quotes"), None);

        let (_t, top) = setup();
        create_branch(&top, "other", None, true).unwrap();
        commit_file(&top, "f.txt", "theirs\n", "Their change");
        switch_branch(&top, "main", false).unwrap();
        commit_file(&top, "f.txt", "ours\n", "Our change");
        assert!(merge(&top, "other").is_err());

        let op = operation(&top).unwrap();
        assert_eq!((op.head.as_deref(), op.branch.as_deref()), (Some("other"), Some("main")));
        let s = conflict_sides(&top, "f.txt").unwrap();
        assert_eq!(s.kind, "merge");
        assert_eq!(s.current.branch.as_deref(), Some("main"));
        assert_eq!(s.current.commit.as_ref().unwrap().subject, "Our change");
        assert_eq!(s.incoming.branch.as_deref(), Some("other"));
        assert_eq!(s.incoming.commit.as_ref().unwrap().subject, "Their change");
        assert_eq!(s.incoming.commit.as_ref().unwrap().author, "T");
        resolve_operation(&top, "abort").unwrap();

        // Rebase: the sides swap meaning.
        switch_branch(&top, "other", false).unwrap();
        assert!(rebase(&top, "main").is_err());
        let s = conflict_sides(&top, "f.txt").unwrap();
        assert_eq!(s.kind, "rebase");
        assert_eq!(s.current.branch.as_deref(), Some("main"));
        assert_eq!(s.current.commit.as_ref().unwrap().subject, "Our change");
        assert_eq!(s.incoming.branch.as_deref(), Some("other"));
        assert_eq!(s.incoming.commit.as_ref().unwrap().subject, "Their change");
        assert!(conflict_sides(&top, "../x").is_err());
    }

    #[test]
    fn a_rebase_conflict_reports_progress_and_continues_without_an_editor() {
        let (_t, top) = setup();
        create_branch(&top, "topic", None, true).unwrap();
        commit_file(&top, "f.txt", "topic\n", "topic edit");
        commit_file(&top, "h.txt", "h\n", "topic second");
        switch_branch(&top, "main", false).unwrap();
        commit_file(&top, "f.txt", "main\n", "main edit");
        switch_branch(&top, "topic", false).unwrap();

        assert!(rebase(&top, "main").is_err());
        let op = operation(&top).unwrap();
        assert_eq!(op.kind, "rebase");
        assert_eq!(op.head.as_deref(), Some("topic"));
        assert_eq!((op.step, op.total), (Some(1), Some(2)));

        fs::write(top.join("f.txt"), "main\ntopic\n").unwrap();
        stage_all(&top).unwrap();
        resolve_operation(&top, "continue").unwrap();
        assert!(operation(&top).is_none());
        assert_eq!(sh(&top, &["log", "--format=%s", "-3"]).lines().collect::<Vec<_>>(), vec!["topic second", "topic edit", "main edit"]);
    }

    #[test]
    fn stash_round_trip_and_undo_commit() {
        let (_t, top) = setup();
        fs::write(top.join("f.txt"), "wip\n").unwrap();
        fs::write(top.join("new.txt"), "untracked\n").unwrap();
        stash_push(&top, "my wip", true).unwrap();
        assert_eq!(fs::read_to_string(top.join("f.txt")).unwrap(), "base\n");
        assert!(!top.join("new.txt").exists());
        let s = stashes(&top).unwrap();
        assert_eq!((s[0].id.as_str(), s.len()), ("stash@{0}", 1));
        assert!(s[0].message.contains("my wip"));
        stash_apply(&top, "stash@{0}", true).unwrap();
        assert!(top.join("new.txt").exists());
        assert!(stashes(&top).unwrap().is_empty());

        assert!(undo_last_commit(&top).is_err(), "only one commit");
        commit_file(&top, "f.txt", "second\n", "second");
        undo_last_commit(&top).unwrap();
        let st = status(&top).unwrap().unwrap();
        assert!(st.staged.iter().any(|c| c.path == "f.txt"), "the change stays staged");
    }

    #[test]
    fn parses_for_each_ref_lines() {
        let raw = "refs/heads/main\0main\0*\0origin/main\0ahead 2, behind 1\0abc1234\x001700000000\0Fix it\n\
refs/remotes/origin/HEAD\0origin/HEAD\0 \0\0\0abc1234\x001700000000\0Fix it\n\
refs/heads/old\0old\0 \0origin/old\0gone\0def5678\x001600000000\0Old work\n";
        let b = parse_branches(raw);
        assert_eq!(b.len(), 2);
        assert!(b[0].current && !b[0].remote && (b[0].ahead, b[0].behind) == (2, 1));
        assert!(b[1].gone);
    }
}
