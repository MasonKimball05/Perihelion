//! Perihelion's Rust side. It owns everything the webview can't do itself:
//! the file system, child processes (shells and language servers), and git.
//!
//! The split to keep in mind: Rust is *transport and OS access*; the
//! TypeScript side is *all the IDE logic*. Each `#[tauri::command]` below is a
//! function the frontend calls with `invoke("name", { args })`; long-running
//! things (terminal output, language-server messages) come back as events.

mod backups;
mod check;
mod claude;
mod claude_ide;
mod semantic;
mod remote;
mod outbox;
mod replace;
mod history;
mod images;
mod links;
mod menu;
mod old_name;
mod ollama;
mod platform;
pub mod dap;
mod encoding;
pub mod user_modules;
pub mod extensions;
mod flow;
pub mod language_servers;
pub mod lsp;
mod preview;
mod pty;
mod repos;
mod scm;
mod sessions;
mod shell_marks;
mod git_ops;
mod blame;
mod hunks;
mod rebase;
mod gh;
mod shell_env;
mod test_run;
mod umbra;
mod unsaved;
mod updates;
mod watcher;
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
async fn write_file(path: String, text: String, utf8: Option<bool>) -> Result<(), String> {
    blocking(move || if utf8 == Some(true) { workspace::write_utf8(Path::new(&path), &text) } else { workspace::write_file(Path::new(&path), &text) }).await
}

#[tauri::command]
async fn create_path(path: String, dir: bool) -> Result<(), String> {
    blocking(move || workspace::create(Path::new(&path), dir)).await
}

#[tauri::command]
async fn copy_path(from: String, to: String) -> Result<(), String> {
    blocking(move || workspace::copy(Path::new(&from), Path::new(&to))).await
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
async fn real_path(path: String) -> Result<String, String> {
    blocking(move || workspace::real_path(Path::new(&path)).map(platform::web_path)).await
}

/// "folder", "file", or nothing when there's nothing there.
#[tauri::command]
async fn path_kind(path: String) -> Result<Option<&'static str>, String> {
    blocking(move || Ok(std::fs::metadata(&path).ok().map(|m| if m.is_dir() { "folder" } else { "file" }))).await
}

#[tauri::command]
async fn change_kinds(paths: Vec<String>) -> Result<Vec<u8>, String> {
    blocking(move || Ok(paths.iter().map(|p| watcher::change_kind(Path::new(p))).collect())).await
}

#[tauri::command]
async fn list_files(root: String) -> Result<Vec<String>, String> {
    blocking(move || Ok(workspace::list_files(Path::new(&root)))).await
}

#[tauri::command]
async fn search(root: String, query: String, regex: bool, case_sensitive: bool, every_match: Option<bool>, files: Option<workspace::FileFilter>) -> Result<workspace::SearchResult, String> {
    blocking(move || {
        let keep = files.unwrap_or_default().compile(Path::new(&root))?;
        workspace::find(Path::new(&root), &query, workspace::SearchOpts { regex, case_sensitive }, &keep, every_match == Some(true))
    })
    .await
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Paths {
    home: String,
    /// ~/.perihelion: settings.json and anything else you customise lives here.
    config_dir: String,
    /// The folder of repos the Repos dashboard scans.
    repos_root: String,
    /// A folder passed on the command line (`perihelion ~/code/thing`), if any.
    initial_folder: Option<String>,
    /// A file passed on the command line (`perihelion notes.py`): opened in a tab,
    /// with its folder as the workspace unless a folder was given too.
    initial_file: Option<String>,
    /// `perihelion app.py:12` / `app.py:12:5`: where to put the cursor in that file.
    initial_line: Option<u32>,
    initial_col: Option<u32>,
    /// `--command=<id>` flags: commands to run once Perihelion has started,
    /// e.g. `perihelion --command=repos.dashboard` (handy from scripts or a launcher).
    commands: Vec<String>,
}

/// `notes.py:12` → ("notes.py", 12, None); `notes.py:12:5` → ("notes.py", 12, Some(5)).
fn split_line_suffix(arg: &str) -> Option<(&str, u32, Option<u32>)> {
    let (rest, last) = arg.rsplit_once(':')?;
    let last: u32 = last.parse().ok()?;
    if let Some((path, line)) = rest.rsplit_once(':') {
        if let Ok(line) = line.parse() {
            return Some((path, line, Some(last)));
        }
    }
    Some((rest, last, None))
}

#[cfg(test)]
mod line_suffix_tests {
    use super::split_line_suffix;

    #[test]
    fn splits_file_line_and_column() {
        assert_eq!(split_line_suffix("app.py:12"), Some(("app.py", 12, None)));
        assert_eq!(split_line_suffix("app.py:12:5"), Some(("app.py", 12, Some(5))));
        assert_eq!(split_line_suffix("a:b.py:3"), Some(("a:b.py", 3, None)));
        assert_eq!(split_line_suffix("app.py"), None);
        assert_eq!(split_line_suffix("app.py:x"), None);
    }
}

#[tauri::command]
fn paths() -> Paths {
    let home = dirs::home_dir().unwrap_or_else(|| PathBuf::from("/"));
    let mut initial_line = None;
    let mut initial_col = None;
    let args: Vec<PathBuf> = std::env::args()
        .skip(1)
        .filter(|a| !a.starts_with('-'))
        .filter_map(|a| {
            std::fs::canonicalize(&a).ok().or_else(|| {
                let (path, line, col) = split_line_suffix(&a)?;
                let p = std::fs::canonicalize(path).ok()?;
                if initial_line.is_none() {
                    initial_line = Some(line);
                    initial_col = col;
                }
                Some(p)
            })
        })
        .collect();
    let initial_file = args.iter().find(|p| p.is_file()).cloned();
    let initial_folder = args
        .iter()
        .find(|p| p.is_dir())
        .cloned()
        .or_else(|| initial_file.as_ref().and_then(|f| f.parent().map(PathBuf::from)));
    let commands = std::env::args().filter_map(|a| a.strip_prefix("--command=").map(String::from)).collect();
    let s = |p: PathBuf| platform::web_path(p);
    Paths {
        config_dir: s(old_name::data_dir()),
        repos_root: s(home.join("projects/GitHub")),
        home: s(home),
        initial_folder: initial_folder.map(s),
        initial_line: initial_file.as_ref().and(initial_line),
        initial_col: initial_file.as_ref().and(initial_col),
        initial_file: initial_file.map(s),
        commands,
    }
}

// ---------------- terminal ----------------

// Commands that need the caller's window take `tauri::Webview` (whose label
// is the window's for Perihelion's own page), not `tauri::WebviewWindow`: once the
// Preview adds a child webview to a window, that extractor refuses it.
#[allow(clippy::too_many_arguments)]
#[tauri::command]
fn pty_open(
    app: tauri::AppHandle,
    window: tauri::Webview,
    terms: State<pty::Terminals>,
    cwd: String,
    cols: u16,
    rows: u16,
    env: Option<std::collections::HashMap<String, String>>,
    shell: Option<String>,
    marks: Option<bool>,
) -> Result<u32, String> {
    terms.open(app, window.label(), &cwd, cols, rows, &env.unwrap_or_default(), &shell.unwrap_or_default(), marks.unwrap_or(false))
}

#[tauri::command]
fn pty_write(terms: State<pty::Terminals>, id: u32, data: String) -> Result<(), String> {
    terms.write(id, &data)
}

#[tauri::command]
fn pty_drawn(terms: State<pty::Terminals>, id: u32, n: usize) {
    terms.drawn(id, n)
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
    window: tauri::Webview,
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
fn session_reset(
    window: tauri::Webview,
    terms: State<pty::Terminals>,
    servers: State<lsp::Servers>,
    watchers: State<watcher::Watchers>,
    runs: State<claude::Runs>,
    tests: State<test_run::TestRuns>,
    chats: State<ollama::Chats>,
    adapters: State<dap::Adapters>,
) {
    terms.close_owned_by(window.label());
    servers.stop_owned_by(window.label());
    watchers.stop(window.label());
    runs.cancel_owned_by(window.label());
    tests.cancel_owned_by(Some(window.label()));
    chats.cancel_owned_by(window.label());
    adapters.stop_owned_by(window.label());
}

// ---------------- debug adapters ----------------

#[tauri::command]
#[allow(clippy::too_many_arguments)]
fn dap_start(
    app: tauri::AppHandle,
    window: tauri::Webview,
    adapters: State<dap::Adapters>,
    command: String,
    args: Vec<String>,
    cwd: String,
    tcp: bool,
) -> Result<u32, String> {
    adapters.start(app, window.label(), &command, &args, &cwd, tcp)
}

#[tauri::command]
fn dap_send(adapters: State<dap::Adapters>, id: u32, message: String) -> Result<(), String> {
    adapters.send(id, &message)
}

#[tauri::command]
fn dap_connect(app: tauri::AppHandle, window: tauri::Webview, adapters: State<dap::Adapters>, address: String) -> Result<u32, String> {
    adapters.connect(app, window.label(), &address)
}

#[tauri::command]
fn dap_developer_tools() -> bool {
    dap::developer_tools_enabled()
}

#[tauri::command]
fn dap_address(adapters: State<dap::Adapters>, id: u32) -> Option<String> {
    adapters.address(id)
}

#[tauri::command]
fn dap_js_debug() -> Option<String> {
    dap::js_debug_server()
}

#[tauri::command]
async fn dap_install_js_debug() -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(dap::install_js_debug).await.map_err(|e| e.to_string())?
}

#[tauri::command]
fn dap_processes() -> Result<Vec<dap::Process>, String> {
    dap::processes()
}

#[tauri::command]
async fn dap_cargo_build(cwd: String, bin: Option<String>) -> Result<Vec<dap::CargoBinary>, String> {
    tauri::async_runtime::spawn_blocking(move || dap::cargo_build(&cwd, bin.as_deref())).await.map_err(|e| e.to_string())?
}

#[tauri::command]
async fn dap_cargo_tests(cwd: String, name: String) -> Result<Vec<dap::CargoTests>, String> {
    tauri::async_runtime::spawn_blocking(move || dap::cargo_tests(&cwd, &name)).await.map_err(|e| e.to_string())?
}

#[tauri::command]
fn dap_stop(adapters: State<dap::Adapters>, id: u32) {
    adapters.stop(id)
}

// ---------------- windows ----------------

static NEXT_WINDOW: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(1);

/// The next new window's label.
fn next_window() -> String {
    format!("main-{}", NEXT_WINDOW.fetch_add(1, std::sync::atomic::Ordering::Relaxed))
}

/// Opens another Perihelion window, optionally on a folder. Each window is its own
/// workspace with its own tabs, terminals and language servers.
#[tauri::command]
fn open_window(app: tauri::AppHandle, folder: Option<String>) -> Result<(), String> {
    create_window(&app, &next_window(), folder)
}

fn create_window(app: &tauri::AppHandle, label: &str, folder: Option<String>) -> Result<(), String> {
    let title = folder.as_deref().and_then(|f| Path::new(f).file_name()).map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| "Perihelion".into());
    // The new page reads its folder from this global before it starts.
    let init = format!("window.__PERIHELION_FOLDER__ = {};", serde_json::to_string(&folder).map_err(|e| e.to_string())?);
    let builder = tauri::WebviewWindowBuilder::new(app, label, tauri::WebviewUrl::App("index.html".into()))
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

    let context = tauri::generate_context!();
    old_name::bring_over(&context.config().identifier);

    let builder = tauri::Builder::default();
    // macOS ended a window's page (it ran out of memory, say): load it again
    // instead of leaving the window blank. Unsaved edits come back (backups.rs).
    #[cfg(target_os = "macos")]
    let builder = builder.on_web_content_process_terminate(|webview| {
        let _ = webview.reload();
    });
    builder
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(preview::plugin())
        .register_uri_scheme_protocol(user_modules::SCHEME, |_ctx, request| user_modules::serve(request))
        .manage(pty::Terminals::default())
        .manage(lsp::Servers::default())
        .manage(watcher::Watchers::default())
        .manage(claude::Runs::default())
        .manage(test_run::TestRuns::default())
        .manage(ollama::Chats::default())
        .manage(dap::Adapters::default())
        .manage(claude_ide::IdeServers::default())
        .manage(links::Links::default())
        .manage(updates::Updates::default())
        .manage(unsaved::Unsaved::default())
        .manage(backups::Backups::default())
        .setup(|app| {
            updates::installed(app.handle());
            #[cfg(target_os = "macos")]
            unsaved::install(app.handle());
            Ok(())
        })
        .on_menu_event(|app, event| menu::on_event(app, event))
        .invoke_handler(tauri::generate_handler![
            list_dir,
            real_path,
            path_kind,
            change_kinds,
            read_file,
            images::read_image,
            write_file,
            create_path,
            rename_path,
            trash_path,
            list_files,
            copy_path,
            search,
            replace::replace_preview,
            paths,
            pty_open,
            pty_write,
            pty_drawn,
            pty_resize,
            pty_close,
            lsp_start,
            lsp_send,
            lsp_stop,
            session_reset,
            dap_start,
            dap_send,
            dap_stop,
            dap_developer_tools,
            dap_connect,
            dap_processes,
            dap_address,
            dap_js_debug,
            dap_install_js_debug,
            user_modules::user_modules,
            user_modules::user_modules_dir,
            dap_cargo_build,
            dap_cargo_tests,
            open_window,
            links::links_take,
            links::links_folder,
            links::links_new_window,
            umbra::umbra_installed,
            umbra::umbra_open,
            backups::backup_save,
            backups::backup_drop,
            backups::backup_list,
            unsaved::unsaved_files,
            unsaved::unsaved_saved,
            updates::update_check,
            updates::update_start,
            updates::update_cancel,
            updates::update_discard,
            updates::update_skip,
            updates::update_restart,
            updates::update_closing,
            updates::update_info,
            updates::update_seen,
            preview::preview_open,
            preview::preview_bounds,
            preview::preview_control,
            preview::preview_css,
            preview::preview_ping,
            preview::preview_search,
            repos::workspace_git,
            repos::scan_repos,
            repos::repos_glance,
            repos::ci_status,
            repos::kl_repos,
            repos::kl_repo,
            repos::kl_log,
            repos::kl_commit,
            repos::kl_status,
            repos::kl_diff,
            repos::kl_blob,
            repos::kl_range,
            repos::kl_image,
            repos::kl_pathlog,
            repos::kl_blame,
            repos::kl_ci_runs,
            repos::kl_search_changes,
            repos::kl_stage,
            repos::kl_unstage,
            repos::kl_make_commit,
            repos::kl_discard,
            repos::kl_apply_hunks,
            repos::kl_checkout,
            repos::kl_apply_lines,
            repos::kl_create_branch,
            repos::kl_stash_push,
            repos::kl_stash_apply,
            repos::kl_stash_drop,
            repos::kl_discard_parts,
            repos::kl_cherry_pick,
            repos::kl_revert,
            repos::kl_merge,
            repos::kl_rebase,
            repos::kl_fetch,
            repos::kl_pull,
            repos::kl_push,
            repos::kl_ignore,
            repos::kl_unignore,
            repos::kl_open_url,
            repos::kl_create_tag,
            repos::kl_delete_tag,
            repos::kl_restore_tag,
            repos::kl_push_tag,
            repos::kl_continue_op,
            repos::kl_abort_op,
            repos::kl_undo_to,
            repos::kl_delete_branch,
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
            scm::scm_commit_context,
            blame::scm_blame,
            blame::scm_commit_details,
            blame::scm_commit_versions,
            hunks::scm_apply_lines,
            rebase::git_rebase_plan,
            rebase::git_rebase_run,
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
            watcher::watch_start,
            watcher::watch_stop,
            sessions::session_load,
            sessions::session_save,
            sessions::local_ai_load,
            sessions::local_ai_save,
            sessions::pty_cwd,
            claude::claude_status,
            claude::claude_ask,
            test_run::tests_start,
            test_run::tests_stop,
            claude::claude_cancel,
            claude_ide::claude_ide_start,
            remote::remote_call,
            remote::away_call,
            claude_ide::claude_ide_send,
            ollama::ollama_version,
            ollama::ollama_models,
            ollama::ollama_machine,
            ollama::ollama_complete,
            ollama::ollama_chat,
            ollama::ollama_cancel,
            menu::set_menu,
            check::run_check,
            history::history_record,
            history::history_list,
            history::history_read,
            history::history_prune,
            semantic::semantic_search,
            semantic::semantic_index,
            semantic::semantic_status,
            menu::window_toggle_fullscreen,
        ])
        .build(context)
        .expect("error while building Perihelion")
        .run(|app, event| match event {
            // A closed window takes its shells and language servers with it.
            tauri::RunEvent::WindowEvent { label, event: tauri::WindowEvent::Destroyed, .. } => {
                app.state::<pty::Terminals>().close_owned_by(&label);
                app.state::<lsp::Servers>().stop_owned_by(&label);
                app.state::<watcher::Watchers>().stop(&label);
                app.state::<claude::Runs>().cancel_owned_by(&label);
                app.state::<test_run::TestRuns>().cancel_owned_by(Some(&label));
                app.state::<ollama::Chats>().cancel_owned_by(&label);
                app.state::<dap::Adapters>().stop_owned_by(&label);
                app.state::<claude_ide::IdeServers>().stop(&label);
                app.state::<links::Links>().forget(&label);
                updates::closed(app, &label);
                unsaved::closed(app, &label);
                backups::closed(app, &label);
            }
            #[cfg(target_os = "macos")]
            tauri::RunEvent::Opened { urls } => links::opened(app, &urls),
            // Don't leave orphaned shells and language servers behind on quit.
            tauri::RunEvent::Exit => {
                app.state::<pty::Terminals>().close_all();
                app.state::<lsp::Servers>().stop_all();
                app.state::<claude::Runs>().cancel_all();
                app.state::<test_run::TestRuns>().cancel_owned_by(None);
                app.state::<ollama::Chats>().cancel_all();
                app.state::<dap::Adapters>().stop_all();
                app.state::<claude_ide::IdeServers>().stop_all();
                updates::on_exit(app);
            }
            _ => {}
        });
}
