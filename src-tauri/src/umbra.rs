//! "Open in Umbra": Umbra is the terminal app that goes with Perihelion. Perihelion only
//! offers it when an installed Umbra opens `umbra:` links (older ones don't),
//! and sends it nothing but a folder: umbra://open?folder=/absolute/path.

use crate::links::percent_encode;
use std::path::{Path, PathBuf};

#[cfg(target_os = "macos")]
fn app() -> Option<PathBuf> {
    use objc2_app_kit::NSWorkspace;
    use objc2_foundation::{NSBundle, NSString, NSURL};
    let url = NSURL::URLWithString(&NSString::from_str("umbra://open"))?;
    // Any app can claim a link type, so go by who it is and not only by what it opens.
    NSWorkspace::sharedWorkspace().URLsForApplicationsToOpenURL(&url).iter().find_map(|app| {
        let id = NSBundle::bundleWithURL(&app)?.bundleIdentifier()?.to_string();
        (id == "com.masonkimball.Umbra").then(|| app.path().map(|p| PathBuf::from(p.to_string())))?
    })
}

#[cfg(not(target_os = "macos"))]
fn app() -> Option<PathBuf> {
    None
}

fn link(folder: &str) -> Result<String, String> {
    let path = Path::new(folder);
    if !path.is_absolute() || !path.is_dir() {
        return Err(format!("{folder} isn't a folder on this computer."));
    }
    Ok(format!("umbra://open?folder={}", percent_encode(folder)))
}

#[tauri::command]
pub fn umbra_installed() -> bool {
    app().is_some()
}

#[tauri::command]
pub async fn umbra_open(folder: String) -> Result<(), String> {
    crate::blocking(move || {
        let link = link(&folder)?;
        let app = app().ok_or("Umbra isn't installed, or is too old to open folders from Perihelion.")?;
        let out = std::process::Command::new("/usr/bin/open").arg("-a").arg(app).arg(link).output().map_err(|e| e.to_string())?;
        if out.status.success() { Ok(()) } else { Err(format!("Couldn't open Umbra: {}", String::from_utf8_lossy(&out.stderr).trim())) }
    })
    .await
}

#[cfg(all(test, unix))]
mod tests {
    #[test]
    fn links_to_folders_only() {
        let dir = tempfile::tempdir().unwrap();
        let odd = dir.path().join("c++ & co");
        std::fs::create_dir(&odd).unwrap();
        assert!(super::link(odd.to_str().unwrap()).unwrap().ends_with("/c%2B%2B%20%26%20co"));
        std::fs::write(dir.path().join("f"), "").unwrap();
        for bad in [dir.path().join("f").to_str().unwrap(), "src", "homebase://pc/x", "/no/such/folder"] {
            assert!(super::link(bad).is_err(), "{bad}");
        }
    }
}
