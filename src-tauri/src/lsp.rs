//! The transport half of the Language Server Protocol.
//!
//! A language server (pyright, gopls, rust-analyzer, ...) is just a child
//! process that speaks JSON-RPC over stdin/stdout. Each message is framed like
//! an HTTP body:
//!
//! ```text
//! Content-Length: 52\r\n
//! \r\n
//! {"jsonrpc":"2.0","method":"initialized","params":{}}
//! ```
//!
//! This file only moves those frames between the process and the webview.
//! It never looks inside the JSON: requests, responses, ids and capabilities
//! are all handled by src/lsp/client.ts. Keeping the Rust side "dumb" means
//! adding a new language never needs a Rust change.

use serde::Serialize;
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read, Write};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::Mutex;
use tauri::{AppHandle, Emitter};

/// Splits a byte stream into LSP message bodies. Bytes arrive in arbitrary
/// chunks (a read can end mid-header or mid-body, or hold three messages),
/// so the parser buffers until a whole frame is there.
#[derive(Default)]
pub struct FrameParser {
    buf: Vec<u8>,
}

impl FrameParser {
    pub fn push(&mut self, bytes: &[u8]) -> Vec<String> {
        self.buf.extend_from_slice(bytes);
        let mut out = Vec::new();
        loop {
            let Some(header_end) = find(&self.buf, b"\r\n\r\n") else { break };
            let header = String::from_utf8_lossy(&self.buf[..header_end]);
            let len = header.lines().find_map(|l| {
                let (k, v) = l.split_once(':')?;
                k.trim().eq_ignore_ascii_case("content-length").then(|| v.trim().parse::<usize>().ok())?
            });
            let body_start = header_end + 4;
            let Some(len) = len else {
                // A header with no length can't be framed; drop it rather than stall forever.
                self.buf.drain(..body_start);
                continue;
            };
            if self.buf.len() < body_start + len {
                break; // the rest of the body hasn't arrived yet
            }
            let body = self.buf[body_start..body_start + len].to_vec();
            self.buf.drain(..body_start + len);
            out.push(String::from_utf8_lossy(&body).into_owned());
        }
        out
    }
}

fn find(hay: &[u8], needle: &[u8]) -> Option<usize> {
    hay.windows(needle.len()).position(|w| w == needle)
}

/// Content-Length counts bytes, not characters: "é" is 2 bytes in UTF-8.
pub fn frame(body: &str) -> Vec<u8> {
    let mut v = format!("Content-Length: {}\r\n\r\n", body.len()).into_bytes();
    v.extend_from_slice(body.as_bytes());
    v
}

struct Server {
    /// Label of the window that started it (see pty.rs).
    owner: String,
    child: Child,
    stdin: ChildStdin,
}

#[derive(Default)]
pub struct Servers {
    next: AtomicU32,
    running: Mutex<HashMap<u32, Server>>,
}

#[derive(Clone, Serialize)]
struct LspEvent {
    id: u32,
    message: String,
}

impl Servers {
    /// Starts a server and returns its id. Messages it sends arrive in the
    /// webview as `lsp-message` events; its stderr (logs) as `lsp-log`.
    pub fn start(&self, app: AppHandle, owner: &str, command: &str, args: &[String], cwd: &str) -> Result<u32, String> {
        let mut child = Command::new(command)
            .args(args)
            .current_dir(cwd)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|e| format!("couldn't start `{command}`: {e}. Is it installed and on your PATH?"))?;
        let id = self.next.fetch_add(1, Ordering::Relaxed) + 1;
        let stdin = child.stdin.take().ok_or("no stdin")?;
        let mut stdout = child.stdout.take().ok_or("no stdout")?;
        let stderr = child.stderr.take().ok_or("no stderr")?;

        let out_app = app.clone();
        let (out_to, log_to) = (owner.to_string(), owner.to_string());
        std::thread::spawn(move || {
            let mut parser = FrameParser::default();
            let mut chunk = [0u8; 16 * 1024];
            while let Ok(n) = stdout.read(&mut chunk) {
                if n == 0 {
                    break;
                }
                for message in parser.push(&chunk[..n]) {
                    let _ = out_app.emit_to(out_to.as_str(), "lsp-message", LspEvent { id, message });
                }
            }
            let _ = out_app.emit_to(out_to.as_str(), "lsp-exit", id);
        });
        std::thread::spawn(move || {
            for line in BufReader::new(stderr).lines().map_while(Result::ok) {
                let _ = app.emit_to(log_to.as_str(), "lsp-log", LspEvent { id, message: line });
            }
        });
        self.running.lock().unwrap().insert(id, Server { owner: owner.to_string(), child, stdin });
        Ok(id)
    }

    pub fn send(&self, id: u32, body: &str) -> Result<(), String> {
        let mut running = self.running.lock().unwrap();
        let server = running.get_mut(&id).ok_or("language server isn't running")?;
        server.stdin.write_all(&frame(body)).and_then(|_| server.stdin.flush()).map_err(|e| e.to_string())
    }

    pub fn stop(&self, id: u32) {
        if let Some(mut s) = self.running.lock().unwrap().remove(&id) {
            let _ = s.child.kill();
            let _ = s.child.wait();
        }
    }

    pub fn stop_owned_by(&self, owner: &str) {
        let ids: Vec<u32> = self.running.lock().unwrap().iter().filter(|(_, s)| s.owner == owner).map(|(id, _)| *id).collect();
        for id in ids {
            self.stop(id);
        }
    }

    pub fn stop_all(&self) {
        let ids: Vec<u32> = self.running.lock().unwrap().keys().copied().collect();
        for id in ids {
            self.stop(id);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_one_whole_message() {
        let mut p = FrameParser::default();
        assert_eq!(p.push(&frame(r#"{"a":1}"#)), vec![r#"{"a":1}"#]);
    }

    #[test]
    fn waits_for_split_headers_and_bodies() {
        let bytes = frame(r#"{"jsonrpc":"2.0","id":1}"#);
        let mut p = FrameParser::default();
        let mut got = Vec::new();
        for b in bytes.chunks(3) {
            got.extend(p.push(b));
        }
        assert_eq!(got, vec![r#"{"jsonrpc":"2.0","id":1}"#]);
    }

    #[test]
    fn handles_several_messages_in_one_read() {
        let mut bytes = frame("1");
        bytes.extend(frame("22"));
        bytes.extend(frame("333"));
        let mut p = FrameParser::default();
        assert_eq!(p.push(&bytes), vec!["1", "22", "333"]);
    }

    #[test]
    fn length_counts_bytes_not_chars() {
        let body = r#"{"msg":"héllo ✓"}"#;
        assert!(String::from_utf8(frame(body)).unwrap().starts_with(&format!("Content-Length: {}\r\n", body.len())));
        let mut p = FrameParser::default();
        assert_eq!(p.push(&frame(body)), vec![body]);
    }

    #[test]
    fn tolerates_extra_headers_and_any_case() {
        let raw = b"content-length: 2\r\nContent-Type: application/vscode-jsonrpc; charset=utf-8\r\n\r\n{}";
        let mut p = FrameParser::default();
        assert_eq!(p.push(raw), vec!["{}"]);
    }

    #[test]
    fn skips_a_header_without_length() {
        let mut raw = b"X-Junk: 1\r\n\r\n".to_vec();
        raw.extend(frame("ok"));
        let mut p = FrameParser::default();
        assert_eq!(p.push(&raw), vec!["ok"]);
    }
}
