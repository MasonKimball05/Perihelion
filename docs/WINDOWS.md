# Perihelion on Windows

Perihelion was built on a Mac. This page is what it took to build and run it on the
Windows desktop (Windows 11, RTX 5070), what was changed for that, and what
still only works on macOS.

Tested on 2026-10-15: `cargo test` (118 Rust tests) and `npx vitest run` (228
tests) pass on Windows, `npm run app` opens the window, and the Local AI view
listed the desktop's Ollama models and made an approved edit to a `.lisp`
file (CRLF line endings kept).

## Setting up a Windows machine

What the desktop already had: Node 24, Git for Windows, Visual Studio 2022
Community with the C++ tools (MSVC), WebView2 (comes with Windows 11).

Added on 2026-10-15:

1. **Rust**, through winget:
   ```powershell
   winget install --id Rustlang.Rustup -e
   rustup default stable
   ```
   Open a new terminal afterwards so `cargo` is on PATH.
2. **`CARGO_TARGET_DIR`** (a user environment variable, optional), so build output
   goes to `%LOCALAPPDATA%\perihelion\target`:
   ```powershell
   setx CARGO_TARGET_DIR "%LOCALAPPDATA%\perihelion\target"
   ```
   This keeps gigabytes of build files out of the project folder.

Then, in the repo:

```powershell
npm install
npm run app
```

The first build takes a few minutes; after that `npm run app` starts in
about 20 seconds. Remove `CARGO_TARGET_DIR` again with
`[Environment]::SetEnvironmentVariable('CARGO_TARGET_DIR', $null, 'User')`.

## What changed in the code

| Where | Change | Why |
|---|---|---|
| `src-tauri/src/platform.rs` (new) | `web_path()`: paths handed to the webview use `/`, without the `\\?\` prefix; `default_shell()`; `program()` | The frontend joins and compares paths with `/` everywhere. Windows accepts `/` in paths, so they still work when they come back |
| `workspace.rs`, `watcher.rs`, `scm.rs`, `repos/mod.rs`, `lib.rs` (`paths`) | Paths go through `web_path` | Explorer, search hits, file-watch events, git status and the start-up folder |
| `pty.rs` | Terminals start PowerShell 7 (`pwsh`) if installed, else Windows PowerShell, with `-NoLogo` | There's no `$SHELL` or `zsh -l` on Windows |
| `shell_marks.rs` | Does nothing on Windows, so commands there have no dots, and Ctrl+↑ / Ctrl+↓ go to the shell | It's written for zsh and bash; PowerShell needs its own |
| `shell_env.rs` | On Windows, skip asking a login shell for PATH; just add `node_modules/.bin` (with `;`) | Windows apps already get the full PATH |
| `sessions.rs` (`pty_cwd`) | Returns nothing on Windows | It uses `lsof`. A restored terminal opens in the folder it started in instead of where you `cd`'d |
| `hunks.rs` (`work_mode`) | On Windows, uses git's recorded mode instead of the executable bit | Windows has no executable bit |
| `lsp.rs`, `dap.rs`, `claude.rs` | Spawn through `platform::program()`, which finds `name.cmd` / `.bat` / `.exe` via PATHEXT | npm installs `pyright-langserver` and `claude` as `.cmd` shims, which Rust's `Command` won't find from a bare name |
| `language_servers.rs` | Open VSX servers launch `<name>.exe` on Windows, and the executable-bit check is Unix-only | Ruff, rust-analyzer and friends ship `ruff.exe` etc. in their win32 builds |
| `src/platform.ts` (new) | `isWindows` (from WebView2's user agent) and `toWebPath()` | The folder picker returns `C:\...` paths |
| `src/workspace.ts` | Folder picker results go through `toWebPath` | Same |
| `src/api.ts` | `basename` also splits on `\` on Windows | Defensive, for any path that skipped conversion |
| `src/lsp/positions.ts` | File URIs with drive letters (`file:///c%3A/...`) in both directions | Language servers need proper URIs for `C:/...` paths |
| `src/modules/claude/prompts.ts`, `session.ts` | Claude Code starts with `& 'claude'; exit` in PowerShell instead of `exec claude` | PowerShell has no `exec` |
| `src/main.tsx`, `src/styles.css` | `data-os="windows"` on `<html>`; no traffic-light gap in the title bar | Windows draws its own title bar |
| `src/ui/EditorGroups.tsx` | The empty-editor hints show the real bindings (`Ctrl+P` on Windows) | They were hard-coded as `⌘P` |
| `src/menuSpec.ts`, `src/menu.ts`, `src-tauri/src/menu.rs` (2026-10-15) | The menu bar has a Windows layout: no app menu, Exit and Preferences under File, About under Help, and the shortcut shown after a tab (`Save\tCtrl+S`) instead of a native accelerator, so Perihelion's key handler stays the only thing that runs it. Full Screen is a Perihelion command. **Not yet tried on Windows** | Windows puts the menu bar in the window, and has no About/Services/Hide/Full Screen system items |
| Tests (`git_ops`, `scm`, `rebase`) | Test repos set `core.autocrlf=false` | Git for Windows turns autocrlf on, and the tests compare exact bytes |
| Tests (`extensions`, `language_servers`, `dap`) | Executable-bit, `/bin/ps` and `which("sh")` tests run on Unix only; a Windows test checks `ruff.exe` | They test Unix behaviour |

## Keys

Tooltips, menus and messages show the keys Windows has, and
`src/otherSystems.test.ts` fails if a Mac symbol is written into one, or if two
commands end up on the same key there. In a terminal, Ctrl with a letter goes to
the shell (Ctrl+C copies when text is selected, else interrupts), except Ctrl+F,
which finds. Ctrl+Shift keys and Ctrl+` stay Perihelion's (`forShell` in `src/keys.ts`).

`.github/workflows/tests.yml` runs both test suites on a Mac and on Windows for
every push, and both pass. The keys and the newer features haven't been tried
by hand on Windows.

## Still macOS-only

These parts weren't ported; they fail or do nothing on Windows.

- **Debugger extras.** Attaching to a running Go process (uses `/bin/ps`),
  and Rust/C/C++ debugging, Rust tests included (uses Xcode's `lldb-dap`).
  Installing js-debug for Node now uses `certutil` and Windows' own `tar`;
  not tried there yet. Python debugging with
  debugpy should work but wasn't tested here; a project's `.venv` on Windows
  keeps Python in `.venv\Scripts\python.exe`, not `.venv/bin/python`.
- **System language servers** found with `xcrun` (clangd from Xcode). Install
  them some other way and add them under `"languageServers"` in settings.
- **The Repos dashboard** looks in `~/projects/GitHub`, which matches the
  desktop, and `gh` is looked up in Homebrew's folders first; untested.
- **`npm run tauri build`** (a standalone app): not tried. `tauri.conf.json`
  has Mac-only window options (`titleBarStyle`, `trafficLightPosition`) that
  Windows ignores.
- **Shell syntax.** Run configurations and anything typed into a terminal
  run in PowerShell, so `FOO=1 cmd` style environment prefixes don't work
  there; use `"env"` in `.perihelion/run.json` instead.
