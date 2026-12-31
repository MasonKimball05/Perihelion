//! The few things that differ between macOS and Windows, in one place.
//!
//! Perihelion started as a Mac app. On Windows the main differences are paths
//! (`C:\Users\me\proj`) and the shell (PowerShell instead of zsh). The
//! frontend joins and compares paths with "/", so every path Rust hands to
//! the webview goes through `web_path`, which uses "/" on Windows too.
//! Windows itself accepts "/" in paths, so they work when they come back.
//! See docs/WINDOWS.md.

use std::path::Path;

/// A path as the webview should see it: "/" separators, and no `\\?\`
/// prefix (which `canonicalize` adds on Windows).
pub fn web_path(p: impl AsRef<Path>) -> String {
    let s = p.as_ref().to_string_lossy();
    normalize(&s)
}

pub fn normalize(s: &str) -> String {
    if cfg!(windows) {
        let s = s.strip_prefix(r"\\?\UNC\").map(|r| format!(r"\\{r}")).unwrap_or_else(|| s.strip_prefix(r"\\?\").unwrap_or(s).to_string());
        s.replace('\\', "/")
    } else {
        s.to_string()
    }
}

/// The shell new terminals run, and its arguments.
/// macOS/Linux: your login shell (`$SHELL -l`, so ~/.zprofile applies).
/// Windows: PowerShell 7 (`pwsh`) if it's installed, else Windows PowerShell.
pub fn default_shell() -> (String, Vec<String>) {
    if cfg!(windows) {
        let pwsh = which("pwsh.exe");
        let shell = pwsh.unwrap_or_else(|| "powershell.exe".into());
        (shell, vec!["-NoLogo".into()])
    } else {
        (std::env::var("SHELL").unwrap_or_else(|_| "/bin/zsh".into()), vec!["-l".into()])
    }
}

/// The shell new terminals run: the `terminal.shell` setting, else yours.
pub fn shell(setting: &str) -> (String, Vec<String>) {
    let setting = setting.trim();
    if setting.is_empty() {
        return default_shell();
    }
    let name = setting.rsplit(['/', '\\']).next().unwrap_or("").to_ascii_lowercase();
    let args: &[&str] = match name.strip_suffix(".exe").unwrap_or(&name) {
        "pwsh" | "powershell" => &["-NoLogo"],
        "cmd" => &[],
        _ => &["-l"], // a login shell, as the default is
    };
    (program(setting), args.iter().map(|a| a.to_string()).collect())
}

/// The program to run for `name`. On Windows a bare name like
/// `pyright-langserver` or `claude` may be an npm shim (`.cmd`), which
/// `Command::new` won't find on its own (it only adds `.exe`), so look it up
/// on PATH with each extension in PATHEXT. Anything else is returned as is.
pub fn program(name: &str) -> String {
    if !cfg!(windows) || name.contains(['/', '\\']) || Path::new(name).extension().is_some() {
        return name.to_string();
    }
    let exts = std::env::var("PATHEXT").unwrap_or_else(|_| ".COM;.EXE;.BAT;.CMD".into());
    exts.split(';')
        .filter(|e| !e.is_empty())
        .find_map(|e| which(&format!("{name}{}", e.to_ascii_lowercase())))
        .unwrap_or_else(|| name.to_string())
}

/// The first `name` on PATH.
pub fn which(name: &str) -> Option<String> {
    let path = std::env::var_os("PATH")?;
    std::env::split_paths(&path).map(|d| d.join(name)).find(|p| p.is_file()).map(|p| p.to_string_lossy().into_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn terminals_run_the_shell_you_chose() {
        assert_eq!(shell(" "), default_shell());
        assert_eq!(shell("/bin/bash"), ("/bin/bash".into(), vec!["-l".into()]));
        assert_eq!(shell(r"C:\Program Files\PowerShell\7\pwsh.exe").1, ["-NoLogo"]);
        assert!(shell(r"C:\Windows\System32\cmd.exe").1.is_empty());
    }

    #[test]
    fn web_paths_use_forward_slashes() {
        if cfg!(windows) {
            assert_eq!(normalize(r"C:\Users\me\proj\a.py"), "C:/Users/me/proj/a.py");
            assert_eq!(normalize(r"\\?\C:\Users\me"), "C:/Users/me");
            assert_eq!(normalize(r"\\?\UNC\server\share\x"), "//server/share/x");
        } else {
            assert_eq!(normalize("/Users/me/a\\b.py"), "/Users/me/a\\b.py"); // a backslash is a legal file-name character on Unix
        }
    }
}
