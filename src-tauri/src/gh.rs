//! Pull requests, through the GitHub CLI (`gh`). Perihelion never handles a GitHub
//! token itself: `gh` keeps it in the macOS keychain (`gh auth login`), and
//! these functions run `gh` with fixed arguments, never prompting.

use serde::Serialize;
use serde_json::Value;
use std::io::Write;
use std::path::Path;
use std::process::{Command, Stdio};

fn gh(top: &Path, args: &[&str], stdin: Option<&str>) -> Result<String, String> {
    let mut cmd = Command::new("gh");
    cmd.args(args)
        .current_dir(top)
        .env("GH_PROMPT_DISABLED", "1")
        .env("NO_COLOR", "1")
        .env("GIT_TERMINAL_PROMPT", "0")
        .stdin(if stdin.is_some() { Stdio::piped() } else { Stdio::null() })
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let mut child = cmd.spawn().map_err(|e| {
        if e.kind() == std::io::ErrorKind::NotFound {
            "The GitHub CLI (gh) isn't installed. brew install gh, then gh auth login.".to_string()
        } else {
            e.to_string()
        }
    })?;
    if let Some(input) = stdin {
        child.stdin.take().unwrap().write_all(input.as_bytes()).map_err(|e| e.to_string())?;
    }
    let out = child.wait_with_output().map_err(|e| e.to_string())?;
    if out.status.success() {
        Ok(String::from_utf8_lossy(&out.stdout).into_owned())
    } else {
        Err(String::from_utf8_lossy(&out.stderr).trim().to_string())
    }
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GhState {
    /// "ready", "not-installed", "signed-out" or "no-github-remote".
    pub state: String,
    /// "owner/name"
    pub repo: Option<String>,
    pub default_branch: Option<String>,
    pub message: Option<String>,
}

pub fn state(top: &Path) -> GhState {
    let mk = |state: &str, message: Option<String>| GhState { state: state.into(), repo: None, default_branch: None, message };
    if let Err(e) = gh(top, &["auth", "status"], None) {
        return if e.contains("isn't installed") { mk("not-installed", Some(e)) } else { mk("signed-out", Some("Run gh auth login in a terminal.".into())) };
    }
    match gh(top, &["repo", "view", "--json", "nameWithOwner,defaultBranchRef"], None) {
        Ok(json) => {
            let v: Value = serde_json::from_str(&json).unwrap_or_default();
            GhState {
                state: "ready".into(),
                repo: v["nameWithOwner"].as_str().map(String::from),
                default_branch: v["defaultBranchRef"]["name"].as_str().map(String::from),
                message: None,
            }
        }
        Err(e) => mk("no-github-remote", Some(e)),
    }
}

const PR_FIELDS: &str = "number,title,author,headRefName,baseRefName,isDraft,state,url,reviewDecision,updatedAt,statusCheckRollup";

/// Summarises a PR's checks into one word: passing, failing, pending or none.
fn checks(v: &Value) -> &'static str {
    let Some(list) = v["statusCheckRollup"].as_array().filter(|l| !l.is_empty()) else { return "none" };
    let mut pending = false;
    for c in list {
        // Check runs have status/conclusion; commit statuses have state.
        let result = c["conclusion"].as_str().or(c["state"].as_str()).unwrap_or("");
        match result {
            "FAILURE" | "ERROR" | "CANCELLED" | "TIMED_OUT" | "ACTION_REQUIRED" => return "failing",
            "SUCCESS" | "NEUTRAL" | "SKIPPED" => {}
            _ => pending = true,
        }
    }
    if pending {
        "pending"
    } else {
        "passing"
    }
}

/// Keeps what the UI shows and replaces the raw check list with one word.
fn slim(mut v: Value) -> Value {
    let c = checks(&v);
    if let Some(o) = v.as_object_mut() {
        o.remove("statusCheckRollup");
        o.insert("checks".into(), Value::String(c.into()));
    }
    v
}

pub fn list(top: &Path) -> Result<Value, String> {
    let json = gh(top, &["pr", "list", "--json", PR_FIELDS, "--limit", "30"], None)?;
    let v: Value = serde_json::from_str(&json).map_err(|e| e.to_string())?;
    Ok(Value::Array(v.as_array().cloned().unwrap_or_default().into_iter().map(slim).collect()))
}

/// The open PR for the current branch, if there is one.
pub fn current(top: &Path) -> Result<Option<Value>, String> {
    match gh(top, &["pr", "view", "--json", PR_FIELDS], None) {
        Ok(json) => Ok(Some(slim(serde_json::from_str(&json).map_err(|e| e.to_string())?))),
        Err(e) if e.contains("no pull requests found") || e.contains("no open pull requests") => Ok(None),
        Err(e) => Err(e),
    }
}

/// Opens a PR for the current branch, pushing it first if it isn't on GitHub yet.
/// Returns the PR's URL.
pub fn create(top: &Path, title: &str, body: &str, base: &str, draft: bool) -> Result<String, String> {
    if title.trim().is_empty() {
        return Err("A pull request needs a title.".into());
    }
    if base.starts_with('-') || base.is_empty() {
        return Err("Pick a base branch.".into());
    }
    crate::git_ops::check_branch(top, base)?;
    crate::git_ops::push(top, false)?;
    let mut args = vec!["pr", "create", "--title", title, "--body-file", "-", "--base", base];
    if draft {
        args.push("--draft");
    }
    // The body goes in on stdin, so it can hold anything.
    Ok(gh(top, &args, Some(body))?.trim().lines().last().unwrap_or("").to_string())
}

pub fn checkout(top: &Path, number: u32) -> Result<String, String> {
    gh(top, &["pr", "checkout", &number.to_string()], None)
}

pub fn merge(top: &Path, number: u32, method: &str, delete_branch: bool) -> Result<String, String> {
    let flag = match method {
        "merge" => "--merge",
        "squash" => "--squash",
        "rebase" => "--rebase",
        other => return Err(format!("unknown merge method {other:?}")),
    };
    let n = number.to_string();
    let mut args = vec!["pr", "merge", &n, flag];
    if delete_branch {
        args.push("--delete-branch");
    }
    gh(top, &args, None)
}

// ---------------- commands ----------------

async fn blocking<T: Send + 'static>(f: impl FnOnce() -> Result<T, String> + Send + 'static) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(f).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn gh_state(top: String) -> Result<GhState, String> {
    blocking(move || Ok(state(Path::new(&top)))).await
}

#[tauri::command]
pub async fn gh_pr_list(top: String) -> Result<Value, String> {
    blocking(move || list(Path::new(&top))).await
}

#[tauri::command]
pub async fn gh_pr_current(top: String) -> Result<Option<Value>, String> {
    blocking(move || current(Path::new(&top))).await
}

#[tauri::command]
pub async fn gh_pr_create(top: String, title: String, body: String, base: String, draft: bool) -> Result<String, String> {
    blocking(move || create(Path::new(&top), &title, &body, &base, draft)).await
}

#[tauri::command]
pub async fn gh_pr_checkout(top: String, number: u32) -> Result<String, String> {
    blocking(move || checkout(Path::new(&top), number)).await
}

#[tauri::command]
pub async fn gh_pr_merge(top: String, number: u32, method: String, delete_branch: bool) -> Result<String, String> {
    blocking(move || merge(Path::new(&top), number, &method, delete_branch)).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn summarises_checks() {
        assert_eq!(checks(&json!({ "statusCheckRollup": [] })), "none");
        assert_eq!(checks(&json!({ "statusCheckRollup": [{ "conclusion": "SUCCESS" }, { "state": "SUCCESS" }] })), "passing");
        assert_eq!(checks(&json!({ "statusCheckRollup": [{ "conclusion": "SUCCESS" }, { "status": "IN_PROGRESS", "conclusion": "" }] })), "pending");
        assert_eq!(checks(&json!({ "statusCheckRollup": [{ "conclusion": "FAILURE" }, { "status": "QUEUED" }] })), "failing");
        let s = slim(json!({ "number": 4, "statusCheckRollup": [{ "conclusion": "SUCCESS" }] }));
        assert_eq!(s, json!({ "number": 4, "checks": "passing" }));
    }

    #[test]
    fn refuses_bad_input_before_touching_github() {
        let t = tempfile::tempdir().unwrap();
        assert!(create(t.path(), "  ", "", "main", false).unwrap_err().contains("title"));
        assert!(create(t.path(), "T", "", "--exec=x", false).is_err());
        assert!(merge(t.path(), 1, "yolo", false).is_err());
    }
}
