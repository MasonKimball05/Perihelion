//! Loom's Rust side. It owns everything the webview can't do itself:
//! the file system, child processes (shells and language servers), and git.
//!
//! The split to keep in mind: Rust is *transport and OS access*; the
//! TypeScript side is *all the IDE logic*. Each `#[tauri::command]` below is a
//! function the frontend calls with `invoke("name", { args })`; long-running
//! things (terminal output, language-server messages) come back as events.

pub mod extensions;
pub mod language_servers;
pub mod lsp;
mod pty;
mod repos;
mod scm;
mod git_ops;
mod gh;
mod shell_env;
mod workspace;

use serde::Serialize;
use std::path::{Path, PathBuf};
use tauri::{Manager, State};

/// Runs blocking file-system work off the main thread, so the window never
/// freezes while a big folder is listed or searched.
async fn blocking<T: Send + 'static>(f: impl FnOnce() -> Result<T, String> + Send + 'static) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(f).await.map_err(|e| e.to_string())?
}

// ---------------- files ----------------

#[tauri::command]
async fn list_dir(path: String) -> Result<Vec<workspace::Entry>, String> {
    blocking(move || workspace::list_dir(Path::new(&path))).await
}

#[tauri::command]
async fn read_file(path: String) -> Result<workspace::OpenedFile, String> {
    blocking(move || workspace::read_file(Path::new(&path))).await
}

#[tauri::command]
async fn write_file(path: String, text: String) -> Result<(), String> {
    blocking(move || workspace::write_file(Path::new(&path), &text)).await
}

#[tauri::command]
async fn create_path(path: String, dir: bool) -> Result<(), String> {
    blocking(move || workspace::create(Path::new(&path), dir)).await
}

#[tauri::command]
async fn rename_path(from: String, to: String) -> Result<(), String> {
    blocking(move || workspace::rename(Path::new(&from), Path::new(&to))).await
}

/// "Delete" moves to the macOS Trash, so a misclick is always recoverable.
#[tauri::command]
async fn trash_path(path: String) -> Result<(), String> {
    blocking(move || trash::delete(&path).map_err(|e| e.to_string())).await
}

#[tauri::command]
async fn list_files(root: String) -> Result<Vec<String>, String> {
    blocking(move || Ok(workspace::list_files(Path::new(&root)))).await
}

#[tauri::command]
async fn search(root: String, query: String, regex: bool, case_sensitive: bool) -> Result<workspace::SearchResult, String> {
    blocking(move || workspace::search(Path::new(&root), &query, workspace::SearchOpts { regex, case_sensitive })).await
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Paths {
    home: String,
    /// ~/.loom: settings.json and anything else you customise lives here.
    config_dir: String,
    /// The folder of repos the Repos dashboard scans.
    repos_root: String,
    /// A folder passed on the command line (`loom ~/code/thing`), if any.
    initial_folder: Option<String>,
    /// A file passed on the command line (`loom notes.py`): opened in a tab,
    /// with its folder as the workspace unless a folder was given too.
    initial_file: Option<String>,
    /// `--command=<id>` flags: commands to run once Loom has started,
    /// e.g. `loom --command=repos.dashboard` (handy from scripts or a launcher).
    commands: Vec<String>,
}

#[tauri::command]
fn paths() -> Paths {
    let home = dirs::home_dir().unwrap_or_else(|| PathBuf::from("/"));
    let args: Vec<PathBuf> = std::env::args()
        .skip(1)
        .filter(|a| !a.starts_with('-'))
        .filter_map(|a| std::fs::canonicalize(a).ok())
        .collect();
    let initial_file = args.iter().find(|p| p.is_file()).cloned();
    let initial_folder = args
        .iter()
        .find(|p| p.is_dir())
        .cloned()
        .or_else(|| initial_file.as_ref().and_then(|f| f.parent().map(PathBuf::from)));
    let commands = std::env::args().filter_map(|a| a.strip_prefix("--command=").map(String::from)).collect();
    let s = |p: PathBuf| p.to_string_lossy().into_owned();
    Paths {
        config_dir: s(home.join(".loom")),
        repos_root: s(home.join("Documents/GitHub")),
        home: s(home),
        initial_folder: initial_folder.map(s),
        initial_file: initial_file.map(s),
        commands,
    }
}

// ---------------- terminal ----------------

#[tauri::command]
fn pty_open(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    terms: State<pty::Terminals>,
    cwd: String,
    cols: u16,
    rows: u16,
    env: Option<std::collections::HashMap<String, String>>,
) -> Result<u32, String> {
    terms.open(app, window.label(), &cwd, cols, rows, &env.unwrap_or_default())
}

#[tauri::command]
fn pty_write(terms: State<pty::Terminals>, id: u32, data: String) -> Result<(), String> {
    terms.write(id, &data)
}

#[tauri::command]
fn pty_resize(terms: State<pty::Terminals>, id: u32, cols: u16, rows: u16) -> Result<(), String> {
    terms.resize(id, cols, rows)
}

#[tauri::command]
fn pty_close(terms: State<pty::Terminals>, id: u32) {
    terms.close(id)
}

// ---------------- language servers ----------------

#[tauri::command]
fn lsp_start(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    servers: State<lsp::Servers>,
    command: String,
    args: Vec<String>,
    cwd: String,
) -> Result<u32, String> {
    servers.start(app, window.label(), &command, &args, &cwd)
}

#[tauri::command]
fn lsp_send(servers: State<lsp::Servers>, id: u32, message: String) -> Result<(), String> {
    servers.send(id, &message)
}

#[tauri::command]
fn lsp_stop(servers: State<lsp::Servers>, id: u32) {
    servers.stop(id)
}

/// Called when a window's page (re)loads: ends the shells and servers its
/// previous page started. Other windows' processes are left alone.
#[tauri::command]
fn session_reset(window: tauri::WebviewWindow, terms: State<pty::Terminals>, servers: State<lsp::Servers>) {
    terms.close_owned_by(window.label());
    servers.stop_owned_by(window.label());
}

// ---------------- windows ----------------

static NEXT_WINDOW: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(1);

/// Opens another Loom window, optionally on a folder. Each window is its own
/// workspace with its own tabs, terminals and language servers.
#[tauri::command]
fn open_window(app: tauri::AppHandle, folder: Option<String>) -> Result<(), String> {
    let n = NEXT_WINDOW.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let title = folder.as_deref().and_then(|f| Path::new(f).file_name()).map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| "Loom".into());
    // The new page reads its folder from this global before it starts.
    let init = format!("window.__LOOM_FOLDER__ = {};", serde_json::to_string(&folder).map_err(|e| e.to_string())?);
    let builder = tauri::WebviewWindowBuilder::new(&app, format!("main-{n}"), tauri::WebviewUrl::App("index.html".into()))
        .title(title)
        .inner_size(1360.0, 860.0)
        .min_inner_size(800.0, 480.0)
        .initialization_script(&init);
    #[cfg(target_os = "macos")]
    let builder = builder
        .title_bar_style(tauri::TitleBarStyle::Overlay)
        .hidden_title(true)
        .traffic_light_position(tauri::LogicalPosition::new(16.0, 20.0));
    builder.build().map_err(|e| e.to_string())?;
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Apps opened from Finder get a bare PATH (/usr/bin:/bin...), which hides
    // Homebrew, node and every language server. Borrow the login shell's.
    shell_env::adopt_login_path();

    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .manage(pty::Terminals::default())
        .manage(lsp::Servers::default())
        .invoke_handler(tauri::generate_handler![
            list_dir,
            read_file,
            write_file,
            create_path,
            rename_path,
            trash_path,
            list_files,
            search,
            paths,
            pty_open,
            pty_write,
            pty_resize,
            pty_close,
            lsp_start,
            lsp_send,
            lsp_stop,
            session_reset,
            open_window,
            repos::workspace_git,
            repos::scan_repos,
            repos::ci_status,
            repos::kl_repos,
            repos::kl_repo,
            repos::kl_log,
            repos::kl_commit,
            repos::kl_status,
            repos::kl_diff,
            repos::kl_signature,
            extensions::ext_search,
            extensions::ext_install,
            extensions::ext_list,
            extensions::ext_uninstall,
            language_servers::lang_catalog,
            language_servers::lang_install,
            scm::scm_status,
            scm::scm_stage,
            scm::scm_unstage,
            scm::scm_discard,
            scm::scm_commit,
            scm::scm_last_message,
            scm::scm_versions,
            scm::scm_init,
            git_ops::git_info,
            git_ops::git_branch_create,
            git_ops::git_branch_switch,
            git_ops::git_branch_rename,
            git_ops::git_branch_delete,
            git_ops::git_merge,
            git_ops::git_rebase,
            git_ops::git_operation,
            git_ops::git_conflict_sides,
            git_ops::git_fetch,
            git_ops::git_pull,
            git_ops::git_push,
            git_ops::git_stash,
            git_ops::git_stash_apply,
            git_ops::git_stash_drop,
            git_ops::git_undo_commit,
            gh::gh_state,
            gh::gh_pr_list,
            gh::gh_pr_current,
            gh::gh_pr_create,
            gh::gh_pr_checkout,
            gh::gh_pr_merge,
        ])
        .build(tauri::generate_context!())
        .expect("error while building Loom")
        .run(|app, event| match event {
            // A closed window takes its shells and language servers with it.
            tauri::RunEvent::WindowEvent { label, event: tauri::WindowEvent::Destroyed, .. } => {
                app.state::<pty::Terminals>().close_owned_by(&label);
                app.state::<lsp::Servers>().stop_owned_by(&label);
            }
            // Don't leave orphaned shells and language servers behind on quit.
            tauri::RunEvent::Exit => {
                app.state::<pty::Terminals>().close_all();
                app.state::<lsp::Servers>().stop_all();
            }
            _ => {}
        });
}
