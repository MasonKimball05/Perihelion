//! Latest GitHub Actions run for a repo, via the `gh` CLI (uses your existing
//! `gh auth login`, so this app never handles a GitHub token itself).

use super::git::github_slug;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::Path;
use std::process::Command;

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")] // gh's JSON is camelCase too
pub struct CiRun {
    /// "completed", "in_progress", "queued", ...
    pub status: String,
    /// "success", "failure", "cancelled", ... Empty while still running.
    pub conclusion: String,
    pub workflow_name: String,
    pub url: String,
    pub created_at: String,
}

/// Apps launched from Finder get a minimal PATH without Homebrew, so look in
/// the usual install locations as well as PATH.
fn gh_binary() -> &'static str {
    ["/opt/homebrew/bin/gh", "/usr/local/bin/gh"]
        .into_iter()
        .find(|p| Path::new(p).exists())
        .unwrap_or("gh")
}

/// One run, with the commit it ran on.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CommitRun {
    head_sha: String,
    #[serde(flatten)]
    run: CiRun,
}

/// The newest run for each recent commit, for marking commits in the History
/// graph. Push and pull-request runs are asked for separately (200 each):
/// scheduled workflows (a "keep awake" cron, say) would otherwise fill the
/// list with runs on one commit.
pub fn runs_by_commit(slug: &str) -> Result<HashMap<String, CiRun>, String> {
    if github_slug(&format!("github.com/{slug}")).as_deref() != Some(slug) {
        return Err(format!("not a valid GitHub repo: {slug:?}"));
    }
    let mut lists = Vec::new();
    for event in ["push", "pull_request"] {
        let out = Command::new(gh_binary())
            .args(["run", "list", "--repo", slug, "--limit", "200", "--event", event])
            .args(["--json", "headSha,status,conclusion,workflowName,url,createdAt"])
            .env("GH_PROMPT_DISABLED", "1")
            .output()
            .map_err(|e| format!("couldn't run gh (is it installed?): {e}"))?;
        if !out.status.success() {
            let err = String::from_utf8_lossy(&out.stderr);
            return Err(err.lines().next().unwrap_or("gh failed").to_string());
        }
        lists.push(out.stdout);
    }
    let slices: Vec<&[u8]> = lists.iter().map(Vec::as_slice).collect();
    parse_runs_by_commit(&slices)
}

/// Keeps the newest run (by creation time) for each commit across the lists.
fn parse_runs_by_commit(lists: &[&[u8]]) -> Result<HashMap<String, CiRun>, String> {
    let mut runs: Vec<CommitRun> = Vec::new();
    for json in lists {
        runs.extend(serde_json::from_slice::<Vec<CommitRun>>(json).map_err(|e| e.to_string())?);
    }
    // gh's createdAt is ISO 8601, so newest sorts last as text.
    runs.sort_by(|a, b| b.run.created_at.cmp(&a.run.created_at));
    let mut by = HashMap::new();
    for r in runs {
        by.entry(r.head_sha).or_insert(r.run);
    }
    Ok(by)
}

/// `Ok(None)` means the repo has no workflow runs.
pub fn latest_run(slug: &str) -> Result<Option<CiRun>, String> {
    // Re-validate: this string arrives from the frontend.
    if github_slug(&format!("github.com/{slug}")).as_deref() != Some(slug) {
        return Err(format!("not a valid GitHub repo: {slug:?}"));
    }

    let out = Command::new(gh_binary())
        .args(["run", "list", "--repo", slug, "--limit", "1"])
        .args(["--json", "status,conclusion,workflowName,url,createdAt"])
        .env("GH_PROMPT_DISABLED", "1")
        .output()
        .map_err(|e| format!("couldn't run gh (is it installed?): {e}"))?;

    if !out.status.success() {
        let err = String::from_utf8_lossy(&out.stderr);
        return Err(err.lines().next().unwrap_or("gh failed").to_string());
    }
    let mut runs: Vec<CiRun> = serde_json::from_slice(&out.stdout).map_err(|e| e.to_string())?;
    // `pop` on a 0- or 1-element Vec gives Option<CiRun> without cloning.
    Ok(runs.pop())
}

#[cfg(test)]
mod tests {
    #[test]
    fn keeps_the_newest_run_per_commit() {
        let push = br#"[
          {"headSha":"aaa","status":"completed","conclusion":"failure","workflowName":"CI","url":"u0","createdAt":"2026-10-01T10:00:00Z"},
          {"headSha":"bbb","status":"completed","conclusion":"success","workflowName":"Deploy","url":"u2","createdAt":"2026-09-30T10:00:00Z"}]"#;
        let pr = br#"[
          {"headSha":"aaa","status":"in_progress","conclusion":"","workflowName":"CI","url":"u1","createdAt":"2026-10-01T11:00:00Z"}]"#;
        let by = parse_runs_by_commit(&[push, pr]).unwrap();
        assert_eq!(by.len(), 2);
        assert_eq!(by["aaa"].status, "in_progress");  // the newer of the two lists
        assert_eq!(by["bbb"].conclusion, "success");
    }

    use super::*;

    #[test]
    fn rejects_injection_before_running_anything() {
        for bad in ["--help", "o/r --web", "o", "o/r/x", "../etc/passwd"] {
            assert!(latest_run(bad).is_err(), "{bad} was accepted");
        }
    }

    #[test]
    fn parses_gh_output() {
        let json = r#"[{"status":"completed","conclusion":"success","workflowName":"Django CI/CD",
                        "url":"https://github.com/o/r/actions/runs/1","createdAt":"2026-09-27T20:00:00Z"}]"#;
        let runs: Vec<CiRun> = serde_json::from_str(json).unwrap();
        assert_eq!(runs[0].workflow_name, "Django CI/CD");
    }
}
