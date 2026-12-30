//! The Local AI's "check after changes": runs the project's check command
//! (`npx tsc --noEmit`, `cargo check`, …, chosen in src/modules/local-ai/check.ts
//! or set in Settings) in the project folder, and returns what it printed and
//! how it exited, so the errors can go back to the model. One command, a
//! time limit, and the output capped; nothing is typed into a terminal.

use serde::Serialize;
use std::io::Read;
use std::path::Path;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

/// Output kept (the model only needs the first errors).
const MAX_OUTPUT: usize = 200 * 1024;

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct CheckResult {
    /// None when it was stopped (timed out) or killed by a signal.
    pub code: Option<i32>,
    /// stdout then stderr, as a person would see them in a terminal.
    pub output: String,
    pub timed_out: bool,
    pub ms: u64,
}

fn shell(command: &str) -> Command {
    if cfg!(windows) {
        let mut c = Command::new("cmd");
        c.args(["/D", "/S", "/C", command]);
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            c.creation_flags(CREATE_NO_WINDOW); // no console window flashing up
        }
        c
    } else {
        // PATH is already the login shell's (shell_env.rs), so a plain sh will do.
        let mut c = Command::new("/bin/sh");
        c.args(["-c", command]);
        #[cfg(unix)]
        {
            use std::os::unix::process::CommandExt;
            c.process_group(0); // so a timeout can stop everything it started (npx → node)
        }
        c
    }
}

fn read_capped(mut r: impl Read) -> Vec<u8> {
    let mut out = Vec::new();
    let mut buf = [0u8; 8192];
    while let Ok(n) = r.read(&mut buf) {
        if n == 0 {
            break;
        }
        if out.len() < MAX_OUTPUT {
            out.extend_from_slice(&buf[..n.min(MAX_OUTPUT - out.len())]);
        }
    }
    out
}

pub fn stop(child: &mut std::process::Child) {
    #[cfg(unix)]
    {
        // The whole process group, not just sh.
        let _ = Command::new("kill").args(["-TERM", &format!("-{}", child.id())]).status();
    }
    #[cfg(windows)]
    {
        let _ = Command::new("taskkill").args(["/T", "/F", "/PID", &child.id().to_string()]).stdout(Stdio::null()).stderr(Stdio::null()).status();
    }
    let _ = child.kill();
}

pub fn run(dir: &Path, command: &str, timeout: Duration) -> Result<CheckResult, String> {
    if command.trim().is_empty() {
        return Err("no check command".into());
    }
    let start = Instant::now();
    let mut child = shell(command)
        .current_dir(dir)
        .env("CI", "1") // tools skip colours, spinners and prompts
        .env("NO_COLOR", "1")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("couldn't run `{command}`: {e}"))?;
    let out = child.stdout.take().map(|o| std::thread::spawn(move || read_capped(o)));
    let err = child.stderr.take().map(|e| std::thread::spawn(move || read_capped(e)));
    let mut timed_out = false;
    let status = loop {
        if let Some(s) = child.try_wait().map_err(|e| e.to_string())? {
            break Some(s);
        }
        if start.elapsed() > timeout {
            timed_out = true;
            stop(&mut child);
            let _ = child.wait();
            break None;
        }
        std::thread::sleep(Duration::from_millis(50));
    };
    let mut output = out.and_then(|h| h.join().ok()).unwrap_or_default();
    output.extend(err.and_then(|h| h.join().ok()).unwrap_or_default());
    Ok(CheckResult {
        code: status.and_then(|s| s.code()),
        output: String::from_utf8_lossy(&output).into_owned(),
        timed_out,
        ms: start.elapsed().as_millis() as u64,
    })
}

#[tauri::command]
pub async fn run_check(root: String, command: String, timeout_secs: Option<u64>) -> Result<CheckResult, String> {
    let timeout = Duration::from_secs(timeout_secs.unwrap_or(120).clamp(5, 900));
    tauri::async_runtime::spawn_blocking(move || run(Path::new(&root), &command, timeout)).await.map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    #[cfg(unix)]
    fn runs_in_the_folder_and_reports_the_exit() {
        let t = tempfile::tempdir().unwrap();
        std::fs::write(t.path().join("a.txt"), "x").unwrap();
        let ok = run(t.path(), "ls", Duration::from_secs(10)).unwrap();
        assert_eq!(ok.code, Some(0));
        assert!(ok.output.contains("a.txt"));
        let bad = run(t.path(), "echo oops >&2; exit 3", Duration::from_secs(10)).unwrap();
        assert_eq!(bad.code, Some(3));
        assert!(bad.output.contains("oops"));
    }

    #[test]
    #[cfg(unix)]
    fn stops_at_the_time_limit() {
        let t = tempfile::tempdir().unwrap();
        let r = run(t.path(), "sleep 30", Duration::from_millis(300)).unwrap();
        assert!(r.timed_out && r.code.is_none() && r.ms < 5000);
    }
}
