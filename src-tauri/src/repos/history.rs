//! Commit graph, diffs and uncommitted changes for the History window.
//! A port of KrakenLite's server.py, read-only like everything else here.

use super::{git, scan};
use serde::Serialize;
use std::collections::hash_map::DefaultHasher;
use std::collections::HashMap;
use std::hash::{Hash, Hasher};
use std::path::{Path, PathBuf};

/// Diffing a root commit against this (git's empty tree) shows every file as added.
const EMPTY_TREE: &str = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
const LOG_LIMIT: usize = 1500;
const MAX_LOG: usize = 20_000;
const MAX_IMAGE: usize = 10_000_000;
// Field and record separators for `--format`: bytes that can't appear in a subject.
const US: char = '\x1f';
const RS: char = '\x1e';

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RepoList {
    pub root: String,
    pub repos: Vec<String>,
    pub default: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RepoInfo {
    pub name: String,
    pub branch: String,
    pub head: String,
    /// "Owner/Repo" when origin is on GitHub, for "Open on GitHub" links.
    pub github: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LogCommit {
    pub hash: String,
    pub parents: Vec<String>,
    pub author: String,
    pub email: String,
    pub time: i64,
    pub subject: String,
    /// Decorations as git prints them: "HEAD -> main", "origin/main", "tag: v1".
    pub refs: Vec<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RefItem {
    pub name: String,
    pub hash: String,
    /// "[ahead 1, behind 2]" for local branches with an upstream, else empty.
    pub track: String,
    /// The branch it tracks, like "origin/main"; empty if none (and for remotes and tags).
    pub upstream: String,
}

#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Refs {
    pub local: Vec<RefItem>,
    pub remote: Vec<RefItem>,
    pub tags: Vec<RefItem>,
    pub stashes: usize,
    /// Newest first, as `git stash list` shows them.
    pub stash_list: Vec<StashItem>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StashItem {
    /// N in `stash@{N}`.
    pub index: usize,
    pub hash: String,
    pub time: i64,
    /// "On main: message" or "WIP on main: abc123 subject".
    pub message: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Log {
    pub commits: Vec<LogCommit>,
    pub refs: Refs,
}

#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileChange {
    /// One letter from `--name-status` (M, A, D, R, C, T, U), or '?' for untracked.
    pub status: String,
    pub path: String,
    /// The old name of a renamed or copied file.
    pub old_path: Option<String>,
    /// `None` for binary files.
    pub add: Option<u32>,
    pub del: Option<u32>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CommitDetail {
    pub hash: String,
    pub parents: Vec<String>,
    pub author: String,
    pub email: String,
    pub time: i64,
    pub committer: String,
    pub ctime: i64,
    pub message: String,
    /// What the files are compared against: the first parent, or the empty tree.
    pub base: String,
    pub files: Vec<FileChange>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkingTree {
    pub staged: Vec<FileChange>,
    pub unstaged: Vec<FileChange>,
    /// Files with unresolved conflicts (left out of `staged` / `unstaged`).
    pub conflicted: Vec<String>,
    /// "cherry-pick", "revert", "merge" or "rebase" while one is under way.
    pub operation: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct Diff {
    pub diff: String,
}

#[derive(Debug, Serialize)]
pub struct RangeFiles {
    pub files: Vec<FileChange>,
}

#[derive(Debug, Serialize)]
pub struct Image {
    pub mime: String,
    pub data: String,
}

#[derive(Debug, Serialize)]
pub struct Blob {
    pub text: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BlameLine {
    /// The commit that last changed this line; all zeros for lines not committed yet.
    pub sha: String,
    /// The line's number in that commit's version of the file.
    pub orig: u32,
    pub text: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BlameCommit {
    pub author: String,
    pub time: i64,
    pub summary: String,
}

#[derive(Debug, Serialize)]
pub struct Blame {
    pub lines: Vec<BlameLine>,
    pub commits: HashMap<String, BlameCommit>,
}

#[derive(Debug, Serialize)]
pub struct PathLog {
    pub hashes: Vec<String>,
}

#[derive(Debug, Serialize)]
pub struct Signature {
    pub sig: String,
}

/// The repos the window can switch between: the same list the dashboard scans.
pub fn repos(root: &str) -> Result<RepoList, String> {
    let root_path = Path::new(root);
    let (dirs, _) = scan::list_children(root_path)?;
    let repos = dirs
        .iter()
        .filter_map(|d| d.file_name().map(|n| n.to_string_lossy().into_owned()))
        .collect();
    Ok(RepoList { root: root.to_string(), repos, default: None })
}

/// Resolves a repo name sent by the window. Only a direct child of `root`
/// that is a git repo is accepted, so a name like `../../etc` goes nowhere.
pub fn repo_path(root: &str, name: &str) -> Result<PathBuf, String> {
    let bad = name.is_empty() || name == "." || name == ".." || name.contains(['/', '\\']);
    let path = Path::new(root).join(name);
    if bad || !path.join(".git").exists() {
        return Err(format!("Unknown repo: {name}"));
    }
    Ok(path)
}

pub fn info(repo: &Path) -> Result<RepoInfo, String> {
    let name = repo.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    Ok(RepoInfo {
        name,
        branch: git::run_lenient(repo, &["rev-parse", "--abbrev-ref", "HEAD"])?.trim().to_string(),
        head: git::run_lenient(repo, &["rev-parse", "HEAD"])?.trim().to_string(),
        // Normalized first, so a token embedded in an HTTPS remote never leaves here.
        github: git::run(repo, &["remote", "get-url", "origin"]).ok().and_then(|u| git::github_slug(&git::normalize_remote(&u))),
    })
}

/// `limit` defaults to 1,500 commits; "Load more" asks for more, up to 20,000.
pub fn log(repo: &Path, limit: Option<usize>) -> Result<Log, String> {
    let limit = format!("-n{}", limit.unwrap_or(LOG_LIMIT).min(MAX_LOG));
    let format = format!("--format=%H{US}%P{US}%an{US}%ae{US}%at{US}%s{US}%D{RS}");
    let out = git::run_lenient(repo, &["log", "--all", "--date-order", &limit, &format])?;
    Ok(Log { commits: parse_log(&out), refs: refs(repo)? })
}

pub fn parse_log(out: &str) -> Vec<LogCommit> {
    out.split(RS)
        .filter_map(|rec| {
            let f: Vec<&str> = rec.trim_matches('\n').split(US).collect();
            let [hash, parents, author, email, time, subject, refs] = f[..] else { return None };
            Some(LogCommit {
                hash: hash.to_string(),
                parents: parents.split_whitespace().map(String::from).collect(),
                author: author.to_string(),
                email: email.to_string(),
                time: time.parse().unwrap_or(0),
                subject: subject.to_string(),
                refs: refs.split(", ").filter(|r| !r.is_empty()).map(String::from).collect(),
            })
        })
        .collect()
}

fn refs(repo: &Path) -> Result<Refs, String> {
    let format = format!("--format=%(refname){US}%(objectname){US}%(upstream:track){US}%(upstream:short){US}%(*objectname)");
    let out = git::run(repo, &["for-each-ref", "--sort=-committerdate", &format])?;
    let mut refs = Refs::default();
    for line in out.lines() {
        let mut f = line.split(US);
        let (Some(name), Some(object)) = (f.next(), f.next()) else { continue };
        let (track, upstream) = (f.next().unwrap_or(""), f.next().unwrap_or(""));
        // An annotated tag points at a tag object; the graph wants its commit.
        let hash = f.next().filter(|p| !p.is_empty()).unwrap_or(object);
        let item = |n: &str, track: &str, upstream: &str| RefItem {
            name: n.into(),
            hash: hash.into(),
            track: track.into(),
            upstream: upstream.into(),
        };
        if let Some(n) = name.strip_prefix("refs/heads/") {
            refs.local.push(item(n, track, upstream));
        } else if let Some(n) = name.strip_prefix("refs/remotes/") {
            if !n.ends_with("/HEAD") {
                refs.remote.push(item(n, "", ""));
            }
        } else if let Some(n) = name.strip_prefix("refs/tags/") {
            refs.tags.push(item(n, "", ""));
        }
    }
    let format = format!("--format=%gd{US}%H{US}%ct{US}%gs");
    refs.stash_list = parse_stashes(&git::run_lenient(repo, &["stash", "list", &format])?);
    refs.stashes = refs.stash_list.len();
    Ok(refs)
}

pub fn parse_stashes(out: &str) -> Vec<StashItem> {
    out.lines()
        .filter_map(|line| {
            let mut f = line.split(US);
            let index = f.next()?.strip_prefix("stash@{")?.strip_suffix('}')?.parse().ok()?;
            let (hash, time, message) = (f.next()?, f.next()?, f.next().unwrap_or(""));
            Some(StashItem { index, hash: hash.into(), time: time.parse().unwrap_or(0), message: message.into() })
        })
        .collect()
}

/// `--name-status` lines: "M\tpath", or "R100\told\tnew" for a rename.
pub fn parse_name_status(out: &str) -> Vec<FileChange> {
    out.lines()
        .filter_map(|line| {
            let parts: Vec<&str> = line.split('\t').collect();
            let code = parts.first()?.get(..1)?;
            if parts.len() < 2 {
                return None;
            }
            let renamed = matches!(code, "R" | "C") && parts.len() > 2;
            Some(FileChange {
                status: code.to_string(),
                path: parts[parts.len() - 1].to_string(),
                old_path: renamed.then(|| parts[1].to_string()),
                add: None,
                del: None,
            })
        })
        .collect()
}

/// `--numstat` lines: "added\tdeleted\tpath", with "-" for binary files.
fn add_numstat(files: &mut [FileChange], out: &str) {
    let stats: HashMap<&str, (Option<u32>, Option<u32>)> = out
        .lines()
        .filter_map(|line| {
            let parts: Vec<&str> = line.split('\t').collect();
            (parts.len() >= 3).then(|| (parts[parts.len() - 1], (parts[0].parse().ok(), parts[1].parse().ok())))
        })
        .collect();
    for f in files {
        if let Some(&(add, del)) = stats.get(f.path.as_str()) {
            (f.add, f.del) = (add, del);
        }
    }
}

fn changes(repo: &Path, args: &[&str]) -> Result<Vec<FileChange>, String> {
    let mut files = parse_name_status(&git::run(repo, &[&["diff", "--name-status"], args].concat())?);
    add_numstat(&mut files, &git::run(repo, &[&["diff", "--numstat"], args].concat())?);
    Ok(files)
}

pub fn commit(repo: &Path, sha: &str) -> Result<CommitDetail, String> {
    check_sha(sha)?;
    let format = format!("--format=%H{US}%P{US}%an{US}%ae{US}%at{US}%cn{US}%ct{US}%B");
    let meta = git::run(repo, &["show", "-s", &format, sha])?;
    let f: Vec<&str> = meta.splitn(8, US).collect();
    let [hash, parents, author, email, time, committer, ctime, message] = f[..] else {
        return Err(format!("couldn't read commit {sha}"));
    };
    let parents: Vec<String> = parents.split_whitespace().map(String::from).collect();
    let base = parents.first().map_or(EMPTY_TREE, String::as_str).to_string();
    Ok(CommitDetail {
        files: changes(repo, &["-M", &base, sha])?,
        hash: hash.into(),
        author: author.into(),
        email: email.into(),
        time: time.parse().unwrap_or(0),
        committer: committer.into(),
        ctime: ctime.parse().unwrap_or(0),
        message: message.trim().into(),
        parents,
        base,
    })
}

pub fn status(repo: &Path) -> Result<WorkingTree, String> {
    let conflicted = conflicted(repo)?;
    let mut staged = changes(repo, &["--cached", "-M"])?;
    let mut unstaged = changes(repo, &[])?;
    // An unmerged file shows up in both diffs as "U"; it has its own list.
    staged.retain(|f| !conflicted.contains(&f.path));
    unstaged.retain(|f| !conflicted.contains(&f.path));
    for path in untracked(repo)? {
        unstaged.push(FileChange { status: "?".into(), path, old_path: None, add: None, del: None });
    }
    Ok(WorkingTree { staged, unstaged, conflicted, operation: operation(repo) })
}

pub fn conflicted(repo: &Path) -> Result<Vec<String>, String> {
    Ok(git::run(repo, &["diff", "--name-only", "--diff-filter=U"])?.lines().map(String::from).collect())
}

/// Which multi-step operation is under way, from the marker files git leaves.
pub fn operation(repo: &Path) -> Option<String> {
    let markers = [("CHERRY_PICK_HEAD", "cherry-pick"), ("REVERT_HEAD", "revert"), ("MERGE_HEAD", "merge"),
        ("rebase-merge", "rebase"), ("rebase-apply", "rebase")];
    markers.iter().find_map(|(file, name)| {
        let p = git::run(repo, &["rev-parse", "--git-path", file]).ok()?;
        repo.join(p.trim()).exists().then(|| name.to_string())
    })
}

fn untracked(repo: &Path) -> Result<Vec<String>, String> {
    Ok(git::run(repo, &["ls-files", "--others", "--exclude-standard"])?.lines().map(String::from).collect())
}

pub fn diff(
    repo: &Path,
    kind: &str,
    path: &str,
    old_path: Option<&str>,
    sha: Option<&str>,
    base: Option<&str>,
) -> Result<Diff, String> {
    let mut args: Vec<&str> = match kind {
        "commit" => {
            let (sha, base) = (sha.unwrap_or(""), base.unwrap_or(""));
            check_sha(sha)?;
            check_sha(base)?;
            vec!["diff", "-M", base, sha]
        }
        "staged" => vec!["diff", "--cached", "-M"],
        "unstaged" => vec!["diff"],
        "untracked" => {
            // --no-index can read any file on disk, so only allow this repo's own untracked files.
            if !untracked(repo)?.iter().any(|p| p == path) {
                return Err(format!("Not an untracked file: {path}"));
            }
            let diff = git::run_lenient(repo, &["diff", "--no-index", "--", "/dev/null", path])?;
            return Ok(Diff { diff });
        }
        _ => return Err(format!("unknown diff kind: {kind}")),
    };
    args.push("--");
    args.extend(old_path);
    args.push(path);
    Ok(Diff { diff: git::run_lenient(repo, &args)? })
}

/// The old side of a diff, for showing unchanged lines around its hunks.
/// Unchanged lines are the same on both sides, and the old side always comes
/// from git (a commit, HEAD or the index), never from files on disk.
pub fn blob(repo: &Path, kind: &str, path: &str, base: Option<&str>) -> Result<Blob, String> {
    if kind == "conflict" {
        // A conflicted file as it is on disk, markers and all; only files git
        // lists as conflicted.
        if !conflicted(repo)?.iter().any(|p| p == path) {
            return Err(format!("Not a conflicted file: {path}"));
        }
        let text = std::fs::read(repo.join(path)).map_err(|e| e.to_string())?;
        if text.len() > 5_000_000 {
            return Err("file is too large to show".into());
        }
        return Ok(Blob { text: String::from_utf8_lossy(&text).into_owned() });
    }
    let rev = old_rev(kind, base)?;
    if path.is_empty() {
        return Err("path is required".into());
    }
    // Starts with a sha, "HEAD" or ':', so git can't read it as an option.
    let text = git::run(repo, &["show", &format!("{rev}:{path}")])?;
    if text.len() > 5_000_000 {
        return Err("file is too large to expand".into());
    }
    Ok(Blob { text })
}

/// Where a diff's old side lives: the base commit, HEAD, or the index ("", as in ":path").
fn old_rev<'a>(kind: &str, base: Option<&'a str>) -> Result<&'a str, String> {
    match kind {
        "commit" => {
            let base = base.unwrap_or("");
            check_sha(base)?;
            Ok(base)
        }
        "staged" => Ok("HEAD"),
        "unstaged" => Ok(""),
        _ => Err(format!("no old version for {kind}")),
    }
}

/// Files changed between any two commits (the shift-click comparison).
pub fn range(repo: &Path, from: &str, to: &str) -> Result<RangeFiles, String> {
    check_sha(from)?;
    check_sha(to)?;
    Ok(RangeFiles { files: changes(repo, &["-M", from, to])? })
}

/// One side of a changed image, base64-encoded, for the before/after view.
pub fn image(
    repo: &Path,
    kind: &str,
    side: &str,
    path: &str,
    sha: Option<&str>,
    base: Option<&str>,
) -> Result<Image, String> {
    let mime = image_type(path).ok_or("not an image")?;
    let data = if side == "old" {
        git::run_bytes(repo, &["show", &format!("{}:{path}", old_rev(kind, base)?)])?
    } else {
        match kind {
            "commit" => {
                let sha = sha.unwrap_or("");
                check_sha(sha)?;
                git::run_bytes(repo, &["show", &format!("{sha}:{path}")])?
            }
            "staged" => git::run_bytes(repo, &["show", &format!(":{path}")])?,
            "unstaged" | "untracked" => {
                // The new side is the file on disk: only for files git lists as changed or untracked.
                let mut listed = untracked(repo)?;
                listed.extend(git::run(repo, &["diff", "--name-only"])?.lines().map(String::from));
                let full = repo.join(path).canonicalize().map_err(|e| e.to_string())?;
                let inside = full.starts_with(repo.canonicalize().map_err(|e| e.to_string())?);
                if !inside || !listed.iter().any(|p| p == path) {
                    return Err(format!("Not a changed file: {path}"));
                }
                std::fs::read(&full).map_err(|e| e.to_string())?
            }
            _ => return Err(format!("unknown kind: {kind}")),
        }
    };
    if data.len() > MAX_IMAGE {
        return Err("image is too large to show".into());
    }
    Ok(Image { mime: mime.into(), data: base64(&data) })
}

fn image_type(path: &str) -> Option<&'static str> {
    let ext = path.rsplit_once('.')?.1.to_ascii_lowercase();
    Some(match ext.as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "svg" => "image/svg+xml",
        "bmp" => "image/bmp",
        "ico" => "image/x-icon",
        "avif" => "image/avif",
        _ => return None,
    })
}

/// Standard base64 with padding; small enough not to need a crate.
pub(crate) fn base64(bytes: &[u8]) -> String {
    const T: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let n = chunk.iter().enumerate().fold(0u32, |n, (i, &b)| n | (b as u32) << (16 - 8 * i));
        for i in 0..4 {
            out.push(if i <= chunk.len() { T[(n >> (18 - 6 * i) & 63) as usize] as char } else { '=' });
        }
    }
    out
}

/// Who last changed each line of `path`: at commit `at`, or as the file is
/// on disk now when `at` is None.
pub fn blame(repo: &Path, path: &str, at: Option<&str>) -> Result<Blame, String> {
    if path.is_empty() {
        return Err("path is required".into());
    }
    let mut args = vec!["blame", "--porcelain"];
    if let Some(sha) = at {
        check_sha(sha)?;
        args.push(sha);
    }
    args.extend(["--", path]);
    let out = git::run(repo, &args)?;
    if out.len() > 20_000_000 {
        return Err("file is too large to blame".into());
    }
    Ok(parse_blame(&out))
}

/// `git blame --porcelain`: per line a "<sha> <orig> <final> [<count>]"
/// header, the commit's details the first time it appears, then a tab and
/// the line's text.
pub fn parse_blame(out: &str) -> Blame {
    let (mut lines, mut commits) = (Vec::new(), HashMap::new());
    let (mut sha, mut orig) = (String::new(), 0);
    let mut info = BlameCommit { author: String::new(), time: 0, summary: String::new() };
    for line in out.lines() {
        if let Some(text) = line.strip_prefix('\t') {
            if !commits.contains_key(&sha) {
                commits.insert(sha.clone(), std::mem::replace(&mut info, BlameCommit { author: String::new(), time: 0, summary: String::new() }));
            }
            lines.push(BlameLine { sha: sha.clone(), orig, text: text.to_string() });
        } else if let Some(v) = line.strip_prefix("author ") {
            info.author = v.into();
        } else if let Some(v) = line.strip_prefix("author-time ") {
            info.time = v.parse().unwrap_or(0);
        } else if let Some(v) = line.strip_prefix("summary ") {
            info.summary = v.into();
        } else {
            let mut f = line.split(' ');
            if let (Some(h), Some(o)) = (f.next(), f.next()) {
                if h.len() == 40 && h.bytes().all(|b| b.is_ascii_hexdigit()) {
                    sha = h.into();
                    orig = o.parse().unwrap_or(0);
                }
            }
        }
    }
    Blame { lines, commits }
}

/// Commits (on any branch) whose changes add or remove `text`: `git log -S`.
/// Searches the diffs, not the messages, so it can take a moment on big repos.
pub fn search_changes(repo: &Path, text: &str) -> Result<PathLog, String> {
    if text.is_empty() {
        return Err("Type something to search for".into());
    }
    // Attached to -S, so the text can never be read as an option of its own.
    let pickaxe = format!("-S{text}");
    let out = git::run(repo, &["log", "--all", "-n2000", "--format=%H", &pickaxe])?;
    Ok(PathLog { hashes: out.split_whitespace().map(String::from).collect() })
}

/// The commits (on any branch) that changed `path`, for the File filter.
/// The path goes after `--`, so it can only ever be read as a path.
pub fn path_log(repo: &Path, path: &str) -> Result<PathLog, String> {
    if path.is_empty() {
        return Err("path is required".into());
    }
    // --full-history keeps merges; --diff-merges=first-parent then lists files only
    // for merges whose diff against the first parent touches the path, which is
    // the diff the commit details show. Each commit prints "@<hash>" then names.
    let out = git::run_lenient(
        repo,
        &["log", "--all", "-n5000", "--full-history", "--diff-merges=first-parent", "--format=@%H", "--name-only", "--", path],
    )?;
    Ok(PathLog { hashes: parse_path_log(&out) })
}

pub fn parse_path_log(out: &str) -> Vec<String> {
    let mut hashes: Vec<String> = Vec::new();
    let mut current = None;
    for line in out.lines() {
        if let Some(h) = line.strip_prefix('@') {
            current = Some(h);
        } else if let (false, Some(h)) = (line.trim().is_empty(), current) {
            if hashes.last().map(String::as_str) != Some(h) {
                hashes.push(h.to_string());
            }
        }
    }
    hashes
}

/// Changes whenever a ref moves, HEAD changes, or the working tree changes;
/// the window polls it to know when to reload.
pub fn signature(repo: &Path) -> Result<Signature, String> {
    let mut h = DefaultHasher::new();
    git::run_lenient(repo, &["for-each-ref", "--format=%(refname)%(objectname)"])?.hash(&mut h);
    git::run_lenient(repo, &["rev-parse", "HEAD"])?.hash(&mut h);
    git::run_lenient(repo, &["status", "--porcelain"])?.hash(&mut h);
    Ok(Signature { sig: format!("{:016x}", h.finish()) })
}

/// A hex object id. Also guarantees the value can't be read as a git option.
pub fn check_sha(s: &str) -> Result<(), String> {
    let ok = (4..=64).contains(&s.len()) && s.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b));
    ok.then_some(()).ok_or_else(|| format!("bad sha: {s}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_log_records() {
        let out = format!(
            "aaa{US}p1 p2{US}Sam{US}m@x{US}1700000000{US}Merge it{US}HEAD -> main, origin/main, tag: v1{RS}\n\
             p1{US}{US}Sam{US}m@x{US}1690000000{US}first, with a comma{US}{RS}\n"
        );
        let log = parse_log(&out);
        assert_eq!(log.len(), 2);
        assert_eq!(log[0].parents, ["p1", "p2"]);
        assert_eq!(log[0].refs, ["HEAD -> main", "origin/main", "tag: v1"]);
        assert!(log[1].parents.is_empty() && log[1].refs.is_empty());
        assert_eq!(log[1].subject, "first, with a comma");
    }

    #[test]
    fn parses_renames_and_numstat() {
        let mut files = parse_name_status("M\tsrc/a.rs\nR087\told.txt\tnew.txt\nA\timg.png\n");
        add_numstat(&mut files, "3\t1\tsrc/a.rs\n2\t2\tnew.txt\n-\t-\timg.png\n");
        assert_eq!(files[0], FileChange { status: "M".into(), path: "src/a.rs".into(), old_path: None, add: Some(3), del: Some(1) });
        assert_eq!(files[1].old_path.as_deref(), Some("old.txt"));
        assert_eq!((files[2].add, files[2].del), (None, None));
    }

    #[test]
    fn path_log_keeps_commits_that_list_the_file() {
        // A merge with no first-parent change prints no names and is dropped.
        let out = "@aaa\n\ndocs/x.md\n@mmm\n@bbb\n\ndocs/x.md\n";
        assert_eq!(parse_path_log(out), ["aaa", "bbb"]);
    }

    #[test]
    fn base64_matches_the_standard_encoding() {
        assert_eq!(base64(b""), "");
        assert_eq!(base64(b"f"), "Zg==");
        assert_eq!(base64(b"fo"), "Zm8=");
        assert_eq!(base64(b"foo"), "Zm9v");
        assert_eq!(base64(b"foobar"), "Zm9vYmFy");
        assert_eq!(base64(&[0xff, 0xfe, 0x00]), "//4A");
    }

    #[test]
    fn only_image_files_are_images() {
        assert_eq!(image_type("a/logo.PNG"), Some("image/png"));
        assert_eq!(image_type("icon.svg"), Some("image/svg+xml"));
        assert_eq!(image_type("main.rs"), None);
        assert_eq!(image_type("Makefile"), None);
    }

    #[test]
    fn parses_blame_porcelain() {
        let a = "a".repeat(40);
        let z = "0".repeat(40);
        let out = format!(
            "{a} 1 1 2\nauthor Sam\nauthor-time 1700000000\nsummary First\nfilename f.txt\n\tline one\n\
             {a} 2 2\n\tline two\n\
             {z} 3 3 1\nauthor Not Committed Yet\nauthor-time 1800000000\nsummary Version of f.txt from f.txt\n\t\n"
        );
        let b = parse_blame(&out);
        assert_eq!(b.lines.len(), 3);
        assert_eq!((b.lines[1].sha.as_str(), b.lines[1].orig, b.lines[1].text.as_str()), (a.as_str(), 2, "line two"));
        assert_eq!(b.lines[2].text, "");
        assert_eq!(b.commits[&a].author, "Sam");
        assert_eq!(b.commits[&a].summary, "First");
        assert_eq!(b.commits.len(), 2);
    }

    #[test]
    fn repo_names_cannot_escape_the_root() {
        for name in ["", ".", "..", "../x", "a/b", "a\\b"] {
            assert!(repo_path("/tmp", name).is_err(), "{name}");
        }
    }

    #[test]
    fn shas_must_be_hex() {
        assert!(check_sha("260710dd5c").is_ok());
        assert!(check_sha(EMPTY_TREE).is_ok());
        for bad in ["", "abc", "--output=x", "HEAD", "260710DD5C"] {
            assert!(check_sha(bad).is_err(), "{bad}");
        }
    }
}
