//! Files on disk: the explorer tree, opening and saving, quick-open and search.
//!
//! Everything here is plain, blocking std::fs work. The command wrappers in
//! lib.rs run it on a worker thread so a slow disk never freezes the window.

use crate::encoding::{decode, Encoding};
use ignore::gitignore::{Gitignore, GitignoreBuilder};
use ignore::WalkBuilder;
use regex::{Regex, RegexBuilder};
use serde::Serialize;
use std::fs;
use std::path::{Path, PathBuf};

/// Folders the explorer still shows but quick-open and search skip even when
/// they aren't in a .gitignore (huge, and never what you're looking for).
const NOISE: &[&str] = &[".git", "node_modules", "target", "__pycache__", ".venv", "venv", "dist", ".next"];

/// Files bigger than this open read-only with a warning instead of freezing the editor.
pub const MAX_OPEN_BYTES: u64 = 5 * 1024 * 1024;
const MAX_SEARCH_HITS: usize = 2000;
const MAX_QUICK_OPEN: usize = 50_000;

#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    pub name: String,
    pub path: String,
    pub is_dir: bool,
}

/// One directory level, folders first, then case-insensitive by name.
/// The tree loads lazily: a folder's children are only read when you expand it.
pub fn list_dir(dir: &Path) -> Result<Vec<Entry>, String> {
    let mut out = Vec::new();
    for item in fs::read_dir(dir).map_err(|e| format!("{}: {e}", dir.display()))? {
        let Ok(item) = item else { continue };
        let name = item.file_name().to_string_lossy().into_owned();
        if name == ".DS_Store" || name == ".git" {
            continue;
        }
        // file_type() doesn't follow symlinks; metadata() does, so a symlinked
        // folder still expands like a folder.
        let is_dir = fs::metadata(item.path()).map(|m| m.is_dir()).unwrap_or(false);
        out.push(Entry { name, path: crate::platform::web_path(item.path()), is_dir });
    }
    out.sort_by(|a, b| b.is_dir.cmp(&a.is_dir).then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase())));
    Ok(out)
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenedFile {
    pub text: String,
    /// True when the file is too big or isn't text; the editor won't let you save over it.
    pub read_only: bool,
    pub note: Option<String>,
    /// What it's written in, if that isn't UTF-8. Saving keeps it.
    pub encoding: Option<&'static str>,
}

pub fn read_file(path: &Path) -> Result<OpenedFile, String> {
    let meta = fs::metadata(path).map_err(|e| format!("{}: {e}", path.display()))?;
    if meta.len() > MAX_OPEN_BYTES {
        return Ok(OpenedFile {
            text: String::new(),
            read_only: true,
            note: Some(format!("{} MB is too big to open here.", meta.len() / 1024 / 1024)),
            encoding: None,
        });
    }
    let bytes = fs::read(path).map_err(|e| e.to_string())?;
    Ok(match decode(bytes) {
        Some((text, enc)) => OpenedFile { text, read_only: false, note: None, encoding: enc.label() },
        None => OpenedFile { text: String::new(), read_only: true, note: Some("Binary file.".into()), encoding: None },
    })
}

/// Saves by writing a temp file next to the target and renaming it over the
/// original. A crash mid-save leaves the old file intact instead of half of the new one.
/// The file keeps its encoding (encoding.rs).
pub fn write_file(path: &Path, text: &str) -> Result<(), String> {
    let small = fs::metadata(path).is_ok_and(|m| m.is_file() && m.len() <= MAX_OPEN_BYTES);
    let now = if small { fs::read(path).ok().and_then(decode) } else { None };
    replace_file(path, &now.map_or(Encoding::Utf8, |(_, enc)| enc).encode(text)?)
}

/// The same, as UTF-8 whatever it was.
pub fn write_utf8(path: &Path, text: &str) -> Result<(), String> {
    replace_file(path, text.as_bytes())
}

fn replace_file(path: &Path, bytes: &[u8]) -> Result<(), String> {
    // Through a link to the file it points to: renaming over the link would replace the link itself.
    let linked = fs::symlink_metadata(path).is_ok_and(|m| m.file_type().is_symlink());
    let real = if linked { fs::canonicalize(path).ok() } else { None };
    let path = real.as_deref().unwrap_or(path);
    let dir = path.parent().ok_or("no parent folder")?;
    let name = path.file_name().ok_or("no file name")?.to_string_lossy();
    let tmp = dir.join(format!(".{name}.perihelion-save"));
    fs::write(&tmp, bytes).map_err(|e| {
        let _ = fs::remove_file(&tmp);
        e.to_string()
    })?;
    // Keep the original's permissions (an executable script stays executable).
    if let Ok(meta) = fs::metadata(path) {
        let _ = fs::set_permissions(&tmp, meta.permissions());
    }
    fs::rename(&tmp, path).map_err(|e| {
        let _ = fs::remove_file(&tmp);
        e.to_string()
    })
}

pub fn create(path: &Path, dir: bool) -> Result<(), String> {
    if path.exists() {
        return Err(format!("{} already exists", path.display()));
    }
    if dir {
        fs::create_dir_all(path)
    } else {
        fs::write(path, "")
    }
    .map_err(|e| e.to_string())
}

/// Copies a file, or a folder and everything in it. Links stay links.
pub fn copy(from: &Path, to: &Path) -> Result<(), String> {
    // Into a folder of its own, it would keep finding more to copy.
    if let (Ok(from), Some(Ok(parent))) = (fs::canonicalize(from), to.parent().map(fs::canonicalize)) {
        if parent.starts_with(&from) {
            return Err("a folder can't be copied into itself".into());
        }
    }
    if fs::symlink_metadata(to).is_ok() {
        return Err(format!("{} already exists", to.display()));
    }
    copy_all(from, to).map_err(|e| e.to_string())
}

fn copy_all(from: &Path, to: &Path) -> std::io::Result<()> {
    let kind = fs::symlink_metadata(from)?.file_type();
    #[cfg(unix)]
    if kind.is_symlink() {
        return std::os::unix::fs::symlink(fs::read_link(from)?, to);
    }
    if !kind.is_dir() {
        return fs::copy(from, to).map(|_| ());
    }
    // Listed first, so a copy made inside the folder isn't copied again.
    let inside = fs::read_dir(from)?.collect::<Result<Vec<_>, _>>()?;
    fs::create_dir(to)?;
    inside.iter().try_for_each(|e| copy_all(&e.path(), &to.join(e.file_name())))
}

/// "Readme.md" and "README.md", on a disk where those are the same file.
fn only_case_differs(from: &Path, to: &Path) -> bool {
    let lower = |p: &Path| p.file_name().map(|n| n.to_string_lossy().to_lowercase());
    let link = |p: &Path| fs::symlink_metadata(p).is_ok_and(|m| m.file_type().is_symlink());
    from.parent() == to.parent()
        && lower(from) == lower(to)
        && link(from) == link(to)
        && matches!((fs::canonicalize(from), fs::canonicalize(to)), (Ok(a), Ok(b)) if a == b)
}

pub fn rename(from: &Path, to: &Path) -> Result<(), String> {
    if to.exists() && !only_case_differs(from, to) {
        return Err(format!("{} already exists", to.display()));
    }
    fs::rename(from, to).map_err(|e| e.to_string())
}

/// A walker that honours .gitignore (and global git excludes), skips the NOISE
/// folders, but still includes dotfiles like .env.example and .github/.
pub(crate) fn walker(root: &Path) -> ignore::Walk {
    WalkBuilder::new(root)
        .hidden(false)
        .require_git(false)
        .filter_entry(|e| !NOISE.contains(&e.file_name().to_string_lossy().as_ref()))
        .build()
}

/// Every file under root, as paths relative to it: the list Cmd+P fuzzy-searches.
/// Where `path` really points, with every symlink resolved, even for a file
/// that doesn't exist yet: the deepest existing ancestor is resolved and the
/// rest appended. The Local AI tools use it to keep a model inside the open
/// folder (a symlink in a project could otherwise lead anywhere).
pub fn real_path(path: &Path) -> Result<PathBuf, String> {
    let mut missing: Vec<std::ffi::OsString> = Vec::new();
    let mut at = path.to_path_buf();
    loop {
        match fs::canonicalize(&at) {
            Ok(real) => return Ok(missing.iter().rev().fold(real, |p, part| p.join(part))),
            Err(_) => {
                let name = at.file_name().ok_or_else(|| format!("can't resolve {}", path.display()))?.to_os_string();
                if name == ".." {
                    return Err(format!("can't resolve {}", path.display()));
                }
                missing.push(name);
                if !at.pop() {
                    return Err(format!("can't resolve {}", path.display()));
                }
            }
        }
    }
}

pub fn list_files(root: &Path) -> Vec<String> {
    let mut out = Vec::new();
    for entry in walker(root).flatten() {
        if entry.file_type().is_some_and(|t| t.is_file()) {
            if let Ok(rel) = entry.path().strip_prefix(root) {
                out.push(crate::platform::web_path(rel));
            }
        }
        if out.len() >= MAX_QUICK_OPEN {
            break;
        }
    }
    out.sort();
    out
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Hit {
    pub path: String,
    /// 1-based, like every editor's gutter.
    pub line: usize,
    /// Byte columns of the match inside `text`, so the UI can highlight it.
    pub start: usize,
    pub end: usize,
    pub text: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchResult {
    pub hits: Vec<Hit>,
    pub truncated: bool,
}

pub struct SearchOpts {
    pub regex: bool,
    pub case_sensitive: bool,
}

/// The first match on each line, in the files `keep` accepts (the Preview's element
/// locator searches templates and components, not CSS or Python).
pub fn search_filtered(root: &Path, query: &str, opts: SearchOpts, keep: &dyn Fn(&Path) -> bool) -> Result<SearchResult, String> {
    find(root, query, opts, keep, false)
}

/// Project-wide search (Cmd+Shift+F): the first match on each line, or every
/// one. A plain query is escaped into a regex, so one code path handles both.
pub fn find(root: &Path, query: &str, opts: SearchOpts, keep: &dyn Fn(&Path) -> bool, every: bool) -> Result<SearchResult, String> {
    if query.is_empty() {
        return Ok(SearchResult { hits: vec![], truncated: false });
    }
    let re = pattern(query, &opts)?;
    let mut hits = Vec::new();
    let mut truncated = false;
    text_files(root, keep, &mut |path, text| {
        for (i, line) in text.lines().enumerate() {
            // Long minified lines get clipped so the results list stays readable.
            let clip = line.len().min(400);
            let clip = (0..=clip).rev().find(|&c| line.is_char_boundary(c)).unwrap_or(0);
            for (n, m) in re.find_iter(line).enumerate() {
                // Past the first: nothing beyond what's shown, and not the empty matches of a pattern like `x*`.
                if n > 0 && (!every || m.start() >= clip) {
                    break;
                }
                if n > 0 && m.is_empty() {
                    continue;
                }
                hits.push(Hit {
                    path: path.clone(),
                    line: i + 1,
                    start: m.start().min(clip),
                    end: m.end().min(clip),
                    text: line[..clip].to_string(),
                });
                if hits.len() >= MAX_SEARCH_HITS {
                    truncated = true;
                    return false;
                }
            }
        }
        true
    });
    Ok(SearchResult { hits, truncated })
}

/// The Search view's "files to include" and "files to exclude": patterns as
/// .gitignore has them (`*.ts`, `src/ui`, `tests`), separated by commas.
#[derive(Debug, Default, serde::Deserialize)]
pub struct FileFilter {
    pub include: String,
    pub exclude: String,
}

impl FileFilter {
    /// Says of a file under `root` whether to read it.
    pub fn compile(&self, root: &Path) -> Result<impl Fn(&Path) -> bool, String> {
        let (include, exclude) = (globs(&self.include)?, globs(&self.exclude)?);
        let root = root.to_path_buf();
        Ok(move |path: &Path| {
            let rel = path.strip_prefix(&root).unwrap_or(path);
            let hit = |g: &Gitignore| g.matched_path_or_any_parents(rel, false).is_ignore();
            include.as_ref().is_none_or(hit) && !exclude.as_ref().is_some_and(hit)
        })
    }
}

/// None when nothing was typed.
fn globs(typed: &str) -> Result<Option<Gitignore>, String> {
    let mut depth = 0;
    let parts = typed.split(|c| {
        // The commas in `*.{ts,tsx}` don't separate patterns.
        match c {
            '{' => depth += 1,
            '}' => depth -= 1,
            _ => {}
        }
        c == ',' && depth <= 0
    });
    let mut all = GitignoreBuilder::new("");
    all.case_insensitive(true).map_err(|e| e.to_string())?;
    let mut any = false;
    for p in parts.map(str::trim) {
        let p = if cfg!(windows) { p.replace('\\', "/") } else { p.to_string() };
        let p = p.strip_prefix("./").unwrap_or(&p);
        if !p.is_empty() {
            all.add_line(None, p).map_err(|e| e.to_string())?;
            any = true;
        }
    }
    Ok(if any { Some(all.build().map_err(|e| e.to_string())?) } else { None })
}

/// The regex for a search (or a replace, replace.rs): plain text is escaped into one.
pub fn pattern(query: &str, opts: &SearchOpts) -> Result<Regex, String> {
    let pattern = if opts.regex { query.to_string() } else { regex::escape(query) };
    RegexBuilder::new(&pattern).case_insensitive(!opts.case_sensitive).size_limit(1 << 20).build().map_err(|e| e.to_string())
}

/// Calls `each` with every text file a search reads (its path in the project
/// and its text) until it says to stop.
pub fn text_files(root: &Path, keep: &dyn Fn(&Path) -> bool, each: &mut dyn FnMut(String, String) -> bool) {
    for entry in walker(root).flatten() {
        if !entry.file_type().is_some_and(|t| t.is_file()) {
            continue;
        }
        let path = entry.path();
        if !keep(path) || fs::metadata(path).map(|m| m.len() > MAX_OPEN_BYTES).unwrap_or(true) {
            continue;
        }
        // What isn't text (images, .pyc, sqlite) is skipped.
        let Some((text, _)) = fs::read(path).ok().and_then(decode) else { continue };
        let rel = path.strip_prefix(root).unwrap_or(path);
        if !each(crate::platform::web_path(rel), text) {
            return;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn search(root: &Path, query: &str, opts: SearchOpts) -> Result<SearchResult, String> {
        search_filtered(root, query, opts, &|_| true)
    }

    #[test]
    #[cfg(unix)]
    fn real_path_follows_symlinks_and_handles_new_files() {
        let t = tempfile::tempdir().unwrap();
        let root = fs::canonicalize(t.path()).unwrap();
        let outside = tempfile::tempdir().unwrap();
        let outside_real = fs::canonicalize(outside.path()).unwrap();
        fs::create_dir_all(root.join("src")).unwrap();
        std::os::unix::fs::symlink(&outside_real, root.join("link")).unwrap();
        // A file that doesn't exist yet, inside a real folder.
        assert_eq!(real_path(&root.join("src/new/a.py")).unwrap(), root.join("src/new/a.py"));
        // Through the symlink: it resolves outside the project.
        assert_eq!(real_path(&root.join("link/secret.txt")).unwrap(), outside_real.join("secret.txt"));
    }

    fn tree() -> tempfile::TempDir {
        let t = tempfile::tempdir().unwrap();
        let p = t.path();
        fs::create_dir_all(p.join("src/inner")).unwrap();
        fs::create_dir_all(p.join("node_modules/pkg")).unwrap();
        fs::write(p.join("src/main.py"), "import os\nprint('Hello')\nhello = 1\n").unwrap();
        fs::write(p.join("src/inner/b.txt"), "nothing\n").unwrap();
        fs::write(p.join("node_modules/pkg/index.js"), "hello\n").unwrap();
        fs::write(p.join("Zeta.md"), "# hello\n").unwrap();
        fs::write(p.join("alpha.txt"), "").unwrap();
        fs::write(p.join(".env.example"), "KEY=hello\n").unwrap();
        fs::write(p.join("ignored.log"), "hello\n").unwrap();
        fs::write(p.join(".gitignore"), "*.log\n").unwrap();
        t
    }

    #[test]
    fn list_dir_puts_folders_first_then_sorts_case_insensitively() {
        let t = tree();
        let names: Vec<_> = list_dir(t.path()).unwrap().into_iter().map(|e| (e.name, e.is_dir)).collect();
        assert_eq!(
            names,
            vec![
                ("node_modules".into(), true),
                ("src".into(), true),
                (".env.example".into(), false),
                (".gitignore".into(), false),
                ("alpha.txt".into(), false),
                ("ignored.log".into(), false),
                ("Zeta.md".into(), false),
            ]
        );
    }

    #[test]
    fn quick_open_respects_gitignore_and_skips_noise_but_keeps_dotfiles() {
        let t = tree();
        let files = list_files(t.path());
        assert!(files.contains(&"src/main.py".to_string()));
        assert!(files.contains(&".env.example".to_string()));
        assert!(!files.iter().any(|f| f.starts_with("node_modules")));
        assert!(!files.contains(&"ignored.log".to_string()));
    }

    #[test]
    fn search_plain_text_is_case_insensitive_by_default() {
        let t = tree();
        let r = search(t.path(), "hello", SearchOpts { regex: false, case_sensitive: false }).unwrap();
        let mut found: Vec<_> = r.hits.iter().map(|h| (h.path.as_str(), h.line)).collect();
        found.sort();
        assert_eq!(found, vec![(".env.example", 1), ("Zeta.md", 1), ("src/main.py", 2), ("src/main.py", 3)]);
        let h = r.hits.iter().find(|h| h.path == "src/main.py" && h.line == 2).unwrap();
        assert_eq!(&h.text[h.start..h.end], "Hello");
    }

    #[test]
    fn search_case_sensitive_and_regex_modes() {
        let t = tree();
        let r = search(t.path(), "Hello", SearchOpts { regex: false, case_sensitive: true }).unwrap();
        assert_eq!(r.hits.len(), 1);
        // A plain query with regex characters must be taken literally.
        let r = search(t.path(), "print(", SearchOpts { regex: false, case_sensitive: false }).unwrap();
        assert_eq!(r.hits.len(), 1);
        let r = search(t.path(), r"^\w+ = \d", SearchOpts { regex: true, case_sensitive: false }).unwrap();
        assert_eq!(r.hits.len(), 1);
        assert!(search(t.path(), "(", SearchOpts { regex: true, case_sensitive: false }).is_err());
    }

    #[test]
    #[cfg(unix)]
    fn saving_through_a_link_changes_the_file_it_points_to() {
        let t = tempfile::tempdir().unwrap();
        let (real, link) = (t.path().join("real.txt"), t.path().join("link.txt"));
        fs::write(&real, "old").unwrap();
        std::os::unix::fs::symlink("real.txt", &link).unwrap();
        write_file(&link, "new").unwrap();
        assert_eq!(fs::read_to_string(&real).unwrap(), "new");
        assert!(fs::symlink_metadata(&link).unwrap().file_type().is_symlink());
        assert_eq!(fs::read_dir(t.path()).unwrap().count(), 2);
    }

    #[test]
    fn search_can_find_every_match_in_chosen_files() {
        let t = tempfile::tempdir().unwrap();
        for (p, text) in [("a.ts", "foo foo\nx foo"), ("ui/b.tsx", "foo"), ("ui/deep/c.css", "foo"), ("tests/a.ts", "foo"), ("d.py", "foo")] {
            fs::create_dir_all(t.path().join(p).parent().unwrap()).unwrap();
            fs::write(t.path().join(p), text).unwrap();
        }
        let find = |query: &str, include: &str, exclude: &str, every| {
            let keep = FileFilter { include: include.into(), exclude: exclude.into() }.compile(t.path()).unwrap();
            let r = find(t.path(), query, SearchOpts { regex: true, case_sensitive: true }, &keep, every).unwrap();
            let mut at: Vec<_> = r.hits.iter().map(|h| format!("{}:{}:{}", h.path, h.line, h.start)).collect();
            at.sort();
            at
        };
        assert_eq!(find("foo", "a.ts", "tests", true), ["a.ts:1:0", "a.ts:1:4", "a.ts:2:2"]);
        assert_eq!(find("foo", "a.ts", "tests", false), ["a.ts:1:0", "a.ts:2:2"]);
        assert_eq!(find("foo", "*.{ts,tsx}, *.PY", "", false).len(), 5);
        assert_eq!(find("foo", "./ui", "ui/deep/", true), ["ui/b.tsx:1:0"]);
        assert_eq!(find("foo", "", "*.ts,*.tsx,ui/**", true), ["d.py:1:0"]);
        assert_eq!(find("z*", "d.py", "", true), ["d.py:1:0"], "empty matches count once a line");
        assert!(FileFilter { include: "a{b".into(), exclude: String::new() }.compile(t.path()).is_err());
    }

    #[test]
    fn copy_takes_the_whole_folder_and_never_replaces() {
        let t = tempfile::tempdir().unwrap();
        let p = |n: &str| t.path().join(n);
        fs::create_dir_all(p("a/b")).unwrap();
        fs::write(p("a/b/c.txt"), "x").unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink("b/c.txt", p("a/link")).unwrap();
        copy(&p("a"), &p("a copy")).unwrap();
        assert_eq!(fs::read_to_string(p("a copy/b/c.txt")).unwrap(), "x");
        #[cfg(unix)]
        assert!(fs::symlink_metadata(p("a copy/link")).unwrap().file_type().is_symlink());
        assert!(copy(&p("a/b/c.txt"), &p("a copy/b/c.txt")).is_err());
        assert!(copy(&p("a"), &p("a/b/a")).is_err());
        assert!(copy(&p("a"), &p("a/a")).is_err());
        assert_eq!(fs::read_dir(p("a/b")).unwrap().count(), 1);
    }

    #[test]
    fn a_file_keeps_its_encoding_until_told_otherwise() {
        let t = tempfile::tempdir().unwrap();
        let f = t.path().join("old.txt");
        fs::write(&f, b"caf\xe9\r\n").unwrap();
        let open = read_file(&f).unwrap();
        assert_eq!((open.text.as_str(), open.read_only, open.encoding), ("café\r\n", false, Some("Windows-1252")));
        write_file(&f, "cafés\r\n").unwrap();
        assert_eq!(fs::read(&f).unwrap(), b"caf\xe9s\r\n");
        assert_eq!(search(t.path(), "cafés", SearchOpts { regex: false, case_sensitive: true }).unwrap().hits.len(), 1);
        assert!(write_file(&f, "→").is_err());
        assert_eq!(fs::read(&f).unwrap(), b"caf\xe9s\r\n", "a refused save changes nothing");
        write_utf8(&f, "→").unwrap();
        assert_eq!(fs::read_to_string(&f).unwrap(), "→");
    }

    #[test]
    fn rename_can_change_only_the_case_but_not_replace_a_file() {
        let t = tempfile::tempdir().unwrap();
        let p = |n: &str| t.path().join(n);
        fs::write(p("Readme.md"), "a").unwrap();
        rename(&p("Readme.md"), &p("README.md")).unwrap();
        let names: Vec<_> = list_dir(t.path()).unwrap().into_iter().map(|e| e.name).collect();
        assert_eq!(names, ["README.md"]);
        fs::write(p("other.md"), "b").unwrap();
        assert!(rename(&p("other.md"), &p("README.md")).is_err());
        #[cfg(unix)]
        {
            // A link to the file isn't the file.
            std::os::unix::fs::symlink("README.md", p("link.md")).unwrap();
            assert!(rename(&p("README.md"), &p("link.md")).is_err());
        }
        assert_eq!(fs::read_to_string(p("README.md")).unwrap(), "a");
    }

    #[test]
    fn write_file_replaces_content_and_leaves_no_temp_file() {
        let t = tree();
        let f = t.path().join("src/main.py");
        write_file(&f, "x = 2\n").unwrap();
        assert_eq!(fs::read_to_string(&f).unwrap(), "x = 2\n");
        assert!(!t.path().join("src/.main.py.perihelion-save").exists());
    }

    #[test]
    fn binary_files_open_read_only() {
        let t = tree();
        let f = t.path().join("blob.bin");
        fs::write(&f, [0xff, 0xfe, 0x00]).unwrap();
        let o = read_file(&f).unwrap();
        assert!(o.read_only);
        assert!(!read_file(&t.path().join("Zeta.md")).unwrap().read_only);
    }

    #[test]
    fn create_and_rename_refuse_to_overwrite() {
        let t = tree();
        assert!(create(&t.path().join("Zeta.md"), false).is_err());
        assert!(rename(&t.path().join("alpha.txt"), &t.path().join("Zeta.md")).is_err());
        create(&t.path().join("new/dir"), true).unwrap();
        assert!(t.path().join("new/dir").is_dir());
    }
}
