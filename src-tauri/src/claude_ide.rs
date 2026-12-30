//! Perihelion as Claude Code's IDE. Claude Code (the CLI) looks for editors in
//! ~/.claude/ide/<port>.lock and talks to the one it picks over a WebSocket on
//! localhost, using MCP: Claude calls the editor's tools (openDiff shows a
//! proposed edit as a diff to accept or reject; getDiagnostics, openFile…)
//! and the editor sends notifications (selection_changed). VS Code and
//! JetBrains do the same through their Claude Code extensions.
//!
//! This file is only the transport: one server per Perihelion window, the lock
//! file that advertises it (with the folder and a random token Claude must
//! send back in X-Claude-Code-Ide-Authorization), and each message passed
//! between the socket and the window. The MCP itself (what the tools do) is
//! in src/modules/claude/ide.ts, where the editor is.

use serde::Serialize;
use std::collections::HashMap;
use std::net::{TcpListener, TcpStream};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::mpsc::{channel, Sender};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Emitter, State};
use tungstenite::handshake::server::{ErrorResponse, Request, Response};
use tungstenite::{Message, WebSocket};

const AUTH_HEADER: &str = "x-claude-code-ide-authorization";

struct Server {
    port: u16,
    token: String,
    root: String,
    stop: Arc<AtomicBool>,
    conns: Arc<Mutex<HashMap<u32, Sender<String>>>>,
}

#[derive(Default)]
pub struct IdeServers(Mutex<HashMap<String, Server>>);

static NEXT_CONN: AtomicU32 = AtomicU32::new(1);

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct Event {
    conn: u32,
    /// "open", "message", "close".
    kind: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    text: Option<String>,
}

fn ide_dir() -> PathBuf {
    let base = std::env::var_os("CLAUDE_CONFIG_DIR")
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| dirs::home_dir().unwrap_or_else(|| PathBuf::from("/")).join(".claude"));
    base.join("ide")
}

fn lock_path(port: u16) -> PathBuf {
    ide_dir().join(format!("{port}.lock"))
}

pub fn lock_json(pid: u32, root: &str, token: &str) -> String {
    serde_json::json!({
        "pid": pid,
        "workspaceFolders": [root],
        "ideName": "Perihelion",
        "transport": "ws",
        "runningInWindows": cfg!(windows),
        "authToken": token,
    })
    .to_string()
}

fn write_lock(port: u16, root: &str, token: &str) -> Result<(), String> {
    std::fs::create_dir_all(ide_dir()).map_err(|e| e.to_string())?;
    std::fs::write(lock_path(port), lock_json(std::process::id(), root, token)).map_err(|e| e.to_string())
}

fn new_token() -> Result<String, String> {
    let mut b = [0u8; 24];
    getrandom::getrandom(&mut b).map_err(|e| e.to_string())?;
    Ok(b.iter().map(|x| format!("{x:02x}")).collect())
}

/// Whether a connecting client sent the right token (constant-time compare).
pub fn token_ok(sent: Option<&str>, token: &str) -> bool {
    let Some(sent) = sent else { return false };
    sent.len() == token.len() && sent.bytes().zip(token.bytes()).fold(0u8, |acc, (a, b)| acc | (a ^ b)) == 0
}

fn serve(app: AppHandle, label: String, stream: TcpStream, token: String, conns: Arc<Mutex<HashMap<u32, Sender<String>>>>, stop: Arc<AtomicBool>) {
    let check = |req: &Request, resp: Response| -> Result<Response, ErrorResponse> {
        let sent = req.headers().get(AUTH_HEADER).and_then(|v| v.to_str().ok());
        if token_ok(sent, &token) {
            Ok(resp)
        } else {
            let mut r = ErrorResponse::new(Some("bad or missing token".into()));
            *r.status_mut() = tungstenite::http::StatusCode::UNAUTHORIZED;
            Err(r)
        }
    };
    let mut ws: WebSocket<TcpStream> = match tungstenite::accept_hdr(stream, check) {
        Ok(ws) => ws,
        Err(_) => return,
    };
    // Short reads, so outgoing messages don't wait for the next incoming one.
    let _ = ws.get_ref().set_read_timeout(Some(Duration::from_millis(40)));
    let id = NEXT_CONN.fetch_add(1, Ordering::Relaxed);
    let (tx, rx) = channel::<String>();
    conns.lock().unwrap().insert(id, tx);
    let _ = app.emit_to(&label, "claude-ide", Event { conn: id, kind: "open", text: None });
    loop {
        if stop.load(Ordering::Relaxed) {
            let _ = ws.close(None);
            break;
        }
        match ws.read() {
            Ok(Message::Text(t)) => {
                let _ = app.emit_to(&label, "claude-ide", Event { conn: id, kind: "message", text: Some(t.to_string()) });
            }
            Ok(Message::Close(_)) => break,
            Ok(_) => {}
            Err(tungstenite::Error::Io(e)) if matches!(e.kind(), std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut) => {}
            Err(_) => break,
        }
        let mut gone = false;
        while let Ok(out) = rx.try_recv() {
            if ws.send(Message::Text(out.into())).is_err() {
                gone = true;
                break;
            }
        }
        if gone {
            break;
        }
    }
    conns.lock().unwrap().remove(&id);
    let _ = app.emit_to(&label, "claude-ide", Event { conn: id, kind: "close", text: None });
}

/// Starts this window's server (or points it at a new folder) and returns its port.
#[tauri::command]
pub fn claude_ide_start(app: AppHandle, window: tauri::Webview, servers: State<IdeServers>, root: String) -> Result<u16, String> {
    let label = window.label().to_string();
    let mut all = servers.0.lock().unwrap();
    if let Some(s) = all.get_mut(&label) {
        if s.root != root {
            s.root = root.clone();
            write_lock(s.port, &root, &s.token)?;
        }
        return Ok(s.port);
    }
    let listener = TcpListener::bind("127.0.0.1:0").map_err(|e| e.to_string())?;
    let port = listener.local_addr().map_err(|e| e.to_string())?.port();
    let token = new_token()?;
    write_lock(port, &root, &token)?;
    let stop = Arc::new(AtomicBool::new(false));
    let conns: Arc<Mutex<HashMap<u32, Sender<String>>>> = Arc::default();
    {
        let (stop, conns, token, label) = (stop.clone(), conns.clone(), token.clone(), label.clone());
        let _ = listener.set_nonblocking(true);
        std::thread::spawn(move || {
            while !stop.load(Ordering::Relaxed) {
                match listener.accept() {
                    Ok((stream, _)) => {
                        let _ = stream.set_nonblocking(false);
                        let (app, label, token, conns, stop) = (app.clone(), label.clone(), token.clone(), conns.clone(), stop.clone());
                        std::thread::spawn(move || serve(app, label, stream, token, conns, stop));
                    }
                    Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => std::thread::sleep(Duration::from_millis(100)),
                    Err(_) => std::thread::sleep(Duration::from_millis(250)),
                }
            }
        });
    }
    all.insert(label, Server { port, token, root, stop, conns });
    Ok(port)
}

/// A message from the window (an MCP reply or notification) to one connection, or to all of them.
#[tauri::command]
pub fn claude_ide_send(window: tauri::Webview, servers: State<IdeServers>, conn: Option<u32>, text: String) -> Result<(), String> {
    let all = servers.0.lock().unwrap();
    let Some(s) = all.get(window.label()) else { return Err("no IDE server for this window".into()) };
    let conns = s.conns.lock().unwrap();
    match conn {
        Some(id) => conns.get(&id).ok_or("that Claude session has disconnected")?.send(text).map_err(|e| e.to_string()),
        None => {
            for tx in conns.values() {
                let _ = tx.send(text.clone());
            }
            Ok(())
        }
    }
}

impl IdeServers {
    /// The window went away: stop its server and remove its lock file.
    pub fn stop(&self, label: &str) {
        if let Some(s) = self.0.lock().unwrap().remove(label) {
            s.stop.store(true, Ordering::Relaxed);
            let _ = std::fs::remove_file(lock_path(s.port));
        }
    }

    pub fn stop_all(&self) {
        let labels: Vec<String> = self.0.lock().unwrap().keys().cloned().collect();
        for l in labels {
            self.stop(&l);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_lock_file_says_what_claude_looks_for() {
        let v: serde_json::Value = serde_json::from_str(&lock_json(42, "/Users/me/proj", "abc")).unwrap();
        assert_eq!(v["pid"], 42);
        assert_eq!(v["workspaceFolders"][0], "/Users/me/proj");
        assert_eq!(v["ideName"], "Perihelion");
        assert_eq!(v["transport"], "ws");
        assert_eq!(v["authToken"], "abc");
    }

    #[test]
    fn only_the_right_token_gets_in() {
        assert!(token_ok(Some("abc123"), "abc123"));
        assert!(!token_ok(Some("abc124"), "abc123"));
        assert!(!token_ok(Some("abc"), "abc123"));
        assert!(!token_ok(None, "abc123"));
        let t = new_token().unwrap();
        assert_eq!(t.len(), 48);
        assert_ne!(t, new_token().unwrap());
    }
}
