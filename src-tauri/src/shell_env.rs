//! macOS gives apps launched from Finder or the Dock a minimal PATH. A
//! terminal gets your full one because your shell builds it from ~/.zprofile
//! and friends. So at startup we ask a login shell for its PATH and use that.

use std::process::Command;

const MARKER: &str = "__LOOM_PATH__";

pub fn adopt_login_path() {
    if cfg!(windows) {
        // Windows apps get the full PATH already; just add Loom's bundled tools.
        let path = std::env::var_os("PATH").unwrap_or_default();
        let bundled = std::path::PathBuf::from(concat!(env!("CARGO_MANIFEST_DIR"), "/../node_modules/.bin"));
        let joined = std::env::join_paths(std::env::split_paths(&path).chain([bundled])).unwrap_or(path);
        std::env::set_var("PATH", joined);
        return;
    }
    let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/zsh".into());
    // Markers around the value, because a login shell may print a banner or
    // other noise from your dotfiles before or after it.
    let script = format!("printf '{MARKER}%s{MARKER}' \"$PATH\"");
    let mut path = Command::new(&shell)
        .args(["-l", "-c", &script])
        .output()
        .ok()
        .and_then(|o| extract(&String::from_utf8_lossy(&o.stdout)))
        .unwrap_or_else(|| std::env::var("PATH").unwrap_or_default());

    // Language servers installed as Loom's own npm dev-dependencies
    // (pyright) live in node_modules/.bin, so they work with no global install.
    let bundled = concat!(env!("CARGO_MANIFEST_DIR"), "/../node_modules/.bin");
    path = format!("{path}:{bundled}");
    std::env::set_var("PATH", path);
}

fn extract(out: &str) -> Option<String> {
    let start = out.find(MARKER)? + MARKER.len();
    let end = start + out[start..].find(MARKER)?;
    Some(out[start..end].to_string()).filter(|p| !p.is_empty())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extracts_path_from_noisy_output() {
        let out = format!("Welcome!\n{MARKER}/opt/homebrew/bin:/usr/bin{MARKER}\nbye");
        assert_eq!(extract(&out).as_deref(), Some("/opt/homebrew/bin:/usr/bin"));
        assert_eq!(extract("no markers"), None);
    }
}
