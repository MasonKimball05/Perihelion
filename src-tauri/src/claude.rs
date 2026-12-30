//! The Claude module's Rust side: one-shot, read-only `claude -p` runs.
//!
//! The interactive Claude panel needs nothing from here: it is an ordinary
//! terminal (pty.rs) that types `exec claude`. This file is only for the
//! quick "Explain" popover, which wants Claude's answer as data, not as a
//! screen: `claude -p --output-format stream-json` prints one JSON object
//! per line, and each line becomes a `claude-line` event. The JSON is parsed
//! in TypeScript (src/modules/claude/stream.ts); Rust never looks inside it.
//!
//! Everything goes through the `claude` binary and the user's own Claude Code
//! login. Perihelion never sees or stores credentials.
//!
//! The webview picks the prompt and the model, never the flags: the argument
//! list is built here, so a quick run can only ever read files (Read, Grep,
//! Glob), never edit them or run commands.

use serde::Serialize;
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read, Write};
use std::path::Path;
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Emitter};

/// Tools a quick run may use. All read-only.
const READ_ONLY_TOOLS: &str = "Read,Grep,Glob";

/// Only run a program that is actually Claude Code (`claude`, or a path or
/// wrapper whose file name starts with "claude"), so a bad settings value or
/// a bug in the UI can't make this run something else.
fn check_command(command: &str) -> Result<(), String> {
    let name = Path::new(command).file_name().and_then(|n| n.to_str()).unwrap_or("");
    if name.starts_with("claude") {
        Ok(())
    } else {
        Err(format!("claude.command must point at the claude program, not `{command}`"))
    }
}

/// Model names are short aliases or ids ("haiku", "claude-haiku-4-5"): refuse
/// anything that could be read as a flag.
fn check_model(model: &str) -> Result<(), String> {
    if !model.is_empty() && !model.starts_with('-') && model.chars().all(|c| c.is_ascii_alphanumeric() || "-._[]".contains(c)) {
        Ok(())
    } else {
        Err(format!("not a model name: `{model}`"))
    }
}

pub fn quick_args(model: &str) -> Vec<String> {
    let mut a: Vec<String> = [
        "-p",
        "--output-format",
        "stream-json",
        "--verbose", // stream-json needs it
        "--include-partial-messages",
        "--tools",
        READ_ONLY_TOOLS,
        // Quick questions shouldn't show up in `claude --continue` / `/resume`
        // and push the real conversation aside.
        "--no-session-persistence",
    ]
    .iter()
    .map(|s| s.to_string())
    .collect();
    if !model.is_empty() {
        a.push("--model".into());
        a.push(model.into());
    }
    a
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    /// `claude --version` worked.
    installed: bool,
    version: Option<String>,
    /// From `claude auth status`; None when that couldn't be read.
    logged_in: Option<bool>,
    /// "claude.ai" for a subscription login. The account's email and org are
    /// deliberately not passed on.
    auth_method: Option<String>,
    error: Option<String>,
}

pub fn status(command: &str) -> Status {
    if let Err(e) = check_command(command) {
        return Status { installed: false, version: None, logged_in: None, auth_method: None, error: Some(e) };
    }
    let version = match Command::new(crate::platform::program(command)).arg("--version").stdin(Stdio::null()).output() {
        Ok(o) if o.status.success() => String::from_utf8_lossy(&o.stdout).trim().to_string(),
        Ok(o) => {
            let err = String::from_utf8_lossy(&o.stderr).trim().to_string();
            return Status { installed: false, version: None, logged_in: None, auth_method: None, error: Some(err) };
        }
        Err(e) => {
            return Status { installed: false, version: None, logged_in: None, auth_method: None, error: Some(e.to_string()) };
        }
    };
    let auth = Command::new(crate::platform::program(command))
        .args(["auth", "status", "--json"])
        .stdin(Stdio::null())
        .output()
        .ok()
        .and_then(|o| serde_json::from_slice::<serde_json::Value>(&o.stdout).ok());
    Status {
        installed: true,
        version: Some(version),
        logged_in: auth.as_ref().and_then(|a| a.get("loggedIn")).and_then(|v| v.as_bool()),
        auth_method: auth.as_ref().and_then(|a| a.get("authMethod")).and_then(|v| v.as_str()).map(String::from),
        error: None,
    }
}

struct Run {
    owner: String,
    child: Arc<Mutex<Child>>,
}

#[derive(Default)]
pub struct Runs {
    next: AtomicU32,
    running: Arc<Mutex<HashMap<u32, Run>>>,
}

#[derive(Clone, Serialize)]
struct Line {
    id: u32,
    line: String,
}

#[derive(Clone, Serialize)]
struct Done {
    id: u32,
    code: Option<i32>,
    /// The end of stderr, for an error message when it fails.
    stderr: String,
}

impl Runs {
    /// Starts `claude -p` in `cwd` with `prompt` on stdin and returns an id.
    /// Output arrives as `claude-line` events, then one `claude-done`.
    pub fn start(&self, app: AppHandle, owner: &str, command: &str, model: &str, cwd: &str, prompt: &str) -> Result<u32, String> {
        check_command(command)?;
        if !model.is_empty() {
            check_model(model)?;
        }
        let mut child = Command::new(crate::platform::program(command))
            .args(quick_args(model))
            .current_dir(cwd)
            // Set when Perihelion was started from a Claude Code session; this run isn't part of it.
            .env_remove("CLAUDE_CODE_ENTRYPOINT")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|e| format!("couldn't start `{command}`: {e}"))?;
        // The prompt goes in on stdin, not argv: no length limit, and text
        // starting with "-" can't be mistaken for a flag.
        let mut stdin = child.stdin.take().ok_or("no stdin")?;
        let stdout = child.stdout.take().ok_or("no stdout")?;
        let mut stderr = child.stderr.take().ok_or("no stderr")?;
        let prompt = prompt.to_string();
        std::thread::spawn(move || {
            let _ = stdin.write_all(prompt.as_bytes());
            // dropping stdin closes it, which tells claude the prompt is complete
        });

        let id = self.next.fetch_add(1, Ordering::Relaxed) + 1;
        let child = Arc::new(Mutex::new(child));
        self.running.lock().unwrap().insert(id, Run { owner: owner.to_string(), child: child.clone() });

        let err_buf = Arc::new(Mutex::new(String::new()));
        let err_writer = err_buf.clone();
        let err_thread = std::thread::spawn(move || {
            let mut s = String::new();
            let _ = stderr.read_to_string(&mut s);
            *err_writer.lock().unwrap() = s;
        });
        let target = owner.to_string();
        let running = self.running.clone();
        std::thread::spawn(move || {
            for line in BufReader::new(stdout).lines().map_while(Result::ok) {
                if !line.trim().is_empty() {
                    let _ = app.emit_to(target.as_str(), "claude-line", Line { id, line });
                }
            }
            let _ = err_thread.join();
            let code = child.lock().unwrap().wait().ok().and_then(|s| s.code());
            running.lock().unwrap().remove(&id);
            let err = err_buf.lock().unwrap().clone();
            let tail: String = err.chars().rev().take(2000).collect::<Vec<_>>().into_iter().rev().collect();
            let _ = app.emit_to(target.as_str(), "claude-done", Done { id, code, stderr: tail });
        });
        Ok(id)
    }

    /// Stops a run (the popover closed). Its `claude-done` still arrives.
    pub fn cancel(&self, id: u32) {
        if let Some(r) = self.running.lock().unwrap().remove(&id) {
            let _ = r.child.lock().unwrap().kill();
        }
    }

    pub fn cancel_owned_by(&self, owner: &str) {
        let ids: Vec<u32> = self.running.lock().unwrap().iter().filter(|(_, r)| r.owner == owner).map(|(id, _)| *id).collect();
        for id in ids {
            self.cancel(id);
        }
    }

    pub fn cancel_all(&self) {
        let ids: Vec<u32> = self.running.lock().unwrap().keys().copied().collect();
        for id in ids {
            self.cancel(id);
        }
    }
}

// ---------------- commands ----------------

#[tauri::command]
pub async fn claude_status(command: String) -> Result<Status, String> {
    tauri::async_runtime::spawn_blocking(move || status(&command)).await.map_err(|e| e.to_string())
}

#[tauri::command]
pub fn claude_ask(
    app: AppHandle,
    window: tauri::Webview,
    runs: tauri::State<Runs>,
    command: String,
    model: String,
    cwd: String,
    prompt: String,
) -> Result<u32, String> {
    runs.start(app, window.label(), &command, &model, &cwd, &prompt)
}

#[tauri::command]
pub fn claude_cancel(runs: tauri::State<Runs>, id: u32) {
    runs.cancel(id)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_runs_claude() {
        assert!(check_command("claude").is_ok());
        assert!(check_command("/opt/homebrew/bin/claude").is_ok());
        assert!(check_command("/Users/me/bin/claude-wrapper").is_ok());
        assert!(check_command("/bin/sh").is_err());
        assert!(check_command("").is_err());
    }

    #[test]
    fn model_names_cannot_be_flags() {
        assert!(check_model("haiku").is_ok());
        assert!(check_model("claude-haiku-4-5").is_ok());
        assert!(check_model("--dangerously-skip-permissions").is_err());
        assert!(check_model("haiku --tools Bash").is_err());
    }

    #[test]
    fn quick_runs_are_read_only_and_unsaved() {
        let a = quick_args("haiku");
        let tools = a.iter().position(|x| x == "--tools").unwrap();
        assert_eq!(a[tools + 1], "Read,Grep,Glob");
        assert!(a.contains(&"--no-session-persistence".to_string()));
        assert_eq!(&a[a.len() - 2..], ["--model", "haiku"]);
        assert!(!quick_args("").contains(&"--model".to_string()));
    }
}
