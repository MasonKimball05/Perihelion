//! Files on disk: the explorer tree, opening and saving, quick-open and search.
//!
//! Everything here is plain, blocking std::fs work. The command wrappers in
//! lib.rs run it on a worker thread so a slow disk never freezes the window.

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
    /// True when the file is too big or isn't UTF-8; the editor won't let you save over it.
    pub read_only: bool,
    pub note: Option<String>,
}

pub fn read_file(path: &Path) -> Result<OpenedFile, String> {
    let meta = fs::metadata(path).map_err(|e| format!("{}: {e}", path.display()))?;
    if meta.len() > MAX_OPEN_BYTES {
        return Ok(OpenedFile {
            text: String::new(),
            read_only: true,
            note: Some(format!("{} MB is too big to open here.", meta.len() / 1024 / 1024)),
        });
    }
    let bytes = fs::read(path).map_err(|e| e.to_string())?;
    match String::from_utf8(bytes) {
        Ok(text) => Ok(OpenedFile { text, read_only: false, note: None }),
        Err(_) => Ok(OpenedFile { text: String::new(), read_only: true, note: Some("Binary file (not UTF-8).".into()) }),
    }
}

/// Saves by writing a temp file next to the target and renaming it over the
/// original. A crash mid-save leaves the old file intact instead of half of the new one.
pub fn write_file(path: &Path, text: &str) -> Result<(), String> {
    let dir = path.parent().ok_or("no parent folder")?;
    let name = path.file_name().ok_or("no file name")?.to_string_lossy();
    let tmp = dir.join(format!(".{name}.loom-save"));
    fs::write(&tmp, text).map_err(|e| e.to_string())?;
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

pub fn rename(from: &Path, to: &Path) -> Result<(), String> {
    if to.exists() {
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

/// Project-wide search (Cmd+Shift+F). A plain query is escaped into a regex,
/// so one code path handles both modes.
pub fn search(root: &Path, query: &str, opts: SearchOpts) -> Result<SearchResult, String> {
    search_filtered(root, query, opts, &|_| true)
}

/// `search`, reading only the files `keep` accepts (the Preview's element
/// locator searches templates and components, not CSS or Python).
pub fn search_filtered(root: &Path, query: &str, opts: SearchOpts, keep: &dyn Fn(&Path) -> bool) -> Result<SearchResult, String> {
    if query.is_empty() {
        return Ok(SearchResult { hits: vec![], truncated: false });
    }
    let re = pattern(query, &opts)?;
    let mut hits = Vec::new();
    let mut truncated = false;
    text_files(root, keep, &mut |path, text| {
        for (i, line) in text.lines().enumerate() {
            if let Some(m) = re.find(line) {
                // Long minified lines get clipped so the results list stays readable.
                let clip = line.len().min(400);
                let clip = (0..=clip).rev().find(|&c| line.is_char_boundary(c)).unwrap_or(0);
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
        // Not UTF-8 means binary (images, .pyc, sqlite): skip it.
        let Ok(text) = fs::read_to_string(path) else { continue };
        let rel = path.strip_prefix(root).unwrap_or(path);
        if !each(crate::platform::web_path(rel), text) {
            return;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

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
    fn write_file_replaces_content_and_leaves_no_temp_file() {
        let t = tree();
        let f = t.path().join("src/main.py");
        write_file(&f, "x = 2\n").unwrap();
        assert_eq!(fs::read_to_string(&f).unwrap(), "x = 2\n");
        assert!(!t.path().join("src/.main.py.loom-save").exists());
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
