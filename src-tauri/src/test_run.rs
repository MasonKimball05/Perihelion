//! Runs a project's tests for the Tests panel and streams what they print.
//! Which command, and what its output means, is decided in
//! src/modules/tests/ (runners.ts and parse.ts). The program is started
//! directly, not through a shell, so a test's name can't be read as one.

use serde::Serialize;
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Emitter};

struct Run {
    owner: String,
    child: Arc<Mutex<Child>>,
}

#[derive(Default)]
pub struct TestRuns {
    next: AtomicU32,
    running: Arc<Mutex<HashMap<u32, Run>>>,
}

/// Whole lines, several at once: a big suite prints thousands.
#[derive(Clone, Serialize)]
struct Output {
    id: u32,
    /// "out" or "err": each is read in its own order.
    stream: &'static str,
    lines: Vec<String>,
}

#[derive(Clone, Serialize)]
struct Done {
    id: u32,
    /// None when it was stopped.
    code: Option<i32>,
}

/// Reads whole lines and hands them on, all that have arrived in one go.
fn forward(from: impl Read, mut send: impl FnMut(Vec<String>)) {
    const MOST: usize = 500;
    let mut r = BufReader::with_capacity(64 * 1024, from);
    let mut lines = Vec::new();
    let mut buf = Vec::new();
    loop {
        buf.clear();
        match r.read_until(b'\n', &mut buf) {
            Ok(0) | Err(_) => break,
            Ok(_) => {
                let text = String::from_utf8_lossy(&buf);
                lines.push(text.trim_end_matches(['\n', '\r']).to_string());
                if lines.len() >= MOST || !r.buffer().contains(&b'\n') {
                    send(std::mem::take(&mut lines));
                }
            }
        }
    }
    if !lines.is_empty() {
        send(lines);
    }
}

impl TestRuns {
    fn start(&self, app: AppHandle, owner: &str, dir: &str, program: &str, args: &[String]) -> Result<u32, String> {
        let mut command = Command::new(crate::platform::program(program));
        command
            .args(args)
            .current_dir(dir)
            .env("NO_COLOR", "1")
            .env("PYTHONUNBUFFERED", "1")
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        // An npm test script may watch for changes unless it's told it can't. Not for
        // the others: with it, Vitest fails a new snapshot instead of saving it.
        if program == "npm" {
            command.env("CI", "1");
        }
        #[cfg(unix)]
        {
            use std::os::unix::process::CommandExt;
            command.process_group(0); // so Stop ends everything it started (npx → node)
        }
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            command.creation_flags(CREATE_NO_WINDOW);
        }
        let mut child = command.spawn().map_err(|e| match e.kind() {
            std::io::ErrorKind::NotFound => format!("`{program}` isn't installed, or isn't on your PATH."),
            _ => format!("couldn't start `{program}`: {e}"),
        })?;
        let out = child.stdout.take().ok_or("no stdout")?;
        let err = child.stderr.take().ok_or("no stderr")?;
        let id = self.next.fetch_add(1, Ordering::Relaxed) + 1;
        let child = Arc::new(Mutex::new(child));
        self.running.lock().unwrap().insert(id, Run { owner: owner.to_string(), child: child.clone() });

        let target = owner.to_string();
        let running = self.running.clone();
        std::thread::spawn(move || {
            let send = |stream: &'static str| {
                let (app, target) = (app.clone(), target.clone());
                move |lines| drop(app.emit_to(target.as_str(), "test-output", Output { id, stream, lines }))
            };
            let on_err = send("err");
            let errors = std::thread::spawn(move || forward(err, on_err));
            forward(out, send("out"));
            let _ = errors.join();
            // Not wait(): Stop needs the child too, if it's still busy after its last output.
            let code = loop {
                match child.lock().unwrap().try_wait() {
                    Ok(None) => {}
                    Ok(Some(status)) => break status.code(),
                    Err(_) => break None,
                }
                std::thread::sleep(std::time::Duration::from_millis(30));
            };
            running.lock().unwrap().remove(&id);
            let _ = app.emit_to(target.as_str(), "test-done", Done { id, code });
        });
        Ok(id)
    }

    /// Stops a run. Its `test-done` still arrives.
    fn cancel(&self, id: u32) {
        let run = self.running.lock().unwrap().remove(&id);
        if let Some(r) = run {
            crate::check::stop(&mut r.child.lock().unwrap());
        }
    }

    pub fn cancel_owned_by(&self, owner: Option<&str>) {
        let ids: Vec<u32> = self.running.lock().unwrap().iter().filter(|(_, r)| owner.is_none_or(|o| r.owner == o)).map(|(id, _)| *id).collect();
        for id in ids {
            self.cancel(id);
        }
    }
}

#[tauri::command]
pub fn tests_start(app: AppHandle, window: tauri::Webview, runs: tauri::State<TestRuns>, dir: String, program: String, args: Vec<String>) -> Result<u32, String> {
    runs.start(app, window.label(), &dir, &program, &args)
}

#[tauri::command]
pub fn tests_stop(runs: tauri::State<TestRuns>, id: u32) {
    runs.cancel(id)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn output_comes_in_whole_lines() {
        let mut got = Vec::new();
        forward("a\r\nb\n\nlast".as_bytes(), |lines| got.extend(lines));
        assert_eq!(got, ["a", "b", "", "last"]);
    }

    #[test]
    fn a_long_output_is_handed_on_in_parts() {
        let text = "line\n".repeat(1200);
        let mut parts = Vec::new();
        forward(text.as_bytes(), |lines| parts.push(lines.len()));
        assert_eq!(parts.iter().sum::<usize>(), 1200);
        assert!(parts.iter().all(|&n| n <= 500));
    }
}
