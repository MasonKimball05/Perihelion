//! Interactive rebase without the text editor: the UI shows your commits as
//! rows (reorder, pick / reword / squash / fixup / drop, edit messages) and
//! sends the finished plan here, which runs `git rebase -i` with no editor
//! ever opening.
//!
//! How: GIT_SEQUENCE_EDITOR is `cp <prepared todo>`, so git's "edit the todo
//! list" step just copies in the plan. Messages never go through an editor
//! either. A reworded commit, or a squash group, is followed in the todo by
//! an `exec` line that amends the commit with the message Perihelion wrote to a
//! file (`git commit --amend -F`). Unlike answering an editor prompt, that
//! still works when the rebase stops on a conflict and you press Continue
//! later: the exec lines are part of git's own saved todo. Squash and fixup
//! both become `fixup` lines (no editor), and the group's message is set by
//! the same amend.
//!
//! Every SHA from the UI must be one of the commits being rebased, each
//! exactly once; actions are a fixed list. Conflicts leave the rebase paused,
//! and the existing banner (Continue / Skip / Abort) takes over.

use crate::scm::{read, write_op_env};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::path::{Path, PathBuf};

/// Never show more than this many commits (a rebase editor isn't for 5,000).
const MAX_COMMITS: usize = 300;

#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PlanCommit {
    pub sha: String,
    pub short: String,
    pub author: String,
    pub date: i64,
    pub subject: String,
    /// Full message.
    pub message: String,
    /// Already in the upstream branch: rewriting it means force-pushing.
    pub pushed: bool,
}

#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct BaseChoice {
    /// What to pass back as `base` ("" = from the first commit, `--root`).
    pub base: String,
    pub label: String,
}

#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Plan {
    /// Full SHA of the base ("" for --root).
    pub base: String,
    pub branch: Option<String>,
    pub upstream: Option<String>,
    /// Oldest first, the order git replays them.
    pub commits: Vec<PlanCommit>,
    /// Suggested bases for the picker; the first is the default.
    pub choices: Vec<BaseChoice>,
}

fn rev(top: &Path, spec: &str) -> Option<String> {
    read(top, &["rev-parse", "--verify", "--quiet", &format!("{spec}^{{commit}}")]).ok().map(|s| s.trim().to_string()).filter(|s| !s.is_empty())
}

fn merge_base(top: &Path, a: &str, b: &str) -> Option<String> {
    read(top, &["merge-base", a, b]).ok().map(|s| s.trim().to_string()).filter(|s| !s.is_empty())
}

/// Sensible bases: where you left your upstream, where you left main, the
/// last few commits, and the whole history. The first is the default.
pub fn base_choices(top: &Path) -> Vec<BaseChoice> {
    let Some(head) = rev(top, "HEAD") else { return vec![] };
    let mut out: Vec<BaseChoice> = Vec::new();
    let mut add = |base: String, label: String| {
        if base != head && !out.iter().any(|c| c.base == base) {
            out.push(BaseChoice { base, label });
        }
    };
    let upstream = read(top, &["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"]).ok().map(|s| s.trim().to_string());
    if let Some(u) = upstream.as_deref().filter(|u| !u.is_empty()) {
        if let Some(mb) = merge_base(top, "HEAD", u) {
            add(mb, format!("Not yet pushed to {u}"));
        }
    }
    let current = read(top, &["symbolic-ref", "--quiet", "--short", "HEAD"]).ok().map(|s| s.trim().to_string());
    for main in ["main", "master", "origin/main", "origin/master"] {
        if current.as_deref() == Some(main) {
            continue;
        }
        if rev(top, main).is_some() {
            if let Some(mb) = merge_base(top, "HEAD", main) {
                add(mb, format!("Since branching from {main}"));
            }
        }
    }
    let count: usize = read(top, &["rev-list", "--count", "HEAD"]).ok().and_then(|s| s.trim().parse().ok()).unwrap_or(0);
    for n in [5, 10, 20] {
        if n < count {
            if let Some(b) = rev(top, &format!("HEAD~{n}")) {
                add(b, format!("Last {n} commits"));
            }
        }
    }
    if count > 0 && count <= MAX_COMMITS {
        out.push(BaseChoice { base: String::new(), label: format!("All {count} commits (from the first)") });
    }
    out
}

/// A base from the UI: "" (the root) or a full SHA that's an ancestor of HEAD.
fn check_base(top: &Path, base: &str) -> Result<(), String> {
    if base.is_empty() {
        return Ok(());
    }
    crate::blame::check_sha(base)?;
    read(top, &["merge-base", "--is-ancestor", base, "HEAD"]).map(|_| ()).map_err(|_| "That base isn't in this branch's history.".to_string())
}

/// The commits between `base` and HEAD, oldest first. `None` = the default base.
pub fn plan(top: &Path, base: Option<&str>) -> Result<Plan, String> {
    rev(top, "HEAD").ok_or("Nothing is committed yet.")?;
    let choices = base_choices(top);
    let base = match base {
        Some(b) => b.to_string(),
        None => choices.first().map(|c| c.base.clone()).unwrap_or_default(),
    };
    check_base(top, &base)?;
    let range = if base.is_empty() { "HEAD".to_string() } else { format!("{base}..HEAD") };
    let raw = read(top, &["log", "--reverse", "--format=%H%x00%P%x00%h%x00%an%x00%at%x00%s%x00%B%x1e", &format!("--max-count={}", MAX_COMMITS + 1), &range])?;
    let upstream = read(top, &["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"]).ok().map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
    // Everything reachable from the upstream (and not from the base) is pushed.
    let pushed: HashSet<String> = match &upstream {
        Some(u) => {
            let mut args = vec!["rev-list", u.as_str()];
            let not = format!("^{base}");
            if !base.is_empty() {
                args.push(&not);
            }
            read(top, &args).map(|s| s.lines().map(String::from).collect()).unwrap_or_default()
        }
        None => HashSet::new(),
    };
    let mut commits = Vec::new();
    for rec in raw.split('\x1e') {
        let rec = rec.trim_start_matches('\n');
        if rec.is_empty() {
            continue;
        }
        let f: Vec<&str> = rec.splitn(7, '\0').collect();
        if f.len() < 7 {
            continue;
        }
        if f[1].split(' ').filter(|p| !p.is_empty()).count() > 1 {
            return Err(format!("{} is a merge commit. The rebase editor only handles a straight line of commits; pick a base after it.", f[2]));
        }
        commits.push(PlanCommit {
            sha: f[0].into(),
            short: f[2].into(),
            author: f[3].into(),
            date: f[4].parse().unwrap_or(0),
            subject: f[5].into(),
            message: f[6].trim_end().into(),
            pushed: pushed.contains(f[0]),
        });
    }
    if commits.len() > MAX_COMMITS {
        return Err(format!("More than {MAX_COMMITS} commits since that base. Pick a later one."));
    }
    let branch = read(top, &["symbolic-ref", "--quiet", "--short", "HEAD"]).ok().map(|s| s.trim().to_string());
    Ok(Plan { base, branch, upstream, commits, choices })
}

#[derive(Deserialize, Debug, Clone)]
pub struct Step {
    pub sha: String,
    /// "pick", "reword", "squash", "fixup" or "drop".
    pub action: String,
    /// For "reword": the new message. On the first row of a squash group: the
    /// combined message (if left out, the messages are joined).
    #[serde(default)]
    pub message: Option<String>,
}

/// `'it'\''s'`: one shell word, whatever the path holds.
fn sh_quote(s: &str) -> String {
    format!("'{}'", s.replace('\'', "'\\''"))
}

/// Run between steps by the todo's exec lines. `mark N` remembers HEAD before
/// group N; `amend N` sets the message, but only if the group made a commit
/// (if you pressed Skip on it, HEAD is someone else's commit: leave it alone).
const STEP_SCRIPT: &str = r#"#!/bin/sh
# Written by Perihelion's rebase editor; deleted when the rebase finishes.
d=$(dirname "$0")
case "$1" in
  mark) git rev-parse --verify --quiet HEAD > "$d/before-$2" || : > "$d/before-$2" ;;
  amend)
    if [ "$(git rev-parse --verify --quiet HEAD)" != "$(cat "$d/before-$2")" ]; then
      exec git commit --amend --quiet --allow-empty -F "$d/msg-$2"
    fi ;;
esac
"#;

/// The todo list and the message files for `steps`. Returns the todo text
/// and (group number, message) pairs. `commits` is the plan's list.
pub fn build_todo(steps: &[Step], commits: &[PlanCommit], dir: &Path) -> Result<(String, Vec<(usize, String)>), String> {
    // Exactly the plan's commits, each once.
    let wanted: HashSet<&str> = commits.iter().map(|c| c.sha.as_str()).collect();
    let mut seen = HashSet::new();
    for s in steps {
        if !wanted.contains(s.sha.as_str()) || !seen.insert(s.sha.as_str()) {
            return Err(format!("{} isn't one of the commits being rebased (or is listed twice).", s.sha));
        }
        if !matches!(s.action.as_str(), "pick" | "reword" | "squash" | "fixup" | "drop") {
            return Err(format!("unknown action {:?}", s.action));
        }
    }
    if seen.len() != wanted.len() {
        return Err("Some commits are missing from the plan. Reload and try again.".into());
    }
    let message_of = |sha: &str| commits.iter().find(|c| c.sha == sha).map(|c| c.message.clone()).unwrap_or_default();
    let script = sh_quote(&dir.join("step.sh").to_string_lossy());

    let kept: Vec<&Step> = steps.iter().filter(|s| s.action != "drop").collect();
    let mut todo = String::new();
    let mut messages = Vec::new();
    let mut i = 0;
    let mut group = 0;
    while i < kept.len() {
        let head = kept[i];
        if !matches!(head.action.as_str(), "pick" | "reword") {
            return Err("The first commit (after any dropped ones) can't be squash or fixup: there's nothing above it to fold into.".into());
        }
        let mut j = i + 1;
        while j < kept.len() && matches!(kept[j].action.as_str(), "squash" | "fixup") {
            j += 1;
        }
        let members = &kept[i..j];
        let squashes = members.iter().any(|s| s.action == "squash");
        let given = head.message.as_deref().map(str::trim_end).filter(|m| !m.trim().is_empty());
        let message = match head.action.as_str() {
            "reword" => Some(given.ok_or("A reworded commit needs a message.")?.to_string()),
            _ if squashes => Some(given.map(String::from).unwrap_or_else(|| {
                // git's default: the messages of the head and every squash, in order.
                members.iter().filter(|s| s.action != "fixup").map(|s| message_of(&s.sha)).collect::<Vec<_>>().join("\n\n")
            })),
            _ => None,
        };
        group += 1;
        if message.is_some() {
            todo.push_str(&format!("exec sh {script} mark {group}\n"));
        }
        todo.push_str(&format!("pick {}\n", head.sha));
        for m in &members[1..] {
            todo.push_str(&format!("fixup {}\n", m.sha));
        }
        if let Some(msg) = message {
            todo.push_str(&format!("exec sh {script} amend {group}\n"));
            messages.push((group, msg));
        }
        i = j;
    }
    for s in steps.iter().filter(|s| s.action == "drop") {
        todo.push_str(&format!("drop {}\n", s.sha));
    }
    Ok((todo, messages))
}

fn state_dir(top: &Path) -> Result<PathBuf, String> {
    let p = read(top, &["rev-parse", "--path-format=absolute", "--git-path", "perihelion-rebase"])?;
    Ok(PathBuf::from(p.trim()))
}

/// Runs the rebase. Ok = finished. Err while a rebase is still in progress =
/// it stopped (usually on a conflict) and the banner takes over.
pub fn run(top: &Path, base: &str, steps: &[Step]) -> Result<String, String> {
    if crate::git_ops::operation(top).is_some() {
        return Err("A merge or rebase is already in progress. Finish or abort it first.".into());
    }
    let dirty = read(top, &["status", "--porcelain", "--untracked-files=no"])?;
    if !dirty.trim().is_empty() {
        return Err("You have uncommitted changes. Commit or stash them before rebasing.".into());
    }
    let p = plan(top, Some(base))?;
    let dir = state_dir(top)?;
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let (todo, messages) = build_todo(steps, &p.commits, &dir)?;
    let write = |name: &str, text: &str| std::fs::write(dir.join(name), text).map_err(|e| e.to_string());
    write("todo", &todo)?;
    write("step.sh", STEP_SCRIPT)?;
    for (n, msg) in &messages {
        write(&format!("msg-{n}"), &format!("{msg}\n"))?;
    }
    let seq = format!("cp {}", sh_quote(&dir.join("todo").to_string_lossy()));
    let env = [("GIT_SEQUENCE_EDITOR", seq.as_str()), ("GIT_EDITOR", "true"), ("GIT_MERGE_AUTOEDIT", "no")];
    let mut args = vec!["rebase", "-i", "--empty=keep", "--no-autosquash", "--no-update-refs"];
    if base.is_empty() {
        args.push("--root");
    } else {
        args.push(base);
    }
    let result = write_op_env(top, &args, None, &env);
    if crate::git_ops::operation(top).is_none() {
        let _ = std::fs::remove_dir_all(&dir);
    }
    result
}

// ---------------- commands ----------------

async fn blocking<T: Send + 'static>(f: impl FnOnce() -> Result<T, String> + Send + 'static) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(f).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn git_rebase_plan(top: String, base: Option<String>) -> Result<Plan, String> {
    blocking(move || plan(Path::new(&top), base.as_deref())).await
}

#[tauri::command]
pub async fn git_rebase_run(top: String, base: String, steps: Vec<Step>) -> Result<String, String> {
    blocking(move || run(Path::new(&top), &base, &steps)).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::scm::{git, toplevel};
    use std::fs;

    fn sh(top: &Path, args: &[&str]) -> String {
        read(top, args).unwrap().trim().to_string()
    }

    fn setup() -> (tempfile::TempDir, PathBuf) {
        let t = tempfile::tempdir().unwrap();
        for args in [
            vec!["init", "-q", "-b", "main"],
            vec!["config", "user.email", "t@example.com"],
            vec!["config", "user.name", "T"],
            vec!["config", "commit.gpgsign", "false"],
            vec!["config", "core.autocrlf", "false"],
        ] {
            git(t.path(), &args, true, None).unwrap();
        }
        let top = toplevel(t.path()).unwrap();
        commit(&top, "base.txt", "base\n", "base");
        git(&top, &["switch", "-q", "-c", "topic"], true, None).unwrap();
        commit(&top, "a.txt", "a\n", "add a");
        commit(&top, "b.txt", "b\n", "add b\n\nbody of b");
        commit(&top, "c.txt", "c\n", "add c");
        (t, top)
    }

    fn commit(top: &Path, file: &str, text: &str, msg: &str) {
        fs::write(top.join(file), text).unwrap();
        git(top, &["add", "-A"], true, None).unwrap();
        git(top, &["commit", "-q", "-m", msg], true, None).unwrap();
    }

    fn subjects(top: &Path) -> Vec<String> {
        sh(top, &["log", "--format=%s", "main..HEAD"]).lines().map(String::from).collect()
    }

    fn steps(p: &Plan, spec: &[(usize, &str, Option<&str>)]) -> Vec<Step> {
        spec.iter().map(|&(i, a, m)| Step { sha: p.commits[i].sha.clone(), action: a.into(), message: m.map(String::from) }).collect()
    }

    #[test]
    fn plan_defaults_to_where_the_branch_left_main() {
        let (_t, top) = setup();
        let p = plan(&top, None).unwrap();
        assert_eq!(p.choices[0].label, "Since branching from main");
        assert_eq!(p.commits.iter().map(|c| c.subject.as_str()).collect::<Vec<_>>(), vec!["add a", "add b", "add c"]);
        assert_eq!(p.commits[1].message, "add b\n\nbody of b");
        assert!(p.commits.iter().all(|c| !c.pushed));
        assert!(plan(&top, Some("HEAD~1")).is_err(), "full SHAs only");
        assert!(plan(&top, Some("--exec=touch x")).is_err());
        assert_eq!(plan(&top, Some("")).unwrap().commits.len(), 4, "root");
    }

    #[test]
    fn reorder() {
        let (_t, top) = setup();
        let p = plan(&top, None).unwrap();
        run(&top, &p.base, &steps(&p, &[(2, "pick", None), (0, "pick", None), (1, "pick", None)])).unwrap();
        assert_eq!(subjects(&top), vec!["add b", "add a", "add c"]);
        assert!(crate::git_ops::operation(&top).is_none());
        assert!(!state_dir(&top).unwrap().exists(), "cleaned up");
    }

    #[test]
    fn squash_with_combined_message_and_fixup() {
        let (_t, top) = setup();
        let p = plan(&top, None).unwrap();
        // Default combined message: both messages joined.
        run(&top, &p.base, &steps(&p, &[(0, "pick", None), (1, "squash", None), (2, "fixup", None)])).unwrap();
        assert_eq!(subjects(&top), vec!["add a"]);
        assert_eq!(sh(&top, &["log", "-1", "--format=%B"]), "add a\n\nadd b\n\nbody of b");
        assert_eq!(sh(&top, &["ls-tree", "--name-only", "HEAD"]).lines().count(), 4, "all three files in one commit");

        // An edited combined message.
        let (_t, top) = setup();
        let p = plan(&top, None).unwrap();
        run(&top, &p.base, &steps(&p, &[(0, "pick", Some("A and B together")), (1, "squash", None), (2, "pick", None)])).unwrap();
        assert_eq!(subjects(&top), vec!["add c", "A and B together"]);
    }

    #[test]
    fn reword_and_drop() {
        let (_t, top) = setup();
        let p = plan(&top, None).unwrap();
        run(&top, &p.base, &steps(&p, &[(0, "reword", Some("Add a, \"quoted\"\n\nwith a body")), (1, "drop", None), (2, "pick", None)])).unwrap();
        assert_eq!(subjects(&top), vec!["add c", "Add a, \"quoted\""]);
        assert_eq!(sh(&top, &["log", "-1", "--format=%B", "HEAD~1"]), "Add a, \"quoted\"\n\nwith a body");
        assert!(!top.join("b.txt").exists(), "dropped");
    }

    #[test]
    fn refuses_bad_plans() {
        let (_t, top) = setup();
        let p = plan(&top, None).unwrap();
        let bad = |s: Vec<Step>| run(&top, &p.base, &s).unwrap_err();
        assert!(bad(steps(&p, &[(0, "squash", None), (1, "pick", None), (2, "pick", None)])).contains("first commit"));
        assert!(bad(steps(&p, &[(0, "pick", None), (1, "pick", None)])).contains("missing"));
        assert!(bad(steps(&p, &[(0, "pick", None), (0, "pick", None), (2, "pick", None)])).contains("twice"));
        assert!(bad(steps(&p, &[(0, "exec", None), (1, "pick", None), (2, "pick", None)])).contains("unknown"));
        assert!(bad(steps(&p, &[(0, "reword", Some("  ")), (1, "pick", None), (2, "pick", None)])).contains("needs a message"));
        let mut s = steps(&p, &[(0, "pick", None), (1, "pick", None), (2, "pick", None)]);
        s[2].sha = "f".repeat(40);
        assert!(bad(s).contains("isn't one of"));
        fs::write(top.join("a.txt"), "dirty\n").unwrap();
        assert!(bad(steps(&p, &[(0, "pick", None), (1, "pick", None), (2, "pick", None)])).contains("uncommitted"));
        assert_eq!(subjects(&top), vec!["add c", "add b", "add a"], "nothing happened");
    }

    #[test]
    fn a_conflict_pauses_and_continue_keeps_the_reworded_message() {
        let (_t, top) = setup();
        commit(&top, "a.txt", "a2\n", "edit a");
        let p = plan(&top, None).unwrap();
        // Move "edit a" before "add a": it can't apply there.
        let s = steps(&p, &[(3, "reword", Some("edit a, reworded")), (0, "pick", None), (1, "pick", None), (2, "pick", None)]);
        assert!(run(&top, &p.base, &s).is_err());
        let op = crate::git_ops::operation(&top).expect("paused");
        assert_eq!(op.kind, "rebase");
        // Resolve: keep the edited content, then continue like the banner does.
        fs::write(top.join("a.txt"), "a2\n").unwrap();
        git(&top, &["add", "-A"], true, None).unwrap();
        crate::git_ops::resolve_operation(&top, "continue").unwrap_or_else(|e| {
            // "add a" now conflicts the other way round; take its version too.
            assert!(crate::git_ops::operation(&top).is_some(), "{e}");
            fs::write(top.join("a.txt"), "a2\n").unwrap();
            git(&top, &["add", "-A"], true, None).unwrap();
            crate::git_ops::resolve_operation(&top, "continue").unwrap();
            String::new()
        });
        assert!(crate::git_ops::operation(&top).is_none());
        assert_eq!(subjects(&top).last().unwrap(), "edit a, reworded");
    }

    #[test]
    fn pushed_commits_are_flagged() {
        let (_t, top) = setup();
        let remote = tempfile::tempdir().unwrap();
        git(remote.path(), &["init", "-q", "--bare"], true, None).unwrap();
        git(&top, &["remote", "add", "origin", &remote.path().to_string_lossy()], true, None).unwrap();
        git(&top, &["push", "-q", "-u", "origin", "topic"], true, None).unwrap();
        commit(&top, "d.txt", "d\n", "add d");
        let p = plan(&top, None).unwrap();
        // Default: only what isn't pushed yet.
        assert_eq!(p.choices[0].label, "Not yet pushed to origin/topic");
        assert_eq!(p.commits.len(), 1);
        assert!(!p.commits[0].pushed);
        // Since main: the first three are in origin/topic.
        let since_main = p.choices.iter().find(|c| c.label.contains("main")).unwrap().base.clone();
        let p = plan(&top, Some(&since_main)).unwrap();
        assert_eq!(p.commits.iter().map(|c| c.pushed).collect::<Vec<_>>(), vec![true, true, true, false]);
    }
}
