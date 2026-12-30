fn main() {
    // `preview` is a plugin defined inside Perihelion (src/preview.rs). Declaring it
    // here generates its permission (`preview:allow-event`), which
    // capabilities/preview.json grants to the previewed page and nothing else.
    tauri_build::try_build(tauri_build::Attributes::new().plugin("preview", tauri_build::InlinedPlugin::new().commands(&["event"])))
        .expect("failed to run tauri-build");
}
