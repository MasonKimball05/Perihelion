//! macOS gives apps launched from Finder or the Dock a minimal PATH. A
//! terminal gets your full one because your shell builds it from ~/.zprofile
//! and friends. So at startup we ask a login shell for its PATH and use that.

use std::process::Command;

const MARKER: &str = "__PERIHELION_PATH__";

/// Language servers installed as Perihelion's own npm dev-dependencies (pyright)
/// live in the repo's node_modules/.bin, so they work with no global install.
/// That folder exists where Perihelion was built from source; a copy of the app on
/// another machine has none, so it's only added when it's there.
fn bundled_bin() -> Option<std::path::PathBuf> {
    let dir = std::path::PathBuf::from(concat!(env!("CARGO_MANIFEST_DIR"), "/../node_modules/.bin"));
    dir.is_dir().then_some(dir)
}

pub fn adopt_login_path() {
    if cfg!(windows) {
        // Windows apps get the full PATH already; just add Perihelion's bundled tools.
        let path = std::env::var_os("PATH").unwrap_or_default();
        let joined = std::env::join_paths(std::env::split_paths(&path).chain(bundled_bin())).unwrap_or(path);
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

    if let Some(bundled) = bundled_bin() {
        path = format!("{path}:{}", bundled.display());
    }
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
