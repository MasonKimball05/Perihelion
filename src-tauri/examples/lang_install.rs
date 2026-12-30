//! Installs a catalog language server without the UI, using the same code the
//! Extensions → Languages tab uses. Handy for testing with a throwaway HOME:
//!
//!     HOME=/tmp/periheliontest cargo run --example lang_install -- ruff basedpyright
//!
//! With no ids it prints the catalog and each entry's state.

fn main() {
    let ids: Vec<String> = std::env::args().skip(1).collect();
    let root = perihelion_lib::extensions::extensions_dir();
    for id in &ids {
        match perihelion_lib::language_servers::install_into(&root, id) {
            Ok(m) => println!("installed {} {} ({}, {} files)", m.id, m.version, m.target_platform, m.files.len()),
            Err(e) => eprintln!("{id}: {e}"),
        }
    }
    for s in perihelion_lib::language_servers::describe(&root) {
        println!(
            "{:<14} {:<8} available={:<5} {}",
            s.id,
            s.source,
            s.available,
            s.installed_version.or(s.problem).unwrap_or_default()
        );
    }
}
