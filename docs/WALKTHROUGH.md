# How Loom works

An IDE is less magic than it looks. It's a text editor plus a handful of
other programs (a shell, a language server, git) with a UI that ties them
together. This walks through each piece and points at the code.

## 1. The big split: Rust does I/O, TypeScript does everything else

Tauri runs your UI in the system webview (WebKit on macOS) and gives it a
Rust process to call into. A webview can't read files, start processes or
open a terminal on its own, so Loom draws the line here:

| Rust (`src-tauri/src/`) | TypeScript (`src/`) |
|---|---|
| read/write/list files, search | tabs, editor, explorer, palette |
| spawn shells in PTYs, pipe bytes | draw the terminal (xterm.js) |
| spawn language servers, frame bytes | speak the Language Server Protocol |
| run git | show git state |

Two ways to cross the line:

- **Commands** (TS → Rust, request/response). `invoke("read_file", { path })`
  calls `fn read_file(path: String)` in `lib.rs` and resolves with its return
  value. Every command is listed in `generate_handler![...]` at the bottom of
  `lib.rs`. Wrappers with types live in `src/api.ts`.
- **Events** (Rust → TS, push). For things that keep producing output (a shell,
  a language server), a Rust thread calls `app.emit("pty-data", ...)` and the
  UI listens with `listen("pty-data", ...)`.

Commands that touch the disk run inside `spawn_blocking`, so a slow disk never
freezes the window (the UI thread would otherwise wait on it).

**Interview version:** "The Rust side is deliberately dumb: transport and OS
access only. The LSP bridge doesn't parse JSON; it frames bytes. So adding a
language never needs a Rust change."

## 2. The editor: CodeMirror 6

CodeMirror 6 is "nothing by default": line numbers, undo, bracket matching,
autocomplete, search are each an *extension* you opt into. `src/editor/setup.ts`
is where Loom picks its set. Things to notice there:

- **State is immutable.** An `EditorState` is a value; every change is a
  *transaction* that produces a new state. `view.dispatch({ changes })` is how
  you edit text programmatically (see the whitespace trim in `workspace.ts`).
- **Compartments** let you swap part of the configuration on a running editor.
  Tab size, word wrap, line numbers and rulers live in compartments, so saving
  settings.json updates open editors without recreating them
  (`reconfigureAll`).
- **Syntax colours are CSS variables.** `loomHighlight` maps parser tags
  (keyword, string, function name…) to `var(--kw)`, `var(--str)`… and the theme
  sets those variables. Switching theme never touches an editor.

Each file tab owns one `EditorView` (`src/editor/FileEditor.tsx`) that stays
alive while hidden. That's why undo history and scroll position survive
switching tabs. `src/editor/registry.ts` maps tab ids to views.

Syntax highlighting comes from Lezer parsers (`@codemirror/lang-*`): real
incremental parsers, not regexes. `languages.ts` also has a tiny hand-written
`StreamLanguage` for shell scripts, which shows how you'd add a language
CodeMirror doesn't ship.

## 3. Language servers (the "IDE" part)

Completion, errors, hover docs and go-to-definition don't come from the
editor. They come from a **language server**: a separate program (pyright for
Python, gopls for Go, rust-analyzer for Rust) that understands the language.
The Language Server Protocol (LSP) lets one editor talk to any of them. That's
why VS Code, Neovim, Zed and Loom can all use the same pyright.

### Transport (`src-tauri/src/lsp.rs`)

The server reads and writes **JSON-RPC** messages on stdin/stdout, each
framed with an HTTP-style header:

```
Content-Length: 52\r\n
\r\n
{"jsonrpc":"2.0","method":"initialized","params":{}}
```

`FrameParser` buffers bytes until a whole frame is there. Reads arrive in
arbitrary chunks, so one read can end mid-header or hold three messages; the
tests cover both. Note `Content-Length` counts **bytes**, not characters.

### Protocol (`src/lsp/client.ts`)

JSON-RPC has three message shapes: a *request* (has `id` and `method`,
expects one response), a *response* (has `id` and `result` or `error`), and a
*notification* (`method`, no `id`, no reply). `LspClient` keeps a map of
pending request ids to promises. The surprise is that **the server sends
requests too**. Pyright asks "workspace/configuration: what are your Python
settings?" and waits for an answer, so the client must reply to every server
request, even with "method not found".

### Lifecycle (`src/lsp/manager.ts`)

1. You open `views.py`. `languages.ts` says it's `python`; settings say
   `pyright-langserver --stdio`. The manager starts it (once per language).
2. **Handshake**: `initialize` (client says what it supports; server answers
   with its capabilities) → `initialized`.
3. `textDocument/didOpen` with the full text.
4. As you type, `didChange` with the whole new text, debounced 250 ms. (LSP
   also allows sending just the changed range: faster for huge files, more
   code. Full text is simpler and valid.)
5. Pyright re-checks and pushes `textDocument/publishDiagnostics`. The manager
   turns those into CodeMirror lint markers and the Problems list.
6. Completion and hover are requests made at a cursor position
   (`src/lsp/extension.ts`). Before asking, the manager flushes any pending
   `didChange`, or the server would answer about stale text.

**Positions.** CodeMirror uses one offset into the document; LSP uses
`{ line, character }`, where `character` counts UTF-16 code units. JavaScript
strings are UTF-16 too, so conversion is just line arithmetic
(`positions.ts`). In Rust or Go you'd have to re-encode.

**Virtualenvs.** When pyright asks for the `python` config section, Loom
answers with `<project>/.venv/bin/python` (or `venv`, `env`) if it exists, so
your Django imports resolve.

**Several servers per file.** A Python file can be open in basedpyright
(types) and Ruff (lint) at once. `src/lsp/servers.ts` decides which servers
serve a language; the manager sends every change to each, merges their
diagnostics (labelled by source), combines completions, and asks only
servers that advertise a feature (`completionProvider`, `hoverProvider`):
Ruff has no completion, so it's never asked for any.

**Why the app finds `pyright-langserver` at all:** apps opened from Finder get
a bare `PATH`. `shell_env.rs` asks your login shell for its real `PATH` at
startup, and appends Loom's own `node_modules/.bin`, where npm put pyright.

## 4. The terminal: why it needs a PTY

You can't run a shell with plain pipes and get a usable terminal. Shells
check `isatty()` to decide whether to print a prompt, use colours and handle
line editing, and programs like vim need to know the window size. A
**pseudo-terminal** (PTY) is a kernel device pair that looks like a real
terminal to the shell. `src-tauri/src/pty.rs` opens one with `portable-pty`
and runs your login shell (`zsh -l`) on it.

Data flow: shell output → PTY → Rust reader thread → `pty-data` event →
`xterm.write()`. Keys you type → `term.onData` → `pty_write` → PTY → shell.
Resizing the panel calls `pty_resize`, which makes the kernel send the shell
`SIGWINCH`.

A subtle bug the tests cover: a read can stop in the middle of a multi-byte
UTF-8 character (an emoji, a box-drawing char in a fancy prompt).
`Utf8Chunker` holds back the incomplete tail until the rest arrives.

Another race: the shell can print its first prompt before `pty_open` has
returned the terminal's id to the UI. `TerminalPanel.tsx` buffers output for
ids nobody has claimed yet.

## 5. State, commands and modules: the three UI ideas

**`src/store.ts`** is the entire app state in one object. `update()` replaces
it and notifies subscribers; `useStore(s => s.x)` re-renders a component only
when `x` changes. That's React's `useSyncExternalStore`, which is all Redux and
Zustand are underneath. One rule: a selector must return a primitive or an
existing object, never a fresh `{}`/`[]`, or React thinks it changed on every
render.

**`src/commands.ts`**: every action is a named command with an id. The
palette lists them, keybindings point at them, modules add them. One global
`keydown` listener (capture phase) looks the key up and runs the command;
keys that aren't bound fall through to CodeMirror, so typing, ⌘F and ⌘Z
still work. If you take one design idea from Loom, take this one: once
everything is a command, it's searchable, rebindable and scriptable for free
(`--command=<id>` on the command line is ten lines).

**`src/moduleApi.ts`**: the shell (`ui/Shell.tsx`) doesn't know what the
explorer or terminal are. It renders whatever modules registered: sidebar
views, bottom-panel views, tab views (non-file tabs like the Repos
dashboard), status-bar items. The built-in features are modules too
(`modules/core`), registered exactly the way yours would be.

## 6. Repos and History (the merge)

Repo Radar was already Tauri + Rust, so its scanner moved over unchanged
(`src-tauri/src/repos/`). The dashboard became a *tab view*, so it opens like
a file. "Open in Loom" on a row opens that repo as the workspace.

KrakenLite's History UI is plain JS that calls `kl_*` commands. Loom loads it
in an iframe (`graph.html`). Tauri only injects its IPC bridge
(`window.__TAURI_INTERNALS__`) into the top-level page, so inside the iframe
`app.js` borrows `window.parent.__TAURI_INTERNALS__`. Same origin, so that's
allowed. It also forwards ⌘-shortcuts to the parent so ⌘P works while the
graph has focus.

Every History command takes the scan root plus a repo *name*, never a path,
and `repo_path()` rejects names containing `/` or `..`. The webview can only
read repos directly inside the root. That's KrakenLite's original safety
property, kept intact.

## 7. Settings and customisation

`~/.loom/settings.json` is JSONC (comments and trailing commas allowed;
`stripJsonc` in `settings.ts` handles it without breaking `//` inside
strings) and only lists what you change: it's deep-merged over
`DEFAULT_SETTINGS`. Saving it reloads settings live. Theme colours become CSS
variables on `:root`, and `~/.loom/style.css` is injected last, so it can
override anything.

## 8. Things that bit during the build (worth knowing)

- **Hot reload + global state.** Editing a module while Loom ran made Vite
  hot-swap it; React re-ran startup in the new module instance, and every
  module registered twice. Fixes: registration replaces by id, JS edits do a
  full reload in dev (CSS stays hot), and `session_reset` kills the old page's
  shells and servers on reload.
- **iCloud.** `~/Documents` syncs to iCloud, so keep Cargo's multi-GB `target/`
  out of it: set `CARGO_TARGET_DIR` to a folder that doesn't sync.
- **Selecting search hits.** Rust reports match offsets in *bytes*; the editor
  wants UTF-16 code units. `SearchView.tsx` converts.

## Practice questions

1. Why does the terminal need a PTY instead of pipes?
2. What breaks if `Content-Length` is computed with `.chars().count()`?
3. A user types fast, then immediately triggers completion. Why might the
   suggestions be wrong without `flush()`, and what does flush send?
4. Why do syntax colours use CSS variables instead of literal colours?
5. The server sends `{"id": 4, "method": "workspace/configuration"}`. Is that
   a request or a response, and what happens if you ignore it?
6. Why is the store's selector `s => ({ a: s.a })` a bug?
7. How does the History iframe call Rust, and why can't a malicious repo name
   read `/etc`?
