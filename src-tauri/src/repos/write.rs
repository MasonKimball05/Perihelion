//! The only code that changes a repo: stage / unstage (whole files or hunks),
//! discard, commit / amend and checkout, for the History window. Everything else in the app is
//! read-only, and the standalone KrakenLite server has none of this, so the
//! copy that can be reached over the network stays read-only.
//!
//! Every path must be one `git status` currently lists in the right state, so
//! the window can't stage or unstage anything else.

use super::{git, history};
use serde::{Deserialize, Serialize};
use std::path::Path;

/// `git add` for files in the unstaged list (modified, deleted or untracked),
/// or conflicted ones: staging a conflicted file marks it resolved.
pub fn stage(repo: &Path, paths: &[String]) -> Result<(), String> {
    let wt = history::status(repo)?;
    for p in paths {
        if !wt.unstaged.iter().any(|f| &f.path == p) && !wt.conflicted.contains(p) {
            return Err(format!("Not an unstaged change: {p}"));
        }
    }
    run_with_paths(repo, &["add", "--"], paths)
}

/// Takes files out of the index again, leaving the working tree alone.
pub fn unstage(repo: &Path, paths: &[String]) -> Result<(), String> {
    let wt = history::status(repo)?;
    let mut targets = Vec::new();
    for p in paths {
        let f = wt.staged.iter().find(|f| &f.path == p).ok_or_else(|| format!("Not a staged change: {p}"))?;
        targets.push(f.path.clone());
        // A staged rename is listed under its new name; unstaging it must restore the old one too.
        targets.extend(f.old_path.clone());
    }
    if git::run(repo, &["rev-parse", "--verify", "-q", "HEAD"]).is_ok() {
        run_with_paths(repo, &["restore", "--staged", "--"], &targets)
    } else {
        // No commits yet, so there's no HEAD to restore from.
        run_with_paths(repo, &["rm", "--cached", "-q", "-r", "--"], &targets)
    }
}

/// Commits what's staged and returns the new commit's hash. Hooks run as usual.
/// `amend` replaces the last commit instead (with whatever is staged added to
/// it, which may be nothing, to just reword it).
pub fn commit(repo: &Path, message: &str, amend: bool) -> Result<String, String> {
    let message = message.trim();
    if message.is_empty() {
        return Err("Write a commit message first".into());
    }
    let has_head = git::run(repo, &["rev-parse", "--verify", "-q", "HEAD"]).is_ok();
    if amend && !has_head {
        return Err("There's no commit to amend yet".into());
    }
    if !amend && history::status(repo)?.staged.is_empty() {
        return Err("Nothing is staged".into());
    }
    // `-m` takes the next argument as its value, so a message starting with
    // '-' can't be read as an option.
    let mut args = vec!["commit", "-q"];
    if amend {
        args.push("--amend");
    }
    args.extend(["-m", message]);
    git::run(repo, &args)?;
    Ok(git::run(repo, &["rev-parse", "HEAD"])?.trim().to_string())
}

/// Throws away unstaged changes. Tracked files go back to their staged
/// version, after a copy of what's on disk goes to the Trash; untracked files
/// go to the Trash themselves. Either way a misclick can be undone.
pub fn discard(repo: &Path, paths: &[String]) -> Result<(), String> {
    discard_with(repo, paths, backup_to_trash)
}

/// What every discard of a tracked file does first: puts a copy of the file
/// as it is on disk in the Trash, as "name (before discard)".
fn backup_to_trash(repo: &Path, path: &str) -> Result<(), String> {
    let Ok(bytes) = std::fs::read(repo.join(path)) else { return Ok(()) };  // deleted: nothing to keep
    let nanos = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_nanos());
    let dir = std::env::temp_dir().join(format!("kl-backup-{}-{nanos}", std::process::id()));
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let name = Path::new(path).file_name().map_or("file".into(), |n| n.to_string_lossy().into_owned());
    let copy = dir.join(format!("{name} (before discard)"));
    std::fs::write(&copy, bytes).map_err(|e| e.to_string())?;
    let result = trash::delete(&copy).map_err(|e| format!("Couldn't put a backup of {path} in the Trash, so nothing was discarded: {e}"));
    let _ = std::fs::remove_dir_all(&dir);
    result
}

/// How a discard keeps a copy first. The app always uses the Trash
/// (`discard`, `discard_parts`); tests and tools can pass their own.
pub type Backup = fn(&Path, &str) -> Result<(), String>;

pub fn discard_with(repo: &Path, paths: &[String], backup: Backup) -> Result<(), String> {
    let wt = history::status(repo)?;
    let (mut tracked, mut untracked) = (Vec::new(), Vec::new());
    for p in paths {
        let f = wt.unstaged.iter().find(|f| &f.path == p).ok_or_else(|| format!("Not an unstaged change: {p}"))?;
        if f.status == "?" { untracked.push(p.clone()) } else { tracked.push(p.clone()) }
    }
    if !tracked.is_empty() {
        for p in &tracked {
            backup(repo, p)?;
        }
        run_with_paths(repo, &["restore", "--worktree", "--"], &tracked)?;
    }
    for p in untracked {
        trash::delete(repo.join(&p)).map_err(|e| format!("Couldn't move {p} to the Trash: {e}"))?;
    }
    Ok(())
}

/// Stages whole hunks of one modified file, or for `side == "staged"` takes
/// them back out of the index. Hunks are picked by their "@@ -a,b +c,d @@"
/// headers from the diff the window showed; if the file has changed since,
/// a header won't match and nothing is applied.
pub fn apply_hunks(repo: &Path, path: &str, side: &str, headers: &[String]) -> Result<(), String> {
    let wt = history::status(repo)?;
    let list = match side {
        "unstaged" => &wt.unstaged,
        "staged" => &wt.staged,
        _ => return Err(format!("unknown side: {side}")),
    };
    if !list.iter().any(|f| f.path == path && f.status == "M") {
        return Err(format!("Hunks can only be staged for a modified file: {path}"));
    }
    // Fixed prefixes and no colour, whatever the user's diff settings, so the
    // patch is one `git apply` reads.
    let mut args = vec!["diff", "--no-color", "--no-ext-diff", "--src-prefix=a/", "--dst-prefix=b/"];
    if side == "staged" {
        args.push("--cached");
    }
    args.extend(["--", path]);
    let patch = select_hunks(&git::run(repo, &args)?, headers)?;
    apply_patch(repo, &patch, &[], side == "staged")
}

/// One hunk, by its "@@ -a,b +c,d @@" header, and which of its body lines to
/// take (0-based, in the order git printed them).
#[derive(Debug, Deserialize)]
pub struct Pick {
    pub header: String,
    pub lines: Vec<usize>,
}

/// Stages (or for `side == "staged"`, unstages) only the chosen +/- lines of a
/// modified file. The rest of each hunk is rewritten so it describes what's
/// already there, and `git apply --recount` works out the line counts.
pub fn apply_lines(repo: &Path, path: &str, side: &str, picks: &[Pick]) -> Result<(), String> {
    let wt = history::status(repo)?;
    let list = match side {
        "unstaged" => &wt.unstaged,
        "staged" => &wt.staged,
        _ => return Err(format!("unknown side: {side}")),
    };
    if !list.iter().any(|f| f.path == path && f.status == "M") {
        return Err(format!("Lines can only be staged for a modified file: {path}"));
    }
    let staged = side == "staged";
    let mut args = vec!["diff", "--no-color", "--no-ext-diff", "--src-prefix=a/", "--dst-prefix=b/"];
    if staged {
        args.push("--cached");
    }
    args.extend(["--", path]);
    let patch = select_lines(&git::run(repo, &args)?, picks, staged)?;
    apply_patch(repo, &patch, &["--recount"], staged)
}

/// Rewrites the picked hunks of a one-file diff to keep only the chosen lines.
/// Forward (staging): an unchosen '-' line is still in the index, so it becomes
/// context, and an unchosen '+' line isn't, so it's dropped. Reversed
/// (unstaging, applied with -R) it's the other way round.
pub fn select_lines(diff: &str, picks: &[Pick], reverse: bool) -> Result<String, String> {
    let lines: Vec<&str> = diff.split_inclusive('\n').collect();
    let first = lines.iter().position(|l| l.starts_with("@@")).ok_or("This file has no changes left to apply")?;
    let mut out: String = lines[..first].concat();
    let (mut found, mut changes, mut i) = (0, 0, first);
    while i < lines.len() {
        let mut j = i + 1;
        while j < lines.len() && !lines[j].starts_with("@@") {
            j += 1;
        }
        if let Some(pick) = picks.iter().find(|p| p.header == hunk_head(lines[i])) {
            let body = &lines[i + 1..j];
            // Taking part of a hunk that ends without a newline could leave the
            // file in a shape git can't describe, so those go whole (like Perihelion).
            if body.iter().any(|l| l.starts_with('\\')) {
                return Err("This change touches the file's last line: stage the whole hunk instead.".into());
            }
            out.push_str(lines[i]);
            // Each block of changes is a run of '-' lines then a run of '+'
            // lines. The k-th removal pairs with the k-th addition (that's how
            // it reads: "b became B"), so each pair stays together. Otherwise
            // taking "-b +B" out of "-b -c +B +C" would put B after c.
            let mut k = 0;
            while k < body.len() {
                if !body[k].starts_with(['-', '+']) {
                    out.push_str(body[k]);
                    k += 1;
                    continue;
                }
                let dels: Vec<usize> = (k..body.len()).take_while(|&x| body[x].starts_with('-')).collect();
                let after = k + dels.len();
                let adds: Vec<usize> = (after..body.len()).take_while(|&x| body[x].starts_with('+')).collect();
                for n in 0..dels.len().max(adds.len()) {
                    if let Some(&d) = dels.get(n) {
                        if pick.lines.contains(&d) {
                            out.push_str(body[d]);
                            changes += 1;
                        } else if !reverse {
                            out.push_str(&format!(" {}", &body[d][1..]));  // still in the index
                        }
                    }
                    if let Some(&a) = adds.get(n) {
                        if pick.lines.contains(&a) {
                            out.push_str(body[a]);
                            changes += 1;
                        } else if reverse {
                            out.push_str(&format!(" {}", &body[a][1..]));  // already in the index
                        }
                    }
                }
                k = after + adds.len();
            }
            found += 1;
        }
        i = j;
    }
    if found != picks.len() {
        return Err("The file changed since its diff was shown. Look again and retry.".into());
    }
    if changes == 0 {
        return Err("Pick at least one added or removed line".into());
    }
    Ok(out)
}

fn apply_patch(repo: &Path, patch: &str, extra: &[&str], reverse: bool) -> Result<(), String> {
    let nanos = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_nanos());
    let file = std::env::temp_dir().join(format!("kl-patch-{}-{nanos}.patch", std::process::id()));
    std::fs::write(&file, patch).map_err(|e| e.to_string())?;
    let file_arg = file.to_string_lossy().into_owned();
    let mut apply = vec!["apply", "--cached"];
    apply.extend(extra);
    if reverse {
        apply.push("-R");
    }
    apply.push(&file_arg);
    let result = git::run(repo, &apply).map(|_| ());
    let _ = std::fs::remove_file(&file);
    result
}

/// Throws away whole hunks, or just the picked lines, of a modified file's
/// unstaged changes: the working tree goes back to the index for those parts
/// only. A copy of the file goes to the Trash first.
pub fn discard_parts(repo: &Path, path: &str, headers: &[String], picks: &[Pick]) -> Result<(), String> {
    discard_parts_with(repo, path, headers, picks, backup_to_trash)
}

pub fn discard_parts_with(repo: &Path, path: &str, headers: &[String], picks: &[Pick], backup: Backup) -> Result<(), String> {
    let wt = history::status(repo)?;
    if !wt.unstaged.iter().any(|f| f.path == path && f.status == "M") {
        return Err(format!("Only changes to a modified file can be discarded in parts: {path}"));
    }
    let diff = git::run(repo, &["diff", "--no-color", "--no-ext-diff", "--src-prefix=a/", "--dst-prefix=b/", "--", path])?;
    // Reverse-applied to the working tree: a lines patch is built the way
    // unstaging builds one (unpicked additions stay as context).
    let patch = if picks.is_empty() { select_hunks(&diff, headers)? } else { select_lines(&diff, picks, true)? };
    backup(repo, path)?;
    apply_to_worktree(repo, &patch)
}

fn apply_to_worktree(repo: &Path, patch: &str) -> Result<(), String> {
    let nanos = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_nanos());
    let file = std::env::temp_dir().join(format!("kl-patch-{}-{nanos}.patch", std::process::id()));
    std::fs::write(&file, patch).map_err(|e| e.to_string())?;
    let file_arg = file.to_string_lossy().into_owned();
    let result = git::run(repo, &["apply", "-R", "--recount", &file_arg]).map(|_| ());
    let _ = std::fs::remove_file(&file);
    result
}

/// The file header of a one-file diff plus only the hunks named by `headers`.
pub fn select_hunks(diff: &str, headers: &[String]) -> Result<String, String> {
    let lines: Vec<&str> = diff.split_inclusive('\n').collect();
    let first = lines.iter().position(|l| l.starts_with("@@")).ok_or("This file has no changes left to apply")?;
    let mut out: String = lines[..first].concat();
    let (mut found, mut i) = (0, first);
    while i < lines.len() {
        let mut j = i + 1;
        while j < lines.len() && !lines[j].starts_with("@@") {
            j += 1;
        }
        if headers.iter().any(|h| h == hunk_head(lines[i])) {
            out.push_str(&lines[i..j].concat());
            found += 1;
        }
        i = j;
    }
    if found == 0 || found != headers.len() {
        return Err("The file changed since its diff was shown. Look again and retry.".into());
    }
    Ok(out)
}

/// "@@ -1,4 +1,5 @@ fn main" -> "@@ -1,4 +1,5 @@", the same cut the window makes.
fn hunk_head(line: &str) -> &str {
    match line.get(2..).and_then(|rest| rest.find("@@")) {
        Some(k) => &line[..k + 4],
        None => line.trim_end(),
    }
}

/// Creates a branch at any commit, optionally switching to it.
pub fn create_branch(repo: &Path, name: &str, at: &str, switch: bool) -> Result<(), String> {
    history::check_sha(at)?;
    // Checked as a full ref name, so shorthands like "@{-1}" aren't expanded,
    // and a leading '-' (which git would read as an option) is refused.
    let valid = !name.is_empty()
        && !name.starts_with('-')
        && git::run(repo, &["check-ref-format", &format!("refs/heads/{name}")]).is_ok();
    if !valid {
        return Err(format!("\"{name}\" isn't a valid branch name"));
    }
    if git::run(repo, &["rev-parse", "--verify", "-q", &format!("refs/heads/{name}")]).is_ok() {
        return Err(format!("A branch named {name} already exists"));
    }
    git::run(repo, &["branch", name, at])?;
    if switch {
        git::run(repo, &["switch", "-q", name])?;
    }
    Ok(())
}

/// Stashes every uncommitted change, new files included.
pub fn stash_push(repo: &Path, message: &str) -> Result<(), String> {
    let wt = history::status(repo)?;
    if wt.staged.is_empty() && wt.unstaged.is_empty() {
        return Err("There's nothing to stash".into());
    }
    let mut args = vec!["stash", "push", "-q", "--include-untracked"];
    let message = message.trim();
    if !message.is_empty() {
        args.extend(["-m", message]);
    }
    git::run(repo, &args).map(|_| ())
}

/// Applies a stash: `pop` also removes it, unless git hits a conflict (then it stays).
/// It first tries to bring back which changes were staged (`--index`); if git
/// says that can't be done, it applies them all as unstaged instead.
/// Returns whether the staged / unstaged split was kept.
pub fn stash_apply(repo: &Path, index: usize, pop: bool) -> Result<bool, String> {
    let r = stash_ref(repo, index)?;
    let verb = if pop { "pop" } else { "apply" };
    match git::run(repo, &["stash", verb, "--index", "-q", &r]) {
        Ok(_) => Ok(true),
        // Git's own wording when only the index part is the problem; it
        // changes nothing before saying it, so trying again is safe.
        Err(e) if e.contains("without --index") => git::run(repo, &["stash", verb, "-q", &r]).map(|_| false),
        Err(e) => Err(e),
    }
}

pub fn stash_drop(repo: &Path, index: usize) -> Result<(), String> {
    let r = stash_ref(repo, index)?;
    git::run(repo, &["stash", "drop", "-q", &r]).map(|_| ())
}

fn stash_ref(repo: &Path, index: usize) -> Result<String, String> {
    let r = format!("stash@{{{index}}}");
    let list = git::run_lenient(repo, &["stash", "list", "--format=%gd"])?;
    if list.lines().any(|l| l == r) { Ok(r) } else { Err("That stash no longer exists".into()) }
}

/// How a cherry-pick or revert went: a new commit, or the files that conflict.
#[derive(Debug, Serialize)]
pub struct Replay {
    pub hash: Option<String>,
    pub conflicts: Vec<String>,
    /// True when the conflict was undone (the default); false when it was
    /// left open to resolve.
    pub aborted: bool,
}

impl Replay {
    fn done(repo: &Path) -> Result<Replay, String> {
        Ok(Replay { hash: Some(git::run(repo, &["rev-parse", "HEAD"])?.trim().to_string()), conflicts: vec![], aborted: false })
    }
}

/// Copies a commit onto the current branch. Refuses one that's already on it.
/// On a conflict it reports the files and, unless `keep` is set, undoes the
/// attempt so the repo is exactly as before.
pub fn cherry_pick(repo: &Path, sha: &str, keep: bool) -> Result<Replay, String> {
    history::check_sha(sha)?;
    if is_ancestor(repo, sha)? {
        return Err("That commit is already on this branch".into());
    }
    replay(repo, "cherry-pick", sha, &[], keep)
}

/// Adds a commit that undoes `sha` on the current branch. Conflicts as above.
pub fn revert(repo: &Path, sha: &str, keep: bool) -> Result<Replay, String> {
    history::check_sha(sha)?;
    if !is_ancestor(repo, sha)? {
        return Err("Only commits on the current branch can be reverted".into());
    }
    replay(repo, "revert", sha, &["--no-edit"], keep)
}

/// Merges a branch (local, or remote like `origin/x`) into the current one,
/// fast-forwarding when it can. Conflicts work like cherry-pick: undone
/// unless `keep`, otherwise left open to resolve and Continue.
pub fn merge(repo: &Path, branch: &str, keep: bool) -> Result<Replay, String> {
    let refs = git::run(repo, &["for-each-ref", "--format=%(refname)", "refs/heads", "refs/remotes"])?;
    let full = ["refs/heads/", "refs/remotes/"].iter().map(|p| format!("{p}{branch}")).find(|r| refs.lines().any(|l| l == r));
    let full = full.ok_or_else(|| format!("No branch named {branch}"))?;
    // The short name goes to git (so the message reads "Merge branch 'x'"); it
    // names an existing branch, and branch names can't start with '-'.
    if branch.starts_with('-') {
        return Err(format!("No branch named {branch}"));
    }
    let current = git::run(repo, &["branch", "--show-current"])?;
    if current.trim().is_empty() {
        return Err("Check out a branch first (HEAD is detached)".into());
    }
    if git::run(repo, &["merge-base", "--is-ancestor", &full, "HEAD"]).is_ok() {
        return Err(format!("{} already has everything on {branch}", current.trim()));
    }
    if history::operation(repo).is_some() {
        return Err("Finish or abort the operation in progress first".into());
    }
    match git::run(repo, &["merge", "--no-edit", "-q", branch]) {
        Ok(_) => Ok(Replay { hash: Some(git::run(repo, &["rev-parse", "HEAD"])?.trim().to_string()), conflicts: vec![], aborted: false }),
        Err(e) => {
            if history::operation(repo).as_deref() == Some("merge") {
                let conflicts = history::conflicted(repo)?;
                if !keep {
                    git::run(repo, &["merge", "--abort"])?;
                }
                return Ok(Replay { hash: None, conflicts, aborted: !keep });
            }
            Err(e)
        }
    }
}

/// Replays the current branch's own commits on top of `onto` (a local or
/// remote branch). Needs a clean working tree. Conflicts work like merge:
/// undone unless `keep`; kept, each stop is resolved and continued in turn.
pub fn rebase(repo: &Path, onto: &str, keep: bool) -> Result<Replay, String> {
    let refs = git::run(repo, &["for-each-ref", "--format=%(refname)", "refs/heads", "refs/remotes"])?;
    let exists = ["refs/heads/", "refs/remotes/"].iter().any(|p| refs.lines().any(|l| l == format!("{p}{onto}")));
    if !exists || onto.starts_with('-') {
        return Err(format!("No branch named {onto}"));
    }
    let current = git::run(repo, &["branch", "--show-current"])?.trim().to_string();
    if current.is_empty() {
        return Err("Check out a branch first (HEAD is detached)".into());
    }
    if git::run(repo, &["merge-base", "--is-ancestor", onto, "HEAD"]).is_ok() {
        return Err(format!("{current} is already based on {onto}"));
    }
    if history::operation(repo).is_some() {
        return Err("Finish or abort the operation in progress first".into());
    }
    let wt = history::status(repo)?;
    if !wt.staged.is_empty() || wt.unstaged.iter().any(|f| f.status != "?") {
        return Err("Commit or stash your changes before rebasing".into());
    }
    match git::run(repo, &["-c", "core.editor=true", "rebase", "-q", onto]) {
        Ok(_) => Replay::done(repo),
        Err(e) => {
            if history::operation(repo).as_deref() == Some("rebase") {
                let conflicts = history::conflicted(repo)?;
                if !keep {
                    git::run(repo, &["rebase", "--abort"])?;
                }
                return Ok(Replay { hash: None, conflicts, aborted: !keep });
            }
            Err(e)
        }
    }
}

/// Fetches every remote (and prunes branches deleted there).
pub fn fetch(repo: &Path) -> Result<(), String> {
    git::run_network(repo, &["fetch", "--all", "--prune", "-q"]).map(|_| ()).map_err(friendly_network_error)
}

/// Brings in the current branch's upstream: fetch, then merge it (a
/// fast-forward when there's nothing local). Conflicts work like `merge`.
pub fn pull(repo: &Path, keep: bool) -> Result<Replay, String> {
    let upstream = git::run(repo, &["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"])
        .map_err(|_| "This branch isn't connected to a remote branch yet. Push it first.".to_string())?;
    let upstream = upstream.trim();
    let remote = upstream.split_once('/').map(|(r, _)| r).unwrap_or(upstream);
    // The remote name comes from your git config, so it can't be an option.
    git::run_network(repo, &["fetch", "-q", "--prune", remote]).map_err(friendly_network_error)?;
    match merge(repo, upstream, keep) {
        Err(e) if e.contains("already has everything") => Replay::done(repo),  // up to date
        other => other,
    }
}

/// Pushes the current branch. The first push of a new branch sets its
/// upstream (on "origin" if there is one). `force` replaces the remote
/// branch (after an amend or rebase), but only with a lease: git refuses if
/// the remote has anything you haven't fetched and seen.
pub fn push(repo: &Path, force: bool) -> Result<String, String> {
    let branch = git::run(repo, &["branch", "--show-current"])?.trim().to_string();
    if branch.is_empty() {
        return Err("Check out a branch first (HEAD is detached)".into());
    }
    let upstream = git::run(repo, &["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"]);
    if let Ok(up) = upstream {
        let mut args = vec!["push", "-q"];
        if force {
            args.extend(["--force-with-lease", "--force-if-includes"]);
        }
        git::run_network(repo, &args).map_err(friendly_network_error)?;
        return Ok(up.trim().to_string());
    }
    if force {
        return Err("There's nothing on the remote to replace yet: use a normal push".into());
    }
    let remotes: Vec<String> = git::run(repo, &["remote"])?.lines().map(String::from).collect();
    let remote = if remotes.iter().any(|r| r == "origin") { "origin".to_string() } else {
        remotes.first().cloned().ok_or("This repo has no remote to push to")?
    };
    git::run_network(repo, &["push", "-q", "-u", &remote, "HEAD"]).map_err(friendly_network_error)?;
    Ok(format!("{remote}/{branch}"))
}

/// Adds an untracked file to the repo's top-level .gitignore: the file
/// itself (`kind` "file"), every file with its extension ("ext"), or its
/// folder ("dir"). Returns the pattern added, for undo.
pub fn ignore(repo: &Path, path: &str, kind: &str) -> Result<String, String> {
    if !history::status(repo)?.unstaged.iter().any(|f| f.path == path && f.status == "?") {
        return Err(format!("Only new (untracked) files can be ignored here: {path}"));
    }
    let pattern = match kind {
        "file" => format!("/{}", gitignore_escape(path)),
        "dir" => {
            let dir = path.rsplit_once('/').map(|(d, _)| d).ok_or("That file isn't in a folder")?;
            format!("/{}/", gitignore_escape(dir))
        }
        "ext" => {
            let name = path.rsplit('/').next().unwrap_or(path);
            let ext = name.rsplit_once('.').map(|(_, e)| e).filter(|e| !e.is_empty() && e.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-'));
            format!("*.{}", ext.ok_or("That file has no extension to ignore")?)
        }
        _ => return Err(format!("unknown kind: {kind}")),
    };
    let file = repo.join(".gitignore");
    let mut text = std::fs::read_to_string(&file).unwrap_or_default();
    if !text.is_empty() && !text.ends_with('\n') {
        text.push('\n');
    }
    text.push_str(&pattern);
    text.push('\n');
    std::fs::write(&file, text).map_err(|e| e.to_string())?;
    Ok(pattern)
}

/// Undoes `ignore`: removes the last line of .gitignore that is exactly `pattern`.
pub fn unignore(repo: &Path, pattern: &str) -> Result<(), String> {
    let file = repo.join(".gitignore");
    let text = std::fs::read_to_string(&file).map_err(|_| "There's no .gitignore".to_string())?;
    let mut lines: Vec<&str> = text.lines().collect();
    let at = lines.iter().rposition(|l| *l == pattern).ok_or_else(|| format!("{pattern} isn't in .gitignore any more"))?;
    lines.remove(at);
    let mut out = lines.join("\n");
    if !out.is_empty() {
        out.push('\n');
    }
    std::fs::write(&file, out).map_err(|e| e.to_string())
}

/// A path as a literal gitignore pattern: wildcards and a leading '#' or '!'
/// are escaped, so the line matches exactly that path.
fn gitignore_escape(path: &str) -> String {
    let mut out = String::new();
    for (i, c) in path.chars().enumerate() {
        if matches!(c, '*' | '?' | '[' | '\\') || (i == 0 && matches!(c, '#' | '!')) {
            out.push('\\');
        }
        out.push(c);
    }
    // Trailing spaces would be dropped by git unless escaped.
    let trimmed = out.trim_end_matches(' ').len();
    let spaces = out.len() - trimmed;
    out.truncate(trimmed);
    out.push_str(&"\\ ".repeat(spaces));
    out
}

/// Creates a tag at a commit: annotated when there's a message, else lightweight.
pub fn create_tag(repo: &Path, name: &str, at: &str, message: &str) -> Result<(), String> {
    history::check_sha(at)?;
    let valid = !name.is_empty() && !name.starts_with('-')
        && git::run(repo, &["check-ref-format", &format!("refs/tags/{name}")]).is_ok();
    if !valid {
        return Err(format!("\"{name}\" isn't a valid tag name"));
    }
    if git::run(repo, &["rev-parse", "--verify", "-q", &format!("refs/tags/{name}")]).is_ok() {
        return Err(format!("A tag named {name} already exists"));
    }
    let message = message.trim();
    if message.is_empty() {
        git::run(repo, &["tag", name, at])?;
    } else {
        git::run(repo, &["tag", "-a", "-m", message, name, at])?;
    }
    Ok(())
}

/// Deletes a local tag. Returns what it pointed at (the tag object, for an
/// annotated tag), so `restore_tag` can put back exactly the same tag.
pub fn delete_tag(repo: &Path, name: &str) -> Result<String, String> {
    let r = format!("refs/tags/{name}");
    let object = git::run(repo, &["rev-parse", "--verify", "-q", &r]).map_err(|_| format!("There's no tag {name}"))?;
    git::run(repo, &["update-ref", "-d", &r])?;
    Ok(object.trim().to_string())
}

/// Undoes `delete_tag`. Refuses if a tag of that name exists again.
pub fn restore_tag(repo: &Path, name: &str, object: &str) -> Result<(), String> {
    history::check_sha(object)?;
    if name.starts_with('-') || git::run(repo, &["check-ref-format", &format!("refs/tags/{name}")]).is_err() {
        return Err(format!("\"{name}\" isn't a valid tag name"));
    }
    // The empty old value makes update-ref refuse if the tag exists now.
    git::run(repo, &["update-ref", &format!("refs/tags/{name}"), object, ""])
        .map(|_| ())
        .map_err(|_| format!("A tag named {name} exists again, so it wasn't restored"))
}

/// Pushes one tag to origin (or the only remote).
pub fn push_tag(repo: &Path, name: &str) -> Result<String, String> {
    let r = format!("refs/tags/{name}");
    git::run(repo, &["rev-parse", "--verify", "-q", &r]).map_err(|_| format!("There's no tag {name}"))?;
    let remotes: Vec<String> = git::run(repo, &["remote"])?.lines().map(String::from).collect();
    let remote = if remotes.iter().any(|x| x == "origin") { "origin".to_string() } else {
        remotes.first().cloned().ok_or("This repo has no remote to push to")?
    };
    git::run_network(repo, &["push", "-q", &remote, &r]).map_err(friendly_network_error)?;
    Ok(remote)
}

/// Git's network errors, said plainly. The original text is kept underneath.
fn friendly_network_error(e: String) -> String {
    let says = |s: &str| e.contains(s);
    let plain = if says("terminal prompts disabled") || says("could not read Username") || says("Authentication failed")
        || says("Permission denied (publickey") || says("Host key verification failed") {
        "Git needs to sign in to this remote and can't ask for a password here. Push or pull once from a terminal \
         (or set up a credential helper or SSH key), then try again."
    } else if says("stale info") || says("remote ref updated since checkout") {
        "Someone pushed to the remote since your last fetch, so nothing was overwritten. Fetch and look at what's new first."
    } else if says("non-fast-forward") || says("fetch first") || says("[rejected]") {
        "The remote has commits you don't have yet. Pull first, then push."
    } else if says("Could not resolve host") || says("Connection timed out") || says("Operation timed out") || says("unable to access") {
        "Couldn't reach the remote. Check your connection and try again."
    } else {
        return e;
    };
    format!("{plain}\n\n{e}")
}

/// Finishes a cherry-pick, revert, merge or rebase once every conflict is
/// resolved and staged, keeping git's prepared message (no editor opens).
pub fn continue_operation(repo: &Path) -> Result<String, String> {
    let op = history::operation(repo).ok_or("Nothing is in progress")?;
    let left = history::conflicted(repo)?;
    if !left.is_empty() {
        return Err(format!("Resolve and stage these first: {}", left.join(", ")));
    }
    if op == "merge" {
        git::run(repo, &["commit", "-q", "--no-edit"])?;
    } else if let Err(e) = git::run(repo, &["-c", "core.editor=true", &op, "--continue"]) {
        // A rebase replays commits one by one: the next one can conflict too.
        let next = history::conflicted(repo)?;
        if history::operation(repo).is_some() && !next.is_empty() {
            return Err(format!("That one's done; the next commit conflicts too, in {}. Resolve and continue again.", next.join(", ")));
        }
        return Err(e);
    }
    Ok(git::run(repo, &["rev-parse", "HEAD"])?.trim().to_string())
}

/// Gives up on the operation in progress; the repo goes back to how it was.
pub fn abort_operation(repo: &Path) -> Result<(), String> {
    let op = history::operation(repo).ok_or("Nothing is in progress")?;
    git::run(repo, &[&op, "--abort"]).map(|_| ())
}

/// Undoes a commit, amend, cherry-pick or revert: moves the branch from
/// `from` back to `to`. Refuses if HEAD has moved since (something else
/// happened). `soft` keeps the undone commit's changes staged (for commit and
/// amend); otherwise `--keep` drops them but refuses to touch uncommitted work.
pub fn undo_to(repo: &Path, from: &str, to: &str, soft: bool) -> Result<(), String> {
    history::check_sha(from)?;
    history::check_sha(to)?;
    let head = git::run(repo, &["rev-parse", "HEAD"])?;
    if !head.trim().starts_with(from) {
        return Err("The branch has moved on since then, so there's nothing safe to undo".into());
    }
    if history::operation(repo).is_some() {
        return Err("Finish or abort the operation in progress first".into());
    }
    git::run(repo, &["reset", "-q", if soft { "--soft" } else { "--keep" }, to]).map(|_| ())
}

/// Undoes "New branch here": deletes the branch, but only while it still
/// points where it was made (so no work on it can be lost).
pub fn delete_branch(repo: &Path, name: &str, at: &str) -> Result<(), String> {
    history::check_sha(at)?;
    let tip = git::run(repo, &["rev-parse", "--verify", "-q", &format!("refs/heads/{name}")])
        .map_err(|_| format!("There's no branch {name}"))?;
    if !tip.trim().starts_with(at) {
        return Err(format!("{name} has new commits now, so it wasn't deleted"));
    }
    if git::run(repo, &["branch", "--show-current"])?.trim() == name {
        return Err(format!("{name} is checked out; switch away first"));
    }
    git::run(repo, &["branch", "-q", "-D", name]).map(|_| ())
}

fn is_ancestor(repo: &Path, sha: &str) -> Result<bool, String> {
    git::run(repo, &["rev-parse", "--verify", "-q", "HEAD"]).map_err(|_| "There are no commits on this branch yet".to_string())?;
    Ok(git::run(repo, &["merge-base", "--is-ancestor", sha, "HEAD"]).is_ok())
}

fn replay(repo: &Path, cmd: &str, sha: &str, extra: &[&str], keep: bool) -> Result<Replay, String> {
    let mut args = vec![cmd];
    args.extend(extra);
    // A merge commit is replayed against its first parent.
    let parents = git::run(repo, &["rev-list", "--parents", "-n1", sha])?;
    if parents.split_whitespace().count() > 2 {
        args.extend(["-m", "1"]);
    }
    args.push(sha);
    match git::run(repo, &args) {
        Ok(_) => Ok(Replay { hash: Some(git::run(repo, &["rev-parse", "HEAD"])?.trim().to_string()), conflicts: vec![], aborted: false }),
        Err(e) => {
            // Stopped half-way on conflicts: undo it unless asked to keep it
            // open, so the repo is never left mid-operation by accident.
            if history::operation(repo).as_deref() == Some(cmd) {
                let conflicts = history::conflicted(repo)?;
                if !keep {
                    git::run(repo, &[cmd, "--abort"])?;
                }
                return Ok(Replay { hash: None, conflicts, aborted: !keep });
            }
            Err(e)
        }
    }
}

/// Switches to a branch. A remote branch (`origin/x`) switches to the local `x`
/// if there is one, or creates it tracking the remote. Git refuses (and the
/// window shows why) if uncommitted changes would be overwritten.
/// Returns the local branch now checked out.
pub fn checkout(repo: &Path, branch: &str) -> Result<String, String> {
    let refs = git::run(repo, &["for-each-ref", "--format=%(refname)", "refs/heads", "refs/remotes"])?;
    let has = |r: String| refs.lines().any(|l| l == r);
    // Only names that exist as branches get this far, so none can start with '-'.
    if has(format!("refs/heads/{branch}")) {
        git::run(repo, &["switch", "-q", branch])?;
        return Ok(branch.to_string());
    }
    if has(format!("refs/remotes/{branch}")) {
        let local = branch.split_once('/').map_or(branch, |(_, rest)| rest);
        if has(format!("refs/heads/{local}")) {
            git::run(repo, &["switch", "-q", local])?;
        } else {
            git::run(repo, &["switch", "-q", "--track", branch])?;
        }
        return Ok(local.to_string());
    }
    Err(format!("No branch named {branch}"))
}

fn run_with_paths(repo: &Path, args: &[&str], paths: &[String]) -> Result<(), String> {
    if paths.is_empty() {
        return Err("No files given".into());
    }
    let all: Vec<&str> = args.iter().copied().chain(paths.iter().map(String::as_str)).collect();
    git::run(repo, &all).map(|_| ())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::path::PathBuf;
    use std::process::Command;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::time::{SystemTime, UNIX_EPOCH};

    /// A throwaway repo under the system temp dir, deleted on drop.
    struct TempRepo(PathBuf);

    impl TempRepo {
        fn new() -> Self {
            // Tests run in parallel and the clock is only microsecond-precise
            // on macOS, so a counter keeps their folders apart.
            static N: AtomicUsize = AtomicUsize::new(0);
            let nanos = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
            let n = N.fetch_add(1, Ordering::Relaxed);
            let dir = std::env::temp_dir().join(format!("repo-radar-write-{}-{n}-{nanos}", std::process::id()));
            fs::create_dir_all(&dir).unwrap();
            let r = TempRepo(dir);
            r.git(&["init", "-q", "-b", "main"]);
            r.git(&["config", "user.name", "t"]);
            r.git(&["config", "user.email", "t@t"]);
            r.git(&["config", "commit.gpgsign", "false"]);
            // Git for Windows turns on autocrlf by default; the tests compare exact bytes.
            r.git(&["config", "core.autocrlf", "false"]);
            r
        }
        fn git(&self, args: &[&str]) -> String {
            let out = Command::new("git").arg("-C").arg(&self.0).args(args).output().unwrap();
            assert!(out.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&out.stderr));
            String::from_utf8_lossy(&out.stdout).into_owned()
        }
        fn write(&self, name: &str, text: &str) {
            fs::write(self.0.join(name), text).unwrap();
        }
    }

    impl Drop for TempRepo {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn paths(p: &[&str]) -> Vec<String> {
        p.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn stage_unstage_and_commit() {
        let r = TempRepo::new();
        r.write("a.txt", "one\n");
        // First commit in an empty repo: unstaging works without a HEAD.
        stage(&r.0, &paths(&["a.txt"])).unwrap();
        unstage(&r.0, &paths(&["a.txt"])).unwrap();
        assert!(history::status(&r.0).unwrap().staged.is_empty());
        stage(&r.0, &paths(&["a.txt"])).unwrap();
        let first = commit(&r.0, "first", false).unwrap();
        assert_eq!(r.git(&["log", "-1", "--format=%H %s"]).trim(), format!("{first} first"));

        r.write("a.txt", "two\n");
        r.write("b.txt", "new\n");
        stage(&r.0, &paths(&["a.txt", "b.txt"])).unwrap();
        assert_eq!(history::status(&r.0).unwrap().staged.len(), 2);
        unstage(&r.0, &paths(&["b.txt"])).unwrap();
        let wt = history::status(&r.0).unwrap();
        assert_eq!(wt.staged.iter().map(|f| f.path.as_str()).collect::<Vec<_>>(), ["a.txt"]);
        assert!(wt.unstaged.iter().any(|f| f.path == "b.txt" && f.status == "?"));

        commit(&r.0, "-starts with a dash\n\nand a body", false).unwrap();
        assert_eq!(r.git(&["log", "-1", "--format=%s"]).trim(), "-starts with a dash");
    }

    #[test]
    fn unstaging_a_rename_restores_both_names() {
        let r = TempRepo::new();
        r.write("old.txt", "same contents\n");
        stage(&r.0, &paths(&["old.txt"])).unwrap();
        commit(&r.0, "add", false).unwrap();
        r.git(&["mv", "old.txt", "new.txt"]);
        unstage(&r.0, &paths(&["new.txt"])).unwrap();
        assert!(history::status(&r.0).unwrap().staged.is_empty());
    }

    #[test]
    fn refuses_files_not_in_the_right_list() {
        let r = TempRepo::new();
        r.write("a.txt", "x\n");
        assert!(unstage(&r.0, &paths(&["a.txt"])).is_err()); // not staged
        assert!(stage(&r.0, &paths(&["../../etc/hosts"])).is_err());
        assert!(stage(&r.0, &paths(&["missing.txt"])).is_err());
        assert!(commit(&r.0, "nothing staged", false).is_err());
        assert!(commit(&r.0, "no commit to amend", true).is_err());
        stage(&r.0, &paths(&["a.txt"])).unwrap();
        assert!(commit(&r.0, "   ", false).is_err());
        assert!(discard(&r.0, &paths(&["a.txt"])).is_err()); // staged, not unstaged
        assert!(checkout(&r.0, "--orphan").is_err());
    }

    /// A committed file with lines far enough apart to make two hunks.
    fn two_hunk_repo() -> TempRepo {
        let r = TempRepo::new();
        let body: String = (1..=30).map(|i| format!("line {i}\n")).collect();
        r.write("f.txt", &body);
        stage(&r.0, &paths(&["f.txt"])).unwrap();
        commit(&r.0, "base", false).unwrap();
        r.write("f.txt", &body.replace("line 2\n", "line TWO\n").replace("line 28\n", "line TWENTY-EIGHT\n"));
        r
    }

    fn heads(diff: &str) -> Vec<String> {
        diff.lines().filter(|l| l.starts_with("@@")).map(|l| hunk_head(l).to_string()).collect()
    }

    #[test]
    fn stages_and_unstages_single_hunks() {
        let r = two_hunk_repo();
        let h = heads(&r.git(&["diff"]));
        assert_eq!(h.len(), 2);
        apply_hunks(&r.0, "f.txt", "unstaged", &h[1..]).unwrap();
        let staged = r.git(&["diff", "--cached"]);
        assert!(staged.contains("+line TWENTY-EIGHT") && !staged.contains("+line TWO"));
        assert!(r.git(&["diff"]).contains("+line TWO"));
        // And back out of the index.
        apply_hunks(&r.0, "f.txt", "staged", &heads(&staged)).unwrap();
        assert_eq!(r.git(&["diff", "--cached"]), "");
        assert_eq!(heads(&r.git(&["diff"])).len(), 2);
    }

    #[test]
    fn stale_hunk_headers_apply_nothing() {
        let r = two_hunk_repo();
        let err = apply_hunks(&r.0, "f.txt", "unstaged", &["@@ -9,3 +9,3 @@".to_string()]).unwrap_err();
        assert!(err.contains("changed since"));
        assert_eq!(r.git(&["diff", "--cached"]), "");
    }

    #[test]
    fn discards_back_to_the_staged_version() {
        let r = two_hunk_repo();
        apply_hunks(&r.0, "f.txt", "unstaged", &heads(&r.git(&["diff"]))[..1]).unwrap();
        discard_with(&r.0, &paths(&["f.txt"]), |_, _| Ok(())).unwrap();  // no Trash in tests
        // The staged hunk stays; the unstaged one is gone.
        assert_eq!(r.git(&["diff"]), "");
        assert!(r.git(&["diff", "--cached"]).contains("+line TWO"));
    }

    #[test]
    fn amend_rewords_and_adds_to_the_last_commit() {
        let r = two_hunk_repo();
        let before = r.git(&["rev-list", "--count", "HEAD"]);
        stage(&r.0, &paths(&["f.txt"])).unwrap();
        commit(&r.0, "base, amended", true).unwrap();
        assert_eq!(r.git(&["rev-list", "--count", "HEAD"]), before);
        assert_eq!(r.git(&["log", "-1", "--format=%s"]).trim(), "base, amended");
        assert!(r.git(&["show", "HEAD:f.txt"]).contains("line TWO"));
    }

    #[test]
    fn stages_and_unstages_single_lines() {
        let r = TempRepo::new();
        r.write("f.txt", "a\nb\nc\nd\n");
        stage(&r.0, &paths(&["f.txt"])).unwrap();
        commit(&r.0, "base", false).unwrap();
        // One hunk with two removals and two additions; take only "-b" and "+B".
        r.write("f.txt", "a\nB\nC\nd\n");
        let diff = r.git(&["diff"]);
        let head = heads(&diff)[0].clone();
        let body: Vec<&str> = diff.split_once(&*head).unwrap().1.lines().skip(1).collect();
        let at = |l: &str| body.iter().position(|b| *b == l).unwrap();
        let pick = Pick { header: head, lines: vec![at("-b"), at("+B")] };
        apply_lines(&r.0, "f.txt", "unstaged", &[pick]).unwrap();
        assert_eq!(r.git(&["show", ":f.txt"]), "a\nB\nc\nd\n");
        // Unstage just "+B" again: the index goes back to the original.
        let staged = r.git(&["diff", "--cached"]);
        let head = heads(&staged)[0].clone();
        let body: Vec<&str> = staged.split_once(&*head).unwrap().1.lines().skip(1).collect();
        let pick = Pick { header: head, lines: vec![body.iter().position(|b| *b == "-b").unwrap(), body.iter().position(|b| *b == "+B").unwrap()] };
        apply_lines(&r.0, "f.txt", "staged", &[pick]).unwrap();
        assert_eq!(r.git(&["show", ":f.txt"]), "a\nb\nc\nd\n");
        // The working tree is never touched.
        assert_eq!(fs::read_to_string(r.0.join("f.txt")).unwrap(), "a\nB\nC\nd\n");
        // Stage the whole change, then unstage only the second pair (c -> C).
        stage(&r.0, &paths(&["f.txt"])).unwrap();
        let staged = r.git(&["diff", "--cached"]);
        let head = heads(&staged)[0].clone();
        let body: Vec<&str> = staged.split_once(&*head).unwrap().1.lines().skip(1).collect();
        let at = |l: &str| body.iter().position(|b| *b == l).unwrap();
        apply_lines(&r.0, "f.txt", "staged", &[Pick { header: head, lines: vec![at("-c"), at("+C")] }]).unwrap();
        assert_eq!(r.git(&["show", ":f.txt"]), "a\nB\nc\nd\n");
    }

    #[test]
    fn line_picks_need_a_change_and_skip_the_no_newline_case() {
        let r = TempRepo::new();
        r.write("f.txt", "a\nb");
        stage(&r.0, &paths(&["f.txt"])).unwrap();
        commit(&r.0, "base", false).unwrap();
        r.write("f.txt", "a\nB");
        let diff = r.git(&["diff"]);
        let pick = |lines| vec![Pick { header: heads(&diff)[0].clone(), lines }];
        assert!(apply_lines(&r.0, "f.txt", "unstaged", &pick(vec![0])).unwrap_err().contains("last line"));
        let r2 = two_hunk_repo();
        let d2 = r2.git(&["diff"]);
        let ctx_only = vec![Pick { header: heads(&d2)[0].clone(), lines: vec![0] }];  // a context line
        assert!(apply_lines(&r2.0, "f.txt", "unstaged", &ctx_only).unwrap_err().contains("at least one"));
    }

    #[test]
    fn creates_branches_and_refuses_bad_names() {
        let r = two_hunk_repo();
        let head = r.git(&["rev-parse", "HEAD"]).trim().to_string();
        create_branch(&r.0, "feature/x", &head, false).unwrap();
        assert_eq!(r.git(&["rev-parse", "feature/x"]).trim(), head);
        for bad in ["", "-x", "a..b", "has space", "@{-1}", "feature/x"] {
            assert!(create_branch(&r.0, bad, &head, false).is_err(), "{bad}");
        }
        assert!(create_branch(&r.0, "ok", "not-a-sha", false).is_err());
        r.git(&["stash", "-q"]);
        create_branch(&r.0, "switched", &head, true).unwrap();
        assert_eq!(r.git(&["branch", "--show-current"]).trim(), "switched");
    }

    #[test]
    fn stashes_and_pops_including_new_files() {
        let r = two_hunk_repo();
        r.write("new.txt", "brand new\n");
        stash_push(&r.0, "try later").unwrap();
        assert_eq!(r.git(&["status", "--porcelain"]), "");
        let list = history::parse_stashes(&r.git(&["stash", "list", "--format=%gd\u{1f}%H\u{1f}%ct\u{1f}%gs"]));
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].index, 0);
        assert!(list[0].message.ends_with("try later"));
        assert!(stash_push(&r.0, "").is_err()); // nothing left to stash
        stash_apply(&r.0, 0, false).unwrap();   // apply keeps the stash
        assert_eq!(r.git(&["stash", "list"]).lines().count(), 1);
        r.git(&["checkout", "-q", "--", "f.txt"]);
        fs::remove_file(r.0.join("new.txt")).unwrap();
        stash_apply(&r.0, 0, true).unwrap();    // pop removes it
        assert_eq!(r.git(&["stash", "list"]), "");
        assert!(r.0.join("new.txt").exists());
        assert!(stash_drop(&r.0, 0).is_err());
    }

    #[test]
    fn discards_single_hunks_and_lines() {
        let r = two_hunk_repo();
        let h = heads(&r.git(&["diff"]));
        discard_parts_with(&r.0, "f.txt", &h[..1], &[], |_, _| Ok(())).unwrap();
        let left = fs::read_to_string(r.0.join("f.txt")).unwrap();
        assert!(left.contains("line 2\n") && left.contains("line TWENTY-EIGHT"));
        // Now lines: change b and c, throw away only c -> C.
        let r = TempRepo::new();
        r.write("f.txt", "a\nb\nc\nd\n");
        stage(&r.0, &paths(&["f.txt"])).unwrap();
        commit(&r.0, "base", false).unwrap();
        r.write("f.txt", "a\nB\nC\nd\n");
        let diff = r.git(&["diff"]);
        let head = heads(&diff)[0].clone();
        let body: Vec<&str> = diff.split_once(&*head).unwrap().1.lines().skip(1).collect();
        let at = |l: &str| body.iter().position(|b| *b == l).unwrap();
        discard_parts_with(&r.0, "f.txt", &[], &[Pick { header: head, lines: vec![at("-c"), at("+C")] }], |_, _| Ok(())).unwrap();
        assert_eq!(fs::read_to_string(r.0.join("f.txt")).unwrap(), "a\nB\nc\nd\n");
    }

    #[test]
    fn a_failed_backup_discards_nothing() {
        let r = two_hunk_repo();
        let before = fs::read_to_string(r.0.join("f.txt")).unwrap();
        let err = discard_with(&r.0, &paths(&["f.txt"]), |_, _| Err("no Trash".into())).unwrap_err();
        assert_eq!(err, "no Trash");
        assert_eq!(fs::read_to_string(r.0.join("f.txt")).unwrap(), before);
    }

    #[test]
    fn stash_pop_keeps_the_staged_split() {
        let r = two_hunk_repo();
        apply_hunks(&r.0, "f.txt", "unstaged", &heads(&r.git(&["diff"]))[..1]).unwrap();
        let (staged, unstaged) = (r.git(&["diff", "--cached"]), r.git(&["diff"]));
        stash_push(&r.0, "split").unwrap();
        assert!(stash_apply(&r.0, 0, true).unwrap());
        assert_eq!((r.git(&["diff", "--cached"]), r.git(&["diff"])), (staged, unstaged));
    }

    #[test]
    fn cherry_picks_and_reverts_and_aborts_conflicts() {
        let r = TempRepo::new();
        r.write("f.txt", "base\n");
        stage(&r.0, &paths(&["f.txt"])).unwrap();
        commit(&r.0, "base", false).unwrap();
        r.git(&["branch", "side"]);
        r.write("g.txt", "from main\n");
        stage(&r.0, &paths(&["g.txt"])).unwrap();
        let on_main = commit(&r.0, "add g", false).unwrap();
        r.git(&["switch", "-q", "side"]);
        // Cherry-pick onto side, then refuse it a second time.
        let picked = cherry_pick(&r.0, &on_main, false).unwrap().hash.unwrap();
        assert!(r.0.join("g.txt").exists());
        assert_eq!(r.git(&["log", "-1", "--format=%s", &picked]).trim(), "add g");
        // Revert it again.
        revert(&r.0, &picked, false).unwrap();
        assert!(!r.0.join("g.txt").exists());
        assert!(revert(&r.0, &on_main, false).is_err());  // not on this branch
        // A conflicting cherry-pick is aborted and leaves nothing behind.
        r.write("f.txt", "side version\n");
        stage(&r.0, &paths(&["f.txt"])).unwrap();
        commit(&r.0, "side edit", false).unwrap();
        r.git(&["switch", "-q", "main"]);
        r.write("f.txt", "main version\n");
        stage(&r.0, &paths(&["f.txt"])).unwrap();
        let clash = commit(&r.0, "main edit", false).unwrap();
        r.git(&["switch", "-q", "side"]);
        let head = r.git(&["rev-parse", "HEAD"]);
        let res = cherry_pick(&r.0, &clash, false).unwrap();
        assert_eq!((res.hash, res.conflicts, res.aborted), (None, vec!["f.txt".to_string()], true));
        assert_eq!(r.git(&["rev-parse", "HEAD"]), head);
        assert_eq!(r.git(&["status", "--porcelain"]), "");
        assert!(!r.0.join(".git/CHERRY_PICK_HEAD").exists());  // no cherry-pick left in progress

        // Kept open: it shows up as an operation with a conflicted file...
        let res = cherry_pick(&r.0, &clash, true).unwrap();
        assert!(!res.aborted);
        let wt = history::status(&r.0).unwrap();
        assert_eq!((wt.operation.as_deref(), wt.conflicted.clone()), (Some("cherry-pick"), vec!["f.txt".to_string()]));
        assert!(wt.staged.iter().chain(&wt.unstaged).all(|f| f.path != "f.txt"));
        let marked = history::blob(&r.0, "conflict", "f.txt", None).unwrap().text;
        assert!(marked.contains("<<<<<<<") && marked.contains(">>>>>>>"));
        assert!(continue_operation(&r.0).unwrap_err().contains("f.txt"));
        // ...resolve it, stage it, continue: one new commit, git's message kept.
        r.write("f.txt", "resolved\n");
        stage(&r.0, &paths(&["f.txt"])).unwrap();
        continue_operation(&r.0).unwrap();
        assert_eq!(r.git(&["log", "-1", "--format=%s"]).trim(), "main edit");
        assert!(history::operation(&r.0).is_none());

        // And abort leaves everything as it was.
        let head = r.git(&["rev-parse", "HEAD"]);
        r.git(&["switch", "-q", "main"]);
        let main_head = r.git(&["rev-parse", "HEAD"]);
        let on_side = head.trim().to_string();
        assert!(!cherry_pick(&r.0, &on_side, true).unwrap().conflicts.is_empty());
        abort_operation(&r.0).unwrap();
        assert_eq!(r.git(&["rev-parse", "HEAD"]), main_head);
        assert_eq!(r.git(&["status", "--porcelain"]), "");
    }

    #[test]
    fn undo_commit_amend_and_branch() {
        let r = two_hunk_repo();
        let base = r.git(&["rev-parse", "HEAD"]).trim().to_string();
        stage(&r.0, &paths(&["f.txt"])).unwrap();
        let made = commit(&r.0, "oops", false).unwrap();
        // Undo the commit: back on base, its changes staged again.
        undo_to(&r.0, &made, &base, true).unwrap();
        assert_eq!(r.git(&["rev-parse", "HEAD"]).trim(), base);
        assert!(r.git(&["diff", "--cached"]).contains("+line TWO"));
        // Not when the branch has moved on since.
        let again = commit(&r.0, "again", false).unwrap();
        assert!(undo_to(&r.0, &made, &base, true).is_err());
        // Undo an amend: back to the commit before it.
        let amended = commit(&r.0, "again, reworded", true).unwrap();
        undo_to(&r.0, &amended, &again, true).unwrap();
        assert_eq!(r.git(&["log", "-1", "--format=%s"]).trim(), "again");
        // Undo "New branch here".
        create_branch(&r.0, "tmp", &base, false).unwrap();
        delete_branch(&r.0, "tmp", &base).unwrap();
        assert!(r.git(&["branch", "--list", "tmp"]).is_empty());
        create_branch(&r.0, "tmp", &base, false).unwrap();
        assert!(delete_branch(&r.0, "tmp", &again).is_err()); // not where it was made
    }

    #[test]
    fn merges_fast_forward_true_and_conflicting() {
        let r = TempRepo::new();
        r.write("f.txt", "base\n");
        stage(&r.0, &paths(&["f.txt"])).unwrap();
        let base = commit(&r.0, "base", false).unwrap();
        // Fast-forward.
        r.git(&["switch", "-q", "-c", "ahead"]);
        r.write("a.txt", "a\n");
        stage(&r.0, &paths(&["a.txt"])).unwrap();
        let ahead = commit(&r.0, "on ahead", false).unwrap();
        r.git(&["switch", "-q", "main"]);
        assert_eq!(merge(&r.0, "ahead", false).unwrap().hash.unwrap(), ahead);
        assert!(merge(&r.0, "ahead", false).unwrap_err().contains("already has"));
        // A real merge commit.
        r.git(&["switch", "-q", "-c", "other", &base]);
        r.write("b.txt", "b\n");
        stage(&r.0, &paths(&["b.txt"])).unwrap();
        commit(&r.0, "on other", false).unwrap();
        r.git(&["switch", "-q", "main"]);
        let m = merge(&r.0, "other", false).unwrap().hash.unwrap();
        assert_eq!(r.git(&["rev-list", "--parents", "-n1", &m]).split_whitespace().count(), 3);
        // Conflicts: undone by default, or kept open and finished with Continue.
        r.git(&["switch", "-q", "-c", "clash", &base]);
        r.write("f.txt", "clash side\n");
        stage(&r.0, &paths(&["f.txt"])).unwrap();
        commit(&r.0, "clash edit", false).unwrap();
        r.git(&["switch", "-q", "main"]);
        r.write("f.txt", "main side\n");
        stage(&r.0, &paths(&["f.txt"])).unwrap();
        let head = commit(&r.0, "main edit", false).unwrap();
        let res = merge(&r.0, "clash", false).unwrap();
        assert_eq!((res.conflicts, res.aborted), (vec!["f.txt".to_string()], true));
        assert_eq!(r.git(&["rev-parse", "HEAD"]).trim(), head);
        assert!(history::operation(&r.0).is_none());
        assert!(!merge(&r.0, "clash", true).unwrap().aborted);
        assert_eq!(history::operation(&r.0).as_deref(), Some("merge"));
        r.write("f.txt", "both\n");
        stage(&r.0, &paths(&["f.txt"])).unwrap();
        let merged = continue_operation(&r.0).unwrap();
        let subject = r.git(&["log", "-1", "--format=%s", &merged]);
        assert!(subject.starts_with("Merge branch 'clash'"), "{subject}");
        // And undo puts main back where it was.
        undo_to(&r.0, &merged, &head, false).unwrap();
        assert_eq!(r.git(&["rev-parse", "HEAD"]).trim(), head);
        assert!(merge(&r.0, "nope", false).is_err());
    }

    /// A repo with a bare "remote" (a folder, so tests stay offline) and a
    /// second clone of it standing in for someone else.
    fn with_remote() -> (TempRepo, TempRepo, TempRepo) {
        let r = TempRepo::new();
        r.write("f.txt", "one\n");
        stage(&r.0, &paths(&["f.txt"])).unwrap();
        commit(&r.0, "first", false).unwrap();
        let bare = TempRepo::new();
        bare.git(&["config", "--bool", "core.bare", "true"]);
        r.git(&["remote", "add", "origin", &bare.0.join(".git").to_string_lossy()]);
        assert_eq!(push(&r.0, false).unwrap(), "origin/main");  // first push sets the upstream
        let other = TempRepo::new();
        other.git(&["remote", "add", "origin", &bare.0.join(".git").to_string_lossy()]);
        other.git(&["fetch", "-q", "origin"]);
        other.git(&["reset", "-q", "--hard", "origin/main"]);
        (r, bare, other)
    }

    #[test]
    fn pushes_pulls_and_explains_rejections() {
        let (r, _bare, other) = with_remote();
        // Someone else pushes; our push is rejected with a plain explanation.
        other.write("g.txt", "theirs\n");
        other.git(&["add", "g.txt"]);
        other.git(&["commit", "-q", "-m", "theirs"]);
        other.git(&["push", "-q", "origin", "HEAD:main"]);
        r.write("h.txt", "ours\n");
        stage(&r.0, &paths(&["h.txt"])).unwrap();
        commit(&r.0, "ours", false).unwrap();
        let err = push(&r.0, false).unwrap_err();
        assert!(err.starts_with("The remote has commits you don't have yet"), "{err}");
        // Pull merges them in; then the push goes through.
        let pulled = pull(&r.0, false).unwrap();
        assert!(pulled.hash.is_some() && r.0.join("g.txt").exists());
        push(&r.0, false).unwrap();
        // Up to date: a pull that changes nothing still succeeds.
        let head = r.git(&["rev-parse", "HEAD"]).trim().to_string();
        assert_eq!(pull(&r.0, false).unwrap().hash.unwrap(), head);
        fetch(&r.0).unwrap();
    }

    #[test]
    fn pull_without_upstream_and_unreachable_remote() {
        let r = TempRepo::new();
        r.write("f.txt", "x\n");
        stage(&r.0, &paths(&["f.txt"])).unwrap();
        commit(&r.0, "x", false).unwrap();
        assert!(pull(&r.0, false).unwrap_err().contains("isn't connected"));
        assert!(push(&r.0, false).unwrap_err().contains("no remote"));
        r.git(&["remote", "add", "origin", "/definitely/not/a/repo"]);
        assert!(fetch(&r.0).is_err());
    }

    #[test]
    fn rebases_and_handles_conflicts() {
        let r = TempRepo::new();
        r.write("f.txt", "base\n");
        stage(&r.0, &paths(&["f.txt"])).unwrap();
        let base = commit(&r.0, "base", false).unwrap();
        r.write("main.txt", "m\n");
        stage(&r.0, &paths(&["main.txt"])).unwrap();
        commit(&r.0, "on main", false).unwrap();
        r.git(&["switch", "-q", "-c", "topic", &base]);
        r.write("t.txt", "t\n");
        stage(&r.0, &paths(&["t.txt"])).unwrap();
        let before = commit(&r.0, "on topic", false).unwrap();
        // Clean rebase: topic now sits on main.
        let after = rebase(&r.0, "main", false).unwrap().hash.unwrap();
        assert!(r.git(&["merge-base", "--is-ancestor", "main", "HEAD"]).is_empty());
        assert!(rebase(&r.0, "main", false).unwrap_err().contains("already based"));
        undo_to(&r.0, &after, &before, false).unwrap();  // undo puts the old topic back
        assert_eq!(r.git(&["rev-parse", "HEAD"]).trim(), before);
        // Dirty tree: refused.
        r.write("t.txt", "edited\n");
        assert!(rebase(&r.0, "main", false).unwrap_err().contains("Commit or stash"));
        r.git(&["checkout", "-q", "--", "t.txt"]);
        // Conflict: undone, or kept and continued.
        r.write("main.txt", "topic's version\n");
        stage(&r.0, &paths(&["main.txt"])).unwrap();
        let head = commit(&r.0, "clashes with main", false).unwrap();
        let res = rebase(&r.0, "main", false).unwrap();
        assert_eq!((res.conflicts, res.aborted), (vec!["main.txt".to_string()], true));
        assert_eq!(r.git(&["rev-parse", "HEAD"]).trim(), head);
        assert!(!rebase(&r.0, "main", true).unwrap().aborted);
        assert_eq!(history::operation(&r.0).as_deref(), Some("rebase"));
        r.write("main.txt", "both\n");
        stage(&r.0, &paths(&["main.txt"])).unwrap();
        continue_operation(&r.0).unwrap();
        assert!(history::operation(&r.0).is_none());
        assert_eq!(r.git(&["branch", "--show-current"]).trim(), "topic");
    }

    #[test]
    fn force_push_with_lease_after_amend() {
        let (r, bare, other) = with_remote();
        // Amend the pushed commit: a normal push is refused, a forced one replaces it.
        commit(&r.0, "first, reworded", true).unwrap();
        assert!(push(&r.0, false).is_err());
        push(&r.0, true).unwrap();
        assert_eq!(bare.git(&["log", "-1", "--format=%s", "main"]).trim(), "first, reworded");
        // Someone else pushes; we amend again without fetching: the lease protects their work.
        other.git(&["fetch", "-q", "origin"]);
        other.git(&["reset", "-q", "--hard", "origin/main"]);
        other.write("x.txt", "theirs\n");
        other.git(&["add", "x.txt"]);
        other.git(&["commit", "-q", "-m", "theirs"]);
        other.git(&["push", "-q", "origin", "HEAD:main"]);
        commit(&r.0, "first, reworded again", true).unwrap();
        let err = push(&r.0, true).unwrap_err();
        assert!(err.starts_with("Someone pushed to the remote"), "{err}");
        assert_eq!(bare.git(&["log", "-1", "--format=%s", "main"]).trim(), "theirs");
    }

    #[test]
    fn creates_deletes_restores_and_pushes_tags() {
        let (r, bare, _other) = with_remote();
        let head = r.git(&["rev-parse", "HEAD"]).trim().to_string();
        create_tag(&r.0, "v1", &head, "").unwrap();
        create_tag(&r.0, "v1.1", &head, "First release\n\nNotes.").unwrap();
        assert_eq!(r.git(&["cat-file", "-t", "v1"]).trim(), "commit");
        assert_eq!(r.git(&["cat-file", "-t", "v1.1"]).trim(), "tag");
        for bad in ["", "-x", "has space", "v1", "a..b"] {
            assert!(create_tag(&r.0, bad, &head, "").is_err(), "{bad}");
        }
        // The sidebar gets the commit even for an annotated tag.
        let log = history::log(&r.0, None).unwrap();
        assert!(log.refs.tags.iter().all(|t| t.hash == head));
        // Delete and restore: the same annotated tag comes back, message and all.
        let object = delete_tag(&r.0, "v1.1").unwrap();
        assert!(r.git(&["tag", "--list", "v1.1"]).is_empty());
        restore_tag(&r.0, "v1.1", &object).unwrap();
        assert!(r.git(&["tag", "-n9", "--list", "v1.1"]).contains("First release"));
        assert!(restore_tag(&r.0, "v1.1", &object).is_err());  // exists again
        assert_eq!(push_tag(&r.0, "v1.1").unwrap(), "origin");
        assert!(!bare.git(&["tag", "--list", "v1.1"]).is_empty());
        assert!(push_tag(&r.0, "nope").is_err());
    }

    #[test]
    fn ignores_files_extensions_and_folders_and_undoes_it() {
        // Windows has no * in file names.
        let odd = if cfg!(windows) { "notes #1 [draft].md" } else { "notes #1 [draft]*.md" };
        let r = TempRepo::new();
        r.write("keep.txt", "k\n");
        stage(&r.0, &paths(&["keep.txt"])).unwrap();
        commit(&r.0, "base", false).unwrap();
        fs::create_dir_all(r.0.join("logs")).unwrap();
        r.write("logs/run.log", "x\n");
        r.write(odd, "y\n");
        r.write("debug.tmp", "z\n");
        let untracked = |r: &TempRepo| history::status(&r.0).unwrap().unstaged.into_iter().map(|f| f.path).collect::<Vec<_>>();
        // A file whose name has wildcard characters matches only itself.
        let p = ignore(&r.0, odd, "file").unwrap();
        assert!(!untracked(&r).contains(&odd.to_string()));
        assert_eq!(ignore(&r.0, "debug.tmp", "ext").unwrap(), "*.tmp");
        assert_eq!(ignore(&r.0, "logs/run.log", "dir").unwrap(), "/logs/");
        assert_eq!(untracked(&r), vec![".gitignore".to_string()]);
        // Undo the first one: the file shows up again, the others stay ignored.
        unignore(&r.0, &p).unwrap();
        assert!(untracked(&r).contains(&odd.to_string()));
        assert_eq!(fs::read_to_string(r.0.join(".gitignore")).unwrap(), "*.tmp\n/logs/\n");
        assert!(ignore(&r.0, "keep.txt", "file").is_err());  // tracked
        assert!(ignore(&r.0, odd, "dir").is_err());  // not in a folder
    }

    #[test]
    fn network_errors_are_explained() {
        assert!(friendly_network_error("fatal: could not read Username for 'https://x': terminal prompts disabled".into())
            .starts_with("Git needs to sign in"));
        assert!(friendly_network_error("ssh: Could not resolve host: x".into()).starts_with("Couldn't reach"));
        assert_eq!(friendly_network_error("something else".into()), "something else");
    }

    #[test]
    fn checks_out_local_and_remote_branches() {
        let r = two_hunk_repo();
        r.git(&["stash", "-q"]);
        r.git(&["branch", "feature"]);
        assert_eq!(checkout(&r.0, "feature").unwrap(), "feature");
        assert_eq!(r.git(&["branch", "--show-current"]).trim(), "feature");
        // A remote-tracking ref with no local branch: creates one that tracks it.
        let head = r.git(&["rev-parse", "HEAD"]);
        r.git(&["remote", "add", "origin", "https://example.invalid/repo.git"]);  // never fetched
        r.git(&["update-ref", "refs/remotes/origin/topic", head.trim()]);
        assert_eq!(checkout(&r.0, "origin/topic").unwrap(), "topic");
        assert_eq!(r.git(&["rev-parse", "--abbrev-ref", "topic@{upstream}"]).trim(), "origin/topic");
        assert!(checkout(&r.0, "nope").is_err());
    }
}
