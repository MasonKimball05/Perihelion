//! Your own modules: JavaScript files in ~/.perihelion/modules that Perihelion loads at
//! startup, with the same powers as the built-in modules (see
//! docs/MODULES.md, "Without rebuilding").
//!
//! They're served from a `perihelion-module://` URL scheme rather than read into
//! the page as strings: the page's Content-Security-Policy only allows
//! scripts from Perihelion itself and this scheme, and the scheme serves nothing
//! but plain `.js` / `.mjs` files directly inside ~/.perihelion/modules.
//!
//! This runs code with Perihelion's full access (files, terminals). That's the
//! point, and why only that folder in your home directory counts: nothing in
//! a project you open can add a module.

use std::path::PathBuf;
use tauri::http::{Request, Response, StatusCode};

pub const SCHEME: &str = "perihelion-module";

pub fn modules_dir() -> PathBuf {
    crate::old_name::data_dir().join("modules")
}

/// A file name Perihelion will load: letters, digits, `-`, `_`, `.`, ending in .js or .mjs, no path.
pub fn valid_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 100
        && !name.starts_with('.')
        && (name.ends_with(".js") || name.ends_with(".mjs"))
        && name.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
        && !name.contains("..")
}

/// The module files, sorted (so load order is predictable: prefix "10-" etc. to order them).
pub fn list() -> Vec<String> {
    let Ok(entries) = std::fs::read_dir(modules_dir()) else { return Vec::new() };
    let mut names: Vec<String> = entries
        .flatten()
        .filter(|e| e.path().is_file())
        .filter_map(|e| e.file_name().into_string().ok())
        .filter(|n| valid_name(n))
        .collect();
    names.sort();
    names
}

/// `perihelion-module://localhost/hello.js` → the file's contents, as JavaScript.
pub fn serve(request: Request<Vec<u8>>) -> Response<Vec<u8>> {
    let path = request.uri().path().trim_start_matches('/');
    let name = percent_decode(path);
    let respond = |status: StatusCode, body: Vec<u8>, js: bool| {
        Response::builder()
            .status(status)
            .header("Content-Type", if js { "text/javascript; charset=utf-8" } else { "text/plain" })
            // The page's origin differs from this scheme's: module scripts need CORS.
            .header("Access-Control-Allow-Origin", "*")
            .header("Cache-Control", "no-store")
            .body(body)
            .unwrap()
    };
    if !valid_name(&name) {
        return respond(StatusCode::NOT_FOUND, b"not a module file".to_vec(), false);
    }
    match std::fs::read(modules_dir().join(&name)) {
        Ok(bytes) => respond(StatusCode::OK, bytes, true),
        Err(_) => respond(StatusCode::NOT_FOUND, b"no such module".to_vec(), false),
    }
}

/// Just enough decoding for file names (%20 and friends); anything odd fails validation after.
fn percent_decode(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            let hex = std::str::from_utf8(&bytes[i + 1..i + 3]).ok().and_then(|h| u8::from_str_radix(h, 16).ok());
            if let Some(b) = hex {
                out.push(b);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

#[tauri::command]
pub fn user_modules() -> Vec<String> {
    list()
}

#[tauri::command]
pub fn user_modules_dir() -> String {
    modules_dir().to_string_lossy().into_owned()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_plain_module_files() {
        for ok in ["hello.js", "10-todo.mjs", "my_module.v2.js"] {
            assert!(valid_name(ok), "{ok}");
        }
        for bad in ["", ".hidden.js", "../x.js", "a/b.js", "x.ts", "x.js.map", "a..js", "white space.js", "%2e%2e.js"] {
            assert!(!valid_name(bad), "{bad}");
        }
        assert_eq!(percent_decode("my%2Dmod.js"), "my-mod.js");
        assert!(!valid_name(&percent_decode("..%2Fsecret.js")));
        assert_eq!(percent_decode("é%4"), "é%4", "no panic on short or non-ASCII input");
    }
}
