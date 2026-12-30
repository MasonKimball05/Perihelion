//! Talks to a real language server using Perihelion's own framing code, with no UI:
//! a quick way to see the raw protocol, and to check pyright works.
//!
//!     cargo run --example lsp_smoke
//!
//! It opens a Python file with two mistakes, prints the diagnostics pyright
//! sends back, then asks for completions after `os.pa`.

use perihelion_lib::lsp::{frame, FrameParser};
use serde_json::{json, Value};
use std::io::{Read, Write};
use std::process::{Command, Stdio};
use std::sync::mpsc;
use std::time::Duration;

fn main() {
    let dir = std::env::temp_dir().join("perihelion-lsp-smoke");
    std::fs::create_dir_all(&dir).unwrap();
    let file = dir.join("demo.py");
    let src = "import os\nx: int = \"not an int\"\nprint(undefined_name)\nos.pa";
    std::fs::write(&file, src).unwrap();
    let uri = format!("file://{}", file.display());
    let root = format!("file://{}", dir.display());

    let bin = concat!(env!("CARGO_MANIFEST_DIR"), "/../node_modules/.bin/pyright-langserver");
    let mut child = Command::new(bin)
        .arg("--stdio")
        .current_dir(&dir)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .expect("run `npm install` first");
    let mut stdin = child.stdin.take().unwrap();
    let mut stdout = child.stdout.take().unwrap();

    // A reader thread turns stdout bytes into whole messages.
    let (tx, rx) = mpsc::channel::<Value>();
    std::thread::spawn(move || {
        let mut parser = FrameParser::default();
        let mut buf = [0u8; 8192];
        while let Ok(n) = stdout.read(&mut buf) {
            if n == 0 {
                break;
            }
            for m in parser.push(&buf[..n]) {
                let _ = tx.send(serde_json::from_str(&m).unwrap());
            }
        }
    });
    let mut send = |v: Value| stdin.write_all(&frame(&v.to_string())).unwrap();

    send(json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{
        "processId": null, "rootUri": root, "capabilities": {"workspace": {"configuration": true}}}}));

    let mut diagnostics_seen = false;
    let mut completion_sent = false;
    loop {
        let msg = match rx.recv_timeout(Duration::from_secs(30)) {
            Ok(m) => m,
            Err(_) => panic!("timed out waiting for pyright"),
        };
        let method = msg.get("method").and_then(Value::as_str);
        match (msg.get("id"), method) {
            (Some(id), Some(m)) => {
                // Server → client request: always answer.
                let result = if m == "workspace/configuration" {
                    let n = msg["params"]["items"].as_array().map_or(0, |a| a.len());
                    json!(vec![json!({}); n])
                } else {
                    Value::Null
                };
                send(json!({"jsonrpc":"2.0","id":id,"result":result}));
            }
            (Some(id), None) if id == 1 => {
                println!("initialize OK: server = {}", msg["result"]["serverInfo"]["name"]);
                send(json!({"jsonrpc":"2.0","method":"initialized","params":{}}));
                send(json!({"jsonrpc":"2.0","method":"textDocument/didOpen","params":{
                    "textDocument":{"uri":uri,"languageId":"python","version":1,"text":src}}}));
            }
            (None, Some("textDocument/publishDiagnostics")) if !diagnostics_seen => {
                let d = msg["params"]["diagnostics"].as_array().cloned().unwrap_or_default();
                if d.is_empty() {
                    continue; // pyright sometimes clears first, then reports
                }
                diagnostics_seen = true;
                println!("{} diagnostics:", d.len());
                for x in &d {
                    println!("  line {}: {}", x["range"]["start"]["line"].as_u64().unwrap() + 1, x["message"].as_str().unwrap().lines().next().unwrap());
                }
                if !completion_sent {
                    completion_sent = true;
                    send(json!({"jsonrpc":"2.0","id":2,"method":"textDocument/completion","params":{
                        "textDocument":{"uri":uri},"position":{"line":3,"character":5}}}));
                }
            }
            (Some(id), None) if id == 2 => {
                let items = msg["result"]["items"].as_array().cloned().unwrap_or_default();
                let labels: Vec<&str> = items.iter().filter_map(|i| i["label"].as_str()).take(8).collect();
                println!("completions after `os.pa`: {labels:?}");
                assert!(labels.contains(&"path"), "expected os.path in completions");
                break;
            }
            _ => {}
        }
    }
    let _ = child.kill();
    let _ = child.wait();
    println!("OK");
}
