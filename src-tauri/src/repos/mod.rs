//! The Repos module: Repo Radar's dashboard and KrakenLite's History view,
//! moved into Perihelion. scan.rs, git.rs, ci.rs and history.rs are copied from
//! repo-radar with only their `use` paths changed. Like there, every git call
//! is read-only and runs with GIT_OPTIONAL_LOCKS=0.

pub mod ci;
pub mod git;
pub mod history;
pub mod write;
pub mod scan;

use serde::Serialize;
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

async fn blocking<T: Send + 'static>(f: impl FnOnce() -> Result<T, String> + Send + 'static) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(f).await.map_err(|e| e.to_string())?
}

// ---- Repo Radar (dashboard) ----

#[tauri::command]
pub async fn scan_repos(root: String) -> Result<scan::ScanResult, String> {
    blocking(move || scan::scan_root(&PathBuf::from(root))).await
}

#[tauri::command]
pub async fn repos_glance(folders: Vec<PathBuf>) -> Result<Vec<scan::Repo>, String> {
    blocking(move || Ok(scan::glance(&folders))).await
}

#[tauri::command]
pub async fn ci_status(slug: String) -> Result<Option<ci::CiRun>, String> {
    blocking(move || ci::latest_run(&slug)).await
}

// ---- History (KrakenLite). Each command takes the scan root and a repo
// name, never a raw path, so the view can only read repos inside the root. ----

#[tauri::command]
pub async fn kl_repos(root: String) -> Result<history::RepoList, String> {
    blocking(move || history::repos(&root)).await
}

#[tauri::command]
pub async fn kl_repo(root: String, repo: String) -> Result<history::RepoInfo, String> {
    blocking(move || history::info(&history::repo_path(&root, &repo)?)).await
}

#[tauri::command]
pub async fn kl_log(root: String, repo: String, limit: Option<usize>) -> Result<history::Log, String> {
    blocking(move || history::log(&history::repo_path(&root, &repo)?, limit)).await
}

#[tauri::command]
pub async fn kl_range(root: String, repo: String, from: String, to: String) -> Result<history::RangeFiles, String> {
    blocking(move || history::range(&history::repo_path(&root, &repo)?, &from, &to)).await
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn kl_image(
    root: String,
    repo: String,
    kind: String,
    side: String,
    path: String,
    sha: Option<String>,
    base: Option<String>,
) -> Result<history::Image, String> {
    blocking(move || {
        let dir = history::repo_path(&root, &repo)?;
        history::image(&dir, &kind, &side, &path, sha.as_deref(), base.as_deref())
    })
    .await
}

#[tauri::command]
pub async fn kl_commit(root: String, repo: String, sha: String) -> Result<history::CommitDetail, String> {
    blocking(move || history::commit(&history::repo_path(&root, &repo)?, &sha)).await
}

#[tauri::command]
pub async fn kl_status(root: String, repo: String) -> Result<history::WorkingTree, String> {
    blocking(move || history::status(&history::repo_path(&root, &repo)?)).await
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn kl_diff(
    root: String,
    repo: String,
    kind: String,
    path: String,
    old_path: Option<String>,
    sha: Option<String>,
    base: Option<String>,
) -> Result<history::Diff, String> {
    blocking(move || {
        let dir = history::repo_path(&root, &repo)?;
        history::diff(&dir, &kind, &path, old_path.as_deref(), sha.as_deref(), base.as_deref())
    })
    .await
}

#[tauri::command]
pub async fn kl_blob(root: String, repo: String, kind: String, path: String, base: Option<String>) -> Result<history::Blob, String> {
    blocking(move || history::blob(&history::repo_path(&root, &repo)?, &kind, &path, base.as_deref())).await
}

// The only commands that change a repo (see write.rs).

#[tauri::command]
pub async fn kl_stage(root: String, repo: String, paths: Vec<String>) -> Result<(), String> {
    blocking(move || write::stage(&history::repo_path(&root, &repo)?, &paths)).await
}

#[tauri::command]
pub async fn kl_unstage(root: String, repo: String, paths: Vec<String>) -> Result<(), String> {
    blocking(move || write::unstage(&history::repo_path(&root, &repo)?, &paths)).await
}

#[tauri::command]
pub async fn kl_make_commit(root: String, repo: String, message: String, amend: Option<bool>) -> Result<String, String> {
    blocking(move || write::commit(&history::repo_path(&root, &repo)?, &message, amend.unwrap_or(false))).await
}

#[tauri::command]
pub async fn kl_discard(root: String, repo: String, paths: Vec<String>) -> Result<(), String> {
    blocking(move || write::discard(&history::repo_path(&root, &repo)?, &paths)).await
}

#[tauri::command]
pub async fn kl_apply_hunks(root: String, repo: String, path: String, side: String, headers: Vec<String>) -> Result<(), String> {
    blocking(move || write::apply_hunks(&history::repo_path(&root, &repo)?, &path, &side, &headers)).await
}

#[tauri::command]
pub async fn kl_apply_lines(root: String, repo: String, path: String, side: String, picks: Vec<write::Pick>) -> Result<(), String> {
    blocking(move || write::apply_lines(&history::repo_path(&root, &repo)?, &path, &side, &picks)).await
}

#[tauri::command]
pub async fn kl_create_branch(root: String, repo: String, name: String, at: String, switch: bool) -> Result<(), String> {
    blocking(move || write::create_branch(&history::repo_path(&root, &repo)?, &name, &at, switch)).await
}

#[tauri::command]
pub async fn kl_stash_push(root: String, repo: String, message: String) -> Result<(), String> {
    blocking(move || write::stash_push(&history::repo_path(&root, &repo)?, &message)).await
}

#[tauri::command]
pub async fn kl_stash_apply(root: String, repo: String, index: usize, pop: bool) -> Result<bool, String> {
    blocking(move || write::stash_apply(&history::repo_path(&root, &repo)?, index, pop)).await
}

#[tauri::command]
pub async fn kl_stash_drop(root: String, repo: String, index: usize) -> Result<(), String> {
    blocking(move || write::stash_drop(&history::repo_path(&root, &repo)?, index)).await
}

#[tauri::command]
pub async fn kl_discard_parts(root: String, repo: String, path: String, headers: Vec<String>, picks: Vec<write::Pick>) -> Result<(), String> {
    blocking(move || write::discard_parts(&history::repo_path(&root, &repo)?, &path, &headers, &picks)).await
}

#[tauri::command]
pub async fn kl_cherry_pick(root: String, repo: String, sha: String, keep: Option<bool>) -> Result<write::Replay, String> {
    blocking(move || write::cherry_pick(&history::repo_path(&root, &repo)?, &sha, keep.unwrap_or(false))).await
}

#[tauri::command]
pub async fn kl_revert(root: String, repo: String, sha: String, keep: Option<bool>) -> Result<write::Replay, String> {
    blocking(move || write::revert(&history::repo_path(&root, &repo)?, &sha, keep.unwrap_or(false))).await
}

#[tauri::command]
pub async fn kl_merge(root: String, repo: String, branch: String, keep: Option<bool>) -> Result<write::Replay, String> {
    blocking(move || write::merge(&history::repo_path(&root, &repo)?, &branch, keep.unwrap_or(false))).await
}

#[tauri::command]
pub async fn kl_rebase(root: String, repo: String, onto: String, keep: Option<bool>) -> Result<write::Replay, String> {
    blocking(move || write::rebase(&history::repo_path(&root, &repo)?, &onto, keep.unwrap_or(false))).await
}

#[tauri::command]
pub async fn kl_fetch(root: String, repo: String) -> Result<(), String> {
    blocking(move || write::fetch(&history::repo_path(&root, &repo)?)).await
}

#[tauri::command]
pub async fn kl_pull(root: String, repo: String, keep: Option<bool>) -> Result<write::Replay, String> {
    blocking(move || write::pull(&history::repo_path(&root, &repo)?, keep.unwrap_or(false))).await
}

#[tauri::command]
pub async fn kl_push(root: String, repo: String, force: Option<bool>) -> Result<String, String> {
    blocking(move || write::push(&history::repo_path(&root, &repo)?, force.unwrap_or(false))).await
}

#[tauri::command]
pub async fn kl_ignore(root: String, repo: String, path: String, kind: String) -> Result<String, String> {
    blocking(move || write::ignore(&history::repo_path(&root, &repo)?, &path, &kind)).await
}

#[tauri::command]
pub async fn kl_unignore(root: String, repo: String, pattern: String) -> Result<(), String> {
    blocking(move || write::unignore(&history::repo_path(&root, &repo)?, &pattern)).await
}

/// "Open on GitHub" from the History view: only github.com pages.
#[tauri::command]
pub fn kl_open_url(url: String) -> Result<(), String> {
    if !url.starts_with("https://github.com/") {
        return Err("Only GitHub links can be opened from here".into());
    }
    tauri_plugin_opener::open_url(url, None::<&str>).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn kl_create_tag(root: String, repo: String, name: String, at: String, message: String) -> Result<(), String> {
    blocking(move || write::create_tag(&history::repo_path(&root, &repo)?, &name, &at, &message)).await
}

#[tauri::command]
pub async fn kl_delete_tag(root: String, repo: String, name: String) -> Result<String, String> {
    blocking(move || write::delete_tag(&history::repo_path(&root, &repo)?, &name)).await
}

#[tauri::command]
pub async fn kl_restore_tag(root: String, repo: String, name: String, object: String) -> Result<(), String> {
    blocking(move || write::restore_tag(&history::repo_path(&root, &repo)?, &name, &object)).await
}

#[tauri::command]
pub async fn kl_push_tag(root: String, repo: String, name: String) -> Result<String, String> {
    blocking(move || write::push_tag(&history::repo_path(&root, &repo)?, &name)).await
}

#[tauri::command]
pub async fn kl_continue_op(root: String, repo: String) -> Result<String, String> {
    blocking(move || write::continue_operation(&history::repo_path(&root, &repo)?)).await
}

#[tauri::command]
pub async fn kl_abort_op(root: String, repo: String) -> Result<(), String> {
    blocking(move || write::abort_operation(&history::repo_path(&root, &repo)?)).await
}

#[tauri::command]
pub async fn kl_undo_to(root: String, repo: String, from: String, to: String, soft: bool) -> Result<(), String> {
    blocking(move || write::undo_to(&history::repo_path(&root, &repo)?, &from, &to, soft)).await
}

#[tauri::command]
pub async fn kl_delete_branch(root: String, repo: String, name: String, at: String) -> Result<(), String> {
    blocking(move || write::delete_branch(&history::repo_path(&root, &repo)?, &name, &at)).await
}

#[tauri::command]
pub async fn kl_checkout(root: String, repo: String, branch: String) -> Result<String, String> {
    blocking(move || write::checkout(&history::repo_path(&root, &repo)?, &branch)).await
}

#[tauri::command]
pub async fn kl_pathlog(root: String, repo: String, path: String) -> Result<history::PathLog, String> {
    blocking(move || history::path_log(&history::repo_path(&root, &repo)?, &path)).await
}

#[tauri::command]
pub async fn kl_blame(root: String, repo: String, path: String, at: Option<String>) -> Result<history::Blame, String> {
    blocking(move || history::blame(&history::repo_path(&root, &repo)?, &path, at.as_deref())).await
}

#[tauri::command]
pub async fn kl_search_changes(root: String, repo: String, text: String) -> Result<history::PathLog, String> {
    blocking(move || history::search_changes(&history::repo_path(&root, &repo)?, &text)).await
}

/// CI runs for the History graph, keyed by commit. The repo's own origin
/// decides which GitHub repo is asked; nothing comes from the page.
#[tauri::command]
pub async fn kl_ci_runs(root: String, repo: String) -> Result<std::collections::HashMap<String, ci::CiRun>, String> {
    blocking(move || {
        let dir = history::repo_path(&root, &repo)?;
        match history::info(&dir)?.github {
            Some(slug) => ci::runs_by_commit(&slug),
            None => Ok(Default::default()),
        }
    })
    .await
}

#[tauri::command]
pub async fn kl_signature(root: String, repo: String) -> Result<history::Signature, String> {
    blocking(move || history::signature(&history::repo_path(&root, &repo)?)).await
}

// ---- The open workspace's git state, for the status bar and explorer colours ----

#[derive(Debug, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceGit {
    /// The repo's top-level folder (the workspace may be a subfolder of it).
    pub top: Option<String>,
    /// None when the folder isn't inside a git repo.
    pub branch: Option<String>,
    /// Absolute path → "M" (modified), "A" (staged new), "U" (untracked), "D", "R".
    pub changes: BTreeMap<String, String>,
}

#[tauri::command]
pub async fn workspace_git(root: String) -> Result<WorkspaceGit, String> {
    blocking(move || {
        let dir = Path::new(&root);
        let Ok(top) = git::run(dir, &["rev-parse", "--show-toplevel"]) else {
            return Ok(WorkspaceGit::default());
        };
        let top = PathBuf::from(top.trim());
        let branch = git::run_lenient(dir, &["rev-parse", "--abbrev-ref", "HEAD"])?.trim().to_string();
        let raw = git::run_lenient(dir, &["status", "--porcelain=v1", "-z", "--untracked-files=all"])?;
        let changes = parse_porcelain_z(&raw)
            .into_iter()
            .map(|(code, rel)| (crate::platform::web_path(top.join(rel)), code))
            .collect();
        Ok(WorkspaceGit { top: Some(crate::platform::web_path(&top)), branch: Some(branch), changes })
    })
    .await
}

/// `git status --porcelain=v1 -z` gives `XY path\0`, and for renames a second
/// `\0`-terminated field with the old path. X is the staged state, Y the
/// unstaged one; we boil the pair down to the one letter the explorer shows.
pub fn parse_porcelain_z(raw: &str) -> Vec<(String, String)> {
    let mut out = Vec::new();
    let mut fields = raw.split('\0');
    while let Some(f) = fields.next() {
        if f.len() < 4 {
            continue;
        }
        let (xy, path) = f.split_at(3);
        let (x, y) = (xy.as_bytes()[0] as char, xy.as_bytes()[1] as char);
        if x == 'R' || x == 'C' {
            fields.next(); // skip the old path
        }
        let code = match (x, y) {
            ('?', '?') => "U",
            ('R', _) => "R",
            (_, 'D') | ('D', _) => "D",
            ('A', _) => "A",
            _ => "M",
        };
        out.push((code.to_string(), path.to_string()));
    }
    out
}

#[cfg(test)]
mod tests {
    use super::parse_porcelain_z;

    #[test]
    fn porcelain_codes_and_renames() {
        let raw = " M src/a.rs\0?? new file.txt\0A  added.py\0R  new.md\0old.md\0 D gone.txt\0MM both.rs\0";
        let got: Vec<(String, String)> = parse_porcelain_z(raw);
        let got: Vec<(&str, &str)> = got.iter().map(|(c, p)| (c.as_str(), p.as_str())).collect();
        assert_eq!(
            got,
            vec![
                ("M", "src/a.rs"),
                ("U", "new file.txt"),
                ("A", "added.py"),
                ("R", "new.md"),
                ("D", "gone.txt"),
                ("M", "both.rs"),
            ]
        );
    }
}
