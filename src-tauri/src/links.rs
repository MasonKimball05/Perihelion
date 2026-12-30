//! `perihelion://` links, so other apps (Umbra, a script) can open a file or folder
//! in the Perihelion that's already running:
//!
//!   perihelion://open?path=/absolute/path&line=12&col=5
//!   perihelion://errors?list={"folder":"/absolute/path","title":"npm test","items":[
//!     {"path":"src/a.ts","line":12,"col":5,"message":"…","kind":"error"}]}
//!
//! The second (its JSON percent-encoded) lists places in the Problems panel.
//!
//! Any website can send one too, so a link only ever *opens*: there's no way
//! to run a command with it, and the page asks before opening a folder you
//! haven't opened in Perihelion before (src/links.ts), because opening a folder
//! starts Git and language servers in it.
//!
//! Which window gets it: the one whose folder holds the file (or is the
//! folder), else one with no folder open, else a new one. A page collects its
//! links with `links_take`, so none is lost while a window is still starting.
//! macOS only: Windows would start a second Perihelion for each link.

use crate::platform;
use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager, State};

#[derive(Clone, Debug, Default, PartialEq, Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Link {
    path: String,
    is_dir: bool,
    /// The folder to open for it when no window has one: a folder itself, or a file's repo (else its folder).
    folder: String,
    line: Option<u32>,
    col: Option<u32>,
    /// Places to list. `path` is then only what the window's folder should hold.
    errors: Option<ErrorList>,
    /// Why the link can't be opened. Nothing else is set then.
    error: Option<String>,
}

/// What a failed command complained about, sent by the terminal it ran in.
#[derive(Clone, Debug, Default, PartialEq, Serialize, serde::Deserialize)]
#[serde(default)]
pub struct ErrorList {
    #[serde(skip_serializing)]
    folder: String,
    title: String,
    items: Vec<ErrorItem>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Hash, Serialize, serde::Deserialize)]
#[serde(default)]
pub struct ErrorItem {
    path: String,
    line: u32,
    col: Option<u32>,
    message: String,
    /// "error" or "warning".
    kind: String,
}

/// From when this was called Loom: an Umbra or a script from then still sends these.
const OLD_SCHEME: &str = "loom";

const MOST_ITEMS: usize = 200;
const MOST_TEXT: usize = 300;

#[derive(Default)]
struct Inner {
    /// Links waiting for each window's page to take them.
    waiting: HashMap<String, Vec<Link>>,
    /// The folder each started window has open.
    folders: HashMap<String, Option<String>>,
}

#[derive(Default)]
pub struct Links(Mutex<Inner>);

impl Links {
    pub fn forget(&self, window: &str) {
        let mut l = self.0.lock().unwrap();
        l.waiting.remove(window);
        l.folders.remove(window);
    }
}

/// "%20" → " ". "+" stays "+": this isn't a web form, and folders are called things like c++.
fn percent_decode(s: &str) -> Option<String> {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' {
            let hex = b.get(i + 1..i + 3).filter(|h| h.iter().all(u8::is_ascii_hexdigit))?;
            out.push(u8::from_str_radix(std::str::from_utf8(hex).ok()?, 16).ok()?);
            i += 3;
        } else {
            out.push(b[i]);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}

/// Everything but letters, digits and `-._~/` as %XX, so any reader agrees on it.
pub fn percent_encode(s: &str) -> String {
    s.bytes()
        .map(|c| match c {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'.' | b'_' | b'~' | b'/' => (c as char).to_string(),
            _ => format!("%{c:02X}"),
        })
        .collect()
}

fn is_link(url: &tauri::Url, what: &str) -> bool {
    matches!(url.scheme(), "perihelion" | OLD_SCHEME) && url.host_str() == Some(what) && matches!(url.path(), "" | "/")
}

fn value(url: &tauri::Url, name: &str) -> Option<String> {
    let pair = url.query()?.split('&').find_map(|p| p.split_once('=').filter(|(k, _)| *k == name))?;
    percent_decode(pair.1)
}

/// The path, line and column a link asks for. Anything else in it is ignored.
fn parse(url: &tauri::Url) -> Result<(PathBuf, Option<u32>, Option<u32>), String> {
    if !is_link(url, "open") {
        return Err("Perihelion doesn't know that kind of link.".into());
    }
    let get = |name| value(url, name);
    let path = PathBuf::from(get("path").unwrap_or_default());
    if !path.is_absolute() || path.as_os_str().to_string_lossy().contains('\0') {
        return Err("That link has no full path to open.".into());
    }
    let number = |name| get(name).and_then(|n| n.parse::<u32>().ok()).filter(|n| *n > 0);
    let line = number("line");
    Ok((path, line, line.and(number("col"))))
}

/// One line of plain text: no control characters, nor ones that hide or reorder what's around them.
fn plain(text: &str) -> String {
    let text: String = text
        .chars()
        .map(|c| if c.is_whitespace() { ' ' } else { c })
        .filter(|c| !c.is_control() && !matches!(c, '\u{200b}'..='\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2060}'..='\u{2069}' | '\u{feff}'))
        .collect();
    let text = text.trim();
    match text.char_indices().nth(MOST_TEXT) {
        Some((end, _)) => format!("{}…", &text[..end]),
        None => text.into(),
    }
}

/// The repo around a path, or the path itself if it is one.
fn repo_of(path: &Path) -> Option<&Path> {
    path.ancestors().find(|d| d.join(".git").exists())
}

/// A list of places: the ones whose files are here, once each.
fn resolve_errors(url: &tauri::Url) -> Result<Link, String> {
    let list: ErrorList = value(url, "list").and_then(|l| serde_json::from_str(&l).ok()).ok_or("Perihelion can't read that list of errors.")?;
    let asked = Path::new(&list.folder);
    if !asked.is_absolute() {
        return Err("That list of errors has no full path to its folder.".into());
    }
    let folder = std::fs::canonicalize(asked).ok().filter(|f| f.is_dir()).ok_or_else(|| format!("There's no folder at {}.", plain(&list.folder)))?;
    let mut seen = HashSet::new();
    let mut files = Vec::new();
    let mut items = Vec::new();
    for item in list.items.into_iter().take(MOST_ITEMS).filter(|i| i.line > 0) {
        // `join` takes an absolute path as it is.
        let Some(path) = std::fs::canonicalize(folder.join(&item.path)).ok().filter(|p| p.is_file()) else { continue };
        let item = ErrorItem {
            path: platform::web_path(&path),
            line: item.line,
            col: item.col.filter(|c| *c > 0),
            message: plain(&item.message),
            kind: if item.kind == "warning" { "warning" } else { "error" }.into(),
        };
        if seen.insert(item.clone()) {
            files.push(path);
            items.push(item);
        }
    }
    let first = files.first().ok_or("None of the files in that list of errors are here.")?;
    // A shell can sit somewhere broad, such as your home folder, so a repo wins over it.
    let (path, open) = match (repo_of(&folder), repo_of(first)) {
        (Some(repo), _) => (folder.as_path(), repo),
        (None, Some(repo)) => (first.as_path(), repo),
        (None, None) => (folder.as_path(), folder.as_path()),
    };
    let errors = Some(ErrorList { folder: String::new(), title: plain(&list.title), items });
    Ok(Link { path: platform::web_path(path), folder: platform::web_path(open), errors, ..Default::default() })
}

fn resolve(url: &tauri::Url) -> Result<Link, String> {
    if is_link(url, "errors") {
        return resolve_errors(url);
    }
    let (asked, line, col) = parse(url)?;
    let path = std::fs::canonicalize(&asked).map_err(|_| format!("There's nothing at {}.", asked.display()))?;
    let is_dir = path.is_dir();
    if !is_dir && !path.is_file() {
        return Err(format!("{} isn't a file or folder.", asked.display()));
    }
    let parent = path.parent().unwrap_or(&path);
    let folder = if is_dir { path.as_path() } else { path.ancestors().skip(1).find(|d| d.join(".git").exists()).unwrap_or(parent) };
    let (line, col) = if is_dir { (None, None) } else { (line, col) };
    Ok(Link { folder: platform::web_path(folder), path: platform::web_path(&path), is_dir, line, col, errors: None, error: None })
}

/// The window that already has this open, and the link's path as that window spells it.
fn window_for(folders: &HashMap<String, Option<String>>, link: &Link) -> Option<(String, String)> {
    let path = Path::new(&link.path);
    folders
        .iter()
        .filter_map(|(window, folder)| {
            let folder = folder.as_deref()?;
            // The window may know its folder through a symlink.
            let real = std::fs::canonicalize(folder).ok()?;
            let inside = path.strip_prefix(&real).ok()?;
            if link.is_dir {
                return inside.as_os_str().is_empty().then(|| (real, window.clone(), folder.to_string()));
            }
            let path = if inside.as_os_str().is_empty() { PathBuf::from(folder) } else { Path::new(folder).join(inside) };
            Some((real, window.clone(), platform::web_path(path)))
        })
        .max_by_key(|(real, ..)| real.components().count())
        .map(|(_, window, path)| (window, path))
}

fn hand_over(app: &AppHandle, window: &str, link: Link) {
    app.state::<Links>().0.lock().unwrap().waiting.entry(window.into()).or_default().push(link);
    let _ = app.emit_to(window, "links-waiting", ());
    if let Some(w) = app.get_window(window) {
        let _ = w.unminimize();
        let _ = w.set_focus();
    }
}

fn open_in_new_window(app: &AppHandle, link: Link) -> Result<(), String> {
    let window = crate::next_window();
    app.state::<Links>().0.lock().unwrap().waiting.entry(window.clone()).or_default().push(link);
    crate::create_window(app, &window, None).inspect_err(|_| app.state::<Links>().forget(&window))
}

/// macOS sent us links (`RunEvent::Opened`), maybe before the first window has started.
pub fn opened(app: &AppHandle, urls: &[tauri::Url]) {
    for url in urls {
        let mut link = resolve(url).unwrap_or_else(|e| Link { error: Some(e), ..Default::default() });
        let folders = app.state::<Links>().0.lock().unwrap().folders.clone();
        let window = if folders.is_empty() {
            Some("main".to_string()) // still starting: its page takes the link when it's ready
        } else if link.error.is_some() {
            folders.keys().next().cloned()
        } else if let Some((window, path)) = window_for(&folders, &link) {
            link.path = path;
            Some(window)
        } else {
            folders.iter().find(|(_, folder)| folder.is_none()).map(|(w, _)| w.clone())
        };
        match window {
            Some(w) => hand_over(app, &w, link),
            None => {
                if let Err(e) = open_in_new_window(app, link) {
                    eprintln!("Couldn't open a window for a link: {e}");
                }
            }
        }
    }
}

/// The links waiting for this window.
#[tauri::command]
pub fn links_take(window: tauri::Webview, links: State<Links>) -> Vec<Link> {
    links.0.lock().unwrap().waiting.remove(window.label()).unwrap_or_default()
}

/// The page says which folder it has open (null for none), so links find it.
#[tauri::command]
pub fn links_folder(window: tauri::Webview, links: State<Links>, folder: Option<String>) {
    links.0.lock().unwrap().folders.insert(window.label().into(), folder);
}

/// For a link this window can't take without losing the folder it has open.
#[tauri::command]
pub fn links_new_window(app: AppHandle, link: Link) -> Result<(), String> {
    open_in_new_window(&app, link)
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    fn parsed(s: &str) -> Result<(String, Option<u32>, Option<u32>), String> {
        parse(&s.parse().unwrap()).map(|(p, l, c)| (p.to_string_lossy().into_owned(), l, c))
    }

    #[test]
    fn reads_a_path_line_and_column() {
        assert_eq!(parsed("perihelion://open?path=/a/b.py&line=12&col=5"), Ok(("/a/b.py".into(), Some(12), Some(5))));
        assert_eq!(parsed("perihelion://open?line=3&path=/a/b.py"), Ok(("/a/b.py".into(), Some(3), None)));
        assert_eq!(parsed("perihelion://open/?path=/a"), Ok(("/a".into(), None, None)));
        assert_eq!(parsed("loom://open?path=/a/b.py&line=12"), Ok(("/a/b.py".into(), Some(12), None)));
        assert_eq!(parsed("perihelion://open?path=/a&line=0&col=x"), Ok(("/a".into(), None, None)));
    }

    #[test]
    fn odd_names_survive_the_trip() {
        for name in ["/a/c++/main.cpp", "/a/b c&d=e#f?g%20h.py", "/a/ünï/文件.py"] {
            assert_eq!(parsed(&format!("perihelion://open?path={}", percent_encode(name))).unwrap().0, name);
        }
        assert_eq!(parsed("perihelion://open?path=/a/c++/x").unwrap().0, "/a/c++/x");
    }

    #[test]
    fn refuses_anything_but_opening_a_full_path() {
        for bad in ["perihelion://run?path=/a", "perihelion://open/x?path=/a", "perihelion://open", "perihelion://open?path=a/b", "perihelion://open?path=homebase://pc/x", "perihelion://open?path=/a%00b", "perihelion://open?path=/a%zz", "perihelion://open?command=repos.dashboard", "http://open?path=/a"] {
            assert!(parsed(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn lists_errors_in_files_that_are_here() {
        let dir = tempfile::tempdir().unwrap();
        let top = std::fs::canonicalize(dir.path()).unwrap();
        let root = top.join("proj c++");
        std::fs::create_dir_all(root.join(".git")).unwrap();
        std::fs::create_dir_all(root.join("src")).unwrap();
        std::fs::write(root.join("src/a.py"), "").unwrap();
        let s = |p: &Path| p.to_string_lossy().into_owned();
        let send = |v: serde_json::Value| resolve(&format!("perihelion://errors?list={}", percent_encode(&v.to_string())).parse().unwrap());
        let a = serde_json::json!({"path": "a.py", "line": 3, "col": 0, "message": " bad\n\u{1b}[31m\u{202e}name ", "kind": "fatal"});

        let link = send(serde_json::json!({"folder": s(&root.join("src")), "title": "npm test", "items": [
            a, a, {"path": "gone.py", "line": 1}, {"path": "a.py", "line": 0}, {"path": ".", "line": 1},
            {"path": s(&root.join("src/a.py")), "line": 9, "col": 2, "message": "é".repeat(400), "kind": "warning"},
        ]})).unwrap();
        assert_eq!((link.path.clone(), link.folder.clone(), link.is_dir), (s(&root.join("src")), s(&root), false));
        let list = link.errors.clone().unwrap();
        assert_eq!((list.title.as_str(), list.items.len()), ("npm test", 2));
        assert_eq!(list.items[0], ErrorItem { path: s(&root.join("src/a.py")), line: 3, col: None, message: "bad [31mname".into(), kind: "error".into() });
        assert_eq!((list.items[1].kind.as_str(), list.items[1].col, list.items[1].message.chars().count()), ("warning", Some(2), MOST_TEXT + 1));
        // Any window around it takes it, also one on that very folder.
        let open = HashMap::from([("main".to_string(), Some(s(&root)))]);
        assert_eq!(window_for(&open, &link), Some(("main".into(), s(&root.join("src")))));
        let open = HashMap::from([("main".to_string(), Some(s(&root.join("src"))))]);
        assert_eq!(window_for(&open, &link), Some(("main".into(), s(&root.join("src")))));

        // From a folder that's no repo, the first file's repo is the one to open.
        let link = send(serde_json::json!({"folder": s(&top), "items": [{"path": "proj c++/src/a.py", "line": 1}]})).unwrap();
        assert_eq!((link.path, link.folder), (s(&root.join("src/a.py")), s(&root)));

        for bad in [
            serde_json::json!({"folder": s(&root), "items": []}),
            serde_json::json!({"folder": s(&root), "items": [{"path": "gone.py", "line": 1}]}),
            serde_json::json!({"folder": "src", "items": [{"path": "a.py", "line": 1}]}),
            serde_json::json!({"folder": s(&root.join("gone")), "items": [{"path": s(&root.join("src/a.py")), "line": 1}]}),
            serde_json::json!([1]),
        ] {
            assert!(send(bad.clone()).is_err(), "{bad}");
        }
    }

    #[test]
    fn finds_the_window_with_the_folder() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("proj");
        std::fs::create_dir_all(root.join("sub/.git")).unwrap();
        std::fs::write(root.join("sub/a.py"), "").unwrap();
        std::os::unix::fs::symlink(&root, dir.path().join("alias")).unwrap();
        let link = |p: PathBuf| resolve(&format!("perihelion://open?path={}&line=2", percent_encode(p.to_str().unwrap())).parse().unwrap());
        let file = link(root.join("sub/a.py")).unwrap();
        assert!(file.folder.ends_with("/proj/sub") && file.line == Some(2));

        let s = |p: PathBuf| Some(p.to_string_lossy().into_owned());
        let alias = dir.path().join("alias");
        let mut open = HashMap::from([("main".to_string(), s(alias.clone())), ("main-1".into(), None), ("main-2".into(), s("/nope".into()))]);
        assert_eq!(window_for(&open, &file), Some(("main".into(), alias.join("sub/a.py").to_string_lossy().into_owned())));
        // The closest folder wins.
        open.insert("main-3".into(), s(root.join("sub")));
        assert_eq!(window_for(&open, &file).unwrap().0, "main-3");
        // A folder needs a window on exactly that folder.
        open.remove("main-3");
        assert_eq!(window_for(&open, &link(root.join("sub")).unwrap()), None);
        assert_eq!(window_for(&open, &link(root.clone()).unwrap()).unwrap().0, "main");
        assert!(link(root.join("gone.py")).is_err());
    }
}
