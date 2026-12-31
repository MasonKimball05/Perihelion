# Roadmap

First a plan for January 2027, then everything else by area. Work gets done in
rounds: several things built, tested and committed together. **S** shares a
round with others, **M** is most of one, **L** takes a few. The first two weeks
finish what's there; the last two are for bigger things. If a week ends early,
take from the next.

## January 2027

### Week 1 (to January 9): a first release, the gaps, and an identity

- [ ] **S** Try the last two rounds by hand: the two December 30 tables in
      docs/STATUS.md.
- [ ] **S** README pictures: the editor, a test being debugged, Replace in
      Files, the home screen.
- [ ] **S** The first published release, under the new name, from
      `npm run release`. Its version starts with the year, so from January 1
      it's a 27 and the heading in RELEASE_NOTES.md changes with it.
- [ ] **S** Minor updates to CodeMirror, Tauri, Vite and Vitest. TypeScript 7
      and the version 6 fonts are separate, later steps.
- [x] **M** Terminal output that can't outrun the drawing (`src-tauri/src/flow.rs`):
      `yes` lost some of what it printed, and Ctrl-C took seconds to show.
- [x] **M** Faster start-up. The 3.8 MB script wasn't the cause: it loads and
      runs in about 0.1 s. Asking macOS's `xcrun` for language servers that
      aren't there took over a second. A file is on screen 0.23 s after the page
      starts, down from 1.41 s, so nothing needs loading later.
- [x] **M** Renaming or moving a file updates the imports that name it
      (`workspace/willRenameFiles`, for servers that offer it).

**What people expect and Perihelion doesn't have.** The rule: something you'd
miss on your first day gets built, and works the way it does everywhere else,
keys included. Anything rarer waits until it's missed.

- [x] **S** Recent files: ⌘P with nothing typed lists them, newest first.
- [x] **S** Follow a project's `.editorconfig`, and a file's own indentation
      (tabs or spaces, how wide) when nothing says.
- [x] **S** Emmet: `ul>li*3` and Tab, in HTML, CSS and JSX.
- [x] **S** Renaming an HTML or JSX tag renames its other half.
- [x] **S** Show spaces and tabs, and pin a tab.
- [x] **M** Moving in from VS Code: its keys, font, theme and settings read
      once, with a list of what came along and what didn't.
- [ ] **M** VS Code and JetBrains key sets to choose from. Vim keys too, which
      need a new dependency (`@replit/codemirror-vim`): ask first.
- [x] **M** An edit asked for in place: select code, say what to change, and
      take or leave the diff right there, from Claude or the local model.
- Later, if missed: code lenses, a type hierarchy, colors picked in CSS, a list
  of TODO comments, search by code shape, dev containers, settings kept the
  same on two computers.

**What makes it its own.** Agreed: *threads*, a working name until the app has
its new one (below). A thread is one piece of work: its branch, open files,
terminals, breakpoints, notes, Claude and local model conversations, and every
edit made along the way. Perihelion already keeps most of these, separately.
Bringing them together is the one idea no familiar feature has to make room for.

- [x] **S** The new name: **Perihelion**, the point in an orbit closest to the
      sun, beside Eclipse and Umbra.
- [ ] **S** The word for threads (*orbits* fits the name), and one sentence that
      says what the app is.
- [ ] **M** The rename itself, before the first release. The app is done; the
      repository and the other apps that open it are left, in
      [RENAME.md](RENAME.md).
- [ ] **M** The first thread: start one, switch to another and have everything
      come back as it was. Built on session parts and Local History's tags.
- [ ] **S** The look: colors shared with Eclipse and Umbra, and a color for
      each thread, used for nothing else.

### Week 2 (January 10–16): memory, running, Git and loose ends

**Little memory, all the features.** Measured on December 30 with
`node tools/memory/memory.ts` (twelve files of 2,100 lines, small project):
language servers were three quarters of about 1,000 MB, and nothing ever
stopped them. The first round took that to about 850 MB, and 390 MB
while snoozing.

- [x] **S** The measuring script: `tools/memory/memory.ts`.
- [x] **M** Language servers snooze when the window has been in the background a
      while, or none of their files are open. A setting for how long, and
      *Snooze This Window* (`src/lsp/snooze.ts`).
- [x] **S** One TypeScript server process instead of two.
- Not worth it: snoozing tabs. Twelve open tabs hold about 30 MB between them,
  and closing them gives it to the next files opened, not back to macOS.
- [ ] **S** The same numbers for a big project, with rust-analyzer and
      basedpyright, which read all of it.
- [x] **M** Low memory mode (`src/lowMemory.ts`): one switch, with a list of
      what it changes. With twelve files and four full terminals open it uses
      about 800 MB rather than 940, and 400 rather than 480 while snoozing.
      ESLint, Ruff and local models come on top, and weren't running.
- [ ] **S** The page itself starts at about 85 MB: see what's in it, starting
      with the file icons (1.3 MB of script).
- [ ] **S** What uses the memory: a list of the window, its language servers and
      its terminals, each with a way to stop it.

- [ ] **M** Threads, continued: "how did this line get here?" shows the edits,
      the conversation and the commit behind it, and a finished thread writes
      its own pull request description.
- [x] **S** Peek Implementation, beside Peek Definition and References.
- [x] **S** Compare two files, or a file with the clipboard, in a diff tab.
- [x] **S** Bookmarks: mark a line, list them, step through them. Saved with
      the folder's session, as breakpoints are.
- [ ] **M** Who calls this, and what it calls (`textDocument/prepareCallHierarchy`).
- [ ] **S** A `"formatter"` setting for when two servers format one language.
- [x] **M** Several files selected in the explorer: move, copy or trash them
      together, and copy and paste between folders.
- [x] **M** Know when a command in the terminal has finished and whether it
      failed (OSC 133 marks from the shell): a mark beside each command, a
      running dot on the tab, and jumping between commands.
- [ ] **S** Run configurations that start several others together (a server
      and a worker). The running dot helps here.
- [ ] **S** Pictures in diffs, old and new side by side.
- [ ] **S** The Preview reloads for changes made outside Perihelion too (the file
      watcher knows about them; the Preview doesn't listen yet).
- [ ] **S** Files over 5 MB: open them read-only, without colors, instead of not at all.
- [ ] **S** Language servers and debug adapters that stop are restarted once by
      themselves.
- [ ] **S** Search remembers its last queries (the up arrow) and its file filter.
- [ ] **S** The snippet choice list (`${1|a,b|}`) as a real list.
- [x] **S** Colors, fonts, local models and your own language servers picked in
      Settings instead of typed into settings.json.
- [ ] **S** A page in Settings for your own modules, with a switch for each.
- [ ] **S** Try what's built but untried: ESLint 9 with an `eslint.config` file,
      rust-analyzer's inline hints, debugging one unittest or Django test, and
      the reload after macOS ends the window's web process.
- [ ] **S** A second release.

### Week 3 (January 17–23): languages and layout

- [ ] **M** Test coverage beside the lines, from the reports Vitest, pytest,
      Cargo and Go already write.
- [ ] **M** A pull request's review comments in the editor, on their lines.
- [ ] **L** Split down as well as right: groups in a grid.
- [ ] **L** TextMate grammars, for languages CodeMirror doesn't color (tier 4
      below). VS Code's file icon themes can come with it.
- [ ] **M** Vue 3 and TOML language servers.
- [ ] **M** A project's own settings (`.perihelion/settings.json`) as a second page
      in Settings.
- [ ] **M** Rust values shown properly in the debugger, with CodeLLDB from
      Open VSX.
- [ ] **M** Several folders open in one window.

### Week 4 (January 24–31): new ground

Each of these is a big step, so pick two or three:

- [ ] **L** Perihelion on Linux: the app, its keys and an installer, with the tests
      on GitHub running there too.
- [ ] **L** Folders on another computer over plain SSH: files, search,
      terminals and Git, without Homebase on the other end.
- [ ] **L** Jupyter notebooks: open one, run its cells, see the pictures and
      tables.
- [ ] **L** A database view: open a SQLite file or a project's PostgreSQL,
      look through its tables, and run the query under the cursor.
- [ ] **M** Send requests from a `.http` file and see the answers beside it.
- [ ] **M** A profiler: record a Python or Node program and see which lines
      took the time.
- [ ] **S** A third release.

### Whenever a Windows computer is at hand

GitHub runs the tests on Windows for every push, but these need trying there:

- [ ] **M** Build the app and its installer there, and go through
      docs/WINDOWS.md: paths, keys, the terminal, Local AI, Python debugging.
- [ ] **S** `perihelion://` links on Windows. Only macOS passes them to a Perihelion
      that's running.
- [ ] **S** Messages that say `brew install …` say what to do on Windows.
- [ ] **M** Rust and C++ debugging there, with CodeLLDB from Open VSX.

# Everything else, by area

## Extensions (VS Code's, from Open VSX)

Perihelion supports declarative extension content only and never runs extension
JavaScript. Each tier reuses the same download-and-extract path in
`src-tauri/src/extensions.rs`; only the `contributes.*` section it reads changes.

- **Tier 1: colour themes. Done.** Extensions view (⌘⇧X) searches Open VSX,
  installs `contributes.themes` JSON into `~/.perihelion/extensions/`, and
  `src/modules/extensions/convert.ts` turns it into Perihelion themes for the picker.
  Possible polish: `.tmTheme` (plist XML) themes, fontStyle (italic comments),
  `semanticTokenColors`, update checks against the installed version.
- **Tier 2: snippets. Done** (`src/snippets/`, `snippet_files()` in
  extensions.rs; the Snippets tab; yours in `~/.perihelion/snippets`). Possible
  polish: a real choice list for `${1|a,b|}` (today the first choice is
  filled in), regex transforms (`${TM_FILENAME/(.*)/${1:/upcase}/}`), and a
  Settings page listing where each snippet comes from.
- **Tier 3: language servers. Done.** A reviewed catalog in
  `src-tauri/src/language_servers.rs` (basedpyright, Ruff, rust-analyzer,
  YAML, Svelte, Tailwind, ESLint from Open VSX; clangd, gopls, TypeScript from the
  system), several servers per language, recommendations on first open.
  Servers that only answer when asked for problems (`textDocument/diagnostic`,
  as ESLint does) work too: `src/lsp/pulled.ts`. Next: Vue 3 (needs the tsserver plugin) and
  TOML (custom transport); update notifications by comparing versions.
- **Tier 4: TextMate grammars** (`contributes.grammars`), for syntax
  highlighting of languages CodeMirror lacks. Needs `vscode-textmate` plus
  Oniguruma compiled to WASM running beside CodeMirror: a big job.

## Small

- **Settings screen. Done.** `src/modules/settings-ui/` (⌘,), writing through
  `setSettingInText` → `src/jsonc.ts`, which edits one value (nested paths,
  arrays, objects, removal) and keeps comments. Laid out as Eclipse's and
  Hop's are, with a Choose… button for paths. Colors, fonts,
  local models and custom language servers are picked there too (`pickers.tsx`,
  `CustomServer.tsx`). Next: per-workspace settings
  (`.perihelion/settings.json` in the project, shown as a second scope).
- **Theme the History view. Done.** `src/graph/app.js` copies Perihelion's theme
  colours onto the page (`:root[data-themed]` in `app.css`), and the column
  headers no longer overlap at narrow widths (the graph column is at least as
  wide as its header, and headers cut off with "…"). Copy both to krakenlite
  too, since the files are shared.
- **Key chords: done.** `"Mod-k Mod-t"` bindings; `chordStep()` in
  `src/keys.ts` is the (pure, tested) state machine, `commands.ts` keeps the
  pending keys and the 1.5 s timeout. A chord that goes nowhere says
  "(⌘K, X) is not a command" in the status bar for 3 s.
- **File icons: done.** Material Icon Theme's pictures, bundled at build time
  (`tools/icons/plugin.ts`, `src/ui/fileIconFor.ts`). Next: VS Code file-icon
  themes (`contributes.iconThemes`) as an extension tier.
- **Tests panel: done** (`src/modules/tests/`): Vitest, Jest, Cargo, Go,
  pytest, unittest and Django, and debugging one test (`debugTest.ts`). Next:
  other runners by name instead of just their output, and a pytest project
  recognized from `import pytest` alone (today it takes a config file or a
  dependency).
- **Terminal: find and side by side, done** (`src/modules/terminal/`). Next:
  dragging the line between two, and finding by regular expression.
- **Format on save. Done** (`src/lsp/format.ts`): ⇧⌥F, Format Selection,
  `"formatOnSave"` globally or per `"[language]"`. Possible polish: a
  `"formatter"` setting to choose when two servers both format a language
  (today the first in configuration order wins), and `willSaveWaitUntil`.

## Medium

- **Rename symbol (F2) and find references. Done** (`src/lsp/rename.ts`,
  `apply.ts`, `locations.ts`, the References panel in `src/modules/refactor`).
  **Code actions** (⌘., Organize Imports, Fix All, `codeActionsOnSave`;
  `src/lsp/codeActions.ts`, `lightbulb.ts`) and **peek** definition /
  references (`src/lsp/peek.ts`) are done too, and so are ⌘Z for a
  cross-file edit, editing inside a peek, quick fixes from the Problems
  panel, F8 / ⇧F8 and Peek Implementation. (Completions the
  grammar and the language server both offer are now listed once:
  `src/editor/completion.ts`.)
- **Source control: next steps.** Done: commit, diffs, branches, sync,
  stashes, merge/rebase with conflict resolution, pull requests, staging /
  unstaging / discarding single hunks and selected lines, change bars in the
  editor, blame (gutter, hover card, current line), interactive rebase,
  cherry-pick and revert from History.
  Next: PR review comments inline, "edit" stops in
  the rebase editor (pause on a commit to amend it), splitting a commit,
  partial staging for files with `core.autocrlf` / clean filters (refused for
  now: the patch would be built from the raw bytes, not what git stores), blame that ignores whitespace / follows moved lines (`-w -M -C`)
  behind a toggle, and blame of unsaved edits (`git blame --contents -`).
- **Editor groups: next steps.** Done: split right (⌘\\), drag tabs between
  groups, ⌘1–3, session restore of groups, closing groups of tabs from a tab's
  menu. Next: split down (groups in a grid), and a
  real shared document (one `Text` for both views) if replaying edits ever
  shows its limits.
- **Run configurations: next steps.** Done: run.json, detection, ⌘R,
  restart, stop, clickable errors, and marks that say how each command ended
  (OSC 133, `src-tauri/src/shell_marks.rs`). Next: the same marks in PowerShell,
  compound configurations (start the server and a worker together).

- **Preview: next steps.** Done: docked dev-server preview, element → template
  (with dev-build source locations), live reload and CSS swap, console and
  failed requests, Web Inspector. Next: use the file watcher so saves from other editors and `git checkout` reload too; Django's
  template name per element (a tiny middleware or django-debug-toolbar's
  template panel could tag `<!-- template: blog/post_list.html -->` comments
  the locator would read); a network panel with timings; open the preview in
  an editor group of its own; remember the pane per
  workspace.

## Large

- **Debugger: done** (Python via debugpy, Go via Delve; `src/debug/`,
  `src-tauri/src/dap.rs`). Next: "set next statement", data breakpoints,
  expandable objects in the hover popover (today it lists the first 12
  members), Rust pretty-printing (Apple's LLDB has no Rust plugin, so
  structs show as addresses; CodeLLDB from Open VSX would fix it), and the
  program's stdin for Rust/C (lldb-dap's run-in-terminal handshake timed out,
  so output goes to the Debug Console). Node (js-debug, with its child
  sessions) and Rust / C / C++ (lldb-dap) are done, and Go is verified now
  that Developer Tools access is on: launch and attach both work. Done since: attach to a running program
  (debugpy `--listen`, or a Go process from a picker), run configurations
  offered as "Debug: <name>", hover a name while
  paused to see its value, Run to Cursor (⌘F10), breakpoints and watches
  saved in the folder's session file (`src/sessionParts.ts`).
- **User modules without rebuilding. Done** (`src/userModules.ts`,
  `src-tauri/src/user_modules.rs`; docs/MODULES.md). Served from a
  `perihelion-module://` scheme that only hands out files directly in
  `~/.perihelion/modules`, the one extra `script-src` in the CSP. Next: a Settings
  page listing them with on/off switches, and unregistering what a module no
  longer registers on reload (today that waits for a restart).
- **Claude integration. Done** (`src/modules/claude/`): Claude Code in a
  sidebar terminal, editor actions that type `@file#L` prompts into it, and a
  read-only streaming Explain popover (`claude -p`, Haiku). All through the
  `claude` CLI and the user's subscription; no API key. Claude's edits open as
  diffs to accept or reject (`ide.ts`, `ClaudeDiffTab.tsx`). Next: a "Claude is
  working" dot on the activity icon, inline "Fix with Claude" on
  diagnostics.
