//! The integrated terminal.
//!
//! A terminal emulator (xterm.js, in the webview) needs a *pseudo-terminal*
//! on the other end, not just a pipe: shells check isatty() to decide whether
//! to show a prompt, colour output, and handle Ctrl+C / arrow keys / resizing.
//! portable-pty opens a PTY pair, runs your login shell on one side, and gives
//! us the other side to read from and write to.
//!
//! Bytes the shell prints → `pty-data` events → xterm.write(), which says when
//! it has drawn them (`pty_drawn`), so a program can't outrun it (flow.rs).
//! Keys you type → xterm.onData → `pty_write` command → the shell.

use crate::flow::Flow;
use crate::outbox::Outbox;
use portable_pty::{native_pty_system, Child, CommandBuilder, MasterPty, PtySize};
use serde::Serialize;
use std::collections::HashMap;
use std::io::Read;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::Mutex;
use tauri::{AppHandle, Emitter};


/// Tauri events carry strings, but a read can stop in the middle of a
/// multi-byte character (an emoji in `ls` output, a box-drawing char in a
/// prompt). Decode only the complete part and keep the tail for next time.
#[derive(Default)]
pub struct Utf8Chunker {
    pending: Vec<u8>,
}

impl Utf8Chunker {
    pub fn push(&mut self, bytes: &[u8]) -> String {
        self.pending.extend_from_slice(bytes);
        let valid = match std::str::from_utf8(&self.pending) {
            Ok(_) => self.pending.len(),
            // error_len() == None means "ran out of bytes mid-character": wait for more.
            Err(e) if e.error_len().is_none() => e.valid_up_to(),
            // Genuinely invalid bytes: let from_utf8_lossy turn them into U+FFFD.
            Err(_) => self.pending.len(),
        };
        let rest = self.pending.split_off(valid);
        let text = String::from_utf8_lossy(&self.pending).into_owned();
        self.pending = rest;
        text
    }
}

struct Term {
    /// Label of the window that opened it: output goes only there, and the
    /// shell ends when that window closes or reloads.
    owner: String,
    master: Box<dyn MasterPty + Send>,
    keys: Outbox,
    flow: Flow,
    child: Box<dyn Child + Send + Sync>,
}

#[derive(Default)]
pub struct Terminals {
    next: AtomicU32,
    open: Mutex<HashMap<u32, Term>>,
}

#[derive(Clone, Serialize)]
struct PtyData {
    id: u32,
    data: String,
}

impl Terminals {
    #[allow(clippy::too_many_arguments)]
    pub fn open(
        &self,
        app: AppHandle,
        owner: &str,
        cwd: &str,
        cols: u16,
        rows: u16,
        env: &HashMap<String, String>,
        shell: &str,
        marks: bool,
    ) -> Result<u32, String> {
        let pair = native_pty_system()
            .openpty(PtySize { rows, cols, pixel_width: 0, pixel_height: 0 })
            .map_err(|e| e.to_string())?;
        // macOS: a login shell, so your ~/.zprofile and PATH apply. Windows: PowerShell. Or the terminal.shell setting.
        let (shell, mut args) = crate::platform::shell(shell);
        let mut marked = vec![];
        if marks {
            let zdotdir = env.get("ZDOTDIR").cloned().or_else(|| std::env::var("ZDOTDIR").ok());
            // Without them it's still a terminal.
            if let Ok(Some(m)) = crate::shell_marks::prepare(&shell, &args, &crate::old_name::data_dir().join("shell"), zdotdir.as_deref()) {
                (args, marked) = (m.args, m.env);
            }
        }
        let mut cmd = CommandBuilder::new(&shell);
        cmd.args(&args);
        cmd.cwd(cwd);
        cmd.env("TERM", "xterm-256color");
        cmd.env("COLORTERM", "truecolor");
        cmd.env("TERM_PROGRAM", "Perihelion");
        // Extra variables from a run configuration (e.g. DJANGO_SETTINGS_MODULE).
        for (k, v) in env {
            cmd.env(k, v);
        }
        for (k, v) in &marked {
            cmd.env(k, v);
        }
        let child = pair.slave.spawn_command(cmd).map_err(|e| e.to_string())?;
        drop(pair.slave); // the child holds its own copy; ours would keep the PTY open after exit

        let id = self.next.fetch_add(1, Ordering::Relaxed) + 1;
        let mut reader = pair.master.try_clone_reader().map_err(|e| e.to_string())?;
        let writer = pair.master.take_writer().map_err(|e| e.to_string())?;
        let target = owner.to_string();
        let flow = Flow::default();
        let output = flow.clone();
        std::thread::spawn(move || {
            let mut chunker = Utf8Chunker::default();
            let mut buf = [0u8; 8192];
            while let Ok(n) = reader.read(&mut buf) {
                if n == 0 {
                    break;
                }
                if !output.push(&chunker.push(&buf[..n])) {
                    break;
                }
            }
            output.end();
        });
        let output = flow.clone();
        std::thread::spawn(move || {
            while let Some(data) = output.next() {
                let _ = app.emit_to(target.as_str(), "pty-data", PtyData { id, data });
            }
            let _ = app.emit_to(target.as_str(), "pty-exit", id);
        });
        self.open.lock().unwrap().insert(id, Term { owner: owner.to_string(), master: pair.master, keys: Outbox::new(writer), flow, child });
        Ok(id)
    }

    pub fn write(&self, id: u32, data: &str) -> Result<(), String> {
        let open = self.open.lock().unwrap();
        open.get(&id).ok_or("terminal is closed")?.keys.send(data.as_bytes().to_vec())
    }

    /// The page has drawn this much of what it was sent.
    pub fn drawn(&self, id: u32, n: usize) {
        if let Some(t) = self.open.lock().unwrap().get(&id) {
            t.flow.drawn(n);
        }
    }

    /// Tells the shell the window changed size (it gets SIGWINCH), so
    /// full-screen programs like vim, htop and less redraw correctly.
    pub fn resize(&self, id: u32, cols: u16, rows: u16) -> Result<(), String> {
        let open = self.open.lock().unwrap();
        let t = open.get(&id).ok_or("terminal is closed")?;
        t.master.resize(PtySize { rows, cols, pixel_width: 0, pixel_height: 0 }).map_err(|e| e.to_string())
    }

    /// The shell's process id (session restore asks where it `cd`'d to).
    pub fn pid(&self, id: u32) -> Option<u32> {
        self.open.lock().unwrap().get(&id).and_then(|t| t.child.process_id())
    }

    pub fn close(&self, id: u32) {
        // Not while holding the lock: ending a shell can take a moment.
        let gone = self.open.lock().unwrap().remove(&id);
        if let Some(mut t) = gone {
            t.flow.close();
            let _ = t.child.kill();
        }
    }

    /// Ends every shell a window owns (it closed, or its page reloaded).
    pub fn close_owned_by(&self, owner: &str) {
        let ids: Vec<u32> = self.open.lock().unwrap().iter().filter(|(_, t)| t.owner == owner).map(|(id, _)| *id).collect();
        for id in ids {
            self.close(id);
        }
    }

    pub fn close_all(&self) {
        let ids: Vec<u32> = self.open.lock().unwrap().keys().copied().collect();
        for id in ids {
            self.close(id);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ascii_passes_straight_through() {
        assert_eq!(Utf8Chunker::default().push(b"ls -la\r\n"), "ls -la\r\n");
    }

    #[test]
    fn holds_back_a_split_character_until_it_completes() {
        let check = "✓".as_bytes(); // 3 bytes: E2 9C 93
        let mut c = Utf8Chunker::default();
        assert_eq!(c.push(&[b'o', b'k', check[0]]), "ok");
        assert_eq!(c.push(&check[1..2]), "");
        assert_eq!(c.push(&[check[2], b'!']), "✓!");
    }

    #[test]
    fn invalid_bytes_become_replacement_chars_instead_of_stalling() {
        let mut c = Utf8Chunker::default();
        assert_eq!(c.push(&[b'a', 0xff, b'b']), "a\u{FFFD}b");
        assert_eq!(c.push(b"c"), "c");
    }
}
