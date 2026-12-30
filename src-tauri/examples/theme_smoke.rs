//! Installs theme extensions from Open VSX into a scratch folder, with no UI:
//! a quick check that real .vsix files unpack the way Perihelion expects.
//!
//!     cargo run --example theme_smoke -- /tmp/perihelion-themes dracula-theme.theme-dracula sdras.night-owl
//!
//! With no ids it searches for "dark" and prints the first results instead.
//! An id with a platform, `rust-lang.rust-analyzer@darwin-arm64` (or `@` for
//! this machine's), downloads that build and lists its executable files
//! without installing anything.

use perihelion_lib::extensions;
use std::path::Path;

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let Some((dir, ids)) = args.split_first() else {
        for r in extensions::search("dark", "Themes").unwrap() {
            println!("{}.{}  {} ({} downloads)", r.namespace, r.name, r.display_name, r.download_count);
        }
        return;
    };
    for id in ids {
        if let Some((id, platform)) = id.split_once('@') {
            let (ns, name) = id.split_once('.').expect("ids look like publisher.name");
            let platform = if platform.is_empty() { extensions::current_platform() } else { platform.to_string() };
            let meta = extensions::metadata(ns, name, Some(&platform)).unwrap();
            let vsix = extensions::Vsix::open(extensions::download_vsix(&meta, 200 * 1024 * 1024).unwrap()).unwrap();
            println!("{id} {} for {}: {} files", meta.version, meta.target_platform, vsix.paths().len());
            let mut vsix = vsix;
            for p in vsix.paths() {
                if vsix.read(&p, 200 * 1024 * 1024).unwrap().is_some_and(|f| f.executable) {
                    println!("  executable: {p}");
                }
            }
            continue;
        }
        let (ns, name) = id.split_once('.').expect("ids look like publisher.name");
        match extensions::install_themes_into(Path::new(dir), ns, name) {
            Ok(m) => {
                println!("{id} {}: {} themes, {} files", m.version, m.themes.len(), m.files.len());
                for t in &m.themes {
                    println!("  {} ({}) {}", t.label, t.ui_theme, t.path);
                }
            }
            Err(e) => println!("{id}: FAILED {e}"),
        }
    }
}
