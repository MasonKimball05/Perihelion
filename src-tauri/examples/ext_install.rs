//! Installs Open VSX extensions (colour themes, snippets) without the UI,
//! using the same code the Extensions → Themes / Snippets tabs use. Handy for
//! testing with a throwaway HOME:
//!
//!     HOME=/tmp/periheliontest cargo run --example ext_install -- EricSia.pythonsnippets3
//!
//! `js-debug` installs the Node debugger (the pinned, checksum-checked one):
//!
//!     HOME=/tmp/periheliontest cargo run --example ext_install -- js-debug
//!
//! With no ids it lists what's installed.

fn main() {
    let root = perihelion_lib::extensions::extensions_dir();
    for id in std::env::args().skip(1) {
        if id == "js-debug" {
            match perihelion_lib::dap::install_js_debug() {
                Ok(p) => println!("installed js-debug {} at {p}", perihelion_lib::dap::JS_DEBUG_VERSION),
                Err(e) => eprintln!("js-debug: {e}"),
            }
            continue;
        }
        let Some((publisher, name)) = id.split_once('.') else {
            eprintln!("{id}: expected publisher.name");
            continue;
        };
        match perihelion_lib::extensions::install_themes_into(&root, publisher, name) {
            Ok(m) => println!("installed {} {}: {} themes, {} snippet files", m.id, m.version, m.themes.len(), m.snippets.len()),
            Err(e) => eprintln!("{id}: {e}"),
        }
    }
    for e in perihelion_lib::extensions::list_in(&root) {
        let m = e.manifest;
        println!("{:<40} {:<10} themes={} snippets={}", m.id, m.version, m.themes.len(), m.snippets.len());
    }
}
