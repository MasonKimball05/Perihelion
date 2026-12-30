//! The Local AI module's Rust side: talking to an Ollama server.
//!
//! Ollama runs models (Qwen, Llama, gpt-oss…) on your own GPU and serves them
//! over HTTP, by default at http://localhost:11434. The webview can't call it
//! directly (Perihelion's security policy only lets the page talk to Perihelion itself),
//! so these commands do the HTTP here and hand the results back:
//!
//! - `ollama_version` and `ollama_models`: is the server there, what's pulled.
//! - `ollama_chat`: one streamed `/api/chat` request. Ollama answers with one
//!   JSON object per line; each becomes an `ollama-line` event, then one
//!   `ollama-done`. The JSON is read in TypeScript
//!   (src/modules/local-ai/client.ts); Rust never looks inside it.
//!
//! The model never gets anything from here directly. Tool calls (read a file,
//! edit one) come back as data in the stream, and the TypeScript side decides
//! what to run, asking you first before anything is written.
//!
//! The host can be another machine (your desktop over Tailscale, say), so it
//! is checked: http or https, a host and optional port, and optionally a path
//! prefix for a proxy in front of Ollama, such as homebase's
//! `http://desktop:8090/ollama`. The endpoint paths after it are always ours.
//! Requests carry `X-Homebase: 1`, which homebase asks for before passing a
//! chat on (its CSRF check); Ollama itself ignores it.

use serde::Serialize;
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read};
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Emitter};

pub const DEFAULT_HOST: &str = "http://localhost:11434";

/// `http(s)://host[:port][/prefix]`, trailing slash dropped. Empty means the default.
pub fn check_host(host: &str) -> Result<String, String> {
    let h = host.trim().trim_end_matches('/');
    if h.is_empty() {
        return Ok(DEFAULT_HOST.to_string());
    }
    let rest = h
        .strip_prefix("http://")
        .or_else(|| h.strip_prefix("https://"))
        .ok_or_else(|| format!("the Ollama host must start with http:// or https://, not `{h}`"))?;
    let (authority, prefix) = match rest.split_once('/') {
        Some((a, p)) => (a, Some(p)),
        None => (rest, None),
    };
    let authority_ok = !authority.is_empty() && !authority.starts_with(':') && authority.chars().all(|c| c.is_ascii_alphanumeric() || "-.:[]_".contains(c));
    let segment_ok = |seg: &str| !seg.is_empty() && seg != "." && seg != ".." && seg.chars().all(|c| c.is_ascii_alphanumeric() || "-._".contains(c));
    let ok = authority_ok && prefix.is_none_or(|p| p.split('/').all(segment_ok));
    if ok {
        Ok(h.to_string())
    } else {
        Err(format!("not an Ollama address: `{h}` (expected something like http://localhost:11434)"))
    }
}

/// Model names look like `qwen3-coder:30b` or `hf.co/user/repo:Q4_K_M`.
pub fn check_model(model: &str) -> Result<(), String> {
    let ok = !model.is_empty() && model.len() <= 200 && model.chars().all(|c| c.is_ascii_alphanumeric() || "-._:/@".contains(c));
    if ok {
        Ok(())
    } else {
        Err(format!("not a model name: `{model}`"))
    }
}

fn agent(connect_secs: u64) -> ureq::Agent {
    ureq::Agent::config_builder()
        .timeout_connect(Some(Duration::from_secs(connect_secs)))
        // Ollama is on this machine or your own network (Tailscale): never via an HTTP proxy.
        .proxy(None)
        // Read Ollama's own error message ({"error": "model not found"}) instead of a bare status.
        .http_status_as_error(false)
        .build()
        .into()
}

/// Ollama's `{"error": "…"}`, or the body itself, or the status.
pub(crate) fn error_text(status: u16, body: &str) -> String {
    serde_json::from_str::<serde_json::Value>(body)
        .ok()
        .and_then(|v| v.get("error").and_then(|e| e.as_str()).map(String::from))
        .unwrap_or_else(|| if body.trim().is_empty() { format!("HTTP {status}") } else { body.trim().chars().take(500).collect() })
}

pub(crate) fn connect_error(host: &str, e: impl std::fmt::Display) -> String {
    format!("couldn't reach Ollama at {host}: {e}. Is it running (`ollama serve`, or the tray app)?")
}

fn get_json(host: &str, path: &str) -> Result<serde_json::Value, String> {
    let mut resp = agent(4).get(&format!("{host}{path}")).header("X-Homebase", "1").call().map_err(|e| connect_error(host, e))?;
    let status = resp.status().as_u16();
    let body = resp.body_mut().read_to_string().map_err(|e| e.to_string())?;
    if status != 200 {
        return Err(error_text(status, &body));
    }
    serde_json::from_str(&body).map_err(|e| format!("unexpected answer from {host}{path}: {e}"))
}

pub fn version(host: &str) -> Result<String, String> {
    let host = check_host(host)?;
    let v = get_json(&host, "/api/version")?;
    Ok(v.get("version").and_then(|v| v.as_str()).unwrap_or("?").to_string())
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Model {
    name: String,
    /// Bytes on disk.
    size: u64,
    parameter_size: Option<String>,
    quantization: Option<String>,
    family: Option<String>,
}

pub fn parse_models(v: &serde_json::Value) -> Vec<Model> {
    let mut out: Vec<Model> = v
        .get("models")
        .and_then(|m| m.as_array())
        .map(|a| {
            a.iter()
                .filter_map(|m| {
                    let d = m.get("details");
                    let s = |k: &str| d.and_then(|d| d.get(k)).and_then(|v| v.as_str()).filter(|s| !s.is_empty()).map(String::from);
                    Some(Model {
                        name: m.get("name").or_else(|| m.get("model"))?.as_str()?.to_string(),
                        size: m.get("size").and_then(|s| s.as_u64()).unwrap_or(0),
                        parameter_size: s("parameter_size"),
                        quantization: s("quantization_level"),
                        family: s("family"),
                    })
                })
                .collect()
        })
        .unwrap_or_default();
    out.sort_by(|a, b| a.name.cmp(&b.name));
    out
}

pub fn models(host: &str) -> Result<Vec<Model>, String> {
    let host = check_host(host)?;
    Ok(parse_models(&get_json(&host, "/api/tags")?))
}

/// The chat request as Ollama will get it: must name a model, always streams.
pub fn prepare_request(mut request: serde_json::Value) -> Result<serde_json::Value, String> {
    let obj = request.as_object_mut().ok_or("the chat request must be a JSON object")?;
    let model = obj.get("model").and_then(|m| m.as_str()).ok_or("the chat request has no model")?;
    check_model(model)?;
    if !obj.get("messages").is_some_and(|m| m.is_array()) {
        return Err("the chat request has no messages".into());
    }
    obj.insert("stream".into(), serde_json::Value::Bool(true));
    Ok(request)
}

struct Chat {
    owner: String,
    cancelled: Arc<AtomicBool>,
}

#[derive(Default)]
pub struct Chats {
    next: AtomicU32,
    running: Arc<Mutex<HashMap<u32, Chat>>>,
}

#[derive(Clone, Serialize)]
struct Line {
    id: u32,
    line: String,
}

#[derive(Clone, Serialize)]
struct Done {
    id: u32,
    /// Set when the request failed (couldn't connect, unknown model…).
    error: Option<String>,
    cancelled: bool,
}

impl Chats {
    /// Starts a streamed `/api/chat` and returns its id. Chunks arrive as
    /// `ollama-line` events, then one `ollama-done`.
    pub fn start(&self, app: AppHandle, owner: &str, host: &str, request: serde_json::Value) -> Result<u32, String> {
        let host = check_host(host)?;
        let request = prepare_request(request)?;
        let id = self.next.fetch_add(1, Ordering::Relaxed) + 1;
        let cancelled = Arc::new(AtomicBool::new(false));
        self.running.lock().unwrap().insert(id, Chat { owner: owner.to_string(), cancelled: cancelled.clone() });
        let target = owner.to_string();
        let running = self.running.clone();
        std::thread::spawn(move || {
            let error = stream(&host, &request, &cancelled, |line| {
                let _ = app.emit_to(target.as_str(), "ollama-line", Line { id, line });
            })
            .err();
            running.lock().unwrap().remove(&id);
            let cancelled = cancelled.load(Ordering::Relaxed);
            let _ = app.emit_to(target.as_str(), "ollama-done", Done { id, error: if cancelled { None } else { error }, cancelled });
        });
        Ok(id)
    }

    /// Stops a chat: no more lines are sent, and the connection is dropped,
    /// which tells Ollama to stop generating. Its `ollama-done` still arrives.
    pub fn cancel(&self, id: u32) {
        if let Some(c) = self.running.lock().unwrap().get(&id) {
            c.cancelled.store(true, Ordering::Relaxed);
        }
    }

    pub fn cancel_owned_by(&self, owner: &str) {
        for c in self.running.lock().unwrap().values().filter(|c| c.owner == owner) {
            c.cancelled.store(true, Ordering::Relaxed);
        }
    }

    pub fn cancel_all(&self) {
        for c in self.running.lock().unwrap().values() {
            c.cancelled.store(true, Ordering::Relaxed);
        }
    }
}

/// POSTs the request and calls `on_line` with each non-empty line of the answer.
fn stream(host: &str, request: &serde_json::Value, cancelled: &AtomicBool, mut on_line: impl FnMut(String)) -> Result<(), String> {
    // Loading a 20 GB model can take a while before the first byte; only the
    // connection itself has a timeout.
    let body = serde_json::to_vec(request).map_err(|e| e.to_string())?;
    let mut resp = agent(5)
        .post(&format!("{host}/api/chat"))
        .header("content-type", "application/json")
        .header("X-Homebase", "1")
        .send(&body[..])
        .map_err(|e| connect_error(host, e))?;
    let status = resp.status().as_u16();
    if status != 200 {
        let body = resp.body_mut().read_to_string().unwrap_or_default();
        return Err(error_text(status, &body));
    }
    let reader = resp.into_body().into_reader();
    read_lines(reader, cancelled, &mut on_line)
}

fn read_lines(reader: impl Read, cancelled: &AtomicBool, on_line: &mut impl FnMut(String)) -> Result<(), String> {
    for line in BufReader::new(reader).lines() {
        if cancelled.load(Ordering::Relaxed) {
            return Ok(());
        }
        let line = line.map_err(|e| format!("the connection to Ollama broke: {e}"))?;
        if line.trim().is_empty() {
            continue;
        }
        // A mid-stream failure is a line like {"error": "…"}.
        if let Ok(v) = serde_json::from_str::<serde_json::Value>(&line) {
            if let Some(e) = v.get("error").and_then(|e| e.as_str()) {
                return Err(e.to_string());
            }
        }
        on_line(line);
    }
    Ok(())
}

// ---------------- the machine's load ----------------

/// The PC's load while a model runs: homebase's readings (CPU, memory, the
/// GPU) when the host is homebase's proxy (`http://desktop:8090/ollama`;
/// homebase is then at `http://desktop:8090`), and Ollama's /api/ps (which
/// models are loaded, and how much of each sits in VRAM) in any case.
#[derive(Serialize, Debug, Default)]
pub struct Machine {
    /// homebase's "resources" (see homebase's internal/resources), as is.
    resources: Option<serde_json::Value>,
    /// Ollama's /api/ps "models".
    loaded: Vec<serde_json::Value>,
}

/// homebase's own address for a host that is its Ollama proxy.
pub fn homebase_of(host: &str) -> Option<&str> {
    host.strip_suffix("/ollama")
}

pub fn machine(host: &str) -> Result<Machine, String> {
    let host = check_host(host)?;
    let loaded = get_json(&host, "/api/ps")
        .ok()
        .and_then(|v| v.get("models").and_then(|m| m.as_array()).cloned())
        .unwrap_or_default();
    let resources = homebase_of(&host)
        .and_then(|base| get_json(base, "/api/status").ok())
        .and_then(|v| v.get("resources").cloned())
        .filter(|r| !r.is_null())
        .map(|mut r| {
            // The panel only needs the current numbers: not five minutes of history or per-app usage.
            if let Some(o) = r.as_object_mut() {
                o.remove("history");
                o.remove("apps");
            }
            r
        });
    Ok(Machine { resources, loaded })
}

/// Inline completion: what goes between `prefix` and `suffix` (fill-in-the-
/// middle), from a small code model such as qwen2.5-coder:1.5b. It stops at
/// the first blank line (small models run on into examples otherwise). One short,
/// non-streamed /api/generate; the editor asks again after each pause in
/// typing and drops answers that come too late.
pub fn complete(host: &str, model: &str, prefix: &str, suffix: &str, max_tokens: u32) -> Result<String, String> {
    let host = check_host(host)?;
    check_model(model)?;
    let body = serde_json::to_vec(&serde_json::json!({
        "model": model,
        "prompt": prefix,
        "suffix": suffix,
        "stream": false,
        // Stay loaded between keystrokes.
        "keep_alive": "30m",
        "options": { "temperature": 0.1, "num_predict": max_tokens.clamp(8, 256), "stop": ["\n\n"] },
    }))
    .map_err(|e| e.to_string())?;
    let mut resp = ureq::Agent::config_builder()
        .timeout_connect(Some(Duration::from_secs(3)))
        .timeout_global(Some(Duration::from_secs(20)))
        .proxy(None)
        .http_status_as_error(false)
        .build()
        .new_agent()
        .post(&format!("{host}/api/generate"))
        .header("content-type", "application/json")
        .header("X-Homebase", "1")
        .send(&body[..])
        .map_err(|e| connect_error(&host, e))?;
    let status = resp.status().as_u16();
    let text = resp.body_mut().read_to_string().map_err(|e| e.to_string())?;
    if status != 200 {
        return Err(error_text(status, &text));
    }
    let v: serde_json::Value = serde_json::from_str(&text).map_err(|e| e.to_string())?;
    Ok(v.get("response").and_then(|r| r.as_str()).unwrap_or("").to_string())
}

// ---------------- commands ----------------

#[tauri::command]
pub async fn ollama_version(host: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || version(&host)).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn ollama_models(host: String) -> Result<Vec<Model>, String> {
    tauri::async_runtime::spawn_blocking(move || models(&host)).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn ollama_complete(host: String, model: String, prefix: String, suffix: String, max_tokens: Option<u32>) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || complete(&host, &model, &prefix, &suffix, max_tokens.unwrap_or(96))).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn ollama_machine(host: String) -> Result<Machine, String> {
    tauri::async_runtime::spawn_blocking(move || machine(&host)).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn ollama_chat(app: AppHandle, window: tauri::Webview, chats: tauri::State<Chats>, host: String, request: serde_json::Value) -> Result<u32, String> {
    chats.start(app, window.label(), &host, request)
}

#[tauri::command]
pub fn ollama_cancel(chats: tauri::State<Chats>, id: u32) {
    chats.cancel(id)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn finds_homebase_behind_its_proxy() {
        assert_eq!(homebase_of("http://my-pc:8090/ollama"), Some("http://my-pc:8090"));
        assert_eq!(homebase_of("http://localhost:11434"), None);
    }

    #[test]
    fn hosts() {
        assert_eq!(check_host("").unwrap(), DEFAULT_HOST);
        assert_eq!(check_host(" http://localhost:11434/ ").unwrap(), "http://localhost:11434");
        assert_eq!(check_host("http://100.101.102.103:11434").unwrap(), "http://100.101.102.103:11434");
        assert_eq!(check_host("https://desktop.tail1234.ts.net").unwrap(), "https://desktop.tail1234.ts.net");
        assert_eq!(check_host("http://[::1]:11434").unwrap(), "http://[::1]:11434");
        assert!(check_host("localhost:11434").is_err());
        assert!(check_host("file:///etc/passwd").is_err());
        assert_eq!(check_host("http://my-pc:8090/ollama/").unwrap(), "http://my-pc:8090/ollama");
        assert!(check_host("http://evil.com/api/chat?x=").is_err());
        assert!(check_host("http://host/../x").is_err());
        assert!(check_host("http://host//x").is_err());
        assert!(check_host("http://host/a b").is_err());
        assert!(check_host("http://user:pw@host").is_err());
        assert!(check_host("http://").is_err());
    }

    #[test]
    fn models_names() {
        assert!(check_model("qwen3-coder:30b").is_ok());
        assert!(check_model("hf.co/unsloth/Qwen3-Coder-30B-A3B-Instruct-GGUF:Q4_K_M").is_ok());
        assert!(check_model("").is_err());
        assert!(check_model("qwen 3").is_err());
    }

    #[test]
    fn requests_always_stream_and_name_a_model() {
        let r = prepare_request(json!({ "model": "qwen3-coder:30b", "messages": [], "stream": false })).unwrap();
        assert_eq!(r["stream"], json!(true));
        assert!(prepare_request(json!({ "messages": [] })).is_err());
        assert!(prepare_request(json!({ "model": "x" })).is_err());
        assert!(prepare_request(json!([1])).is_err());
    }

    #[test]
    fn parses_tags() {
        let v = json!({ "models": [
            { "name": "qwen3-coder:30b", "size": 18556688736u64, "details": { "parameter_size": "30.5B", "quantization_level": "Q4_K_M", "family": "qwen3moe" } },
            { "name": "gpt-oss:20b", "size": 13780173839u64, "details": { "parameter_size": "", "family": "gptoss" } }
        ]});
        let m = parse_models(&v);
        assert_eq!(m[0].name, "gpt-oss:20b");
        assert_eq!(m[0].parameter_size, None);
        assert_eq!(m[1].quantization.as_deref(), Some("Q4_K_M"));
        assert!(parse_models(&json!({})).is_empty());
    }

    #[test]
    fn errors_read_ollamas_message() {
        assert_eq!(error_text(404, r#"{"error":"model \"x\" not found, try pulling it first"}"#), "model \"x\" not found, try pulling it first");
        assert_eq!(error_text(502, ""), "HTTP 502");
    }

    /// A one-request HTTP server that answers like Ollama, to test the real request path.
    fn fake_ollama(status: &str, body: &'static str) -> (String, std::thread::JoinHandle<String>) {
        use std::io::Write;
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let host = format!("http://{}", listener.local_addr().unwrap());
        let status = status.to_string();
        let handle = std::thread::spawn(move || {
            let (mut s, _) = listener.accept().unwrap();
            let mut buf = vec![0u8; 65536];
            let mut req = String::new();
            // Read headers and the JSON body (small, arrives quickly).
            loop {
                let n = s.read(&mut buf).unwrap();
                req.push_str(&String::from_utf8_lossy(&buf[..n]));
                if let Some(i) = req.find("\r\n\r\n") {
                    let len: usize = req.lines().find_map(|l| l.to_ascii_lowercase().strip_prefix("content-length:").map(|v| v.trim().parse().unwrap())).unwrap_or(0);
                    if req.len() >= i + 4 + len {
                        break;
                    }
                }
            }
            write!(s, "HTTP/1.1 {status}\r\nContent-Type: application/x-ndjson\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len()).unwrap();
            req
        });
        (host, handle)
    }

    #[test]
    fn streams_a_real_http_answer() {
        let (host, server) = fake_ollama("200 OK", "{\"message\":{\"content\":\"Hi\"}}\n{\"done\":true,\"eval_count\":2}\n");
        let req = prepare_request(json!({ "model": "qwen3-coder:30b", "messages": [{ "role": "user", "content": "hello" }] })).unwrap();
        let mut got = vec![];
        stream(&host, &req, &AtomicBool::new(false), |l| got.push(l)).unwrap();
        assert_eq!(got.len(), 2);
        let sent = server.join().unwrap();
        assert!(sent.starts_with("POST /api/chat "));
        assert!(sent.contains("\"stream\":true"));
        assert!(sent.to_ascii_lowercase().contains("x-homebase: 1"));
    }

    #[test]
    fn reports_ollamas_http_errors() {
        let (host, _server) = fake_ollama("404 Not Found", "{\"error\":\"model \\\"nope\\\" not found, try pulling it first\"}");
        let req = prepare_request(json!({ "model": "nope", "messages": [] })).unwrap();
        let err = stream(&host, &req, &AtomicBool::new(false), |_| {}).unwrap_err();
        assert!(err.contains("not found, try pulling it first"), "{err}");
    }

    #[test]
    fn unreachable_server_says_so() {
        let err = stream("http://127.0.0.1:1", &json!({}), &AtomicBool::new(false), |_| {}).unwrap_err();
        assert!(err.contains("couldn't reach Ollama"), "{err}");
    }

    #[test]
    fn stream_lines_and_cancel() {
        let body = "{\"message\":{\"content\":\"a\"}}\n\n{\"message\":{\"content\":\"b\"},\"done\":true}\n";
        let mut got = vec![];
        read_lines(body.as_bytes(), &AtomicBool::new(false), &mut |l| got.push(l)).unwrap();
        assert_eq!(got.len(), 2);

        let mut none = vec![];
        read_lines(body.as_bytes(), &AtomicBool::new(true), &mut |l| none.push(l)).unwrap();
        assert!(none.is_empty());

        let err = read_lines("{\"error\":\"out of memory\"}\n".as_bytes(), &AtomicBool::new(false), &mut |_| {}).unwrap_err();
        assert_eq!(err, "out of memory");
    }
}
