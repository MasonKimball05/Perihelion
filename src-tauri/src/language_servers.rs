//! Language servers from VS Code extensions (tier 3 of extension support).
//!
//! A VS Code language extension is a small JavaScript client that starts a
//! real language server. The command it runs lives in that JavaScript, not in
//! package.json, so Perihelion can't discover it without running extension code,
//! which it never does. Instead this file keeps a short, reviewed **catalog**:
//! for each supported extension, which files to extract from the .vsix and how
//! to launch the server inside them. The Rust side owns the catalog because
//! it decides what gets written to disk and what gets executed; the webview
//! only ever names a catalog id.
//!
//! Two kinds of entry:
//! - `OpenVsx`: download the .vsix (the per-platform build for ones that ship
//!   binaries) and extract the server into ~/.perihelion/extensions/<id>/.
//! - `System`: the server comes from elsewhere (Xcode's clangd, `go install`
//!   for gopls). Perihelion just checks whether it's on PATH and, if not, offers the
//!   install command to run in a terminal.
//!
//! The TypeScript side (src/lsp/servers.ts) turns available entries into
//! running servers alongside the ones in settings.json.

use crate::extensions::{self, ExtractedFile, Manifest, Vsix};
use serde::Serialize;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};

/// Big enough for rust-analyzer's per-platform build (~15 MB zipped, ~38 MB unpacked).
const MAX_VSIX: u64 = 120 * 1024 * 1024;
const MAX_FILE: u64 = 120 * 1024 * 1024;
const MAX_TOTAL: u64 = 400 * 1024 * 1024;

pub enum Source {
    OpenVsx {
        publisher: &'static str,
        name: &'static str,
        /// Ships native binaries, so fetch this machine's build (darwin-arm64…).
        per_platform: bool,
        /// Paths inside the extension to extract; "dir/" takes the whole folder.
        extract: &'static [&'static str],
    },
    System {
        /// Shown when the command isn't found, and runnable in Perihelion's terminal.
        install: &'static str,
    },
}

pub enum Launch {
    /// A native program. For OpenVsx entries the path is inside the extension.
    Binary(&'static str),
    /// A JavaScript server run with Node.js, path inside the extension.
    Node(&'static str),
}

pub struct Recipe {
    pub id: &'static str,
    pub label: &'static str,
    pub description: &'static str,
    /// LSP language ids (as src/editor/languages.ts names them) it serves.
    pub languages: &'static [&'static str],
    pub source: Source,
    pub launch: Launch,
    pub args: &'static [&'static str],
    /// Settings servers in settings.json it replaces (basedpyright replaces pyright).
    pub replaces: &'static [&'static str],
    /// Works, but rough edges (needs a matching project, partial features).
    pub experimental: bool,
    /// Only attach to files with one of these in a parent folder (sourcekit-lsp
    /// needs a Package.swift, or every name from another file is an error).
    pub root_markers: &'static [&'static str],
}

/// `initializationOptions` and `workspace/configuration` answers. "${ext}" in a
/// string becomes the extension's install folder.
fn options(id: &str) -> (Value, Value) {
    match id {
        "yaml" => (
            json!({ "l10nPath": "${ext}/dist/l10n" }),
            json!({ "yaml": { "validate": true, "hover": true, "completion": true, "format": { "enable": true }, "schemaStore": { "enable": true } } }),
        ),
        // Off unless asked for: what each name is, for richer colors.
        // Inline hints too (Perihelion's own setting decides which are shown).
        "gopls" => {
            let hints = json!({ "assignVariableTypes": true, "compositeLiteralFields": true, "parameterNames": true, "rangeVariableTypes": true });
            let settings = json!({ "semanticTokens": true, "hints": hints });
            (settings.clone(), json!({ "gopls": settings }))
        }
        "typescript" => (
            // One tsserver rather than two: the second only answers while a big
            // project is still loading, and uses as much memory as the first.
            json!({ "tsserver": { "useSyntaxServer": "never" }, "preferences": {
                "includeInlayParameterNameHints": "literals",
                "includeInlayVariableTypeHints": true,
                "includeInlayVariableTypeHintsWhenTypeMatchesName": false,
                "includeInlayFunctionParameterTypeHints": true,
                "includeInlayFunctionLikeReturnTypeHints": true,
                "includeInlayPropertyDeclarationTypeHints": true,
            } }),
            Value::Null,
        ),
        // It does nothing until it's told all of these. "probe" leaves out files the
        // project's ESLint can't read, such as TypeScript without a parser for it.
        "eslint" => (
            Value::Null,
            json!({
                "validate": "probe",
                "run": "onType",
                "problems": {},
                "rulesCustomizations": [],
                "codeAction": { "disableRuleComment": { "enable": true, "location": "separateLine" }, "showDocumentation": { "enable": true } },
                "codeActionOnSave": { "mode": "all" },
                "options": {},
                "workingDirectory": { "mode": "location" },
            }),
        ),
        "basedpyright" => (
            Value::Null,
            // Its default ("recommended") flags every unknown type; "standard" matches pyright.
            json!({ "basedpyright": { "analysis": { "typeCheckingMode": "standard", "diagnosticMode": "openFilesOnly" } } }),
        ),
        "tailwindcss" => (Value::Null, json!({ "editor": { "tabSize": 2 }, "tailwindCSS": { "emmetCompletions": false, "validate": true } })),
        "ruff" => (json!({ "settings": {} }), Value::Null),
        _ => (Value::Null, Value::Null),
    }
}

pub fn catalog() -> Vec<Recipe> {
    use Launch::*;
    use Source::*;
    vec![
        Recipe {
            id: "basedpyright",
            label: "basedpyright",
            description: "Python type checking, completion and go-to-definition (a pyright fork with extra checks).",
            languages: &["python"],
            source: OpenVsx { publisher: "detachhead", name: "basedpyright", per_platform: false, extract: &["dist/"] },
            launch: Node("dist/server.js"),
            args: &["--stdio"],
            replaces: &["python"],
            experimental: false,
            root_markers: &[],
        },
        Recipe {
            id: "ruff",
            label: "Ruff",
            description: "Very fast Python linting: unused imports, undefined names, style.",
            languages: &["python"],
            source: OpenVsx { publisher: "charliermarsh", name: "ruff", per_platform: true, extract: &["bundled/libs/bin/ruff"] },
            launch: Binary("bundled/libs/bin/ruff"),
            args: &["server"],
            replaces: &[],
            experimental: false,
            root_markers: &[],
        },
        Recipe {
            id: "rust-analyzer",
            label: "rust-analyzer",
            description: "Rust: errors, completion, go-to-definition, inlay types.",
            languages: &["rust"],
            source: OpenVsx { publisher: "rust-lang", name: "rust-analyzer", per_platform: true, extract: &["server/rust-analyzer"] },
            launch: Binary("server/rust-analyzer"),
            args: &[],
            replaces: &["rust"],
            experimental: false,
            root_markers: &[],
        },
        Recipe {
            id: "yaml",
            label: "YAML",
            description: "YAML validation and completion, with schemas for GitHub workflows, Docker Compose and more.",
            languages: &["yaml"],
            source: OpenVsx { publisher: "redhat", name: "vscode-yaml", per_platform: false, extract: &["dist/"] },
            launch: Node("dist/languageserver.js"),
            args: &["--stdio"],
            replaces: &[],
            experimental: false,
            root_markers: &[],
        },
        Recipe {
            id: "svelte",
            label: "Svelte",
            description: "Svelte components: errors and completion across markup, script and style.",
            languages: &["svelte"],
            source: OpenVsx { publisher: "svelte", name: "svelte-vscode", per_platform: false, extract: &["node_modules/"] },
            launch: Node("node_modules/svelte-language-server/bin/server.js"),
            args: &["--stdio"],
            replaces: &[],
            experimental: false,
            root_markers: &[],
        },
        Recipe {
            id: "tailwindcss",
            label: "Tailwind CSS",
            description: "Class name completion and hover for Tailwind projects.",
            languages: &["html", "css", "javascriptreact", "typescriptreact", "svelte"],
            source: OpenVsx { publisher: "bradlc", name: "vscode-tailwindcss", per_platform: false, extract: &["dist/"] },
            launch: Node("dist/tailwindServer.js"),
            args: &["--stdio"],
            replaces: &[],
            experimental: true,
            root_markers: &[],
        },
        Recipe {
            id: "clangd",
            label: "clangd",
            description: "C and C++, using the clangd that comes with Xcode's command line tools.",
            languages: &["c", "cpp"],
            source: System { install: "xcode-select --install" },
            launch: Binary("clangd"),
            args: &[],
            replaces: &[],
            experimental: false,
            root_markers: &[],
        },
        Recipe {
            id: "sourcekit-lsp",
            label: "SourceKit-LSP",
            description: "Swift and Objective-C, using the sourcekit-lsp that comes with Xcode. Best in a Swift package (Package.swift).",
            languages: &["swift", "objective-c", "objective-cpp"],
            source: System { install: "xcode-select --install" },
            launch: Binary("sourcekit-lsp"),
            args: &[],
            replaces: &["swift"],
            experimental: false,
            root_markers: &["Package.swift"],
        },
        Recipe {
            id: "ruby-lsp",
            label: "Ruby LSP",
            description: "Ruby and Rails, from Shopify. Install it with the gem command for the Ruby your project uses.",
            languages: &["ruby"],
            source: System { install: "gem install ruby-lsp" },
            launch: Binary("ruby-lsp"),
            args: &[],
            replaces: &["ruby"],
            experimental: true,
            root_markers: &[],
        },
        Recipe {
            id: "bash",
            label: "Bash",
            description: "Shell scripts: hover docs for commands, go to definition for functions and variables.",
            languages: &["shellscript"],
            source: System { install: "npm install -g bash-language-server" },
            launch: Binary("bash-language-server"),
            args: &["start"],
            replaces: &["bash"],
            experimental: true,
            root_markers: &[],
        },
        Recipe {
            id: "gopls",
            label: "gopls",
            description: "Go, from the Go team.",
            languages: &["go"],
            source: System { install: "go install golang.org/x/tools/gopls@latest" },
            launch: Binary("gopls"),
            args: &[],
            replaces: &["go"],
            experimental: false,
            root_markers: &[],
        },
        Recipe {
            id: "typescript",
            label: "TypeScript & JavaScript",
            description: "TypeScript, JavaScript and React files.",
            languages: &["typescript", "typescriptreact", "javascript", "javascriptreact"],
            source: System { install: "npm install -g typescript-language-server typescript" },
            launch: Binary("typescript-language-server"),
            args: &["--stdio"],
            replaces: &["typescript"],
            experimental: false,
            root_markers: &[],
        },
        // After TypeScript: that's the one to suggest first for these languages.
        Recipe {
            id: "eslint",
            label: "ESLint",
            description: "The project's own ESLint rules for JavaScript and TypeScript, with its fixes. Uses the ESLint installed in the project.",
            languages: &["javascript", "javascriptreact", "typescript", "typescriptreact"],
            source: OpenVsx { publisher: "dbaeumer", name: "vscode-eslint", per_platform: false, extract: &["server/out/"] },
            launch: Node("server/out/eslintServer.js"),
            args: &["--stdio"],
            replaces: &[],
            experimental: false,
            root_markers: &[
                "eslint.config.js", "eslint.config.mjs", "eslint.config.cjs", "eslint.config.ts", "eslint.config.mts", "eslint.config.cts",
                ".eslintrc.js", ".eslintrc.cjs", ".eslintrc.json", ".eslintrc.yaml", ".eslintrc.yml", ".eslintrc",
            ],
        },
    ]
}

/// A program on PATH, like `which`. Perihelion adopts the login shell's PATH at
/// startup (shell_env.rs), so Homebrew and ~/go/bin are included.
pub fn which(program: &str) -> Option<PathBuf> {
    let names = if cfg!(windows) { vec![format!("{program}.exe"), format!("{program}.cmd")] } else { vec![program.to_string()] };
    std::env::split_paths(&std::env::var_os("PATH")?).flat_map(|d| names.iter().map(move |n| d.join(n)).collect::<Vec<_>>()).find(|p| is_executable(p))
}

fn is_executable(p: &Path) -> bool {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        p.metadata().map(|m| m.is_file() && m.permissions().mode() & 0o111 != 0).unwrap_or(false)
    }
    #[cfg(not(unix))]
    p.is_file()
}

/// clangd isn't on PATH on a Mac; it lives in the Xcode toolchain, which
/// `xcrun --find` locates. Only Apple's own: xcrun takes half a second to say no,
/// and Perihelion asks as it starts and each time you come back to it.
fn find_system(program: &str) -> Option<PathBuf> {
    which(program).or_else(|| {
        if !cfg!(target_os = "macos") || !["clangd", "sourcekit-lsp"].contains(&program) {
            return None;
        }
        let out = std::process::Command::new("xcrun").args(["--find", program]).output().ok()?;
        let p = PathBuf::from(String::from_utf8(out.stdout).ok()?.trim());
        (out.status.success() && is_executable(&p)).then_some(p)
    })
}

/// One catalog entry as the UI sees it.
#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ServerInfo {
    pub id: String,
    pub label: String,
    pub description: String,
    pub languages: Vec<String>,
    /// "openvsx" or "system".
    pub source: String,
    /// "publisher.name" for Open VSX entries.
    pub extension: Option<String>,
    pub install_command: Option<String>,
    pub installed_version: Option<String>,
    /// Ready to run: installed (Open VSX) or found (system), and Node.js exists if needed.
    pub available: bool,
    /// Why it can't run yet, in a sentence.
    pub problem: Option<String>,
    pub command: Option<String>,
    pub args: Vec<String>,
    pub initialization_options: Value,
    pub settings: Value,
    pub replaces: Vec<String>,
    pub experimental: bool,
    pub root_markers: Vec<String>,
}

/// Replaces "${ext}" in every string inside `v`.
fn fill(v: &Value, ext: &str) -> Value {
    match v {
        Value::String(s) => Value::String(s.replace("${ext}", ext)),
        Value::Array(a) => Value::Array(a.iter().map(|x| fill(x, ext)).collect()),
        Value::Object(o) => Value::Object(o.iter().map(|(k, x)| (k.clone(), fill(x, ext))).collect()),
        other => other.clone(),
    }
}

/// The catalog with each entry's state, given where extensions live.
pub fn describe(root: &Path) -> Vec<ServerInfo> {
    let node = which("node");
    catalog()
        .into_iter()
        .map(|r| {
            let (init, settings) = options(r.id);
            let mut info = ServerInfo {
                id: r.id.into(),
                label: r.label.into(),
                description: r.description.into(),
                languages: r.languages.iter().map(|s| s.to_string()).collect(),
                source: String::new(),
                extension: None,
                install_command: None,
                installed_version: None,
                available: false,
                problem: None,
                command: None,
                args: r.args.iter().map(|s| s.to_string()).collect(),
                initialization_options: init,
                settings,
                replaces: r.replaces.iter().map(|s| s.to_string()).collect(),
                experimental: r.experimental,
                root_markers: r.root_markers.iter().map(|s| s.to_string()).collect(),
            };
            match &r.source {
                Source::OpenVsx { publisher, name, .. } => {
                    let id = format!("{publisher}.{name}");
                    info.source = "openvsx".into();
                    let dir = root.join(&id);
                    let manifest = extensions::read_manifest(&dir).filter(|m| m.language_server.as_deref() == Some(r.id));
                    info.extension = Some(id);
                    info.installed_version = manifest.map(|m| m.version);
                    let ext = dir.to_string_lossy().into_owned();
                    info.initialization_options = fill(&info.initialization_options, &ext);
                    info.settings = fill(&info.settings, &ext);
                    if info.installed_version.is_some() {
                        match r.launch {
                            Launch::Binary(p) => {
                                info.command = Some(dir.join(exe(p)).to_string_lossy().into_owned());
                                info.available = true;
                            }
                            Launch::Node(p) => match &node {
                                Some(n) => {
                                    info.command = Some(n.to_string_lossy().into_owned());
                                    info.args.insert(0, dir.join(p).to_string_lossy().into_owned());
                                    info.available = true;
                                }
                                None => info.problem = Some("Needs Node.js (brew install node).".into()),
                            },
                        }
                    }
                }
                Source::System { install } => {
                    info.source = "system".into();
                    info.install_command = Some((*install).into());
                    let program = match r.launch {
                        Launch::Binary(p) | Launch::Node(p) => p,
                    };
                    match find_system(program) {
                        Some(p) => {
                            info.command = Some(p.to_string_lossy().into_owned());
                            info.available = true;
                        }
                        None => info.problem = Some(format!("{program} isn't installed.")),
                    }
                }
            }
            info
        })
        .collect()
}

/// A binary's file name on this OS: `ruff` → `ruff.exe` on Windows.
fn exe(p: &str) -> String {
    if cfg!(windows) {
        format!("{p}.exe")
    } else {
        p.to_string()
    }
}

/// Pulls the server files for `recipe` out of a downloaded .vsix.
pub fn unpack(vsix: Vec<u8>, meta: &extensions::ExtensionMeta, recipe: &Recipe) -> Result<(Manifest, Vec<ExtractedFile>), String> {
    let Source::OpenVsx { extract, .. } = recipe.source else {
        return Err(format!("{} isn't installed from Open VSX", recipe.label));
    };
    let mut vsix = Vsix::open(vsix)?;
    // On Windows the server binary is `<name>.exe` in the win32 build of the extension.
    let target = match recipe.launch {
        Launch::Binary(p) => exe(p),
        Launch::Node(p) => p.to_string(),
    };
    let wanted: Vec<String> = extract
        .iter()
        .map(|p| if matches!(recipe.launch, Launch::Binary(b) if b == *p) { exe(p) } else { p.to_string() })
        .collect();
    let wanted: Vec<&str> = wanted.iter().map(String::as_str).collect();
    let files = vsix.extract(&wanted, MAX_FILE, MAX_TOTAL)?;
    // The launch target must be among them, and (where there's such a thing) a binary must be executable.
    let Some(main) = files.iter().find(|f| f.path == target) else {
        return Err(format!("{target} isn't in this version of {}", recipe.label));
    };
    if cfg!(unix) && matches!(recipe.launch, Launch::Binary(_)) && !main.executable {
        return Err(format!("{target} isn't marked executable in the .vsix"));
    }
    let mut manifest = Manifest::new(meta, &files);
    manifest.language_server = Some(recipe.id.into());
    Ok((manifest, files))
}

pub fn install_into(root: &Path, id: &str) -> Result<Manifest, String> {
    let recipe = catalog().into_iter().find(|r| r.id == id).ok_or_else(|| format!("no language server called {id:?}"))?;
    let Source::OpenVsx { publisher, name, per_platform, .. } = recipe.source else {
        return Err(format!("{} is installed outside Perihelion", recipe.label));
    };
    let platform = per_platform.then(extensions::current_platform);
    let meta = extensions::metadata(publisher, name, platform.as_deref())?;
    let (manifest, files) = unpack(extensions::download_vsix(&meta, MAX_VSIX)?, &meta, &recipe)?;
    extensions::write_extension(root, &manifest, &files)?;
    Ok(manifest)
}

// ---------------- commands ----------------

async fn blocking<T: Send + 'static>(f: impl FnOnce() -> Result<T, String> + Send + 'static) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(f).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn lang_catalog() -> Result<Vec<ServerInfo>, String> {
    blocking(|| Ok(describe(&extensions::extensions_dir()))).await
}

#[tauri::command]
pub async fn lang_install(id: String) -> Result<Manifest, String> {
    blocking(move || install_into(&extensions::extensions_dir(), &id)).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    fn vsix(files: &[(&str, &[u8], u32)]) -> Vec<u8> {
        let mut buf = std::io::Cursor::new(Vec::new());
        let mut z = zip::ZipWriter::new(&mut buf);
        for (path, bytes, mode) in files {
            let opts = zip::write::SimpleFileOptions::default().unix_permissions(*mode);
            z.start_file(format!("extension/{path}"), opts).unwrap();
            z.write_all(bytes).unwrap();
        }
        z.finish().unwrap();
        buf.into_inner()
    }

    fn meta(publisher: &str, name: &str) -> extensions::ExtensionMeta {
        extensions::ExtensionMeta {
            publisher: publisher.into(),
            name: name.into(),
            display_name: name.into(),
            description: String::new(),
            version: "1.2.3".into(),
            target_platform: "darwin-arm64".into(),
            download_url: "https://open-vsx.org/x".into(),
        }
    }

    fn recipe(id: &str) -> Recipe {
        catalog().into_iter().find(|r| r.id == id).unwrap()
    }

    #[test]
    fn catalog_ids_are_unique_and_launch_targets_are_extracted() {
        let all = catalog();
        let mut ids: Vec<_> = all.iter().map(|r| r.id).collect();
        ids.sort();
        ids.dedup();
        assert_eq!(ids.len(), all.len());
        for r in &all {
            if let Source::OpenVsx { extract, .. } = r.source {
                let target = match r.launch {
                    Launch::Binary(p) | Launch::Node(p) => p,
                };
                assert!(extract.iter().any(|e| e == &target || (e.ends_with('/') && target.starts_with(e))), "{}", r.id);
            }
        }
    }

    #[test]
    #[cfg(unix)] // Windows binaries are .exe files, with no executable bit
    fn unpacks_only_the_server_and_keeps_it_executable() {
        let bytes = vsix(&[
            ("bundled/libs/bin/ruff", b"\x7fELF", 0o755),
            ("dist/extension.js", b"client code we never run", 0o644),
            ("package.json", b"{}", 0o644),
        ]);
        let (manifest, files) = unpack(bytes, &meta("charliermarsh", "ruff"), &recipe("ruff")).unwrap();
        assert_eq!(files.iter().map(|f| f.path.as_str()).collect::<Vec<_>>(), vec!["bundled/libs/bin/ruff"]);
        assert!(files[0].executable);
        assert_eq!(manifest.language_server.as_deref(), Some("ruff"));
        assert_eq!(manifest.id, "charliermarsh.ruff");
    }

    #[test]
    fn refuses_a_binary_that_isnt_executable_or_is_missing() {
        if cfg!(unix) {
            let bytes = vsix(&[("bundled/libs/bin/ruff", b"x", 0o644)]);
            assert!(unpack(bytes, &meta("charliermarsh", "ruff"), &recipe("ruff")).unwrap_err().contains("executable"));
        } else {
            // Windows wants ruff.exe and has no executable bit.
            let bytes = vsix(&[("bundled/libs/bin/ruff", b"x", 0o644)]);
            assert!(unpack(bytes, &meta("charliermarsh", "ruff"), &recipe("ruff")).unwrap_err().contains("ruff.exe"));
            let bytes = vsix(&[("bundled/libs/bin/ruff.exe", b"MZ", 0o644)]);
            assert!(unpack(bytes, &meta("charliermarsh", "ruff"), &recipe("ruff")).is_ok());
        }
        let bytes = vsix(&[("dist/other.js", b"x", 0o644)]);
        assert!(unpack(bytes, &meta("detachhead", "basedpyright"), &recipe("basedpyright")).unwrap_err().contains("dist/server.js"));
    }

    #[test]
    fn describes_installed_entries_with_absolute_commands_and_filled_options() {
        let root = tempfile::tempdir().unwrap();
        let bytes = vsix(&[("dist/languageserver.js", b"//", 0o644), ("dist/l10n/bundle.l10n.json", b"{}", 0o644)]);
        let (manifest, files) = unpack(bytes, &meta("redhat", "vscode-yaml"), &recipe("yaml")).unwrap();
        extensions::write_extension(root.path(), &manifest, &files).unwrap();

        let all = describe(root.path());
        let yaml = all.iter().find(|s| s.id == "yaml").unwrap();
        assert_eq!(yaml.installed_version.as_deref(), Some("1.2.3"));
        let dir = root.path().join("redhat.vscode-yaml");
        assert_eq!(yaml.initialization_options["l10nPath"], format!("{}/dist/l10n", dir.display()));
        if yaml.available {
            // Node.js is on this machine: `node <server> --stdio`.
            assert_eq!(Path::new(yaml.command.as_deref().unwrap()).file_stem().unwrap(), "node"); // (node.exe on Windows)
            assert_eq!(yaml.args, vec![dir.join("dist/languageserver.js").to_string_lossy().into_owned(), "--stdio".to_string()]);
        }
        let ra = all.iter().find(|s| s.id == "rust-analyzer").unwrap();
        assert!(ra.installed_version.is_none() && !ra.available && ra.command.is_none());
    }

    #[test]
    fn a_theme_install_of_the_same_extension_doesnt_count_as_the_server() {
        let root = tempfile::tempdir().unwrap();
        let m = Manifest::new(&meta("redhat", "vscode-yaml"), &[]);
        extensions::write_extension(root.path(), &m, &[]).unwrap();
        let yaml = describe(root.path()).into_iter().find(|s| s.id == "yaml").unwrap();
        assert!(yaml.installed_version.is_none());
    }

    #[test]
    #[cfg(unix)]
    fn which_finds_programs_on_path() {
        assert!(which("sh").is_some());
        assert!(which("definitely-not-a-real-program-xyz").is_none());
    }
}
