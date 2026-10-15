//! Staging, unstaging and discarding parts of a file: single hunks from the
//! diff tab or the editor's change gutter, or just the lines you selected.
//!
//! The UI says *which lines* it means (line ranges on either side of the
//! diff); Rust reads both sides itself, diffs them, and turns the chosen lines
//! into a patch that `git apply` applies:
//!
//! | action  | sides diffed          | applied with                    |
//! |---------|-----------------------|---------------------------------|
//! | stage   | index → working file  | `git apply --cached`            |
//! | unstage | HEAD → index          | `git apply --cached --reverse`  |
//! | discard | index → working file  | `git apply --reverse`           |
//!
//! The patch is built from the side it applies to, with only the chosen lines
//! changed, so every context line in it really is in that file: unselected
//! hunks nearby are context, not guesses. Line endings (CRLF), a missing final
//! newline, new files and deleted files are all spelled the way `git diff`
//! spells them.

use crate::scm::{as_text, blob, check_path, read, write_op};
use serde::Deserialize;
use std::path::Path;

/// One changed region: lines `a0..a1` of the old side became `b0..b1` of the
/// new side (0-based, end exclusive; an empty range is a pure insert/delete).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Hunk {
    pub a0: usize,
    pub a1: usize,
    pub b0: usize,
    pub b1: usize,
}

/// Splits text into lines, each keeping its own terminator ("\n" or "\r\n");
/// the last line has none when the file doesn't end with a newline.
pub fn split_lines(text: &str) -> Vec<&str> {
    text.split_inclusive('\n').collect()
}

/// Above this many differences the diff gives up on finding the smallest edit
/// and reports the whole differing middle as one hunk (still correct, just
/// coarser), so a rewritten 50,000-line file can't eat memory.
const MAX_EDITS: usize = 2000;

/// Line diff (Myers' algorithm, after trimming the common start and end).
pub fn diff(a: &[&str], b: &[&str]) -> Vec<Hunk> {
    let pre = a.iter().zip(b).take_while(|(x, y)| x == y).count();
    let suf = a[pre..].iter().rev().zip(b[pre..].iter().rev()).take_while(|(x, y)| x == y).count();
    let (am, bm) = (&a[pre..a.len() - suf], &b[pre..b.len() - suf]);
    if am.is_empty() && bm.is_empty() {
        return vec![];
    }
    // Compare small integers instead of strings.
    let mut ids = std::collections::HashMap::new();
    let mut intern = |s: &str| {
        let n = ids.len();
        *ids.entry(s.to_string()).or_insert(n)
    };
    let ai: Vec<usize> = am.iter().map(|s| intern(s)).collect();
    let bi: Vec<usize> = bm.iter().map(|s| intern(s)).collect();
    let local = myers(&ai, &bi).unwrap_or_else(|| vec![Hunk { a0: 0, a1: ai.len(), b0: 0, b1: bi.len() }]);
    local.into_iter().map(|h| Hunk { a0: h.a0 + pre, a1: h.a1 + pre, b0: h.b0 + pre, b1: h.b1 + pre }).collect()
}

fn myers(a: &[usize], b: &[usize]) -> Option<Vec<Hunk>> {
    let (n, m) = (a.len() as isize, b.len() as isize);
    let max = (n + m) as usize;
    let off = max as isize + 1;
    let mut v = vec![0isize; 2 * max + 3];
    // trace[d] = v for k in -d..=d before step d+1, to walk back the path.
    let mut trace: Vec<Vec<isize>> = Vec::new();
    let mut found = None;
    'outer: for d in 0..=max as isize {
        if d as usize > MAX_EDITS {
            return None;
        }
        let mut k = -d;
        while k <= d {
            let mut x = if k == -d || (k != d && v[(off + k - 1) as usize] < v[(off + k + 1) as usize]) { v[(off + k + 1) as usize] } else { v[(off + k - 1) as usize] + 1 };
            let mut y = x - k;
            while x < n && y < m && a[x as usize] == b[y as usize] {
                x += 1;
                y += 1;
            }
            v[(off + k) as usize] = x;
            if x >= n && y >= m {
                trace.push(v[(off - d) as usize..=(off + d) as usize].to_vec());
                found = Some(d);
                break 'outer;
            }
            k += 2;
        }
        trace.push(v[(off - d) as usize..=(off + d) as usize].to_vec());
    }
    let dmax = found?;
    // Walk back from (n, m), collecting edits in reverse.
    let (mut x, mut y) = (n, m);
    let mut edits: Vec<(bool, usize, usize)> = Vec::new(); // (is_insert, x, y) at the edit's position
    for d in (1..=dmax).rev() {
        let prev = &trace[(d - 1) as usize];
        let at = |k: isize| prev[(k + d - 1) as usize];
        let k = x - y;
        let prev_k = if k == -d || (k != d && at(k - 1) < at(k + 1)) { k + 1 } else { k - 1 };
        let prev_x = at(prev_k);
        let prev_y = prev_x - prev_k;
        while x > prev_x && y > prev_y {
            x -= 1;
            y -= 1;
        }
        if prev_k == k + 1 {
            edits.push((true, x as usize, prev_y as usize)); // b[prev_y] inserted
        } else {
            edits.push((false, prev_x as usize, y as usize)); // a[prev_x] deleted
        }
        x = prev_x;
        y = prev_y;
    }
    edits.reverse();
    // Group touching edits into hunks.
    let mut hunks: Vec<Hunk> = Vec::new();
    for (insert, ex, ey) in edits {
        let (a0, b0) = (ex, ey);
        let (a1, b1) = if insert { (ex, ey + 1) } else { (ex + 1, ey) };
        match hunks.last_mut() {
            Some(h) if h.a1 == a0 && h.b1 == b0 => {
                h.a1 = a1;
                h.b1 = b1;
            }
            _ => hunks.push(Hunk { a0, a1, b0, b1 }),
        }
    }
    Some(hunks)
}

/// Which lines the UI means. Ranges are 1-based and inclusive, on the old
/// (`old`) or new (`new`) side of the diff it showed.
#[derive(Deserialize, Debug, Clone, Default)]
pub struct Selection {
    #[serde(default)]
    pub old: Vec<(u32, u32)>,
    #[serde(default)]
    pub new: Vec<(u32, u32)>,
    /// Whole hunks: any hunk the ranges touch is taken entirely (the hunk
    /// buttons). Otherwise only the selected lines are.
    #[serde(default)]
    pub whole: bool,
}

/// A hunk and the parts of it chosen: `del[i]` for old line `a0 + i`,
/// `add[j]` for new line `b0 + j`.
#[derive(Debug, Clone)]
pub struct Picked {
    pub hunk: Hunk,
    pub del: Vec<bool>,
    pub add: Vec<bool>,
}

fn covered(ranges: &[(u32, u32)], line0: usize, len: usize) -> bool {
    let line = line0 as u32 + 1;
    // A range past the end (an editor's empty last line) means the last line.
    ranges.iter().any(|&(lo, hi)| {
        let (lo, hi) = (lo.min(len as u32).max(1), hi.min(len as u32));
        lo <= line && line <= hi
    })
}

/// Resolves a selection against the hunks. A hunk that involves a last line
/// without a newline is always taken whole: taking only part of it could
/// glue two lines together.
pub fn pick(hunks: &[Hunk], a: &[&str], b: &[&str], sel: &Selection) -> Vec<Picked> {
    let no_eol = |lines: &[&str], end: usize| end == lines.len() && lines.last().is_some_and(|l| !l.ends_with('\n'));
    let mut out = Vec::new();
    for &h in hunks {
        let mut del: Vec<bool> = (h.a0..h.a1).map(|i| covered(&sel.old, i, a.len())).collect();
        let mut add: Vec<bool> = (h.b0..h.b1).map(|j| covered(&sel.new, j, b.len())).collect();
        if !del.iter().chain(&add).any(|&x| x) {
            continue;
        }
        let whole = sel.whole || (h.a1 > h.a0 && no_eol(a, h.a1)) || (h.b1 > h.b0 && no_eol(b, h.b1));
        // Selecting every new line of a replaced block means "this replacement".
        if whole || (!add.is_empty() && add.iter().all(|&x| x)) {
            del.iter_mut().for_each(|x| *x = true);
        }
        if whole {
            add.iter_mut().for_each(|x| *x = true);
        }
        out.push(Picked { hunk: h, del, add });
    }
    out
}

#[derive(Debug, Clone, Copy, PartialEq)]
enum Op<'a> {
    Ctx(&'a str),
    Del(&'a str),
    Add(&'a str),
}

/// The edit applying `picks` to `a` (forward), or, for `reverse`, the edit
/// from "`b` with the picks undone" to `b`, to apply with `--reverse`.
fn ops<'a>(a: &[&'a str], b: &[&'a str], hunks: &[Hunk], picks: &[Picked], reverse: bool) -> Vec<Op<'a>> {
    let mut out = Vec::new();
    let mut cur = 0;
    let base = if reverse { b } else { a };
    let start = |h: &Hunk| if reverse { h.b0 } else { h.a0 };
    let end = |h: &Hunk| if reverse { h.b1 } else { h.a1 };
    for h in hunks {
        out.extend(base[cur..start(h)].iter().map(|l| Op::Ctx(l)));
        let p = picks.iter().find(|p| p.hunk == *h);
        if reverse {
            if let Some(p) = p {
                out.extend((h.a0..h.a1).filter(|i| p.del[i - h.a0]).map(|i| Op::Del(a[i])));
            }
            out.extend((h.b0..h.b1).map(|j| if p.is_some_and(|p| p.add[j - h.b0]) { Op::Add(b[j]) } else { Op::Ctx(b[j]) }));
        } else {
            out.extend((h.a0..h.a1).map(|i| if p.is_some_and(|p| p.del[i - h.a0]) { Op::Del(a[i]) } else { Op::Ctx(a[i]) }));
            if let Some(p) = p {
                out.extend((h.b0..h.b1).filter(|j| p.add[j - h.b0]).map(|j| Op::Add(b[j])));
            }
        }
        cur = end(h);
    }
    out.extend(base[cur..].iter().map(|l| Op::Ctx(l)));
    out
}

/// `"a/name"`, C-quoted the way git does when the name has spaces, quotes,
/// backslashes or control characters (non-ASCII is left as UTF-8, which git
/// apply reads fine).
fn quote(prefix: &str, path: &str) -> String {
    let plain = path.bytes().all(|c| c > b' ' && c != b'"' && c != b'\\' && c != 0x7f);
    if plain {
        return format!("{prefix}{path}");
    }
    let mut s = String::from("\"");
    s.push_str(prefix);
    for ch in path.chars() {
        match ch {
            '"' => s.push_str("\\\""),
            '\\' => s.push_str("\\\\"),
            '\t' => s.push_str("\\t"),
            '\n' => s.push_str("\\n"),
            c if (c as u32) < 0x20 || c as u32 == 0x7f => s.push_str(&format!("\\{:03o}", c as u32)),
            c => s.push(c),
        }
    }
    s.push('"');
    s
}

const CONTEXT: usize = 3;

/// Writes a unified diff for `ops`. `old_mode` / `new_mode` are set only when
/// that side doesn't exist (a new or deleted file), to the other side's mode.
fn unified(path: &str, ops: &[Op], old_exists: bool, new_exists: bool, mode: &str) -> String {
    let mut out = format!("diff --git {} {}\n", quote("a/", path), quote("b/", path));
    if !old_exists {
        out.push_str(&format!("new file mode {mode}\n"));
    }
    if !new_exists {
        out.push_str(&format!("deleted file mode {mode}\n"));
    }
    out.push_str(&format!("--- {}\n", if old_exists { quote("a/", path) } else { "/dev/null".into() }));
    out.push_str(&format!("+++ {}\n", if new_exists { quote("b/", path) } else { "/dev/null".into() }));

    // Regions of changes plus context, merged where they touch.
    let mut regions: Vec<(usize, usize)> = Vec::new();
    for (i, op) in ops.iter().enumerate() {
        if matches!(op, Op::Ctx(_)) {
            continue;
        }
        let (s, e) = (i.saturating_sub(CONTEXT), (i + CONTEXT + 1).min(ops.len()));
        match regions.last_mut() {
            Some(r) if s <= r.1 => r.1 = r.1.max(e),
            _ => regions.push((s, e)),
        }
    }
    let line = |out: &mut String, sign: char, text: &str| {
        out.push(sign);
        out.push_str(text);
        if !text.ends_with('\n') {
            out.push_str("\n\\ No newline at end of file\n");
        }
    };
    for (s, e) in regions {
        let before = &ops[..s];
        let old_before = before.iter().filter(|o| !matches!(o, Op::Add(_))).count();
        let new_before = before.iter().filter(|o| !matches!(o, Op::Del(_))).count();
        let old_len = ops[s..e].iter().filter(|o| !matches!(o, Op::Add(_))).count();
        let new_len = ops[s..e].iter().filter(|o| !matches!(o, Op::Del(_))).count();
        let start = |before: usize, len: usize| if len == 0 { before } else { before + 1 };
        out.push_str(&format!("@@ -{},{} +{},{} @@\n", start(old_before, old_len), old_len, start(new_before, new_len), new_len));
        for op in &ops[s..e] {
            match op {
                Op::Ctx(t) => line(&mut out, ' ', t),
                Op::Del(t) => line(&mut out, '-', t),
                Op::Add(t) => line(&mut out, '+', t),
            }
        }
    }
    out
}

/// The patch for the chosen lines of the change `a → b` (`None` = the file
/// doesn't exist on that side). Forward patches apply to `a`; `reverse`
/// patches are meant for `git apply --reverse` on `b`. `None` if nothing is
/// selected.
pub fn build_patch(path: &str, a: Option<&str>, b: Option<&str>, sel: &Selection, reverse: bool, mode: &str) -> Option<String> {
    let al = split_lines(a.unwrap_or(""));
    let bl = split_lines(b.unwrap_or(""));
    let hunks = diff(&al, &bl);
    let picks = pick(&hunks, &al, &bl, sel);
    if picks.is_empty() {
        return None;
    }
    let ops = ops(&al, &bl, &hunks, &picks, reverse);
    if ops.iter().all(|o| matches!(o, Op::Ctx(_))) {
        return None;
    }
    let (old_exists, new_exists) = if reverse {
        // Old side = b with the picks undone: gone only if it never existed and all of it is picked.
        (a.is_some() || !ops.iter().all(|o| matches!(o, Op::Add(_))), b.is_some())
    } else {
        (a.is_some(), b.is_some() || !ops.iter().all(|o| matches!(o, Op::Del(_))))
    };
    Some(unified(path, &ops, old_exists, new_exists, mode))
}

/// FNV-1a over `a`, a 0xff separator (never in UTF-8 text), then `b`, as 8 hex
/// digits. The UI sends this for the two texts it showed, so a file that
/// changed in the meantime is refused instead of patched at the wrong lines.
/// `src/modules/scm/hunks.ts` computes the same.
pub fn fingerprint(a: &str, b: &str) -> String {
    let mut h: u32 = 0x811c9dc5;
    for &byte in a.as_bytes().iter().chain(&[0xff]).chain(b.as_bytes()) {
        h ^= byte as u32;
        h = h.wrapping_mul(0x01000193);
    }
    format!("{h:08x}")
}

fn index_mode(top: &Path, path: &str) -> Option<String> {
    // "<mode> <sha> <stage>\t<path>"
    read(top, &["ls-files", "-s", "--", path]).ok()?.split(' ').next().map(String::from).filter(|m| !m.is_empty())
}

fn head_mode(top: &Path, path: &str) -> Option<String> {
    read(top, &["ls-tree", "HEAD", "--", path]).ok()?.split(' ').next().map(String::from).filter(|m| !m.is_empty())
}

#[cfg(unix)]
fn work_mode(top: &Path, path: &str) -> String {
    use std::os::unix::fs::PermissionsExt;
    let exec = std::fs::metadata(top.join(path)).is_ok_and(|m| m.permissions().mode() & 0o111 != 0);
    if exec { "100755" } else { "100644" }.into()
}

/// Windows has no executable bit (git sets core.fileMode=false there): keep what git has.
#[cfg(not(unix))]
fn work_mode(top: &Path, path: &str) -> String {
    index_mode(top, path).or_else(|| head_mode(top, path)).unwrap_or_else(|| "100644".into())
}

fn text(top: &Path, spec: &str) -> Result<Option<String>, String> {
    match blob(top, spec)? {
        None => Ok(None),
        Some(bytes) => as_text(Some(bytes)).map(Some).map_err(|why| format!("This file is {why}; stage or discard it as a whole.")),
    }
}

fn work_text(top: &Path, path: &str) -> Result<Option<String>, String> {
    let file = top.join(path);
    match std::fs::symlink_metadata(&file) {
        Err(_) => Ok(None),
        Ok(m) if !m.is_file() => Err("Only regular files can be staged line by line.".into()),
        Ok(_) => as_text(Some(std::fs::read(&file).map_err(|e| e.to_string())?)).map(Some).map_err(|why| format!("This file is {why}; stage or discard it as a whole.")),
    }
}

/// Stages ("stage"), unstages ("unstage") or throws away ("discard") the
/// selected lines of `path`. `expect` is the UI's [`fingerprint`] of the two
/// texts it showed.
pub fn apply_selection(top: &Path, path: &str, action: &str, sel: &Selection, expect: Option<&str>) -> Result<(), String> {
    let path = check_path(path)?;
    if let Some(m) = index_mode(top, path).or_else(|| head_mode(top, path)) {
        if m.starts_with("120") || m.starts_with("160") {
            return Err("Symlinks and submodules can only be staged as a whole.".into());
        }
    }
    let has_head = read(top, &["rev-parse", "--verify", "--quiet", "HEAD"]).is_ok();
    let index = || text(top, &format!(":{path}"));
    let (a, b) = match action {
        "stage" | "discard" => (index()?, work_text(top, path)?),
        "unstage" => (if has_head { text(top, &format!("HEAD:{path}"))? } else { None }, index()?),
        _ => return Err(format!("unknown action {action:?}")),
    };
    // Line-ending conversion or a clean filter: what git would store isn't the
    // bytes on disk, so a patch of the raw file would stage the wrong thing.
    if action != "unstage" && b.is_some() {
        let hash = |filters: bool| {
            let mut args = vec!["hash-object"];
            if !filters {
                args.push("--no-filters");
            }
            args.extend(["--", path]);
            read(top, &args).map(|h| h.trim().to_string())
        };
        if hash(true)? != hash(false)? {
            return Err("git converts this file when staging it (line endings or a filter), so it can only be staged or discarded as a whole.".into());
        }
    }
    if let Some(want) = expect {
        if fingerprint(a.as_deref().unwrap_or(""), b.as_deref().unwrap_or("")) != want {
            return Err("The file changed since this diff was shown. Look again, then retry.".into());
        }
    }
    let reverse = action != "stage";
    // The mode git apply checks for a new / deleted file header.
    let mode = match action {
        "stage" if a.is_none() => Some(work_mode(top, path)),
        "unstage" if b.is_some() => index_mode(top, path),
        "unstage" => head_mode(top, path),
        _ => index_mode(top, path),
    }
    .unwrap_or_else(|| "100644".into());
    let Some(patch) = build_patch(path, a.as_deref(), b.as_deref(), sel, reverse, &mode) else {
        return Err("Nothing selected to change.".into());
    };
    if action == "discard" && a.is_none() && patch.contains("\nnew file mode ") {
        return Err("That's the whole of a new file: use Discard on the file instead (it goes to the Trash).".into());
    }
    let mut args = vec!["apply", "--whitespace=nowarn"];
    match action {
        "stage" => args.push("--cached"),
        "unstage" => args.extend(["--cached", "--reverse"]),
        _ => args.push("--reverse"),
    }
    args.push("-");
    write_op(top, &args, Some(&patch)).map(|_| ())
}

// ---------------- commands ----------------

#[tauri::command]
pub async fn scm_apply_lines(top: String, path: String, action: String, selection: Selection, expect: Option<String>) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || apply_selection(Path::new(&top), &path, &action, &selection, expect.as_deref())).await.map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::scm::{git, read, toplevel};
    use std::fs;
    use std::path::PathBuf;

    fn h(a0: usize, a1: usize, b0: usize, b1: usize) -> Hunk {
        Hunk { a0, a1, b0, b1 }
    }

    fn sel_new(lo: u32, hi: u32, whole: bool) -> Selection {
        Selection { old: vec![], new: vec![(lo, hi)], whole }
    }

    #[test]
    fn splits_lines_keeping_terminators() {
        assert_eq!(split_lines("a\nb\r\nc"), vec!["a\n", "b\r\n", "c"]);
        assert_eq!(split_lines("a\n"), vec!["a\n"]);
        assert!(split_lines("").is_empty());
    }

    #[test]
    fn diffs_into_minimal_hunks() {
        let a = split_lines("1\n2\n3\n4\n5\n6\n7\n8\n9\n10\n");
        let b = split_lines("1\nTWO\n3\n4\n5\n6\n7\n8\nnew\n9\n10\n");
        assert_eq!(diff(&a, &b), vec![h(1, 2, 1, 2), h(8, 8, 8, 9)]);
        assert_eq!(diff(&a, &a), vec![]);
        assert_eq!(diff(&[], &split_lines("x\ny\n")), vec![h(0, 0, 0, 2)]);
        assert_eq!(diff(&split_lines("x\ny\n"), &[]), vec![h(0, 2, 0, 0)]);
        // Interleaved changes.
        let a = split_lines("a\nb\nc\nd\ne\n");
        let b = split_lines("a\nc\nX\nd\ne\nf\n");
        assert_eq!(diff(&a, &b), vec![h(1, 2, 1, 1), h(3, 3, 2, 3), h(5, 5, 5, 6)]);
    }

    #[test]
    fn a_huge_diff_falls_back_to_one_hunk() {
        let a: String = (0..3000).map(|i| format!("a{i}\n")).collect();
        let b: String = (0..3000).map(|i| format!("b{i}\n")).collect();
        let (al, bl) = (split_lines(&a), split_lines(&b));
        assert_eq!(diff(&al, &bl), vec![h(0, 3000, 0, 3000)]);
    }

    #[test]
    fn patch_for_one_hunk_has_real_context() {
        let a = "1\n2\n3\n4\n5\n6\n7\n8\n9\n10\n";
        let b = "1\nTWO\n3\n4\n5\n6\n7\n8\nnew\n9\n10\n";
        // Only the second hunk (new line 9).
        let p = build_patch("f.txt", Some(a), Some(b), &sel_new(9, 9, true), false, "100644").unwrap();
        assert_eq!(p, "diff --git a/f.txt b/f.txt\n--- a/f.txt\n+++ b/f.txt\n@@ -6,5 +6,6 @@\n 6\n 7\n 8\n+new\n 9\n 10\n");
        // Reverse (for unstage / discard): the same hunk, but its context comes
        // from b, where the first hunk is already applied.
        let p = build_patch("f.txt", Some(a), Some(b), &sel_new(2, 2, true), true, "100644").unwrap();
        assert_eq!(p, "diff --git a/f.txt b/f.txt\n--- a/f.txt\n+++ b/f.txt\n@@ -1,5 +1,5 @@\n 1\n-2\n+TWO\n 3\n 4\n 5\n");
        assert!(build_patch("f.txt", Some(a), Some(b), &sel_new(4, 5, true), false, "100644").is_none(), "no hunk there");
    }

    #[test]
    fn nearby_unselected_hunks_become_context() {
        let a = "a\nb\nc\nd\n";
        let b = "A\nb\nC\nd\n";
        // Stage only the change to line 3: line 1 stays "a" in the patch.
        let p = build_patch("f", Some(a), Some(b), &sel_new(3, 3, true), false, "100644").unwrap();
        assert!(p.ends_with("@@ -1,4 +1,4 @@\n a\n b\n-c\n+C\n d\n"), "{p}");
        // Unstage only line 3: context is b's "A".
        let p = build_patch("f", Some(a), Some(b), &sel_new(3, 3, true), true, "100644").unwrap();
        assert!(p.ends_with("@@ -1,4 +1,4 @@\n A\n b\n-c\n+C\n d\n"), "{p}");
    }

    #[test]
    fn selected_lines_inside_a_hunk() {
        let a = "keep\nold1\nold2\nend\n";
        let b = "keep\nnew1\nnew2\nnew3\nend\n";
        // Just new line 3 ("new2"): the old lines stay, one line is added.
        let p = build_patch("f", Some(a), Some(b), &sel_new(3, 3, false), false, "100644").unwrap();
        assert!(p.ends_with("@@ -1,4 +1,5 @@\n keep\n old1\n old2\n+new2\n end\n"), "{p}");
        // All of the new lines: that's the replacement, deletions included.
        let p = build_patch("f", Some(a), Some(b), &sel_new(2, 4, false), false, "100644").unwrap();
        assert!(p.ends_with("@@ -1,4 +1,5 @@\n keep\n-old1\n-old2\n+new1\n+new2\n+new3\n end\n"), "{p}");
        // One deletion from the old side only.
        let s = Selection { old: vec![(3, 3)], new: vec![], whole: false };
        let p = build_patch("f", Some(a), Some(b), &s, false, "100644").unwrap();
        assert!(p.ends_with("@@ -1,4 +1,3 @@\n keep\n old1\n-old2\n end\n"), "{p}");
        // Reverse, one added line: the other added lines are context, the deletions aren't there.
        let p = build_patch("f", Some(a), Some(b), &sel_new(3, 3, false), true, "100644").unwrap();
        assert!(p.ends_with("@@ -1,4 +1,5 @@\n keep\n new1\n+new2\n new3\n end\n"), "{p}");
    }

    #[test]
    fn missing_final_newline_is_marked_and_kept_whole() {
        // Adding lines after a last line that had no newline.
        let a = "a\nb";
        let b = "a\nb\nc\n";
        let p = build_patch("f", Some(a), Some(b), &sel_new(3, 3, false), false, "100644").unwrap();
        assert!(p.ends_with("@@ -1,2 +1,3 @@\n a\n-b\n\\ No newline at end of file\n+b\n+c\n"), "{p}");
        // Removing the final newline.
        let p = build_patch("f", Some("x\ny\n"), Some("x\ny"), &sel_new(2, 2, true), false, "100644").unwrap();
        assert!(p.ends_with("@@ -1,2 +1,2 @@\n x\n-y\n+y\n\\ No newline at end of file\n"), "{p}");
    }

    #[test]
    fn crlf_lines_keep_their_carriage_returns() {
        let p = build_patch("w.bat", Some("one\r\ntwo\r\n"), Some("one\r\nTWO\r\n"), &sel_new(2, 2, true), false, "100644").unwrap();
        assert!(p.ends_with("@@ -1,2 +1,2 @@\n one\r\n-two\r\n+TWO\r\n"), "{p:?}");
    }

    #[test]
    fn new_and_deleted_files() {
        // Part of an untracked file: a new file holding just that part.
        let p = build_patch("n.txt", None, Some("1\n2\n3\n"), &sel_new(2, 3, false), false, "100755").unwrap();
        assert_eq!(p, "diff --git a/n.txt b/n.txt\nnew file mode 100755\n--- /dev/null\n+++ b/n.txt\n@@ -0,0 +1,2 @@\n+2\n+3\n");
        // All of a deleted file.
        let s = Selection { old: vec![(1, 2)], new: vec![], whole: true };
        let p = build_patch("d.txt", Some("x\ny\n"), None, &s, false, "100644").unwrap();
        assert_eq!(p, "diff --git a/d.txt b/d.txt\ndeleted file mode 100644\n--- a/d.txt\n+++ /dev/null\n@@ -1,2 +0,0 @@\n-x\n-y\n");
        // Unstaging all of a newly added file: a new-file patch, reversed.
        let p = build_patch("n.txt", None, Some("1\n"), &sel_new(1, 1, true), true, "100644").unwrap();
        assert!(p.starts_with("diff --git a/n.txt b/n.txt\nnew file mode 100644\n--- /dev/null\n"), "{p}");
        // Unstaging part of it keeps the file: a plain modification.
        let p = build_patch("n.txt", None, Some("1\n2\n"), &sel_new(2, 2, false), true, "100644").unwrap();
        assert_eq!(p, "diff --git a/n.txt b/n.txt\n--- a/n.txt\n+++ b/n.txt\n@@ -1,1 +1,2 @@\n 1\n+2\n");
    }

    #[test]
    fn odd_file_names_are_quoted() {
        assert_eq!(quote("a/", "src/main.rs"), "a/src/main.rs");
        assert_eq!(quote("a/", "my file.txt"), "\"a/my file.txt\"");
        assert_eq!(quote("b/", "q\"t\\x\ty"), "\"b/q\\\"t\\\\x\\ty\"");
        assert_eq!(quote("a/", "é.txt"), "a/é.txt");
    }

    #[test]
    fn fingerprint_matches_the_typescript_one() {
        // Same values are asserted in src/modules/scm/hunks.test.ts.
        assert_eq!(fingerprint("", ""), "7a0b824e");
        assert_eq!(fingerprint("héllo\r\n", "wörld"), "d4f1a87a");
        assert_ne!(fingerprint("ab", ""), fingerprint("a", "b"));
    }

    // ---------------- against real repositories ----------------

    fn repo() -> (tempfile::TempDir, PathBuf) {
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
        (t, top)
    }

    fn commit(top: &Path, file: &str, text: &str) {
        fs::write(top.join(file), text).unwrap();
        git(top, &["add", "-A"], true, None).unwrap();
        git(top, &["commit", "-q", "-m", "c"], true, None).unwrap();
    }

    fn staged(top: &Path, file: &str) -> String {
        read(top, &["show", &format!(":{file}")]).unwrap()
    }

    const BASE: &str = "1\n2\n3\n4\n5\n6\n7\n8\n9\n10\n11\n12\n";
    const EDIT: &str = "1\nTWO\n3\n4\n5\n6\n7\n8\n9\n10\n11\n12\nthirteen\n";

    #[test]
    fn stage_one_of_two_hunks_then_unstage_it() {
        let (_t, top) = repo();
        commit(&top, "f.txt", BASE);
        fs::write(top.join("f.txt"), EDIT).unwrap();

        // Stage only the second hunk (the new last line).
        apply_selection(&top, "f.txt", "stage", &sel_new(13, 13, true), Some(&fingerprint(BASE, EDIT))).unwrap();
        assert_eq!(staged(&top, "f.txt"), format!("{BASE}thirteen\n"));
        assert_eq!(fs::read_to_string(top.join("f.txt")).unwrap(), EDIT, "the working file is untouched");

        // Now stage the first one too, then unstage the second again.
        let idx = staged(&top, "f.txt");
        apply_selection(&top, "f.txt", "stage", &sel_new(2, 2, true), Some(&fingerprint(&idx, EDIT))).unwrap();
        assert_eq!(staged(&top, "f.txt"), EDIT);
        apply_selection(&top, "f.txt", "unstage", &sel_new(13, 13, true), Some(&fingerprint(BASE, EDIT))).unwrap();
        assert_eq!(staged(&top, "f.txt"), "1\nTWO\n3\n4\n5\n6\n7\n8\n9\n10\n11\n12\n");
        // And the first, leaving nothing staged.
        apply_selection(&top, "f.txt", "unstage", &sel_new(2, 2, true), None).unwrap();
        assert_eq!(staged(&top, "f.txt"), BASE);
    }

    #[test]
    fn discard_one_hunk_and_refuse_stale_diffs() {
        let (_t, top) = repo();
        commit(&top, "f.txt", BASE);
        fs::write(top.join("f.txt"), EDIT).unwrap();
        // The UI's view is out of date: refused.
        let err = apply_selection(&top, "f.txt", "discard", &sel_new(2, 2, true), Some(&fingerprint(BASE, "something else"))).unwrap_err();
        assert!(err.contains("changed"), "{err}");
        apply_selection(&top, "f.txt", "discard", &sel_new(2, 2, true), Some(&fingerprint(BASE, EDIT))).unwrap();
        assert_eq!(fs::read_to_string(top.join("f.txt")).unwrap(), format!("{BASE}thirteen\n"));
        assert!(apply_selection(&top, "f.txt", "discard", &sel_new(2, 2, true), None).is_err(), "nothing there any more");
        assert!(apply_selection(&top, "../f.txt", "stage", &sel_new(1, 1, true), None).is_err());
        assert!(apply_selection(&top, "f.txt", "rm -rf", &sel_new(1, 1, true), None).is_err());
    }

    #[test]
    fn selected_lines_untracked_files_crlf_and_no_newline_in_a_repo() {
        let (_t, top) = repo();
        commit(&top, "w.txt", "one\r\ntwo\r\nthree\r\n");
        commit(&top, "tail.txt", "a\nb");
        fs::write(top.join("w.txt"), "one\r\nTWO\r\nthree\r\nfour\r\n").unwrap();
        fs::write(top.join("tail.txt"), "a\nb\nc\n").unwrap();
        fs::write(top.join("my new file.txt"), "x\ny\nz\n").unwrap();

        apply_selection(&top, "w.txt", "stage", &sel_new(4, 4, false), None).unwrap();
        assert_eq!(staged(&top, "w.txt"), "one\r\ntwo\r\nthree\r\nfour\r\n");
        apply_selection(&top, "tail.txt", "stage", &sel_new(3, 3, false), None).unwrap();
        assert_eq!(staged(&top, "tail.txt"), "a\nb\nc\n");

        // Two lines of an untracked file with a space in its name.
        apply_selection(&top, "my new file.txt", "stage", &sel_new(1, 2, false), None).unwrap();
        assert_eq!(staged(&top, "my new file.txt"), "x\ny\n");
        // Unstage one of them, then the rest: the file leaves the index but stays on disk.
        apply_selection(&top, "my new file.txt", "unstage", &sel_new(2, 2, false), None).unwrap();
        assert_eq!(staged(&top, "my new file.txt"), "x\n");
        apply_selection(&top, "my new file.txt", "unstage", &sel_new(1, 1, false), None).unwrap();
        assert!(read(&top, &["ls-files", "--", "my new file.txt"]).unwrap().trim().is_empty());
        assert!(top.join("my new file.txt").exists());
        // Discarding all of an untracked file is the Trash's job.
        assert!(apply_selection(&top, "my new file.txt", "discard", &sel_new(1, 3, true), None).is_err());
    }

    #[test]
    fn files_git_converts_are_refused() {
        let (_t, top) = repo();
        git(&top, &["config", "core.autocrlf", "true"], true, None).unwrap();
        commit(&top, "w.txt", "one\ntwo\n");
        fs::write(top.join("w.txt"), "one\r\nTWO\r\n").unwrap();
        let err = apply_selection(&top, "w.txt", "stage", &sel_new(2, 2, true), None).unwrap_err();
        assert!(err.contains("as a whole"), "{err}");
        assert_eq!(staged(&top, "w.txt"), "one\ntwo\n");
    }

    #[test]
    fn deleted_files_and_the_first_commit() {
        let (_t, top) = repo();
        fs::write(top.join("a.txt"), "1\n2\n").unwrap();
        // Before the first commit: stage part, then unstage it (no HEAD).
        apply_selection(&top, "a.txt", "stage", &sel_new(1, 1, false), None).unwrap();
        assert_eq!(staged(&top, "a.txt"), "1\n");
        apply_selection(&top, "a.txt", "unstage", &sel_new(1, 1, true), None).unwrap();
        assert!(read(&top, &["ls-files"]).unwrap().trim().is_empty());

        commit(&top, "a.txt", "1\n2\n");
        fs::remove_file(top.join("a.txt")).unwrap();
        let all_old = Selection { old: vec![(1, 2)], new: vec![], whole: true };
        apply_selection(&top, "a.txt", "stage", &all_old, None).unwrap();
        assert!(read(&top, &["ls-files"]).unwrap().trim().is_empty(), "deletion staged");
        apply_selection(&top, "a.txt", "unstage", &all_old, None).unwrap();
        assert_eq!(staged(&top, "a.txt"), "1\n2\n");
        apply_selection(&top, "a.txt", "discard", &all_old, None).unwrap();
        assert_eq!(fs::read_to_string(top.join("a.txt")).unwrap(), "1\n2\n", "restored");
    }
}
