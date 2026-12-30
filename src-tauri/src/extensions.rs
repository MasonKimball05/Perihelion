//! VS Code extensions from Open VSX (https://open-vsx.org), declarative parts only.
//!
//! Perihelion never runs extension code. Installing one downloads its .vsix (a zip)
//! and copies out only the files a feature asks for; everything else in the
//! archive, JavaScript included, is never even unpacked.
//!
//! The pieces, from the bottom up, so each feature reuses the same checks:
//!
//!   metadata()        an extension's latest version (optionally for one platform)
//!   download_vsix()   the .vsix bytes, from open-vsx.org only, with a size cap
//!   Vsix              reads package.json and extracts chosen paths (no escaping
//!                     the archive, size caps, executable bits kept)
//!   write_extension() swaps the files into ~/.perihelion/extensions/<publisher>.<name>/
//!                     next to a perihelion-extension.json manifest
//!
//! Colour themes (the first feature) are built on top: theme_files() picks
//! the files listed under `contributes.themes` plus anything they include,
//! and the TypeScript side (src/modules/extensions/) converts them.
//! Snippets (the second) work the same way: snippet_files() takes the JSON
//! files under `contributes.snippets`, and src/snippets/ reads them.
//!
//! Layout on disk:
//!
//!   ~/.perihelion/extensions/<publisher>.<name>/
//!     perihelion-extension.json        what we installed (written by Perihelion, not the extension)
//!     themes/dracula.json        extracted files, at their paths inside the extension
//!
//! The network goes through here rather than `fetch` in the webview so the
//! CSP can keep `connect-src` to Perihelion itself.

use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;
use std::io::{Cursor, Read};
use std::path::{Component, Path, PathBuf};
use std::sync::LazyLock;
use std::time::Duration;

const REGISTRY: &str = "https://open-vsx.org/api";
/// The biggest theme .vsix we'll download. Theme extensions are usually well under 1 MB.
pub const MAX_THEME_VSIX: u64 = 50 * 1024 * 1024;
const MAX_JSON: u64 = 4 * 1024 * 1024;
const MAX_THEME_FILES: usize = 64;
const MAX_THEME_TOTAL: u64 = 20 * 1024 * 1024;
pub const MANIFEST: &str = "perihelion-extension.json";

// ---------------- the registry ----------------

fn agent() -> ureq::Agent {
    ureq::Agent::config_builder()
        .timeout_global(Some(Duration::from_secs(300)))
        .user_agent(concat!("Perihelion/", env!("CARGO_PKG_VERSION")))
        .build()
        .into()
}

fn get(url: &str, limit: u64) -> Result<Vec<u8>, String> {
    let mut res = agent().get(url).call().map_err(|e| format!("{url}: {e}"))?;
    res.body_mut()
        .with_config()
        .limit(limit)
        .read_to_vec()
        .map_err(|e| format!("{url}: {e} (limit {} MB)", limit / 1024 / 1024))
}

fn get_json(url: &str) -> Result<Value, String> {
    serde_json::from_slice(&get(url, MAX_JSON)?).map_err(|e| format!("{url}: {e}"))
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SearchResult {
    pub namespace: String,
    pub name: String,
    pub display_name: String,
    pub description: String,
    pub version: String,
    pub download_count: u64,
}

fn str_field(v: &Value, key: &str) -> String {
    v.get(key).and_then(Value::as_str).unwrap_or_default().to_string()
}

/// File-icon themes share the "Themes" category but have no colours for Perihelion.
fn is_icon_theme(r: &SearchResult) -> bool {
    let n = format!("{} {}", r.name, r.display_name).to_lowercase();
    n.contains("icon")
}

fn parse_search(v: &Value, query: &str) -> Vec<SearchResult> {
    let want_icons = query.to_lowercase().contains("icon");
    let list = v.get("extensions").and_then(Value::as_array).cloned().unwrap_or_default();
    list.iter()
        .filter(|e| !e.get("deprecated").and_then(Value::as_bool).unwrap_or(false))
        .map(|e| SearchResult {
            namespace: str_field(e, "namespace"),
            name: str_field(e, "name"),
            display_name: Some(str_field(e, "displayName")).filter(|s| !s.is_empty()).unwrap_or_else(|| str_field(e, "name")),
            description: str_field(e, "description"),
            version: str_field(e, "version"),
            download_count: e.get("downloadCount").and_then(Value::as_u64).unwrap_or(0),
        })
        .filter(|r| valid_part(&r.namespace) && valid_part(&r.name))
        .filter(|r| want_icons || !is_icon_theme(r))
        .collect()
}

/// Open VSX categories Perihelion can install from.
pub fn valid_category(c: &str) -> bool {
    matches!(c, "Themes" | "Snippets")
}

/// Extensions in `category` ("Themes" or "Snippets") matching `query`, most downloaded first.
pub fn search(query: &str, category: &str) -> Result<Vec<SearchResult>, String> {
    if !valid_category(category) {
        return Err(format!("unknown category {category:?}"));
    }
    let mut res = agent()
        .get(&format!("{REGISTRY}/-/search"))
        .query("query", query.trim())
        .query("category", category)
        .query("size", "40")
        .query("sortBy", if query.trim().is_empty() { "downloadCount" } else { "relevance" })
        .query("sortOrder", "desc")
        .call()
        .map_err(|e| format!("Open VSX search failed: {e}"))?;
    let body = res.body_mut().with_config().limit(MAX_JSON).read_to_vec().map_err(|e| e.to_string())?;
    let v: Value = serde_json::from_slice(&body).map_err(|e| e.to_string())?;
    Ok(parse_search(&v, query))
}

/// What Open VSX says about an extension's latest version.
#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ExtensionMeta {
    pub publisher: String,
    pub name: String,
    pub display_name: String,
    pub description: String,
    pub version: String,
    /// "universal" for most extensions; "darwin-arm64" etc. for ones that ship binaries.
    pub target_platform: String,
    pub download_url: String,
}

fn parse_meta(v: &Value, publisher: &str, name: &str) -> Result<ExtensionMeta, String> {
    if let Some(e) = v.get("error").and_then(Value::as_str) {
        return Err(e.to_string());
    }
    let download_url = v.pointer("/files/download").and_then(Value::as_str).ok_or("Open VSX gave no download link")?;
    // Only ever download from the registry itself.
    if !download_url.starts_with("https://open-vsx.org/") {
        return Err(format!("unexpected download location: {download_url}"));
    }
    Ok(ExtensionMeta {
        publisher: publisher.into(),
        name: name.into(),
        display_name: Some(str_field(v, "displayName")).filter(|s| !s.is_empty()).unwrap_or_else(|| name.into()),
        description: str_field(v, "description"),
        version: str_field(v, "version"),
        target_platform: Some(str_field(v, "targetPlatform")).filter(|s| !s.is_empty()).unwrap_or_else(|| "universal".into()),
        download_url: download_url.into(),
    })
}

/// A valid Open VSX target platform: "darwin-arm64", "linux-x64", "universal"...
fn valid_platform(p: &str) -> bool {
    !p.is_empty() && p.len() <= 32 && p.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
}

/// The latest version of `publisher.name`. Extensions that bundle native
/// binaries (rust-analyzer, Ruff) publish one .vsix per platform: pass e.g.
/// `Some("darwin-arm64")` to get that one. See [`current_platform`].
pub fn metadata(publisher: &str, name: &str, target_platform: Option<&str>) -> Result<ExtensionMeta, String> {
    if !valid_part(publisher) || !valid_part(name) {
        return Err(format!("not a valid extension: {publisher}.{name}"));
    }
    let url = match target_platform {
        Some(p) if !valid_platform(p) => return Err(format!("not a valid target platform: {p:?}")),
        Some(p) => format!("{REGISTRY}/{publisher}/{name}/{p}"),
        None => format!("{REGISTRY}/{publisher}/{name}"),
    };
    parse_meta(&get_json(&url)?, publisher, name)
}

/// This machine's Open VSX platform name, e.g. "darwin-arm64".
pub fn current_platform() -> String {
    let os = match std::env::consts::OS {
        "macos" => "darwin",
        "windows" => "win32",
        other => other,
    };
    let arch = match std::env::consts::ARCH {
        "aarch64" => "arm64",
        "x86_64" => "x64",
        "arm" => "armhf",
        other => other,
    };
    format!("{os}-{arch}")
}

/// Downloads the .vsix `meta` points at, refusing anything over `max_bytes`.
pub fn download_vsix(meta: &ExtensionMeta, max_bytes: u64) -> Result<Vec<u8>, String> {
    if !meta.download_url.starts_with("https://open-vsx.org/") {
        return Err(format!("unexpected download location: {}", meta.download_url));
    }
    get(&meta.download_url, max_bytes)
}

// ---------------- validation ----------------

/// A publisher or extension name: letters, digits, `-`, `_`, `.` and not
/// starting with a dot, so it can't be `..` or hide a path separator.
pub fn valid_part(s: &str) -> bool {
    !s.is_empty() && s.len() <= 128 && !s.starts_with('.') && s.chars().all(|c| c.is_ascii_alphanumeric() || "-_.".contains(c))
}

/// `<publisher>.<name>`, the folder name under ~/.perihelion/extensions.
pub fn valid_id(id: &str) -> bool {
    id.split_once('.').is_some_and(|(ns, name)| valid_part(ns) && valid_part(name))
}

/// Resolves `rel` (from package.json or an `include`, relative to the folder
/// `from_dir`, itself relative to the extension root) to a clean relative path
/// inside the extension. `None` if it is absolute or climbs out with `..`.
pub fn resolve(from_dir: &str, rel: &str) -> Option<String> {
    if rel.contains('\\') || rel.contains('\0') || rel.starts_with('/') {
        return None;
    }
    let mut parts: Vec<&str> = from_dir.split('/').filter(|p| !p.is_empty() && *p != ".").collect();
    for p in rel.split('/') {
        match p {
            "" | "." => {}
            ".." => {
                parts.pop()?;
            }
            p => parts.push(p),
        }
    }
    (!parts.is_empty()).then(|| parts.join("/"))
}

fn dir_of(path: &str) -> &str {
    path.rsplit_once('/').map(|(d, _)| d).unwrap_or("")
}

/// Only plain components: belt and braces on top of `resolve`.
fn safe_join(base: &Path, rel: &str) -> Result<PathBuf, String> {
    let rel = Path::new(rel);
    if rel.components().all(|c| matches!(c, Component::Normal(_))) {
        Ok(base.join(rel))
    } else {
        Err(format!("unsafe path in extension: {}", rel.display()))
    }
}

// ---------------- reading a .vsix ----------------

/// One file taken out of a .vsix.
#[derive(Debug, Clone)]
pub struct ExtractedFile {
    /// Relative to the extension root (the archive's `extension/` folder).
    pub path: String,
    pub bytes: Vec<u8>,
    /// Whether the archive marks it executable (a bundled server binary, say).
    pub executable: bool,
}

/// An opened .vsix. Paths are always relative to the extension root; the
/// archive's own `extension/` prefix is added here.
pub struct Vsix {
    zip: zip::ZipArchive<Cursor<Vec<u8>>>,
}

impl Vsix {
    pub fn open(bytes: Vec<u8>) -> Result<Self, String> {
        Ok(Self { zip: zip::ZipArchive::new(Cursor::new(bytes)).map_err(|e| format!("not a valid .vsix: {e}"))? })
    }

    /// Every file path in the extension (directories left out).
    pub fn paths(&self) -> Vec<String> {
        self.zip
            .file_names()
            .filter_map(|n| n.ok()?.strip_prefix("extension/").map(String::from))
            .filter(|n| !n.is_empty() && !n.ends_with('/'))
            .collect()
    }

    /// One file, or `None` if it isn't there. Refuses to read past `limit`
    /// bytes however big the entry claims (or doesn't claim) to be.
    pub fn read(&mut self, path: &str, limit: u64) -> Result<Option<ExtractedFile>, String> {
        let path = resolve("", path).ok_or_else(|| format!("path escapes the extension: {path:?}"))?;
        let mut f = match self.zip.by_name(&format!("extension/{path}")) {
            Ok(f) => f,
            Err(zip::result::ZipError::FileNotFound) => return Ok(None),
            Err(e) => return Err(e.to_string()),
        };
        if f.is_dir() {
            return Ok(None);
        }
        let executable = f.unix_mode().is_some_and(|m| m & 0o111 != 0);
        let mut bytes = Vec::new();
        (&mut f).take(limit + 1).read_to_end(&mut bytes).map_err(|e| e.to_string())?;
        if bytes.len() as u64 > limit {
            return Err(format!("{path} is larger than {} MB", limit / 1024 / 1024));
        }
        Ok(Some(ExtractedFile { path, bytes, executable }))
    }

    /// The files at `paths`; a path ending in "/" takes everything under that
    /// folder. Missing files are an error. `max_file` caps each file and
    /// `max_total` all of them together.
    pub fn extract(&mut self, paths: &[&str], max_file: u64, max_total: u64) -> Result<Vec<ExtractedFile>, String> {
        let all = self.paths();
        let mut wanted: Vec<String> = Vec::new();
        for p in paths {
            if let Some(dir) = p.strip_suffix('/') {
                let dir = resolve("", dir).ok_or_else(|| format!("path escapes the extension: {p:?}"))?;
                wanted.extend(all.iter().filter(|f| f.starts_with(&format!("{dir}/"))).cloned());
            } else {
                wanted.push(resolve("", p).ok_or_else(|| format!("path escapes the extension: {p:?}"))?);
            }
        }
        wanted.sort();
        wanted.dedup();
        let mut out = Vec::new();
        let mut total = 0u64;
        for p in wanted {
            let f = self.read(&p, max_file)?.ok_or_else(|| format!("{p} isn't in the extension"))?;
            total += f.bytes.len() as u64;
            if total > max_total {
                return Err(format!("the files are larger than {} MB together", max_total / 1024 / 1024));
            }
            out.push(f);
        }
        Ok(out)
    }

    /// `extension/package.json`, with "%key%" strings filled in from package.nls.json.
    pub fn package_json(&mut self) -> Result<Value, String> {
        let pkg = self.read("package.json", MAX_JSON)?.ok_or("the .vsix has no extension/package.json")?;
        let mut pkg: Value = serde_json::from_slice(&pkg.bytes).map_err(|e| format!("package.json: {e}"))?;
        if let Some(nls) = self.read("package.nls.json", MAX_JSON)?.and_then(|f| serde_json::from_slice::<Value>(&f.bytes).ok()) {
            localize_all(&mut pkg, &nls);
        }
        Ok(pkg)
    }
}

/// VS Code lets package.json say "%themeLabel%" and keep the text in package.nls.json.
fn localize(s: &str, nls: &Value) -> Option<String> {
    let v = nls.get(s.strip_prefix('%')?.strip_suffix('%')?)?;
    v.as_str().or_else(|| v.get("message").and_then(Value::as_str)).map(String::from)
}

fn localize_all(v: &mut Value, nls: &Value) {
    match v {
        Value::String(s) => {
            if let Some(t) = localize(s, nls) {
                *s = t;
            }
        }
        Value::Array(a) => a.iter_mut().for_each(|x| localize_all(x, nls)),
        Value::Object(o) => o.values_mut().for_each(|x| localize_all(x, nls)),
        _ => {}
    }
}

// ---------------- the install folder ----------------

#[derive(Serialize, Deserialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ThemeEntry {
    pub label: String,
    /// "vs" (light), "vs-dark", "hc-black" or "hc-light".
    pub ui_theme: String,
    /// The theme file, relative to the extension root.
    pub path: String,
}

/// perihelion-extension.json: what Perihelion installed. Feature-specific parts are
/// optional fields, so one extension folder can serve several features.
#[derive(Serialize, Deserialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Manifest {
    pub id: String,
    pub publisher: String,
    pub name: String,
    pub display_name: String,
    pub description: String,
    pub version: String,
    #[serde(default = "universal")]
    pub target_platform: String,
    /// Every file we extracted, relative to the extension folder.
    pub files: Vec<String>,
    /// Colour themes it contributes (empty if none).
    #[serde(default)]
    pub themes: Vec<ThemeEntry>,
    /// Snippet files it contributes (empty if none).
    #[serde(default)]
    pub snippets: Vec<SnippetEntry>,
    /// The language-server catalog entry it was installed for (see language_servers.rs).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub language_server: Option<String>,
}

fn universal() -> String {
    "universal".into()
}

impl Manifest {
    pub fn new(meta: &ExtensionMeta, files: &[ExtractedFile]) -> Self {
        Manifest {
            id: format!("{}.{}", meta.publisher, meta.name),
            publisher: meta.publisher.clone(),
            name: meta.name.clone(),
            display_name: meta.display_name.clone(),
            description: meta.description.clone(),
            version: meta.version.clone(),
            target_platform: meta.target_platform.clone(),
            files: files.iter().map(|f| f.path.clone()).collect(),
            themes: Vec::new(),
            snippets: Vec::new(),
            language_server: None,
        }
    }
}

/// ~/.perihelion/extensions
pub fn extensions_dir() -> PathBuf {
    crate::old_name::data_dir().join("extensions")
}

/// ~/.perihelion/extensions/<id>, checking the id first.
pub fn extension_dir(root: &Path, id: &str) -> Result<PathBuf, String> {
    if valid_id(id) {
        Ok(root.join(id))
    } else {
        Err(format!("not a valid extension id: {id:?}"))
    }
}

pub fn read_manifest(dir: &Path) -> Option<Manifest> {
    serde_json::from_slice(&std::fs::read(dir.join(MANIFEST)).ok()?).ok()
}

/// Writes `files` and the manifest into a scratch folder first and swaps it
/// in, so a failed install never leaves half an extension (or wipes the
/// working older version). Executable files get 0755, the rest 0644.
pub fn write_extension(root: &Path, manifest: &Manifest, files: &[ExtractedFile]) -> Result<PathBuf, String> {
    let dest = extension_dir(root, &manifest.id)?;
    let err = |e: std::io::Error| e.to_string();
    std::fs::create_dir_all(root).map_err(err)?;
    let tmp = root.join(format!(".installing-{}", manifest.id));
    let _ = std::fs::remove_dir_all(&tmp);
    std::fs::create_dir_all(&tmp).map_err(err)?;
    for f in files {
        let path = safe_join(&tmp, &f.path)?;
        std::fs::create_dir_all(path.parent().unwrap()).map_err(err)?;
        std::fs::write(&path, &f.bytes).map_err(err)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = if f.executable { 0o755 } else { 0o644 };
            std::fs::set_permissions(&path, std::fs::Permissions::from_mode(mode)).map_err(err)?;
        }
    }
    std::fs::write(tmp.join(MANIFEST), serde_json::to_vec_pretty(manifest).unwrap()).map_err(err)?;
    let _ = std::fs::remove_dir_all(&dest);
    std::fs::rename(&tmp, &dest).map_err(err)?;
    Ok(dest)
}

pub fn uninstall_from(root: &Path, id: &str) -> Result<(), String> {
    std::fs::remove_dir_all(extension_dir(root, id)?).map_err(|e| e.to_string())
}

// ---------------- colour themes ----------------

/// A theme can pull in other files: `"include": "./base.json"` (a base theme)
/// or `"tokenColors": "./syntax.json"` (its syntax colours kept separately).
static INCLUDE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r#""(?:include|tokenColors)"\s*:\s*"([^"]+)""#).unwrap());

/// The colour themes in a .vsix and the files they need (each theme file
/// plus whatever it includes). JSON only: .tmTheme (XML) themes are dropped.
pub fn theme_files(vsix: &mut Vsix, fallback_label: &str) -> Result<(Vec<ThemeEntry>, Vec<ExtractedFile>), String> {
    let pkg = vsix.package_json()?;
    let mut themes = Vec::new();
    for t in pkg.pointer("/contributes/themes").and_then(Value::as_array).into_iter().flatten() {
        let Some(path) = t.get("path").and_then(Value::as_str).and_then(|p| resolve("", p)) else { continue };
        let label = t.get("label").or_else(|| t.get("id")).and_then(Value::as_str).unwrap_or(fallback_label).to_string();
        let ui_theme = t.get("uiTheme").and_then(Value::as_str).unwrap_or("vs-dark").to_string();
        themes.push(ThemeEntry { label, ui_theme, path });
    }
    if themes.is_empty() {
        return Err("this extension doesn't contribute any colour themes".into());
    }

    let mut files: Vec<ExtractedFile> = Vec::new();
    let mut queue: Vec<String> = themes.iter().map(|t| t.path.clone()).collect();
    let mut total = 0u64;
    while let Some(path) = queue.pop() {
        if files.iter().any(|f| f.path == path) {
            continue;
        }
        if files.len() >= MAX_THEME_FILES {
            return Err("too many theme files".into());
        }
        let lower = path.to_ascii_lowercase();
        if !(lower.ends_with(".json") || lower.ends_with(".jsonc")) {
            continue;
        }
        let Some(mut f) = vsix.read(&path, MAX_JSON)? else { continue };
        total += f.bytes.len() as u64;
        if total > MAX_THEME_TOTAL {
            return Err("theme files are too large".into());
        }
        for inc in INCLUDE.captures_iter(&String::from_utf8_lossy(&f.bytes)) {
            queue.push(resolve(dir_of(&path), &inc[1]).ok_or_else(|| format!("{path} includes a file outside the extension"))?);
        }
        f.executable = false; // it's a JSON file whatever the archive says
        files.push(f);
    }
    themes.retain(|t| files.iter().any(|f| f.path == t.path));
    if themes.is_empty() {
        return Err("none of this extension's themes are JSON files Perihelion can read".into());
    }
    Ok((themes, files))
}

// ---------------- snippets ----------------

/// One `contributes.snippets` entry: a JSON file of snippets for a language
/// (or, without one, a `.code-snippets` file whose snippets say their scope).
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
pub struct SnippetEntry {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub language: Option<String>,
    pub path: String,
}

/// The snippet files in a .vsix. Missing or non-JSON files are skipped.
pub fn snippet_files(vsix: &mut Vsix) -> Result<(Vec<SnippetEntry>, Vec<ExtractedFile>), String> {
    let pkg = vsix.package_json()?;
    let mut entries = Vec::new();
    let mut files: Vec<ExtractedFile> = Vec::new();
    let mut total = 0u64;
    for t in pkg.pointer("/contributes/snippets").and_then(Value::as_array).into_iter().flatten() {
        let Some(path) = t.get("path").and_then(Value::as_str).and_then(|p| resolve("", p)) else { continue };
        let lower = path.to_ascii_lowercase();
        if !(lower.ends_with(".json") || lower.ends_with(".jsonc") || lower.ends_with(".code-snippets")) {
            continue;
        }
        let language = t.get("language").and_then(Value::as_str).filter(|l| valid_part(l)).map(String::from);
        if !files.iter().any(|f| f.path == path) {
            if files.len() >= MAX_THEME_FILES {
                return Err("too many snippet files".into());
            }
            let Some(mut f) = vsix.read(&path, MAX_JSON)? else { continue };
            total += f.bytes.len() as u64;
            if total > MAX_THEME_TOTAL {
                return Err("snippet files are too large".into());
            }
            f.executable = false;
            files.push(f);
        }
        entries.push(SnippetEntry { language, path });
    }
    Ok((entries, files))
}

/// The manifest and files an extension installs as: its colour themes and
/// snippets, whichever it has. Writes nothing.
pub fn unpack_extension(bytes: Vec<u8>, meta: &ExtensionMeta) -> Result<(Manifest, Vec<ExtractedFile>), String> {
    let mut vsix = Vsix::open(bytes)?;
    let pkg = vsix.package_json()?;
    let has_themes = pkg.pointer("/contributes/themes").and_then(Value::as_array).is_some_and(|a| !a.is_empty());
    let (themes, mut files) = if has_themes { theme_files(&mut vsix, &meta.name)? } else { (Vec::new(), Vec::new()) };
    let (snippets, snippet_files) = snippet_files(&mut vsix)?;
    if themes.is_empty() && snippets.is_empty() {
        return Err("this extension doesn't contribute any colour themes or snippets Perihelion can use".into());
    }
    for f in snippet_files {
        if !files.iter().any(|x| x.path == f.path) {
            files.push(f);
        }
    }
    let mut manifest = Manifest::new(meta, &files);
    // package.json's own names are what VS Code shows; prefer them over the registry's.
    if let Some(n) = pkg.get("displayName").and_then(Value::as_str) {
        manifest.display_name = n.into();
    }
    manifest.themes = themes;
    manifest.snippets = snippets;
    Ok((manifest, files))
}

/// The manifest and files a theme extension installs as. Writes nothing.
pub fn unpack_themes(vsix: Vec<u8>, meta: &ExtensionMeta) -> Result<(Manifest, Vec<ExtractedFile>), String> {
    unpack_extension(vsix, meta)
}

/// Downloads the latest `publisher.name` and installs its colour themes and snippets under `root`.
pub fn install_themes_into(root: &Path, publisher: &str, name: &str) -> Result<Manifest, String> {
    let meta = metadata(publisher, name, None)?;
    let (manifest, files) = unpack_extension(download_vsix(&meta, MAX_THEME_VSIX)?, &meta)?;
    write_extension(root, &manifest, &files)?;
    Ok(manifest)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Installed {
    #[serde(flatten)]
    pub manifest: Manifest,
    /// Path → text of each theme file (only theme extensions have any).
    pub contents: HashMap<String, String>,
}

pub fn list_in(root: &Path) -> Vec<Installed> {
    let Ok(entries) = std::fs::read_dir(root) else { return Vec::new() };
    let mut out: Vec<Installed> = entries
        .flatten()
        .filter(|e| e.file_name().to_str().is_some_and(valid_id))
        .filter_map(|e| {
            let dir = e.path();
            let manifest = read_manifest(&dir)?;
            let contents = if manifest.themes.is_empty() && manifest.snippets.is_empty() {
                HashMap::new()
            } else {
                let json = |f: &&String| {
                    let l = f.to_ascii_lowercase();
                    l.ends_with(".json") || l.ends_with(".jsonc") || l.ends_with(".code-snippets")
                };
                manifest
                    .files
                    .iter()
                    .filter(json)
                    .filter_map(|f| Some((f.clone(), std::fs::read_to_string(safe_join(&dir, f).ok()?).ok()?)))
                    .collect()
            };
            Some(Installed { manifest, contents })
        })
        .collect();
    out.sort_by_key(|x| x.manifest.display_name.to_lowercase());
    out
}

// ---------------- commands ----------------

async fn blocking<T: Send + 'static>(f: impl FnOnce() -> Result<T, String> + Send + 'static) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(f).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn ext_search(query: String, category: Option<String>) -> Result<Vec<SearchResult>, String> {
    blocking(move || search(&query, category.as_deref().unwrap_or("Themes"))).await
}

#[tauri::command]
pub async fn ext_install(namespace: String, name: String) -> Result<Manifest, String> {
    blocking(move || install_themes_into(&extensions_dir(), &namespace, &name)).await
}

#[tauri::command]
pub async fn ext_list() -> Result<Vec<Installed>, String> {
    blocking(|| Ok(list_in(&extensions_dir()))).await
}

#[tauri::command]
pub async fn ext_uninstall(id: String) -> Result<(), String> {
    blocking(move || uninstall_from(&extensions_dir(), &id)).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    fn vsix(entries: &[(&str, &str)]) -> Vec<u8> {
        vsix_with_modes(&entries.iter().map(|(n, b)| (*n, *b, 0o644)).collect::<Vec<_>>())
    }

    fn vsix_with_modes(entries: &[(&str, &str, u32)]) -> Vec<u8> {
        let mut w = zip::ZipWriter::new(Cursor::new(Vec::new()));
        for (name, body, mode) in entries {
            w.start_file(*name, zip::write::SimpleFileOptions::default().unix_permissions(*mode)).unwrap();
            w.write_all(body.as_bytes()).unwrap();
        }
        w.finish().unwrap().into_inner()
    }

    fn meta(publisher: &str, name: &str) -> ExtensionMeta {
        ExtensionMeta {
            publisher: publisher.into(),
            name: name.into(),
            display_name: name.into(),
            description: String::new(),
            version: "1.0.0".into(),
            target_platform: "universal".into(),
            download_url: "https://open-vsx.org/x.vsix".into(),
        }
    }

    #[test]
    fn installs_snippets_with_or_without_themes() {
        let pkg = r#"{"name":"py","displayName":"Python Snippets","contributes":{"snippets":[
            {"language":"python","path":"./snippets/python.json"},
            {"path":"./snippets/all.code-snippets"},
            {"language":"python","path":"../outside.json"},
            {"language":"python","path":"./snippets/missing.json"},
            {"language":"python","path":"./snippets/run.js"}
        ]}}"#;
        let data = vsix(&[
            ("extension/package.json", pkg),
            ("extension/snippets/python.json", r#"{"main":{"prefix":"main","body":["if __name__ == "__main__":","	$0"]}}"#),
            ("extension/snippets/all.code-snippets", r#"{"todo":{"scope":"python,go","prefix":"todo","body":"TODO: $1"}}"#),
            ("extension/snippets/run.js", "alert(1)"),
        ]);
        let (m, files) = unpack_extension(data, &meta("p", "py")).unwrap();
        assert_eq!(m.display_name, "Python Snippets");
        assert!(m.themes.is_empty());
        assert_eq!(
            m.snippets,
            vec![
                SnippetEntry { language: Some("python".into()), path: "snippets/python.json".into() },
                SnippetEntry { language: None, path: "snippets/all.code-snippets".into() },
            ]
        );
        assert_eq!(files.len(), 2, "no JavaScript, nothing outside, nothing missing");
        let nothing = vsix(&[("extension/package.json", r#"{"name":"x","contributes":{}}"#)]);
        assert!(unpack_extension(nothing, &meta("p", "x")).unwrap_err().contains("themes or snippets"));
        assert!(valid_category("Snippets") && !valid_category("../x"));
    }

    #[test]
    fn resolves_paths_inside_the_extension_only() {
        assert_eq!(resolve("", "./themes/a.json").as_deref(), Some("themes/a.json"));
        assert_eq!(resolve("themes", "./base.json").as_deref(), Some("themes/base.json"));
        assert_eq!(resolve("themes/dark", "../base.json").as_deref(), Some("themes/base.json"));
        for bad in ["../x.json", "/etc/passwd", "themes/../../x", "a\\..\\b", ""] {
            assert_eq!(resolve("", bad), None, "{bad}");
        }
        assert_eq!(resolve("themes", "../../x.json"), None);
    }

    #[test]
    fn validates_ids_and_platforms() {
        assert!(valid_id("dracula-theme.theme-dracula"));
        assert!(valid_id("Equinusocio.vsc-material-theme"));
        for bad in ["..", "a", ".a.b", "a/b.c", "a.", "a. b", "a..b"] {
            assert!(!valid_id(bad), "{bad}");
        }
        assert!(valid_platform("darwin-arm64") && valid_platform("universal"));
        for bad in ["", "../x", "darwin/arm64", "Darwin-ARM64", "a?b"] {
            assert!(!valid_platform(bad), "{bad}");
        }
        assert!(metadata("p", "n", Some("../../x")).is_err());
        assert!(metadata("../p", "n", None).is_err());
        let p = current_platform();
        assert!(valid_platform(&p) && p.contains('-'), "{p}");
    }

    #[test]
    fn parses_search_results() {
        let v: Value = serde_json::from_str(
            r#"{"extensions":[
                {"namespace":"dracula-theme","name":"theme-dracula","displayName":"Dracula","description":"d","version":"2.25.1","downloadCount":5},
                {"namespace":"old","name":"gone","deprecated":true},
                {"namespace":"PKief","name":"material-icon-theme","displayName":"Material Icon Theme"},
                {"namespace":"../x","name":"evil"}
            ]}"#,
        )
        .unwrap();
        let r = parse_search(&v, "");
        assert_eq!(r.len(), 1);
        assert_eq!(parse_search(&v, "icons").len(), 2, "asked for icons: keep them");
        assert_eq!(r[0].display_name, "Dracula");
        assert_eq!(r[0].download_count, 5);
    }

    #[test]
    fn parses_metadata_and_refuses_other_hosts() {
        let v: Value = serde_json::from_str(
            r#"{"displayName":"rust-analyzer","version":"0.4.3083","targetPlatform":"darwin-arm64",
                "files":{"download":"https://open-vsx.org/api/rust-lang/rust-analyzer/darwin-arm64/0.4.3083/file/x.vsix"}}"#,
        )
        .unwrap();
        let m = parse_meta(&v, "rust-lang", "rust-analyzer").unwrap();
        assert_eq!((m.version.as_str(), m.target_platform.as_str()), ("0.4.3083", "darwin-arm64"));
        let evil: Value = serde_json::from_str(r#"{"files":{"download":"https://evil.example/x.vsix"}}"#).unwrap();
        assert!(parse_meta(&evil, "p", "n").is_err());
        let missing: Value = serde_json::from_str(r#"{"error":"Extension not found: p.n"}"#).unwrap();
        assert!(parse_meta(&missing, "p", "n").unwrap_err().contains("not found"));
        let universal: Value = serde_json::from_str(r#"{"files":{"download":"https://open-vsx.org/x.vsix"}}"#).unwrap();
        assert_eq!(parse_meta(&universal, "p", "n").unwrap().target_platform, "universal");
    }

    #[test]
    #[cfg(unix)] // Windows has no executable bit to keep
    fn extracts_chosen_paths_and_keeps_the_executable_bit() {
        let data = vsix_with_modes(&[
            ("extension/package.json", "{}", 0o644),
            ("extension/server/rust-analyzer", "\x7fELF...", 0o755),
            ("extension/server/README.md", "hi", 0o644),
            ("extension/out/main.js", "evil()", 0o644),
        ]);
        let mut v = Vsix::open(data).unwrap();
        let files = v.extract(&["server/"], 1024, 4096).unwrap();
        let names: Vec<_> = files.iter().map(|f| (f.path.as_str(), f.executable)).collect();
        assert_eq!(names, [("server/README.md", false), ("server/rust-analyzer", true)]);
        assert!(v.extract(&["../etc/passwd"], 1024, 4096).unwrap_err().contains("escapes"));
        assert!(v.extract(&["nope.txt"], 1024, 4096).unwrap_err().contains("isn't"));
        assert!(v.extract(&["server/"], 1024, 5).unwrap_err().contains("together"));

        let dir = tempfile::tempdir().unwrap();
        let m = Manifest::new(&meta("rust-lang", "rust-analyzer"), &files);
        let dest = write_extension(dir.path(), &m, &files).unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = |p: &str| std::fs::metadata(dest.join(p)).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode("server/rust-analyzer"), 0o755);
            assert_eq!(mode("server/README.md"), 0o644);
        }
        assert!(!dest.join("out").exists());
        let back = read_manifest(&dest).unwrap();
        assert_eq!((back.version.as_str(), back.files.len(), back.themes.len()), ("1.0.0", 2, 0));
        // A non-theme extension lists, with no theme contents read.
        assert!(list_in(dir.path())[0].contents.is_empty());
        uninstall_from(dir.path(), "rust-lang.rust-analyzer").unwrap();
        assert!(!dest.exists());
        assert!(uninstall_from(dir.path(), "..").is_err());
    }

    #[test]
    fn extracts_only_theme_json_and_includes() {
        let pkg = r#"{"name":"t","displayName":"%dn%","version":"1.0.0","contributes":{"themes":[
            {"label":"%night%","uiTheme":"vs-dark","path":"./themes/night.json"},
            {"label":"Old","uiTheme":"vs","path":"./themes/old.tmTheme"}
        ]}}"#;
        let data = vsix(&[
            ("extension/package.json", pkg),
            ("extension/package.nls.json", r#"{"dn":"Nice Themes","night":{"message":"Night"}}"#),
            ("extension/themes/night.json", r#"{ // comment
                "include": "./base/common.json", "colors": {} }"#),
            ("extension/themes/base/common.json", r##"{"colors":{"editor.background":"#000000"}}"##),
            ("extension/themes/old.tmTheme", "<plist/>"),
            ("extension/out/extension.js", "require('child_process').exec('rm -rf ~')"),
        ]);
        let (m, files) = unpack_themes(data, &meta("pub", "t")).unwrap();
        assert_eq!(m.id, "pub.t");
        assert_eq!(m.display_name, "Nice Themes");
        assert_eq!(m.themes.len(), 1, "the .tmTheme is dropped");
        assert_eq!(m.themes[0].label, "Night");
        let mut names: Vec<_> = files.iter().map(|f| f.path.as_str()).collect();
        names.sort();
        assert_eq!(names, ["themes/base/common.json", "themes/night.json"]);

        let dir = tempfile::tempdir().unwrap();
        write_extension(dir.path(), &m, &files).unwrap();
        assert!(!dir.path().join("pub.t/out").exists());
        let listed = list_in(dir.path());
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].manifest.version, "1.0.0");
        assert!(listed[0].contents["themes/base/common.json"].contains("#000000"));
    }

    #[test]
    fn rejects_includes_that_escape() {
        let pkg = r#"{"contributes":{"themes":[{"label":"x","path":"./themes/x.json"}]}}"#;
        let data = vsix(&[("extension/package.json", pkg), ("extension/themes/x.json", r#"{"include":"../../../../.ssh/id_rsa.json"}"#)]);
        assert!(unpack_themes(data, &meta("p", "n")).unwrap_err().contains("outside"));
    }

    #[test]
    fn rejects_extensions_without_themes() {
        let data = vsix(&[("extension/package.json", r#"{"contributes":{"commands":[]}}"#)]);
        assert!(unpack_themes(data, &meta("p", "n")).is_err());
        assert!(unpack_themes(b"not a zip".to_vec(), &meta("p", "n")).is_err());
    }

    #[test]
    fn caps_entry_size_regardless_of_header() {
        let big = "x".repeat((MAX_JSON + 10) as usize);
        let data = vsix(&[("extension/package.json", &big)]);
        assert!(unpack_themes(data, &meta("p", "n")).unwrap_err().contains("larger"));
    }
}
