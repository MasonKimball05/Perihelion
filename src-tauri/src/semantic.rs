//! Search by meaning: "where is the tax computed" finds the code that does it,
//! whatever it's called. Each project's text files are cut into overlapping
//! chunks of lines, turned into vectors by an embedding model in Ollama
//! (nomic-embed-text by default, on the same host as Local AI), and kept in
//! ~/.loom/semantic/<project>/. A search embeds the question and returns the
//! closest chunks. Only files whose size or modified time changed are
//! embedded again, so keeping it fresh is cheap.
//!
//! Used by the Search view's "Meaning" mode and the local model's search_code
//! tool (src/modules/local-ai/).

use crate::ollama::{check_host, check_model, connect_error, error_text};
use crate::sessions::file_name;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, UNIX_EPOCH};
use tauri::{AppHandle, Emitter};

const CHUNK_LINES: usize = 40;
const STEP_LINES: usize = 30;
const MAX_FILE: u64 = 300 * 1024;
const MAX_CHUNKS: usize = 20_000;
const BATCH: usize = 32;
/// Characters of a chunk sent to the model (it would truncate anyway).
const MAX_CHUNK_CHARS: usize = 4000;

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Chunk {
    pub path: String,
    /// 1-based, inclusive.
    pub start: usize,
    pub end: usize,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
pub struct FileStamp {
    pub size: u64,
    pub mtime: u64,
}

#[derive(Serialize, Deserialize, Default, Clone)]
pub struct Meta {
    pub model: String,
    pub dim: usize,
    pub chunks: Vec<Chunk>,
    pub files: HashMap<String, FileStamp>,
    pub updated: u64,
}

pub struct Index {
    pub meta: Meta,
    /// chunks.len() × dim, each row normalised (so a dot product is the cosine).
    pub vectors: Vec<f32>,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Hit {
    pub path: String,
    pub start: usize,
    pub end: usize,
    pub score: f32,
    pub text: String,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Progress {
    root: String,
    done: usize,
    total: usize,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    pub files: usize,
    pub chunks: usize,
    pub model: String,
    pub updated: u64,
    pub indexing: bool,
}

static CACHE: Mutex<Option<HashMap<String, Index>>> = Mutex::new(None);
static BUSY: Mutex<Option<HashSet<String>>> = Mutex::new(None);

fn base_dir() -> PathBuf {
    dirs::home_dir().unwrap_or_else(|| PathBuf::from("/")).join(".loom/semantic")
}

fn project_dir(base: &Path, root: &str) -> PathBuf {
    base.join(file_name(root).trim_end_matches(".json"))
}

/// Files worth searching: text, not huge, not generated or minified.
pub fn worth_indexing(rel: &str, size: u64) -> bool {
    let name = rel.rsplit('/').next().unwrap_or(rel).to_ascii_lowercase();
    if size == 0 || size > MAX_FILE {
        return false;
    }
    let skip_ext = [
        ".lock", ".map", ".svg", ".png", ".jpg", ".jpeg", ".gif", ".webp", ".ico", ".icns", ".pdf", ".zip", ".gz", ".woff", ".woff2", ".ttf", ".otf", ".mp4", ".mp3",
        ".wasm", ".so", ".dylib", ".dll", ".exe", ".bin", ".db", ".sqlite", ".pyc", ".class", ".jar",
    ];
    if skip_ext.iter().any(|e| name.ends_with(e)) || name.contains(".min.") {
        return false;
    }
    !matches!(name.as_str(), "package-lock.json" | "yarn.lock" | "pnpm-lock.yaml" | "cargo.lock" | "poetry.lock" | "go.sum")
}

/// Overlapping windows of lines; a file shorter than one window is one chunk.
pub fn chunk_lines(line_count: usize) -> Vec<(usize, usize)> {
    if line_count == 0 {
        return Vec::new();
    }
    let mut out = Vec::new();
    let mut start = 1;
    loop {
        let end = (start + CHUNK_LINES - 1).min(line_count);
        out.push((start, end));
        if end == line_count {
            break;
        }
        start += STEP_LINES;
    }
    out
}

fn chunk_text(rel: &str, text: &str, start: usize, end: usize, model: &str) -> String {
    let body: String = text.lines().skip(start - 1).take(end - start + 1).collect::<Vec<_>>().join("\n");
    let mut t = format!("{}file: {rel}\n{body}", doc_prefix(model));
    if t.len() > MAX_CHUNK_CHARS {
        let mut cut = MAX_CHUNK_CHARS;
        while !t.is_char_boundary(cut) {
            cut -= 1;
        }
        t.truncate(cut);
    }
    t
}

/// nomic-embed-text wants to be told which side of the search a text is on.
fn doc_prefix(model: &str) -> &'static str {
    if model.contains("nomic") { "search_document: " } else { "" }
}
fn query_prefix(model: &str) -> &'static str {
    if model.contains("nomic") { "search_query: " } else { "" }
}

pub fn normalise(v: &mut [f32]) {
    let n = v.iter().map(|x| x * x).sum::<f32>().sqrt();
    if n > 0.0 {
        v.iter_mut().for_each(|x| *x /= n);
    }
}

/// Ollama's /api/embed: one vector per input.
fn embed(host: &str, model: &str, inputs: &[String]) -> Result<Vec<Vec<f32>>, String> {
    let body = serde_json::to_vec(&serde_json::json!({ "model": model, "input": inputs, "truncate": true, "keep_alive": "10m" })).map_err(|e| e.to_string())?;
    let mut resp = ureq::Agent::config_builder()
        .timeout_connect(Some(Duration::from_secs(4)))
        .timeout_global(Some(Duration::from_secs(180)))
        .proxy(None)
        .http_status_as_error(false)
        .build()
        .new_agent()
        .post(&format!("{host}/api/embed"))
        .header("content-type", "application/json")
        .header("X-Homebase", "1")
        .send(&body[..])
        .map_err(|e| connect_error(host, e))?;
    let status = resp.status().as_u16();
    let text = resp.body_mut().read_to_string().map_err(|e| e.to_string())?;
    if status != 200 {
        return Err(error_text(status, &text));
    }
    #[derive(Deserialize)]
    struct R {
        embeddings: Vec<Vec<f32>>,
    }
    let r: R = serde_json::from_str(&text).map_err(|e| format!("unexpected answer from {host}/api/embed: {e}"))?;
    if r.embeddings.len() != inputs.len() {
        return Err("Ollama returned the wrong number of embeddings".into());
    }
    Ok(r.embeddings)
}

fn load(dir: &Path) -> Option<Index> {
    let meta: Meta = serde_json::from_str(&fs::read_to_string(dir.join("meta.json")).ok()?).ok()?;
    let bytes = fs::read(dir.join("vectors.f32")).ok()?;
    let vectors: Vec<f32> = bytes.chunks_exact(4).map(|b| f32::from_le_bytes([b[0], b[1], b[2], b[3]])).collect();
    (vectors.len() == meta.chunks.len() * meta.dim).then_some(Index { meta, vectors })
}

fn save(dir: &Path, index: &Index) -> Result<(), String> {
    fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let bytes: Vec<u8> = index.vectors.iter().flat_map(|f| f.to_le_bytes()).collect();
    let vt = dir.join("vectors.f32.tmp");
    fs::write(&vt, bytes).map_err(|e| e.to_string())?;
    let mt = dir.join("meta.json.tmp");
    fs::write(&mt, serde_json::to_string(&index.meta).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
    fs::rename(&vt, dir.join("vectors.f32")).map_err(|e| e.to_string())?;
    fs::rename(&mt, dir.join("meta.json")).map_err(|e| e.to_string())
}

/// The project's files as they are now (relative path → size and modified time).
fn scan(root: &Path) -> HashMap<String, FileStamp> {
    let mut out = HashMap::new();
    for e in crate::workspace::walker(root).flatten() {
        if !e.file_type().is_some_and(|t| t.is_file()) {
            continue;
        }
        let Ok(md) = e.metadata() else { continue };
        let Ok(rel) = e.path().strip_prefix(root) else { continue };
        let rel = crate::platform::web_path(rel);
        if !worth_indexing(&rel, md.len()) {
            continue;
        }
        let mtime = md.modified().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map(|d| d.as_millis() as u64).unwrap_or(0);
        out.insert(rel, FileStamp { size: md.len(), mtime });
    }
    out
}

/// Brings the index up to date: drops gone files, embeds new and changed ones.
/// `embedder` does the embedding (Ollama in the app, a fake in tests).
pub fn update(
    root: &Path,
    previous: Option<Index>,
    model: &str,
    embedder: &dyn Fn(&[String]) -> Result<Vec<Vec<f32>>, String>,
    progress: &dyn Fn(usize, usize),
) -> Result<Index, String> {
    let now = scan(root);
    let prev = previous.filter(|p| p.meta.model == model);
    let mut keep_chunks: Vec<Chunk> = Vec::new();
    let mut keep_vectors: Vec<f32> = Vec::new();
    let mut dim = prev.as_ref().map(|p| p.meta.dim).unwrap_or(0);
    let mut files: HashMap<String, FileStamp> = HashMap::new();
    if let Some(p) = &prev {
        for (i, c) in p.meta.chunks.iter().enumerate() {
            if now.get(&c.path).is_some_and(|s| p.meta.files.get(&c.path) == Some(s)) {
                keep_chunks.push(c.clone());
                keep_vectors.extend_from_slice(&p.vectors[i * p.meta.dim..(i + 1) * p.meta.dim]);
                files.insert(c.path.clone(), now[&c.path].clone());
            }
        }
    }
    // What needs embedding: files that are new or changed.
    let mut todo: Vec<(Chunk, String)> = Vec::new();
    let mut paths: Vec<&String> = now.keys().filter(|p| !files.contains_key(*p)).collect();
    paths.sort();
    for rel in paths {
        let Some((text, _)) = fs::read(root.join(rel)).ok().and_then(crate::encoding::decode) else { continue };
        // Long single lines (minified bundles, data) aren't worth it.
        let lines = text.lines().count().max(1);
        if text.len() / lines > 400 {
            continue;
        }
        for (s, e) in chunk_lines(text.lines().count()) {
            if keep_chunks.len() + todo.len() >= MAX_CHUNKS {
                break;
            }
            todo.push((Chunk { path: rel.clone(), start: s, end: e }, chunk_text(rel, &text, s, e, model)));
        }
        files.insert(rel.clone(), now[rel].clone());
    }
    let total = todo.len();
    progress(0, total);
    for (n, batch) in todo.chunks(BATCH).enumerate() {
        let inputs: Vec<String> = batch.iter().map(|(_, t)| t.clone()).collect();
        let vecs = embedder(&inputs)?;
        for ((chunk, _), mut v) in batch.iter().zip(vecs) {
            if dim == 0 {
                dim = v.len();
            }
            if v.len() != dim {
                return Err("the embedding model changed size mid-way; re-index".into());
            }
            normalise(&mut v);
            keep_chunks.push(chunk.clone());
            keep_vectors.extend(v);
        }
        progress(((n + 1) * BATCH).min(total), total);
    }
    let updated = std::time::SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0);
    Ok(Index { meta: Meta { model: model.to_string(), dim, chunks: keep_chunks, files, updated }, vectors: keep_vectors })
}

/// The `k` chunks closest to `query` (already embedded and normalised).
pub fn nearest(index: &Index, query: &[f32], k: usize) -> Vec<(usize, f32)> {
    let d = index.meta.dim;
    if d == 0 || query.len() != d {
        return Vec::new();
    }
    let mut scored: Vec<(usize, f32)> = (0..index.meta.chunks.len())
        .map(|i| (i, index.vectors[i * d..(i + 1) * d].iter().zip(query).map(|(a, b)| a * b).sum()))
        .collect();
    scored.sort_by(|a, b| b.1.total_cmp(&a.1));
    // Overlapping windows of the same place: keep the best one.
    let mut out: Vec<(usize, f32)> = Vec::new();
    for (i, s) in scored {
        let c = &index.meta.chunks[i];
        if out.iter().any(|(j, _)| {
            let o = &index.meta.chunks[*j];
            o.path == c.path && o.start <= c.end && c.start <= o.end
        }) {
            continue;
        }
        out.push((i, s));
        if out.len() == k {
            break;
        }
    }
    out
}

struct Busy(String);
impl Busy {
    fn take(root: &str) -> Option<Busy> {
        let mut g = BUSY.lock().unwrap();
        let set = g.get_or_insert_with(HashSet::new);
        set.insert(root.to_string()).then(|| Busy(root.to_string()))
    }
}
impl Drop for Busy {
    fn drop(&mut self) {
        if let Some(s) = BUSY.lock().unwrap().as_mut() {
            s.remove(&self.0);
        }
    }
}

fn ensure_fresh(app: &AppHandle, root: &str, host: &str, model: &str) -> Result<(), String> {
    let Some(_busy) = Busy::take(root) else {
        return Err("it's being indexed already; try again in a moment".into());
    };
    let dir = project_dir(&base_dir(), root);
    let previous = CACHE.lock().unwrap().as_mut().and_then(|c| c.remove(root)).or_else(|| load(&dir));
    let host = host.to_string();
    let m = model.to_string();
    let r = root.to_string();
    let index = update(Path::new(root), previous, model, &|inputs| embed(&host, &m, inputs), &|done, total| {
        if total > 0 {
            let _ = app.emit("semantic-progress", Progress { root: r.clone(), done, total });
        }
    })?;
    save(&dir, &index)?;
    CACHE.lock().unwrap().get_or_insert_with(HashMap::new).insert(root.to_string(), index);
    Ok(())
}

fn read_lines(root: &Path, c: &Chunk) -> String {
    fs::read(root.join(&c.path))
        .ok()
        .and_then(crate::encoding::decode)
        .map(|(t, _)| t.lines().skip(c.start - 1).take(c.end - c.start + 1).collect::<Vec<_>>().join("\n"))
        .unwrap_or_default()
}

#[tauri::command]
pub async fn semantic_search(app: AppHandle, root: String, host: String, model: String, query: String, k: Option<usize>) -> Result<Vec<Hit>, String> {
    let host = check_host(&host)?;
    check_model(&model)?;
    if query.trim().is_empty() {
        return Ok(Vec::new());
    }
    tauri::async_runtime::spawn_blocking(move || {
        ensure_fresh(&app, &root, &host, &model)?;
        let mut q = embed(&host, &model, &[format!("{}{}", query_prefix(&model), query.trim())])?.pop().unwrap_or_default();
        normalise(&mut q);
        let cache = CACHE.lock().unwrap();
        let Some(index) = cache.as_ref().and_then(|c| c.get(&root)) else { return Ok(Vec::new()) };
        let r = Path::new(&root);
        Ok(nearest(index, &q, k.unwrap_or(8).clamp(1, 30))
            .into_iter()
            .map(|(i, score)| {
                let c = &index.meta.chunks[i];
                Hit { path: c.path.clone(), start: c.start, end: c.end, score, text: read_lines(r, c) }
            })
            .collect())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Indexes (or catches up) without searching: the Search view's "Index now".
#[tauri::command]
pub async fn semantic_index(app: AppHandle, root: String, host: String, model: String) -> Result<(), String> {
    let host = check_host(&host)?;
    check_model(&model)?;
    tauri::async_runtime::spawn_blocking(move || ensure_fresh(&app, &root, &host, &model)).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn semantic_status(root: String) -> Status {
    let indexing = BUSY.lock().unwrap().as_ref().is_some_and(|s| s.contains(&root));
    let from_cache = CACHE.lock().unwrap().as_ref().and_then(|c| c.get(&root).map(|i| (i.meta.files.len(), i.meta.chunks.len(), i.meta.model.clone(), i.meta.updated)));
    let (files, chunks, model, updated) = from_cache
        .or_else(|| {
            let meta: Meta = serde_json::from_str(&fs::read_to_string(project_dir(&base_dir(), &root).join("meta.json")).ok()?).ok()?;
            Some((meta.files.len(), meta.chunks.len(), meta.model, meta.updated))
        })
        .unwrap_or_default();
    Status { files, chunks, model, updated, indexing }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A fake embedder: counts a few words, so related texts point the same way.
    fn fake(inputs: &[String]) -> Result<Vec<Vec<f32>>, String> {
        let words = ["tax", "price", "user", "login", "file"];
        Ok(inputs.iter().map(|t| words.iter().map(|w| t.matches(w).count() as f32 + 0.01).collect()).collect())
    }

    #[test]
    fn chunks_overlap_and_cover_the_file() {
        assert_eq!(chunk_lines(0), vec![]);
        assert_eq!(chunk_lines(10), vec![(1, 10)]);
        assert_eq!(chunk_lines(75), vec![(1, 40), (31, 70), (61, 75)]);
    }

    #[test]
    fn skips_what_isnt_worth_searching() {
        assert!(worth_indexing("src/app.ts", 2000));
        assert!(!worth_indexing("package-lock.json", 2000));
        assert!(!worth_indexing("dist/app.min.js", 2000));
        assert!(!worth_indexing("logo.png", 2000));
        assert!(!worth_indexing("big.py", MAX_FILE + 1));
    }

    #[test]
    fn indexes_finds_and_updates_only_what_changed() {
        let t = tempfile::tempdir().unwrap();
        fs::write(t.path().join("shop.py"), "def total(price):\n    return price * tax\n").unwrap();
        fs::write(t.path().join("auth.py"), "def login(user):\n    check user login\n").unwrap();
        let calls = std::cell::Cell::new(0);
        let counting = |i: &[String]| {
            calls.set(calls.get() + i.len());
            fake(i)
        };
        let idx = update(t.path(), None, "m", &counting, &|_, _| {}).unwrap();
        assert_eq!((idx.meta.chunks.len(), calls.get()), (2, 2));
        let mut q = fake(&["user login".into()]).unwrap().pop().unwrap();
        normalise(&mut q);
        let hits = nearest(&idx, &q, 1);
        assert_eq!(idx.meta.chunks[hits[0].0].path, "auth.py");
        // Nothing changed: nothing embedded again.
        let idx = update(t.path(), Some(idx), "m", &counting, &|_, _| {}).unwrap();
        assert_eq!(calls.get(), 2);
        // A new file: only it.
        std::thread::sleep(Duration::from_millis(20));
        fs::write(t.path().join("files.py"), "open the file and read the file\n").unwrap();
        let idx = update(t.path(), Some(idx), "m", &counting, &|_, _| {}).unwrap();
        assert_eq!((idx.meta.chunks.len(), calls.get()), (3, 3));
        // A different model: everything again.
        let idx = update(t.path(), Some(idx), "other", &counting, &|_, _| {}).unwrap();
        assert_eq!(calls.get(), 6);
        // Saved and loaded back.
        let dir = t.path().join("store");
        save(&dir, &idx).unwrap();
        let back = load(&dir).unwrap();
        assert_eq!(back.meta.chunks, idx.meta.chunks);
        assert_eq!(back.vectors.len(), idx.vectors.len());
    }

    #[test]
    fn keeps_one_of_overlapping_windows() {
        let idx = Index {
            meta: Meta {
                model: "m".into(),
                dim: 2,
                chunks: vec![Chunk { path: "a".into(), start: 1, end: 40 }, Chunk { path: "a".into(), start: 31, end: 70 }, Chunk { path: "b".into(), start: 1, end: 5 }],
                files: HashMap::new(),
                updated: 0,
            },
            vectors: vec![1.0, 0.0, 0.9, 0.1, 0.5, 0.5],
        };
        let hits = nearest(&idx, &[1.0, 0.0], 3);
        assert_eq!(hits.iter().map(|h| h.0).collect::<Vec<_>>(), vec![0, 2]);
    }
}
