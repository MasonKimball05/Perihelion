# How Perihelion works

An IDE is less magic than it looks. It's a text editor plus a handful of
other programs (a shell, a language server, git) with a UI that ties them
together. This walks through each piece and points at the code.

## 1. The big split: Rust does I/O, TypeScript does everything else

Tauri runs your UI in the system webview (WebKit on macOS) and gives it a
Rust process to call into. A webview can't read files, start processes or
open a terminal on its own, so Perihelion draws the line here:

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
is where Perihelion picks its set. Things to notice there:

- **State is immutable.** An `EditorState` is a value; every change is a
  *transaction* that produces a new state. `view.dispatch({ changes })` is how
  you edit text programmatically (see the whitespace trim in `workspace.ts`).
- **Compartments** let you swap part of the configuration on a running editor.
  Tab size, word wrap, line numbers and rulers live in compartments, so saving
  settings.json updates open editors without recreating them
  (`reconfigureAll`).
- **Syntax colours are CSS variables.** `perihelionHighlight` maps parser tags
  (keyword, string, function name…) to `var(--kw)`, `var(--str)`… and the theme
  sets those variables. Switching theme never touches an editor.

Each file tab owns one `EditorView` (`src/editor/FileEditor.tsx`) that stays
alive while hidden. That's why undo history and scroll position survive
switching tabs. `src/editor/registry.ts` maps tab ids to views.

Syntax highlighting comes from Lezer parsers (`@codemirror/lang-*`): real
incremental parsers, not regexes. Languages without one (Swift, Ruby, Kotlin,
C#, TOML, shell and about 50 more) use `@codemirror/legacy-modes`: line-by-line
tokenizers ported from CodeMirror 5, wrapped in a `StreamLanguage`. They don't
build a full syntax tree, so no code folding by structure, but colours are all
highlighting needs. To add a language, map its extension in `languages.ts`.

Bracket colours (`bracketColors.ts`) work on top of either kind: depth comes
from counting brackets from the top of the file, skipping the string and
comment ranges the highlighter reports. Counting the whole file on every
keystroke would slow long files down, so the open brackets are saved every
200 lines and only the part from the last good checkpoint to the bottom of
the screen is counted again.

## 3. Language servers (the "IDE" part)

Completion, errors, hover docs and go-to-definition don't come from the
editor. They come from a **language server**: a separate program (pyright for
Python, gopls for Go, rust-analyzer for Rust) that understands the language.
The Language Server Protocol (LSP) lets one editor talk to any of them. That's
why VS Code, Neovim, Zed and Perihelion can all use the same pyright.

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
6. Completion, hover, references and rename are requests made at a cursor
   position (`src/lsp/extension.ts`, `rename.ts`, `locations.ts`). Before asking, the manager flushes any pending
   `didChange`, or the server would answer about stale text.

**Positions.** CodeMirror uses one offset into the document; LSP uses
`{ line, character }`, where `character` counts UTF-16 code units. JavaScript
strings are UTF-16 too, so conversion is just line arithmetic
(`positions.ts`). In Rust or Go you'd have to re-encode.

**Virtualenvs.** When pyright asks for the `python` config section, Perihelion
answers with `<project>/.venv/bin/python` (or `venv`, `env`) if it exists, so
your Django imports resolve.

**Several servers per file.** A Python file can be open in basedpyright
(types) and Ruff (lint) at once. `src/lsp/servers.ts` decides which servers
serve a language; the manager sends every change to each, merges their
diagnostics (labelled by source), combines completions, and asks only
servers that advertise a feature (`completionProvider`, `hoverProvider`):
Ruff has no completion, so it's never asked for any.

Some servers only make sense inside a project: sourcekit-lsp, given a Swift
file with no Package.swift above it, can't see the rest of the app and flags
every name from another file as an error. Its catalog entry lists
`root_markers: ["Package.swift"]`, and Perihelion only opens a file in it when one
exists in a parent folder (`hasRootMarker` in `src/lsp/servers.ts`) *and*
that package's targets cover the file (`swiftPackageOwns`: Sources/<target>,
Tests/<target>, or a target's `path:`). An app built by an Xcode project
often sits beside a Package.swift that only holds its libraries; sourcekit-lsp
can't type-check the app's files and answers hovers with `let x: _`.

When no server for the file answers hovers at all (Lua, TOML, or a Swift file
outside a package), `src/editor/localHover.ts` guesses from the text instead.
It finds the nearest line above that declares the name (`let x`, `def x`,
`case x`, `x = …`, a parameter, a loop variable) and shows it as code: the
whole signature when it runs over several lines, or `name: Type` and "Parameter
of has(…)" for a parameter. The doc comment above it (`///`, `/** */`, `#`,
`--`) comes too, and "Declared on line 12" is a link. When this file doesn't
declare the name, the project search looks for an explicit declaration
(`class X`, `enum X`, `func X`…) elsewhere, prefers the same language and the
nearest folder, and reads that file for the details; answers are cached for
30 seconds. It asks the highlighter what's under the mouse first, so keywords,
strings, comments and literals get no card.

### Rename, references and formatting: edits, not text

Rename (F2), Format Document (⇧⌥F) and format on save don't get new text
back from the server; they get **edits**. A `TextEdit` is `{ range, newText }`
and every range in a list refers to the document *before* any of them is
applied, so you can't apply them front to back: the first insertion would
shift everything after it. `resolveEdits` in `src/lsp/edits.ts` turns them
into sorted, non-overlapping offset changes (applied back to front, or to
CodeMirror in one transaction), keeping the spec's rule that inserts at the
same position stay in array order. That file is pure and tested
(`edits.test.ts`), including CRLF files and emoji (UTF-16 again).

JavaScript, TypeScript, JSON, CSS, Markdown, YAML, HTML and Vue skip the
server and go to Prettier (`src/editor/prettier.ts`), which returns the whole
formatted text, not edits. Perihelion diffs old against new (`minimalChange`: the
common start and end stay, only the middle is replaced) and puts the cursor
where Prettier's `cursorOffset` says it went, so formatting doesn't reset
your place or swallow undo history. Prettier runs as its browser build, and
each language's plugin is a separate chunk loaded the first time you format
that language. Settings come from the nearest `.prettierrc` or
`package.json` "prettier" key; `prettier.config.js` would mean running the
project's code, so it's skipped with a note.

Rename answers with a `WorkspaceEdit` that can span the whole project, in
one of two shapes: `changes` (uri → edits) or, because Perihelion says it supports
`documentChanges`, an ordered list of per-file edits with the **version**
they were computed against, plus create / rename / delete file operations.
`src/lsp/apply.ts` applies it:

- a file open in an editor gets one CodeMirror transaction, so ⌘Z undoes it
  there and the tab shows unsaved. If its version no longer matches (you
  typed after asking), nothing is applied: a stale edit would land in the
  wrong place.
- a file that isn't open is read, edited and written through Rust, and the
  servers get `workspace/didChangeWatchedFiles`.
- each step records its inverse, so the toast's **Undo** reverts every file,
  skipping (and naming) any you changed since.

The rename itself is two requests to **one** server: `prepareRename` ("is
this renameable, and which range is the name?") and then `rename`. With
basedpyright and Ruff both serving a Python file, `lspManager.handles(path,
"renameProvider")` picks the one that can. Formatting does the same with
`documentFormattingProvider`, which is why Ruff formats and basedpyright
doesn't. Find All References (⇧F12) asks every capable server, merges and
de-duplicates the locations, and lists them by file in the References panel.

What the client claims matters: `CLIENT_CAPABILITIES` in `manager.ts` is a
promise. Leave out `rename.prepareSupport` and servers never expect a
prepare; leave out `workspaceEdit.documentChanges` and they fall back to the
simpler `changes` map.

**Why the app finds `pyright-langserver` at all:** apps opened from Finder get
a bare `PATH`. `shell_env.rs` asks your login shell for its real `PATH` at
startup, and appends Perihelion's own `node_modules/.bin`, where npm put pyright.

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
still work. If you take one design idea from Perihelion, take this one: once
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
a file. "Open in Perihelion" on a row opens that repo as the workspace.

KrakenLite's History UI is plain JS that calls `kl_*` commands. Perihelion loads it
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

`~/.perihelion/settings.json` is JSONC (comments and trailing commas allowed;
`stripJsonc` in `settings.ts` handles it without breaking `//` inside
strings) and only lists what you change: it's deep-merged over
`DEFAULT_SETTINGS`. Saving it reloads settings live. Theme colours become CSS
variables on `:root`, and `~/.perihelion/style.css` is injected last, so it can
override anything.

## 8. The Preview: a browser that can't read your files

The Preview shows your dev server (Django's runserver, Vite, Next) next to
the code and lets you click an element to open its template. The hard part is
safety: the page runs whatever JavaScript your project (and its npm
dependencies) serves, and Perihelion's own page can read and write any file.

**Why not an iframe?** Perihelion's UI is served from `tauri://localhost`; the dev
server is `http://127.0.0.1:8000`. Different origins, so the browser won't let
Perihelion's page touch the iframe's DOM: no element picker, no console capture.
(History can use an iframe because `graph.html` is Perihelion's own origin.)

**What Perihelion does instead** (`src-tauri/src/preview.rs`): a second, native
webview inside the same window (`Window::add_child`, Tauri's multiwebview,
behind the `unstable` cargo feature). The React pane only draws the toolbar
and an empty box; `PreviewPane.tsx` keeps the native view positioned over that
box and hides it while the palette or a dialog is open, because a native view
always draws on top of HTML.

Four locks keep the page away from Perihelion's commands:

1. **Origin.** Tauri decides what a page may call by its URL. Perihelion's UI is a
   *local* origin; `http://127.0.0.1:8000` is a *remote* one. Remote pages
   reach no command at all, app or plugin, unless a capability names their
   URL. (Read `on_message` in tauri's `webview/mod.rs`: `!is_local` forces the
   ACL check.)
2. **One capability, one command.** `capabilities/preview.json` applies to
   webviews labelled `preview-*`, for localhost URLs only, and grants exactly
   `preview:allow-event`. That permission exists because `build.rs` declares
   `preview` as an *inlined plugin* with one command. (Declaring it as an app
   command instead would switch on ACL checks for every app command, and
   `default.json` would have to list all sixty.) `event` forwards a size-capped
   JSON message to the window that owns the preview, and that's all.
3. **Local URLs only.** `on_navigation` cancels any load that isn't
   localhost / 127.0.0.1 / `[::1]` / `*.localhost` / `*.test` (iframes and
   redirects included; a third-party embed shows up blank, with a note in the
   console). Links to other sites are caught by the inspector and opened in
   your browser instead; `window.open` never makes a window. `allowed_url` is
   unit-tested, and a test checks the capability's URL patterns agree with it.
4. **Not Perihelion's own origin.** In `tauri dev`, Perihelion's UI comes from
   `http://localhost:1430`, and Tauri treats *every* page on that origin as
   Perihelion itself. Previewing it would hand the page the `default` capability
   (its `windows: ["main"]` matches, since the preview lives in that window).
   So that origin is refused explicitly.

Perihelion → page goes the other way, through `webview.eval()` of fixed calls into
the injected script (`__perihelionPreview.picker(true)`, `swapCss("site.css")`),
with arguments JSON-encoded, never spliced in as code. Messages from the page
are treated as untrusted data: the TypeScript side keeps only the fields and
types it expects, opens only files the workspace search found, and opens
external links only if they're http(s), one at a time.

The injected script (`preview_inspector.js`) runs before the page's own
scripts on every load. It wraps `console.*`, `fetch` and `XMLHttpRequest`
(to report errors and failed requests), forwards ⌘-shortcuts so ⌘P works
while the page has focus, and draws the picker's highlight inside a closed
shadow root so the page's CSS can't touch it.

**Interview version:** "The preview is an untrusted remote origin in a
separate webview. Tauri's ACL gives remote origins nothing by default; I
granted exactly one plugin command, scoped to localhost URLs and the preview
webview's label, and that command only relays a message. Navigation is
allow-listed in Rust, and Perihelion's own dev origin is excluded because Tauri
would treat it as trusted."

## 9. Debugging: DAP, LSP's sibling

A debugger UI and a debugger engine are separate programs, joined by the
**Debug Adapter Protocol**: the same idea as LSP, for running code instead of
reading it. Perihelion speaks DAP to an *adapter* (debugpy for Python, Delve for
Go), and the adapter drives the real debugger. The framing is LSP's
(`Content-Length` + JSON), but the messages differ: each has a `seq` and a
`type` (request / response / event), responses point back with
`request_seq`, and the adapter can send requests too (`runInTerminal`:
"start the program in your terminal so it can read input").

The handshake is the part that trips people up:

1. `initialize` → the adapter's capabilities (which features it supports,
   which exception breakpoints it offers).
2. `launch` (what to run). Its response may arrive only *after* step 4.
3. The adapter sends the `initialized` **event**: "now tell me your setup".
4. `setBreakpoints` for every file (each call replaces that file's list),
   `setExceptionBreakpoints`, then `configurationDone`. The program starts.
5. At a breakpoint: a `stopped` event. Perihelion then asks for `threads`, the
   `stackTrace` of the stopped thread, the `scopes` of the top frame, and the
   `variables` of each scope, lazily, as you expand them in the tree.

Breakpoints live in the editor as positions in the document (a `RangeSet`),
so typing above one moves it; the new line numbers flow back to
`breakpoints.ts`, which is what gets sent to the adapter. A Go-specific
lesson: on macOS a debugger needs permission to control another process
(Developer Tools access), or the OS shows a password prompt and the adapter
waits silently; Perihelion checks first and says so.

## 10. Things that bit during the build (worth knowing)

- **Hot reload + global state.** Editing a module while Perihelion ran made Vite
  hot-swap it; React re-ran startup in the new module instance, and every
  module registered twice. Fixes: registration replaces by id, JS edits do a
  full reload in dev (CSS stays hot), and `session_reset` kills the old page's
  shells and servers on reload.
- **iCloud.** `~/Documents` syncs to iCloud, so keep Cargo's multi-GB `target/`
  out of it: set `CARGO_TARGET_DIR` to a folder that doesn't sync.
- **Selecting search hits.** Rust reports match offsets in *bytes*; the editor
  wants UTF-16 code units. `SearchView.tsx` converts.
- **A window with two webviews isn't a `WebviewWindow`.** Once the Preview
  adds its child webview, Tauri's `WebviewWindow` command argument fails
  ("current webview is not a WebviewWindow"). Commands that need the caller
  take `tauri::Webview` instead (Perihelion's page has the window's label).
- **IPv6 in URL patterns.** Capability URLs are URLPatterns, where `:` starts
  a named group, so `http://[::1]:*` fails to parse; it's `http://[\:\:1]:*` (`\\:` in the JSON file).
- **WebKit pauses hidden windows.** A Perihelion window behind other apps stops
  painting and throttles timers, so the Preview's checks were run with the
  window visible.

## Practice questions

(Debugging) Why does a DAP client send `launch` before it has sent any
breakpoints, and what would go wrong if it waited for the launch response
before sending `configurationDone`?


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
8. A formatter returns two edits: insert `"a"` at line 0 col 0, and replace
   line 3. Why would applying them first-to-last as string splices be wrong,
   and what does `resolveEdits` do instead?
9. A page in the Preview runs `window.__TAURI_INTERNALS__.invoke("read_file", { path: "/etc/passwd" })`.
   What stops it, and what would change if the preview showed http://localhost:1430?
