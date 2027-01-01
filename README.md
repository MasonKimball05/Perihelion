# Perihelion

A small IDE you can read end to end and change however you like. Tauri
(Rust) for the OS work, React + CodeMirror 6 for the UI, real language
servers for code intelligence. Repo Radar's dashboard and KrakenLite's commit
graph are built in as the **Repos** module.

A perihelion is the point in an orbit closest to the sun. The app goes with
[Eclipse](https://github.com/MasonKimball05/Eclipse), a web browser, and
[Umbra](https://github.com/MasonKimball05/umbra), a terminal. It was called Loom
until January 2027: the first start copies `~/.loom` to `~/.perihelion`, and
`loom://` links and a project's `.loom` folder still work.

## Download

[**Perihelion.dmg**](https://github.com/MasonKimball05/Perihelion/releases/latest/download/Perihelion.dmg)
is the latest release, for Macs with Apple silicon. Open it and drag Perihelion to
Applications. It's signed, notarized by Apple, and offers new versions itself. So far
it has only been tried on macOS 27. Every release is on the
[releases page](https://github.com/MasonKimball05/Perihelion/releases).

On Windows, build it yourself: [docs/WINDOWS.md](docs/WINDOWS.md).

## What it does

What works today, by area. Every action is also in the command palette (⌘⇧P),
and every shortcut can be changed in Settings (⌘,).

### Editing

- **Home screen** (File → Close Folder, a new window, or every start with
  `"startup": "home"`): your recent folders with their branch, changes and last commit
- File explorer with git colours and each language's own icon: inline new,
  rename (F2), duplicate, drag to another folder (with Undo), move to Trash
  (⌘⌫). Open tabs follow a file that moves, unsaved edits and undo included
- **Several files at once**: ⌘-click or ⇧-click (⇧↑ / ⇧↓ from the keyboard), then
  drag, copy, cut, paste or trash them together
- **Imports follow** a file or folder renamed or moved in the explorer, for
  language servers that offer it (TypeScript's does; Go's and Python's don't) while
  one is running, which it is when one of the project's files is open
- **New file** (⌘N) without a name until you save it, **Save As** (⇧⌘S), and
  **reopen a closed tab** (⇧⌘T)
- **Go Back / Go Forward** (⌃- and ⌃⇧-, or a mouse's side buttons) through the
  places you've been
- Tabs with unsaved-change dots (undo back to the saved text and the dot
  goes away), ⌘S, save on focus loss (opt-in), trailing whitespace trimmed
  on save
- **Snippets**: type a prefix and pick it from completion; Tab moves through
  the fields. Your own in `~/.perihelion/snippets/<language>.json` (⌘⇧P →
  "Configure Your Snippets…"), in VS Code's format, and snippet packs from
  Open VSX (⌘⇧X → Snippets, e.g. Python Snippets 3). ⌘⇧P → "Insert
  Snippet…" lists them all
- **Split editors**: ⌘\ opens the current tab in a new group to the right;
  drag tabs between groups (or onto a group's right edge to split it), ⌘1 /
  ⌘2 / ⌘3 focus a group, ⌃⌘→ / ⌃⌘← move a tab to the next / previous group.
  The same file in two groups is one document: edits show in both
- **Preview tabs**: one click in the explorer or in search results shows a
  file in a tab (its name in italics) that the next click reuses. Edit it,
  double-click it or press ⌘K Enter to keep it
- **Sticky scroll** and **indent guides**: the class, function or block you're
  inside of stays at the top as you scroll (click it to go there), and faint
  lines show the nesting. Both go by indentation, so they work in any language
- **Indentation** follows the project's `.editorconfig` (also line endings,
  trailing spaces and the last line), then what the file already uses, then your
  settings. **Spaces and tabs** show in selected text, or everywhere
- **Edit in place** (⌥⌘I): pick lines, say what should change, and accept or
  reject the new version right there, from Claude or the local model (see Claude
  below)
- **Tags**: renaming an HTML or JSX tag renames its other half
- **Pinned tabs** (⌘K ⇧Return) stay in front, and closing the others leaves them
- **Bookmarks**: ⌥⌘K marks a line, ⌥⌘L and ⌥⌘J go to the next and previous one
  in any file, and Go → Bookmarks lists them. They move with your edits and are
  remembered with the folder
- **Compare** (File → Compare, or a file's menu): two files, a file or what
  you've selected with the clipboard (⌘K C), or your edits with the saved file
  (⌘K D), side by side or inline. It keeps up as you type. The clipboard's text
  is never saved
- **Emmet**: `ul>li*3` and Tab in HTML and JSX, `m10` and Tab in CSS. A word in a
  sentence, and code, are left alone. Settings → Emmet abbreviations turns it off
- **File watching**: the explorer, git colours and ⌘P follow changes made
  outside Perihelion (another editor, `git checkout`, a formatter). An open file
  that changed on disk reloads in place (cursor and scroll kept); if you have
  unsaved edits, a bar asks "Reload (discard my edits)" or "Keep mine". A file
  deleted on disk keeps its tab, struck through
- **Snoozing**: language servers use the most memory, so they stop after 15
  minutes with the window in the background or none of their files open, and
  start again when you come back. Settings → Snooze language servers changes the
  time (0 is never); ⌘⇧P → Snooze This Window does it now. A ☾ in the status bar
  says so, and it never happens while Claude or the local model is working
- **Low memory mode** (Settings, or ⌘⇧P): servers snooze after 5 minutes, one
  runs for each language, terminals keep 2,000 lines, and inline completions and
  search by meaning are off if their models run on this computer. The switch
  lists what it changes with your settings
- **Session restore** per folder: tabs and groups, the active tab, each
  file's cursor and scroll position, sidebar and panel layout, and terminals
  (fresh shells in the folders they were in). Saved in `~/.perihelion/sessions/`
- ⌘P quick open (fuzzy; the files you were in first, before you type), ⌘⇧P command palette, ⌃G go to line, ⌘⇧F search in files,
  every match on a line, in only the files you choose (the … button: `*.ts, src/ui`)
- **Replace in files** (the arrow beside the search box, or Edit → Replace in
  Files): every change is shown first and you untick the ones you don't want.
  One Undo puts them all back
- **The path above the editor** shows the file's folders and the class and
  function you're in; click a part to go to what's beside it
- Closing a window or quitting with unsaved files asks: Save All, Don't Save or
  Cancel
- **Unsaved edits survive a crash**: a copy goes to `~/.perihelion/unsaved/` about a
  second after you type, and comes back as unsaved edits when the folder opens
  again. If the file changed on disk meanwhile, the same bar asks which to keep
- Files in UTF-16 or Windows-1252 (Latin-1) open and are saved the way they
  were; click the encoding in the status bar to change one to UTF-8
- **Images** (PNG, JPEG, GIF, WebP…) open in a tab with zoom
- Every list works from the keyboard: Tab to it, arrows to move, Return to open
- Syntax highlighting for ~20 languages
- Key chords: ⌘K ⌘T colour theme, ⌘K ⌘S keyboard shortcuts, ⌘K Z hide the
  sidebar and panel (press again to bring them back). The status bar says
  "⌘K was pressed. Waiting for the second key…"; Esc cancels, and a chord
  nothing is bound to says so ("(⌘K, X) is not a command")
- Right-click in the editor: Go to / Peek Definition, Peek Implementation,
  Find / Peek References, bookmarks, Rename, Quick Fix, Format, the Claude actions, and Run to Cursor while
  debugging

### Code intelligence

- **Language servers**: diagnostics (squiggles + Problems panel), completion,
  hover docs, go to definition (F12 or ⌘-click), **rename symbol** (F2,
  across files, with one Undo for all of them), **find all references**
  (⇧F12, in a References panel), go to implementation (⌘F12) and type
  definition, **format document** (⇧⌥F), format selection and format on save
  (`"formatOnSave": true`, or per language `"[python]": { "formatOnSave": true }`)
- **Go to Symbol**: ⇧⌘O (or `@` in ⌘P) lists the file's functions, classes
  and headings and shows each as you move through them; ⌘T (or `#`) finds one
  anywhere in the project. The **outline** under the explorer shows the same
  list with your place in it. Without a language server they read the file itself
- **Parameter hints**: typing a call shows its signature with the current
  argument in bold (⇧⌘Space brings it back, Esc hides it)
- **The symbol under the cursor** lights up everywhere it's used in the file, and
  names are colored by what they are (parameter, property, type…) when the
  language server says
- **Inline hints**: parameter names and types you didn't write, in small text
  between the code (TypeScript, Go, and any other server that sends them).
  `"inlayHints"` is `"all"`, `"names"` or `"off"`
- **ESLint** (Extensions → Languages): the project's own rules, as you type.
  It runs in projects with an ESLint configuration and uses their ESLint
- **Peek** (⌥F12 definition, ⇧⌥F12 references, ⇧⌘F12 implementation): the target opens inside the
  editor, under the line you're on, in a small read-only editor with the list
  of results beside it. ↑/↓ walk the list, Enter opens the location for real,
  Esc closes. You can edit in a peek: if the file is open, your typing lands
  in its tab; if not, ⌘S in the peek saves it
- ⌘Z right after a rename (or any edit that touched several files) undoes
  it in every file, not just the one you're in
- **Code actions** (⌘.): quick fixes for the problem on the cursor's line
  ("Quick fix ⌘." appears at the end of a line with an error or warning),
  refactorings, **Organize Imports** (⇧⌥O) and **Fix All**. Run them on save
  with `"codeActionsOnSave": ["source.organizeImports", "source.fixAll"]`
  (Ruff does both for Python). In the Problems panel, hover a problem for a
  "Quick fix" button (or right-click it). **F8 / ⇧F8** step through the
  file's problems
- Pyright is bundled; more come from ⌘⇧X → Languages (basedpyright, Ruff,
  rust-analyzer, YAML, Svelte, Tailwind from Open VSX; clangd, gopls,
  TypeScript from your Mac). Several servers can serve one language, and Perihelion
  suggests one the first time you open a file that has none
- **Claude** (⌘Esc): Claude Code in a sidebar panel, for the open folder.
  Right-click in the editor for "Ask Claude About This", "Explain This",
  "Fix This Problem" and "Write Tests for This"; ⌘L adds the selection to
  the prompt; ⌥⌘E explains the selection in a popover. Uses the `claude`
  CLI and your Claude subscription (no API key)
- **Local AI**: a chat with a model running in [Ollama](https://ollama.com)
  (Qwen, gpt-oss, Llama…) on this computer or another one, e.g. your
  desktop's GPU over Tailscale. It can list, read and search the open
  folder, and edit files, showing each change as a diff for you to apply or
  reject first. Right-click in the editor for Ask / Explain / Fix with it.
  See [Local AI](#local-ai) below

### Git

- **Source control** (⌃⇧G): stage, unstage, discard and commit (with amend),
  side-by-side or inline diffs, a change count on the activity bar
- Stage, unstage or discard **single hunks or selected lines** in a diff;
  change bars beside the editor's lines (click one to stage or revert that
  change)
- **Blame** in the gutter ("Git: Toggle Blame") with a hover card per commit,
  and optionally the current line's author at its end (`"gitLineBlame": true`)
- **Review changes** (the magnifying glass beside Commit): Claude reads the
  staged changes, or all of them, and lists problems you can click to go to.
  Read-only, through the `claude` CLI and your subscription; the diff is sent to
  Claude
- Sync / pull / push / fetch; **branches** (create, switch, rename, delete,
  merge, rebase onto; click the branch in the status bar to switch); stashes;
  undo last commit
- **Merge conflicts** labelled in plain words ("Your branch: main" /
  "Incoming from feature/x", flipped correctly for rebases) with "Keep …"
  buttons, and a banner to continue / skip / abort a paused merge or rebase
- **Interactive rebase** as a list you drag to reorder and mark pick /
  reword / squash / fixup / drop
- **Pull requests** through the GitHub CLI: list with check status, create,
  check out, merge
- Repos dashboard (⌘⇧R) for every repo in `~/projects/GitHub`, and History /
  commit graph (⌘⇧H)

### Running and debugging

- **Run configurations** (⌘R): `.perihelion/run.json` per project, or detected
  (Django, npm/pnpm/yarn scripts, Cargo, Go, make). Each runs in its own
  terminal tab; ⌘R again restarts it, ⇧⌘. stops it, ⌥⌘R picks another.
  `file.py:12` and Python traceback lines in the terminal are clickable
- **Tests** (⌘; A runs them all, ⌘; C the one at the cursor): the Tests panel
  shows what passed and failed with each failure's message, and the button beside
  a test in the editor runs it. Vitest, Jest, Cargo, Go, pytest, unittest and Django;
  any other npm test script shows its output. **Debug one test** with ⌘; D, or the
  bug button beside it in the panel
- **Debugger** (⇧⌘D, F5): Python (debugpy), Go (Delve), Node and
  TypeScript (Microsoft's js-debug, installed on first use), and Rust, C and
  C++ (Xcode's LLDB; Rust builds with cargo first) over the Debug Adapter
  Protocol. Breakpoints in the gutter (conditional and logpoints on
  right-click; they follow their lines as you edit), the paused line with
  inline variable values, Variables / Watch / Call stack / Breakpoints in the
  Run and Debug view, a Debug Console that evaluates in the selected frame,
  and the program running in a terminal tab so it can read input. While
  paused, hover a name to see its value (dotted names too: `self.order.total`);
  **Run to Cursor** (⌘F10, or right-click) continues to the cursor's line.
  Breakpoints and watch expressions are saved per folder, in its session.
  **Attach** to a program that's already running: a Django server started
  with `python -m debugpy --listen 5678 manage.py runserver --noreload`, or
  any Go program (pick it from a list of your processes). Stopping detaches
  and leaves the program running
- **Preview** (⌥⌘P): a browser for your local dev server, docked right of the
  editor. Perihelion spots the address your run configuration prints ("Starting
  development server at http://127.0.0.1:8000/") and offers to open it. Back,
  forward, reload, desktop / tablet / phone widths, the page's console and
  failed requests, and the real WebKit Web Inspector. **Select element** (⌘⇧C)
  then click something on the page: Perihelion opens the template line that made it
  (Django templates, JSX/TSX, HTML, Svelte, Vue), with the other candidates
  listed. Saving reloads the page (after Django's runserver restarts on a .py
  save); a saved .css file swaps in without a reload
- Integrated terminal (your real login shell, several at once, side by side with
  ⌃⇧5). ⌘F finds text in one: Return goes to older matches, ⇧Return to newer.
  In zsh and bash, a dot beside each command says how it ended and how long
  it took, ⌘↑ / ⌘↓ step between commands, and the list shows which terminals are
  busy (`src-tauri/src/shell_marks.rs`; your own startup files all still run)

### Making it yours

- **Settings screen** (⌘,): themes with previews, your own colors, fonts, editor, terminal,
  git and Claude options, keyboard shortcuts (click to record, with clash
  warnings), language servers and modules, all searchable. It edits
  `~/.perihelion/settings.json` one key at a time and keeps your comments;
  ⌘⇧P → "Open Settings (JSON)" opens the file itself
- 20 colour themes (Perihelion's own, VS Code's built-ins, One Dark, Dracula, Nord,
  Tokyo Night, Catppuccin, GitHub…) with live preview: ⌘K ⌘T.
  `"autoTheme": true` follows macOS light/dark mode
- **Move in from VS Code** (at the foot of Settings, or ⌘⇧P): what VS Code,
  Insiders, VSCodium, Cursor or Windsurf has that you don't, each with a switch:
  theme, font, settings, shortcuts and snippets. It says where Perihelion differs,
  which command loses a key, and what stays behind and why. VS Code's files are
  only read, and Undo puts yours back. VS Code's profiles aren't read
- **Extensions** (⌘⇧X): language servers (Languages tab) and VS Code colour
  themes (Themes tab) from [Open VSX](https://open-vsx.org). Perihelion copies out
  only what it needs; extension code is never run (see below)
- `~/.perihelion/style.css`: restyle any part of the UI, applied on save
- **Your own modules** in `~/.perihelion/modules/*.js`: commands, sidebar views,
  panels, editor menu items, written in plain JavaScript and loaded at
  startup, no rebuild. ⌘⇧P → "New Module…" starts one from a working
  example; saving it reloads. docs/MODULES.md has the details
- Multiple windows, one project each: ⌘⇧N, "Open Folder in New Window…", or
  the new-window buttons in Recent and Repos. Each window has its own
  terminals, language servers, watcher and debugger

## Run it

On Windows, see [docs/WINDOWS.md](docs/WINDOWS.md) first (Rust, and where
build output goes).

```bash
npm install
```

```bash
npm run app
```

`npm run app` is `tauri dev`: Vite serves the UI with live reload and Cargo
builds the Rust side. The first build takes a minute; after that it's quick.
Build artifacts go to `src-tauri/target`. If your checkout is in a folder iCloud
syncs, set `CARGO_TARGET_DIR` to one outside it.

Open a folder or file straight from the command line. Three `--`: the first
ends npm's options, the second `tauri dev`'s, the third Cargo's:

```bash
npm run app -- -- -- ~/projects/GitHub/Parliament
```

`--command=<id>` runs any command at startup, e.g. `--command=repos.dashboard`.
`perihelion app.py:12` (or `app.py:12:5`) opens a file at that line and column, so
`--command=editor.peekDefinition` and friends act on the right spot.

On the Mac, other apps can open things in the Perihelion that's already running with a
link: `perihelion://open?path=/full/path&line=12&col=5` (percent-encoded; `line` and
`col` are optional). A file goes to the window whose folder holds it, else to a
new one. A link can only open files and folders, never run a command. Any
website can send one, so Perihelion asks before opening a folder you haven't opened
before. The code is in `src-tauri/src/links.rs` and `src/links.ts`.

`perihelion://errors?list=…` lists places at the top of the Problems panel, for a terminal
to send what a failed command complained about. **F4 / ⇧F4** step through them,
across files. `list` is percent-encoded JSON: `{"folder": "/full/path", "title":
"npm test", "items": [{"path": "src/a.ts", "line": 12, "col": 5, "message": "…",
"kind": "error"}]}`. `title`, `col`, `message` and `kind` (or `"warning"`) are
optional, and files that aren't there are left out.

**Open in Umbra** (Terminal menu, a folder's menu in the explorer, and beside the
terminal tabs) opens a folder in the [Umbra](https://github.com/MasonKimball05/umbra)
terminal. It shows when an Umbra that takes `umbra:` links is installed.

## Updates and releases

An installed release looks for a new version on GitHub a few times a day (**Perihelion →
Check for Updates…** looks now), shows what's in it, and restarts into it or puts it
in when you quit. Nothing goes in unless macOS says it's signed by Perihelion's maker,
notarized by Apple, and newer. **Help → Release Notes** has every version's notes,
from [RELEASE_NOTES.md](RELEASE_NOTES.md). Settings → Updates turns the checks off.
[docs/RELEASES.md](docs/RELEASES.md) says how a release is made.

A standalone `.app` of your own, for your Applications folder (it doesn't check for
updates by itself, since it may be newer than the release):

```bash
npm run tauri build -- --bundles app
```

```bash
cp -R src-tauri/target/release/bundle/macos/Perihelion.app /Applications/
```

## Preview

`src/modules/preview/` (UI and logic) and `src-tauri/src/preview.rs` (the
webview). The page is a separate native webview inside the window, not an
iframe and not Perihelion's own page, and it only loads local URLs: localhost,
127.0.0.1, `[::1]`, `*.localhost`, `*.test`. Other links open in your browser.
Tauri treats it as a remote origin, so it can't call Perihelion's commands; its one
allowed call, `preview|event`, forwards the inspector's messages to Perihelion
(`capabilities/preview.json`). docs/WALKTHROUGH.md §8 has the details.

Locating an element: the injected inspector (`preview_inspector.js`) sends
the element's tag, id, classes, a few attributes, its text, the heading above
it, its ancestors, and any source location a dev build left (React's
`_debugSource` / `_debugStack`, Svelte's `__svelte_meta`, Vue's `__file`,
`data-source` attributes). `locate.ts` turns those into one regex, the Rust
search runs it over templates and components only, and each matching line is
scored by which terms it and its neighbours contain, rare terms counting more
(a `btn-primary` in twelve templates says less than `post-actions` in one).
`id="post-42"` also matches `id="post-{{ post.pk }}"`. The best line opens;
the rest are under **Matches** in the pane (or ⌘⇧P → "Show Source Matches").

Live reload follows saves made in Perihelion (toggle: the ⚡ button). Templates
reload once the server answers; `.py` saves first wait for runserver to go
down and come back; `.css` saves swap the matching `<link>` in place. Pages
with their own hot reload (Vite, Next) are left alone for JS/CSS saves.

The Web Inspector button needs tauri's `devtools` feature in release builds
(set in Cargo.toml). It uses a private macOS API: fine for a personal app,
not allowed on the App Store. It also makes Perihelion's own UI inspectable.

## Debugging

`src-tauri/src/dap.rs` starts a debug adapter and moves framed messages (the
same `Content-Length` framing as LSP, so it reuses `FrameParser`). debugpy's
adapter talks over stdin/stdout; Delve's `dlv dap` only listens on TCP, so
Perihelion starts it on a free port, reads the "listening at" line, and connects
(to this machine only). js-debug (Node) is a TCP server too, and it debugs
each program in a "child session": it sends a `startDebugging` request, and
Perihelion opens a second connection to the same server and drives that one
(`startChild` in `session.ts`). It's downloaded on first use from its
GitHub release, pinned to one version and checked against the release's
SHA-256 (`install_js_debug` in `dap.rs`), into `~/.perihelion/debug-adapters/`.
Rust and C use `xcrun lldb-dap` over stdin/stdout; for `"cargo": true`
configurations Perihelion runs `cargo build` first (`dap_cargo_build`) and debugs
the binary it reports. Everything else is TypeScript in `src/debug/`:
`client.ts` (DAP requests, responses, events and reverse requests),
`session.ts` (the handshake and the paused state), `breakpoints.ts` and
`editorBreakpoints.ts` (the gutter), and `src/modules/debug/` (the UI).

A debug entry in `.perihelion/run.json` is one with a `"type"`:

```jsonc
{ "name": "Debug server", "type": "python", "program": "manage.py",
  "args": ["runserver", "--noreload"], "django": true }
```

To debug something that's already running, use `"request": "attach"`:

```jsonc
{ "name": "Attach to server", "type": "python", "request": "attach", "port": 5678 }
{ "name": "Attach to API", "type": "go", "request": "attach" }   // asks which process
```

A Python program started with `python -m debugpy --listen 5678 …` runs its
own debug adapter, so Perihelion connects straight to that port (this machine
only: `dap_connect` refuses other hosts) instead of starting one. A Go attach
runs Delve in `local` mode against the process id. Either way, Stop
disconnects without ending the program.

Without one, Perihelion offers "Debug current file", "Debug Django runserver"
(with `--noreload`, so the code you're debugging is the code that runs),
"Debug Django tests", "Debug go run .", "Attach to Python (debugpy on port
5678)" and "Attach to a Go process…". Your own run configurations show up
too, as "Debug: <name>", when their command runs one Python script or
module or `go run <package>` (`debugFromRun` in `src/debug/config.ts`;
`FOO=1` prefixes become env, Django's runserver gets `--noreload`). Python uses the project's `.venv`
python; if debugpy isn't installed there, Perihelion offers
`<python> -m pip install debugpy` in a terminal. Go needs `dlv`
(`go install github.com/go-delve/delve/cmd/dlv@latest`), and on macOS the
debugger needs Developer Tools access to control the program: without it
macOS asks for your password on each launch (`sudo DevToolsSecurity -enable`
turns that off; Perihelion tells you, it never changes the setting).

## Source control

`src-tauri/src/scm.rs` runs git; `src/modules/scm/` is the panel and the diff
tab. Status comes from `git status --porcelain=v2 -z`, a format meant for
programs (NUL-separated, so any file name is safe). Reading never takes
git's index lock (`GIT_OPTIONAL_LOCKS=0`); staging and committing must, so
those go through one mutex in Rust and can't race each other. Paths from the
UI are checked (no `/abs`, no `..`) and always passed after `--`. The commit
message goes to `git commit -F -` on stdin, so quotes and newlines need no
escaping, and your git hooks and signing config apply as usual.

Beyond committing (`src-tauri/src/git_ops.rs`, `src/modules/scm/git.ts`):
branches, fetch / pull / push, stashes, merges and rebases. There is
deliberately no "run any git command" bridge: git options can run programs
(`-c core.sshCommand=…`), so each action is its own function and every
branch, ref and stash name is validated first (`git check-ref-format`).
Network operations never wait on a password prompt (SSH runs in batch mode),
and continuing a rebase never opens an editor. While a merge or rebase is
paused, git leaves markers in `.git` (`MERGE_HEAD`, `rebase-merge/`), which
Perihelion reads to show the banner. Conflicts are parsed from the
`<<<<<<< ======= >>>>>>>` markers (`conflicts.ts`, diff3 style included),
but the editor hides those lines and labels each half in plain words
instead, because git's "ours/theirs" swap meaning in a rebase:

| In a… | First half | Second half |
|---|---|---|
| merge | Your branch: main | Incoming from feature/x |
| rebase | Already on main (git starts from it) | Your change being replayed |
| stash pop | Your working copy | From your stash |

Each label also shows the last commit on that side that touched the file
(subject, author, when). "Show raw markers" switches back to git's view.

Pull requests go through the GitHub CLI (`src-tauri/src/gh.rs`): Perihelion never
sees a GitHub token; `gh auth login` keeps it in the keychain.

A staged diff compares the last commit with the staged copy; a working-tree
diff compares the staged copy with the file on disk (that's what `git diff`
and `git diff --staged` show). The view is `@codemirror/merge`.

### Hunks, blame and interactive rebase

**Partial staging** (`src-tauri/src/hunks.rs`, `src/modules/scm/hunks.ts`).
Each hunk in a diff has Stage / Discard (or Unstage) buttons, and the bar's
"… selected lines" acts on whatever lines you've selected on either side.
The UI only sends *which lines* (ranges on the old and new side) plus a
fingerprint of the two texts it showed; Rust reads both sides itself, diffs
them, and writes a patch that changes only those lines. The patch is built
from the copy it applies to, so every context line in it is real (a nearby
hunk you didn't pick is just context), and it's applied with `git apply
--cached` (stage), `--cached --reverse` (unstage) or `--reverse` (discard,
after asking). CRLF lines, a missing final newline (that hunk is always taken
whole, so two lines can't get glued together), new and deleted files, and
odd file names are written the way `git diff` writes them. A file git
converts when staging (`core.autocrlf`, a clean filter) can only be staged
whole, since the patch would describe the raw bytes. If the file
changed since the diff was drawn, the fingerprint doesn't match and nothing
is applied.

In the editor, bars beside the line numbers show lines added (green) or
changed (blue) since the staged copy, and a wedge where lines were deleted.
Click one to peek: the old lines, **Stage** (needs the file saved: git stages
what's on disk), **Revert** (puts the staged lines back in the editor, so ⌘Z
undoes it) and **Open diff**. From the keyboard: "Git: Go to Next / Previous
Change", "Git: Stage Change at Cursor", "Git: Revert Change at Cursor".

**Blame** (`src-tauri/src/blame.rs`, `src/modules/scm/blame.ts`) parses `git
blame --porcelain` into runs of lines per commit, cached per file and keyed by
HEAD and the file's size and mtime, so saving or committing re-runs it.
"Git: Toggle Blame" shows author and age left of the line numbers, the stripe
brighter for newer commits; hover (or click) for the full message, the SHA,
**Show this commit** (the History tab, searched to that commit; if it's older
than History loads, the commit's diff of this file) and **Copy SHA**. With
`"gitLineBlame": true` (or "Git: Toggle Current Line Blame") the cursor's line
gets a quiet "author, 3w ago • subject" at its end. Lines you've edited since
saving have no blame until you save.

**Interactive rebase** ("Git: Interactive Rebase…", or the ⋯ menu in Source
Control; `src-tauri/src/rebase.rs`, `RebaseEditor.tsx`) lists the commits
since a base (by default: what you haven't pushed yet, else where you branched
from main), oldest first. Drag rows or use the arrows to reorder, pick an
action per row, and edit the message right there for reword and for a squash
group (pre-filled with the messages combined, as git would). Commits already
in the upstream are marked, and rewriting them asks first. Nothing ever opens
an editor: `GIT_SEQUENCE_EDITOR` is `cp <prepared todo>`, squash and fixup
become `fixup` lines, and a reworded or squashed group is followed by an `exec`
line that runs `git commit --amend -F <message file>`. Because those lines are
part of git's own saved todo, the messages still land if the rebase stops on a
conflict and you press Continue later (the banner and conflict editor work as
for any rebase). Every SHA must be one of the commits in the range, each
once; merges in the range are refused.

## Claude

The Claude view (the asterisk in the activity bar, or ⌘Esc) runs **Claude
Code itself** in a terminal, in the workspace folder: `exec claude` typed
into a login shell, so its permission prompts, diffs and `/commands` work
exactly as they do in Terminal.app. **New conversation** or **Continue last
conversation** (`claude --continue`) start it; one session per window.

The editor actions type a prompt into that session as one bracketed paste:

| Action | Sends |
|---|---|
| Ask Claude About This | `About @src/a.ts#L3-7 (lines 3-7):` plus the code, left unsent for your question |
| Explain This | an explain request for the selection (or the current line) |
| Fix This Problem | the problems on those lines (severity, position, source, message) |
| Write Tests for This | "use the project's test framework, put them where it keeps tests, run them" |
| Add Selection to Claude (⌘L) | just `@src/a.ts#L3-7`, unsent |

`@path#L3-7` is how Claude Code references a file's lines; small selections
are also quoted inline so Claude sees unsaved edits. Control characters are
stripped first, so a selection can't break out of the paste.

**Quick Explain** (⌥⌘E, or the editor menu) doesn't need the panel: it runs
`claude -p --output-format stream-json --include-partial-messages` with
`--tools Read,Grep,Glob` (read-only), `--no-session-persistence` (so it never
becomes "the last conversation") and `--model haiku`, and streams the answer
into a card under the selection. `src-tauri/src/claude.rs` builds those flags
itself; the webview only supplies the prompt and the model name. The answer
is rendered as Markdown with DOM nodes, never `innerHTML`.

When Claude goes quiet after working, when you leave its view and when it
exits, Perihelion re-reads the explorer and git status (so Source Control lists
what it changed) and reloads open tabs that changed on disk and have no
unsaved edits.

**Edit in place** (⌥⌘I, or the editor menu; `src/modules/edit-here/`) runs
Claude with the same read-only tools and `editModel`, or asks the local model.
The answer is only text: the lines that would go are shown red and the new ones
green below them, and nothing changes in the file until you accept, as one step
⌘Z takes back.

Settings:

```jsonc
"claude": { "command": "claude", "quickModel": "haiku", "editModel": "sonnet" }
```

If `claude` isn't found or isn't logged in (`claude auth status`), the view
says so and offers to open a terminal running `claude` so you can sign in
there. Perihelion never sees or stores credentials.

## Local AI

The Local AI view (the chip in the activity bar) chats with a model served by
**Ollama**, so nothing leaves your machines. `src-tauri/src/ollama.rs` does
the HTTP (the page itself may only talk to Perihelion, per its security policy):
`ollama_models` lists what's pulled, and `ollama_chat` streams one
`/api/chat` request, each line of Ollama's answer becoming an `ollama-line`
event. Everything else is TypeScript in `src/modules/local-ai/`.

**The tool loop** (`agent.ts`) is the same one Claude Code or Cline runs:
send the conversation plus a list of tools, stream the answer, and if the
model asked for tools, run them, send the results back and go again (at most
30 times per message you send). The tools (`tools.ts`):

| Tool | Does | Asks you first |
|---|---|---|
| `list_files` | files in the folder, optionally filtered (`*.py`, `src/`) | no |
| `read_file` | a file with line numbers, or a range of lines | no |
| `search` | text search across the folder | no |
| `edit_file` | replace one exact, unique piece of a file | **yes**, with a diff |
| `write_file` | create a file or replace a whole one | **yes**, with a diff |

Paths are relative to the open folder; anything that would leave it
(`..`, absolute paths, another drive, or a symlink that leads outside) is
refused before a file is touched, and a file with unsaved edits in the
editor is never overwritten, including edits made while a change waits for
your approval. Nothing under `.git` can be written (hooks there run on your
next commit). "Apply all in this chat" stops asking for the rest of that
conversation; `"autoApproveEdits": true` stops asking at all, except for
files that make tools run commands (`.perihelion/`, `.vscode/`, `.github/`,
`.idea/`), which are always shown first. Edits keep a file's CRLF
line endings. There is no "run a command" tool yet: the model tells you
what to run.

A model without tool support (Ollama says "does not support tools") gets
the same chat without file access, and the view says so. For file access use
a model that has tools: `qwen3-coder:30b`, `gpt-oss:20b`, `qwen3`.

Settings:

```jsonc
"localAi": {
  "host": "http://localhost:11434",   // or another machine: http://desktop:11434
  "model": "qwen3-coder:30b",          // the dropdown in the view overrides it per window
  "contextLength": 0,                  // Ollama's num_ctx; 0 = the server's own setting
  "autoApproveEdits": false
}
```

**Using your desktop's GPU from a laptop.** Two ways:

- **Through homebase** (simplest if the desktop runs it): homebase passes
  Ollama's chat and model-list endpoints on under `/ollama/`, behind its
  Tailscale-only firewall rule, while Ollama itself stays on 127.0.0.1. Set
  `"host": "http://my-pc:8090/ollama"`. Perihelion sends the `X-Homebase`
  header homebase asks for. homebase also has its own chat page for the
  browser or phone (`/chat.html`).
- **Straight to Ollama**: on the desktop, make Ollama listen on the network
  (Windows: `setx OLLAMA_HOST 0.0.0.0`, then quit and reopen Ollama), allow
  port 11434 through its firewall for Tailscale addresses (`100.64.0.0/10`)
  only, and set `"host": "http://my-pc:11434"`. Ollama has no login of
  its own, so never leave it reachable on a public network.

Either way the model runs on the desktop's GPU; reading and editing files
happens on the machine Perihelion runs on.

## Extensions

### Languages

A VS Code language extension is a small JavaScript client that starts a real
language server; the command lives in that JavaScript, so Perihelion can't learn it
without running extension code. Instead `src-tauri/src/language_servers.rs`
keeps a reviewed **catalog**: for each supported extension, which files to
extract and how to launch the server. Install downloads the right `.vsix`
(the `darwin-arm64` build for ones that ship binaries, like rust-analyzer and
Ruff), extracts only those files into `~/.perihelion/extensions/`, and the server
starts for open files immediately. Entries marked "on this Mac" (clangd from
Xcode, gopls, typescript-language-server) aren't downloaded; Perihelion finds them
on PATH and offers the install command in a terminal if they're missing.

`src/lsp/servers.ts` merges the catalog with `"languageServers"` in
settings.json: your entries win, `"ruff": null` turns one off, and a server
can `replace` another (installing basedpyright stops the bundled pyright).
Adding a language is one `Recipe` in the catalog; `cargo run --example
lang_install -- <id>` installs one without the UI.

### Themes

The Extensions view (the four-squares icon, or ⌘⇧X) searches Open VSX's
Themes category. **Install** downloads the extension's `.vsix` in Rust
(`src-tauri/src/extensions.rs`), reads `extension/package.json`, and copies
out only the files listed under `contributes.themes` (plus any base theme
they `include`) into `~/.perihelion/extensions/<publisher>.<name>/`. Nothing else is
unpacked, so an extension's JavaScript never touches the disk, let alone runs.
Paths that would escape the archive are rejected, and downloads are capped
at 50 MB (4 MB per theme file).

`src/modules/extensions/convert.ts` maps the VS Code theme onto Perihelion's
colours (`editor.background` → `bg`, `sideBar.background` → `chrome`, the
TextMate `keyword` / `string` / `entity.name.function`… rules → syntax), and
`theme()` in `src/themes.ts` derives anything a theme leaves out. Installed
themes appear in ⌘⇧P → "Color Theme" with the extension's name beside them.
**Uninstall** deletes the folder. `.tmTheme` (XML) themes and file-icon themes
aren't supported.

Open VSX rather than the VS Code Marketplace, because the Marketplace's terms
only allow Microsoft's own products to use it. To try the importer without
the UI: `cargo run --example theme_smoke -- /tmp/themes dracula-theme.theme-dracula`
in `src-tauri/`.

### Snippets

The Snippets tab searches Open VSX's Snippets category, and installing works
like themes: only the JSON files under `contributes.snippets` are copied
out. `src/snippets/snippets.ts` reads VS Code's snippet format and converts
bodies to CodeMirror's (`$1` / `${1:default}` / `$0` fields keep their order
and links; `${1|a,b|}` choices start with the first; `$TM_FILENAME`,
`$CURRENT_YEAR` and the other variables are filled in; literal braces are
escaped so a Django `{% block %}` survives). `src/snippets/store.ts` merges
extension snippets with yours (yours win a shared prefix) and offers them in
completion. `cargo run --example ext_install -- EricSia.pythonsnippets3`
installs a pack without the UI.

| Dracula Theme Official | Night Owl |
|---|---|
| ![Perihelion with Dracula](docs/screenshots/extensions-dracula.png) | ![Perihelion with Night Owl](docs/screenshots/extensions-night-owl.png) |

## Split editors, file watching and sessions

**Groups.** The store keeps one flat `tabs` list and the focused `active` tab,
as before, plus `groups` (which tab ids sit in which column) and
`activeGroup`. `reconcile` in `src/editor/groups.ts` runs after every store
update and keeps them in step, so code that only knows `tabs`/`active` still
works: a new tab joins the focused group, a closed tab's neighbour takes over,
an emptied group disappears, and focusing a tab focuses its group. A file open
in two groups has two tabs and two `EditorView`s; every edit in one is
replayed into the other (`syncToOtherViews` in `src/editor/registry.ts`, not
added to the receiver's undo history), and the language server sees one
document (`lsp/manager.ts` counts the views).

**Watching.** `src-tauri/src/watcher.rs` watches the folder with the `notify`
crate (FSEvents), skips `node_modules`, `target`, `__pycache__`, `.venv` and
everything in `.git` except `HEAD` and `index`, waits until changes have been
quiet for 150 ms, and sends the window one `fs-changed` event with every path.
Like terminals, a watcher belongs to its window. `src/editor/diskSync.ts`
remembers what Perihelion last read or wrote for each open file, so its own saves
(write, then rename) don't count as outside changes.

**Sessions.** `src/sessionData.ts` turns the store into JSON and back (tabs by
path or view, never by id; positions as document offsets), `src/session.ts`
saves half a second after a change, every 15 s and on close, and restores
when `openFolder` opens that folder again. `src-tauri/src/sessions.rs` names
the file (`<folder>-<FNV-1a hash>.json`) and asks `lsof` where each terminal's
shell has `cd`'d to. Delete a file there to forget a folder's session.
Only shells come back: run and debug tabs belong to their run.

**Session parts.** A module can keep its own state in the session file with
`registerSessionPart(id, { save, restore })` from `src/sessionParts.ts`, and
call `sessionPartChanged()` when it changes. The debugger stores its
breakpoints and watch expressions this way. `restore` runs on every folder
open (with `undefined` when nothing was saved), so state never leaks from one
folder into the next.

## Tests

```bash
npm test
```

Frontend tests (Vitest: keybindings and chords, file icons, settings
parsing and comment-preserving edits, fuzzy matching, LSP positions, the JSON-RPC client, applying rename/format edits, VS Code theme
conversion, Claude prompt building and stream-json parsing, the DAP client and
debug configurations, editor-group reducers, session save/restore, the Preview's URL allow-list and
element-to-source ranking) and Rust tests (file
ops, search, LSP framing, UTF-8 terminal chunking, git status parsing, .vsix
unpacking and path checks, file-watcher filtering, session files, the DAP transport, the Preview's URL allow-list and
capability patterns, plus Repo
Radar's originals). `cargo run --example lsp_smoke` (in `src-tauri/`) talks to real
pyright with no UI, so you can watch the protocol.

## Credits

File icons: [Material Icon Theme](https://github.com/material-extensions/vscode-material-icon-theme),
MIT License, © Material Extensions.
Abbreviations: [Emmet](https://github.com/emmetio/emmet), MIT License, © Sergey Chikuyonok.

Everything else, with its license: [THIRD_PARTY_LICENSES.txt](THIRD_PARTY_LICENSES.txt),
or Help → Third-Party Licenses.

## Reading order

1. **docs/STATUS.md**: where things stand right now, what to try by hand, what's waiting on you.
2. **docs/WALKTHROUGH.md**: how an IDE works, piece by piece, pointing at the code.
3. `src-tauri/src/lib.rs`: every Rust command in one list.
4. `src/store.ts`, `src/commands.ts`, `src/moduleApi.ts`: the three ideas the UI is built on.
5. `src/modules/core/index.tsx`: the built-in module, using the same API yours would.
6. **docs/MODULES.md**: write your own module (worked example).
7. `src/lsp/` + `src-tauri/src/lsp.rs`: the language-server client.
8. **docs/ROADMAP.md**: what to build next, this month and later.

## Customising

| You want to… | Do this |
|---|---|
| Change anything below | ⌘, opens the Settings screen; hover a name (or search) for its settings.json key; Reset shows when it differs from the default |
| Change theme | ⌘⇧P → "Color Theme" (↑↓ previews), or `"theme"` in settings |
| Follow light/dark mode | `"autoTheme": true`, with `"lightTheme"` and `"darkTheme"` |
| Tweak one colour | `"colors": { "accent": "#ff8800" }` |
| Rebind a key | ⌘, → Keyboard shortcuts, or `"keybindings": { "terminal.toggle": "Mod-j" }` (every command id is listed there). Chords are keys separated by a space: `"Mod-k Mod-j"` |
| Hide file icons | `"fileIcons": false` |
| Turn a module off | ⌘, → Modules, or `"disabledModules": ["repos"]` |
| Restyle the UI | ⌘⇧P → "Open User Stylesheet" |
| Add a theme | install one from the Extensions view, or add a `theme(...)` call in `src/themes.ts`: core colours only, the rest is derived |
| Format Python on save | install Ruff (⌘⇧X → Languages), then `"[python]": { "formatOnSave": true }` |
| Add a language server | `"languageServers": { "go": { "command": "gopls", "args": [] } }` |
| Add a feature | a module: see docs/MODULES.md |

## Relationship to repo-radar and krakenlite

`src-tauri/src/repos/{scan,git,ci,history}.rs` are copied from repo-radar
(only their `use` paths changed). `src/graph/app.js` and `app.css` are
KrakenLite's UI. Perihelion's copy of `app.js` has one addition: when it runs inside
an iframe it borrows the parent window's Tauri bridge, hides the "← Repo Radar"
button, and forwards ⌘-shortcuts to Perihelion. That change is safe to copy back to
krakenlite and repo-radar, which keeps all three identical.
