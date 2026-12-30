//! The transport half of the Debug Adapter Protocol.
//!
//! DAP is to debugging what LSP is to code intelligence: an editor talks to a
//! "debug adapter" (debugpy for Python, Delve for Go) in JSON messages, and
//! the adapter drives the real debugger. Messages are framed exactly like LSP
//! (`Content-Length: N\r\n\r\n{json}`), so this reuses lsp.rs's FrameParser.
//!
//! Three ways to reach an adapter:
//! - stdio: the adapter reads stdin and writes stdout (debugpy's adapter).
//! - tcp: the adapter listens on a port and prints where (Delve's `dlv dap
//!   --listen=127.0.0.1:0` prints "DAP server listening at: 127.0.0.1:53419").
//! - connect: an adapter that's already running, e.g. inside a program
//!   started with `python -m debugpy --listen 5678`. Perihelion starts nothing.
//!
//! As with LSP, Rust never looks inside the JSON: src/debug/ in TypeScript
//! does all the protocol work.

use crate::lsp::{frame, FrameParser};
use serde::Serialize;
use crate::outbox::Outbox;
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::TcpStream;
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{mpsc, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Emitter};

struct Adapter {
    owner: String,
    /// None for an adapter Perihelion connected to rather than started.
    child: Option<Child>,
    /// Kept to shut the connection down on stop (the reading thread holds a clone).
    stream: Option<TcpStream>,
    /// Where a TCP adapter listens: js-debug wants a second connection there
    /// for each program it debugs (its "child sessions").
    address: Option<String>,
    writer: Outbox,
}

#[derive(Default)]
pub struct Adapters {
    next: AtomicU32,
    running: Mutex<HashMap<u32, Adapter>>,
}

#[derive(Clone, Serialize)]
struct DapEvent {
    id: u32,
    message: String,
}

/// "DAP server listening at: 127.0.0.1:53419" (Delve) or "Debug server
/// listening at 127.0.0.1:57078" (js-debug) → "127.0.0.1:53419".
pub fn listening_address(line: &str) -> Option<String> {
    let at = line.find("listening at")? + "listening at".len();
    let addr = line[at..].trim_start_matches(':').trim();
    is_local(addr).then(|| addr.to_string())
}

/// Only ever connect to this machine.
pub fn is_local(addr: &str) -> bool {
    addr.starts_with("127.0.0.1:") || addr.starts_with("localhost:") || addr.starts_with("[::1]:")
}

/// Reads framed messages from `src` and emits them to the owning window.
fn pump(app: AppHandle, owner: String, id: u32, mut src: impl Read + Send + 'static) {
    std::thread::spawn(move || {
        let mut parser = FrameParser::default();
        let mut chunk = [0u8; 16 * 1024];
        while let Ok(n) = src.read(&mut chunk) {
            if n == 0 {
                break;
            }
            for message in parser.push(&chunk[..n]) {
                let _ = app.emit_to(owner.as_str(), "dap-message", DapEvent { id, message });
            }
        }
        let _ = app.emit_to(owner.as_str(), "dap-exit", id);
    });
}

/// Forwards an adapter's own log lines (not protocol) to the window.
fn log_lines(app: AppHandle, owner: String, id: u32, src: impl Read + Send + 'static) {
    std::thread::spawn(move || {
        for line in BufReader::new(src).lines().map_while(Result::ok) {
            let _ = app.emit_to(owner.as_str(), "dap-log", DapEvent { id, message: line });
        }
    });
}

impl Adapters {
    pub fn start(&self, app: AppHandle, owner: &str, command: &str, args: &[String], cwd: &str, tcp: bool) -> Result<u32, String> {
        let mut child = Command::new(crate::platform::program(command))
            .args(args)
            .current_dir(cwd)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|e| format!("couldn't start `{command}`: {e}. Is it installed and on your PATH?"))?;
        let id = self.next.fetch_add(1, Ordering::Relaxed) + 1;
        let stdout = child.stdout.take().ok_or("no stdout")?;
        let stderr = child.stderr.take().ok_or("no stderr")?;
        log_lines(app.clone(), owner.into(), id, stderr);

        let mut address = None;
        let writer: Box<dyn Write + Send> = if tcp {
            // Wait (briefly) for the adapter to say where it's listening, then connect.
            let (tx, rx) = mpsc::channel();
            let (log_app, log_owner) = (app.clone(), owner.to_string());
            std::thread::spawn(move || {
                let mut sent = false;
                for line in BufReader::new(stdout).lines().map_while(Result::ok) {
                    if !sent {
                        if let Some(addr) = listening_address(&line) {
                            let _ = tx.send(addr);
                            sent = true;
                            continue;
                        }
                    }
                    let _ = log_app.emit_to(log_owner.as_str(), "dap-log", DapEvent { id, message: line });
                }
            });
            let addr = match rx.recv_timeout(Duration::from_secs(15)) {
                Ok(a) => a,
                Err(_) => {
                    let _ = child.kill();
                    return Err(format!("`{command}` didn't say which port it's listening on"));
                }
            };
            let stream = TcpStream::connect(&addr).map_err(|e| format!("couldn't connect to the debug adapter at {addr}: {e}"))?;
            pump(app, owner.into(), id, stream.try_clone().map_err(|e| e.to_string())?);
            address = Some(addr);
            Box::new(stream)
        } else {
            pump(app, owner.into(), id, stdout);
            Box::new(child.stdin.take().ok_or("no stdin")?)
        };
        self.running.lock().unwrap().insert(id, Adapter { owner: owner.into(), child: Some(child), stream: None, address, writer: Outbox::new(writer) });
        Ok(id)
    }

    /// Connects to an adapter that's already listening on this machine.
    pub fn connect(&self, app: AppHandle, owner: &str, addr: &str) -> Result<u32, String> {
        if !is_local(addr) {
            return Err(format!("Perihelion only connects to debuggers on this Mac (127.0.0.1, localhost or [::1]), not {addr}"));
        }
        let target = std::net::ToSocketAddrs::to_socket_addrs(addr)
            .map_err(|e| format!("bad address {addr}: {e}"))?
            .next()
            .ok_or_else(|| format!("bad address {addr}"))?;
        let stream = TcpStream::connect_timeout(&target, Duration::from_secs(5))
            .map_err(|e| format!("couldn't connect to {addr}: {e} (connection refused means nothing is listening there)"))?;
        let id = self.next.fetch_add(1, Ordering::Relaxed) + 1;
        pump(app, owner.into(), id, stream.try_clone().map_err(|e| e.to_string())?);
        let writer = stream.try_clone().map_err(|e| e.to_string())?;
        self.running.lock().unwrap().insert(id, Adapter { owner: owner.into(), child: None, stream: Some(stream), address: Some(addr.to_string()), writer: Outbox::new(writer) });
        Ok(id)
    }

    /// The address a TCP adapter is listening on (None for stdio adapters).
    pub fn address(&self, id: u32) -> Option<String> {
        self.running.lock().unwrap().get(&id).and_then(|a| a.address.clone())
    }

    pub fn send(&self, id: u32, body: &str) -> Result<(), String> {
        let running = self.running.lock().unwrap();
        running.get(&id).ok_or("the debug adapter isn't running")?.writer.send(frame(body))
    }

    pub fn stop(&self, id: u32) {
        let gone = self.running.lock().unwrap().remove(&id);
        if let Some(a) = gone {
            if let Some(mut child) = a.child {
                let _ = child.kill();
                let _ = child.wait();
            }
            if let Some(stream) = a.stream {
                let _ = stream.shutdown(std::net::Shutdown::Both);
            }
        }
    }

    pub fn stop_owned_by(&self, owner: &str) {
        let ids: Vec<u32> = self.running.lock().unwrap().iter().filter(|(_, a)| a.owner == owner).map(|(id, _)| *id).collect();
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

/// macOS only lets a debugger attach to another process (Delve via
/// debugserver) when Developer Tools access is enabled; otherwise it asks for
/// an admin password on every attach. Reports whether it's on (always true
/// elsewhere). Read-only: Perihelion never changes this setting.
pub fn developer_tools_enabled() -> bool {
    if !cfg!(target_os = "macos") {
        return true;
    }
    std::process::Command::new("/usr/sbin/DevToolsSecurity")
        .arg("-status")
        .output()
        .map(|o| String::from_utf8_lossy(&o.stdout).contains("enabled") && !String::from_utf8_lossy(&o.stdout).contains("disabled"))
        .unwrap_or(true)
}

// ---------------- js-debug (Node) ----------------

/// Microsoft's JavaScript debugger, as a standalone DAP server. Pinned to one
/// release and checked against its published SHA-256 before it's unpacked.
pub const JS_DEBUG_VERSION: &str = "1.140.0";
const JS_DEBUG_SHA256: &str = "27dab92937ec1ab35821ae955aac867544fe06a1b6307229049f2d789af10968";
const JS_DEBUG_MAX_BYTES: u64 = 20 * 1024 * 1024;

fn js_debug_dir() -> PathBuf {
    crate::old_name::data_dir().join(format!("debug-adapters/js-debug-{JS_DEBUG_VERSION}"))
}

/// Path to dapDebugServer.js if js-debug is installed.
pub fn js_debug_server() -> Option<String> {
    let p = js_debug_dir().join("js-debug/src/dapDebugServer.js");
    p.is_file().then(|| p.to_string_lossy().into_owned())
}

/// The checksum in what `shasum` or `certutil` printed: the only word that's 64 hex digits.
fn sha256_in(out: &str) -> String {
    out.split_whitespace().find(|w| w.len() == 64 && w.chars().all(|c| c.is_ascii_hexdigit())).unwrap_or_default().to_ascii_lowercase()
}

/// Downloads, verifies and unpacks js-debug into ~/.perihelion/debug-adapters.
pub fn install_js_debug() -> Result<String, String> {
    let url = format!("https://github.com/microsoft/vscode-js-debug/releases/download/v{JS_DEBUG_VERSION}/js-debug-dap-v{JS_DEBUG_VERSION}.tar.gz");
    let mut res = ureq::get(&url).call().map_err(|e| format!("download failed: {e}"))?;
    let bytes = res.body_mut().with_config().limit(JS_DEBUG_MAX_BYTES).read_to_vec().map_err(|e| e.to_string())?;
    let dir = js_debug_dir();
    let parent = dir.parent().ok_or("bad install folder")?;
    std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    let archive = parent.join(format!(".js-debug-{JS_DEBUG_VERSION}.tar.gz"));
    std::fs::write(&archive, &bytes).map_err(|e| e.to_string())?;
    // The system's own tools (Windows has both too): no new dependencies for a one-off install.
    let mut sum = if cfg!(windows) { Command::new("certutil") } else { Command::new("/usr/bin/shasum") };
    if cfg!(windows) {
        sum.arg("-hashfile").arg(&archive).arg("SHA256");
    } else {
        sum.args(["-a", "256"]).arg(&archive);
    }
    let got = sha256_in(&String::from_utf8_lossy(&sum.output().map_err(|e| e.to_string())?.stdout));
    if got != JS_DEBUG_SHA256 {
        let _ = std::fs::remove_file(&archive);
        return Err(format!("the download didn't match the expected checksum (got {got}); not installing it"));
    }
    let tmp = parent.join(format!(".installing-js-debug-{JS_DEBUG_VERSION}"));
    let _ = std::fs::remove_dir_all(&tmp);
    std::fs::create_dir_all(&tmp).map_err(|e| e.to_string())?;
    let out = Command::new(if cfg!(windows) { "tar" } else { "/usr/bin/tar" }).arg("-xzf").arg(&archive).arg("-C").arg(&tmp).output().map_err(|e| e.to_string())?;
    let _ = std::fs::remove_file(&archive);
    if !out.status.success() {
        return Err(format!("couldn't unpack js-debug: {}", String::from_utf8_lossy(&out.stderr).trim()));
    }
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::rename(&tmp, &dir).map_err(|e| e.to_string())?;
    js_debug_server().ok_or_else(|| "js-debug unpacked, but dapDebugServer.js wasn't where expected".into())
}

/// An executable `cargo build` produced, for debugging Rust with lldb-dap.
#[derive(serde::Serialize, Debug, PartialEq)]
pub struct CargoBinary {
    /// The target's name ("perihelion", "lsp_smoke").
    pub name: String,
    /// "bin" or "example".
    pub kind: String,
    pub path: String,
}

/// The binaries in `cargo build --message-format=json` output (one JSON object per line).
pub fn cargo_binaries(stdout: &str) -> Vec<CargoBinary> {
    let mut out = Vec::new();
    for line in stdout.lines() {
        let Ok(v) = serde_json::from_str::<serde_json::Value>(line) else { continue };
        if v.get("reason").and_then(|r| r.as_str()) != Some("compiler-artifact") {
            continue;
        }
        let Some(path) = v.get("executable").and_then(|e| e.as_str()) else { continue };
        let kinds: Vec<&str> = v.pointer("/target/kind").and_then(|k| k.as_array()).map(|a| a.iter().filter_map(|x| x.as_str()).collect()).unwrap_or_default();
        let Some(kind) = kinds.iter().find(|k| **k == "bin" || **k == "example") else { continue };
        let name = v.pointer("/target/name").and_then(|n| n.as_str()).unwrap_or_default().to_string();
        out.push(CargoBinary { name, kind: (*kind).to_string(), path: path.to_string() });
    }
    out
}

/// Builds the Cargo project in `cwd` (with debug info: the dev profile) and
/// returns its binaries. On failure, the compiler's messages.
pub fn cargo_build(cwd: &str, bin: Option<&str>) -> Result<Vec<CargoBinary>, String> {
    if !std::path::Path::new(cwd).join("Cargo.toml").is_file() {
        return Err(format!("no Cargo.toml in {cwd}"));
    }
    let mut cmd = Command::new("cargo");
    cmd.args(["build", "--message-format=json-render-diagnostics"]).current_dir(cwd);
    if let Some(b) = bin {
        if !b.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-') {
            return Err(format!("not a binary name: {b:?}"));
        }
        cmd.args(["--bin", b]);
    }
    let out = cmd.output().map_err(|e| format!("couldn't run cargo: {e}. Is Rust installed?"))?;
    let stderr = String::from_utf8_lossy(&out.stderr);
    if !out.status.success() {
        return Err(format!("cargo build failed:\n{}", stderr.trim()));
    }
    Ok(cargo_binaries(&String::from_utf8_lossy(&out.stdout)))
}

/// A program holding tests, for debugging one of them.
#[derive(serde::Serialize, Debug, PartialEq)]
pub struct CargoTests {
    pub path: String,
    /// Its package's folder, where cargo runs it.
    pub cwd: String,
    /// The tests in it whose name contains the one asked for.
    pub tests: Vec<String>,
}

/// The test programs in cargo's `--message-format=json` output, with their packages' folders.
fn cargo_test_programs(stdout: &str) -> Vec<(String, String)> {
    let json = stdout.lines().filter_map(|l| serde_json::from_str::<serde_json::Value>(l).ok());
    json.filter(|v| v.pointer("/profile/test").and_then(|t| t.as_bool()) == Some(true))
        .filter_map(|v| {
            let program = v.get("executable")?.as_str()?.to_string();
            let folder = std::path::Path::new(v.get("manifest_path")?.as_str()?).parent()?.to_path_buf();
            Some((crate::platform::normalize(&program), crate::platform::web_path(folder)))
        })
        .collect()
}

/// Builds the tests in `cwd` and finds those called `name`.
pub fn cargo_tests(cwd: &str, name: &str) -> Result<Vec<CargoTests>, String> {
    let out = Command::new("cargo")
        .args(["test", "--no-run", "--message-format=json-render-diagnostics"])
        .current_dir(cwd)
        .output()
        .map_err(|e| format!("couldn't run cargo: {e}. Is Rust installed?"))?;
    if !out.status.success() {
        return Err(format!("the tests don't build:\n{}", String::from_utf8_lossy(&out.stderr).trim()));
    }
    let mut found = Vec::new();
    for (path, cwd) in cargo_test_programs(&String::from_utf8_lossy(&out.stdout)) {
        // The test program lists its own tests: "tests::adds: test".
        let Ok(list) = Command::new(&path).args(["--list", "--format", "terse"]).current_dir(&cwd).output() else { continue };
        let tests: Vec<String> = String::from_utf8_lossy(&list.stdout).lines().filter_map(|l| l.strip_suffix(": test")).filter(|t| t.contains(name)).map(String::from).collect();
        if !tests.is_empty() {
            found.push(CargoTests { path, cwd, tests });
        }
    }
    Ok(found)
}

/// One of the user's own running programs, for "Attach to a process…".
#[derive(serde::Serialize, Debug, PartialEq)]
pub struct Process {
    pub pid: u32,
    /// The executable's name ("api", "python3.12").
    pub name: String,
    /// The full command line, to tell two of the same name apart.
    pub command: String,
}

/// The current user's processes (`ps -x`: no other users', so nothing Perihelion
/// couldn't attach to anyway), newest first.
pub fn processes() -> Result<Vec<Process>, String> {
    let out = std::process::Command::new("/bin/ps")
        .args(["-x", "-o", "pid=,comm=,args="])
        .output()
        .map_err(|e| format!("couldn't list processes: {e}"))?;
    let me = std::process::id();
    let mut list: Vec<Process> = String::from_utf8_lossy(&out.stdout).lines().filter_map(parse_ps_line).filter(|p| p.pid != me).collect();
    list.reverse();
    Ok(list)
}

/// "  4242 /Users/me/api   /Users/me/api --port 8080" → pid, name, command.
fn parse_ps_line(line: &str) -> Option<Process> {
    let line = line.trim_start();
    let (pid, rest) = line.split_once(char::is_whitespace)?;
    let pid = pid.parse().ok()?;
    let rest = rest.trim_start();
    // `comm` can contain spaces too, but `args` starts with it: find where it repeats.
    let (comm, args) = match rest.find(char::is_whitespace) {
        Some(i) => {
            let first = &rest[..i];
            let after = rest[i..].trim_start();
            if after.starts_with(first) { (first, after) } else { (first, rest) }
        }
        None => (rest, rest),
    };
    let name = comm.rsplit('/').next().unwrap_or(comm).to_string();
    Some(Process { pid, name, command: args.to_string() })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    #[cfg(unix)] // uses /bin/ps; attaching to a Go process isn't supported on Windows yet
    fn parses_ps_lines() {
        assert_eq!(
            parse_ps_line("  4242 /Users/me/go/bin/api /Users/me/go/bin/api --port 8080"),
            Some(Process { pid: 4242, name: "api".into(), command: "/Users/me/go/bin/api --port 8080".into() })
        );
        assert_eq!(parse_ps_line("17 zsh -zsh").map(|p| (p.pid, p.name)), Some((17, "zsh".into())));
        assert_eq!(parse_ps_line("not a pid"), None);
        assert!(!processes().unwrap().is_empty());
    }

    #[test]
    fn reads_a_checksum_from_either_system() {
        let sum = "27dab92937ec1ab35821ae955aac867544fe06a1b6307229049f2d789af10968";
        assert_eq!(sha256_in(&format!("{sum}  /Users/me/a.tar.gz\n")), sum);
        assert_eq!(sha256_in(&format!("SHA256 hash of C:\\a.tar.gz:\r\n{}\r\nCertUtil: -hashfile command completed successfully.\r\n", sum.to_uppercase())), sum);
        assert_eq!(sha256_in("nothing"), "");
    }

    #[test]
    fn finds_cargo_test_programs() {
        let line = |test: bool, exe: &str| format!(r#"{{"reason":"compiler-artifact","manifest_path":"/w/c/Cargo.toml","profile":{{"test":{test}}},"executable":{exe}}}"#);
        let out = [line(false, "null"), line(true, r#""/t/c-01""#), line(false, r#""/t/bin""#), r#"{"reason":"build-finished"}"#.into()].join("\n");
        assert_eq!(cargo_test_programs(&out), vec![("/t/c-01".to_string(), "/w/c".to_string())]);
    }

    #[test]
    fn finds_cargo_binaries() {
        let out = [
            r#"{"reason":"compiler-artifact","target":{"kind":["lib"],"name":"perihelion_lib"},"executable":null}"#,
            r#"{"reason":"compiler-artifact","target":{"kind":["bin"],"name":"perihelion"},"executable":"/t/debug/perihelion"}"#,
            r#"{"reason":"compiler-artifact","target":{"kind":["example"],"name":"lsp_smoke"},"executable":"/t/debug/examples/lsp_smoke"}"#,
            r#"{"reason":"build-finished","success":true}"#,
            "not json",
        ]
        .join("\n");
        let b = cargo_binaries(&out);
        assert_eq!(b.iter().map(|x| (x.name.as_str(), x.kind.as_str())).collect::<Vec<_>>(), vec![("perihelion", "bin"), ("lsp_smoke", "example")]);
        assert!(cargo_build("/nonexistent", None).unwrap_err().contains("Cargo.toml"));
    }

    #[test]
    fn connects_only_locally() {
        assert!(is_local("127.0.0.1:5678") && is_local("localhost:5678") && is_local("[::1]:5678"));
        assert!(!is_local("10.0.0.5:5678") && !is_local("example.com:5678") && !is_local("127.0.0.1.evil.com:1"));
    }

    #[test]
    fn finds_the_listening_address_and_refuses_remote_ones() {
        assert_eq!(listening_address("DAP server listening at: 127.0.0.1:53419").as_deref(), Some("127.0.0.1:53419"));
        assert_eq!(listening_address("DAP server listening at: [::1]:9000").as_deref(), Some("[::1]:9000"));
        assert_eq!(listening_address("Debug server listening at 127.0.0.1:57078").as_deref(), Some("127.0.0.1:57078"));
        assert_eq!(listening_address("API server listening at: 10.0.0.5:2345"), None);
        assert_eq!(listening_address("Type 'help' for list of commands."), None);
    }
}
