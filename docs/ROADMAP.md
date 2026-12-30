# Roadmap

Roughly easiest first. Each one is a good self-contained session.

## Extensions (VS Code's, from Open VSX)

Loom supports declarative extension content only and never runs extension
JavaScript. Each tier reuses the same download-and-extract path in
`src-tauri/src/extensions.rs`; only the `contributes.*` section it reads changes.

- **Tier 1: colour themes. Done.** Extensions view (⌘⇧X) searches Open VSX,
  installs `contributes.themes` JSON into `~/.loom/extensions/`, and
  `src/modules/extensions/convert.ts` turns it into Loom themes for the picker.
  Possible polish: `.tmTheme` (plist XML) themes, fontStyle (italic comments),
  `semanticTokenColors`, update checks against the installed version.
- **Tier 2: snippets. Done** (`src/snippets/`, `snippet_files()` in
  extensions.rs; the Snippets tab; yours in `~/.loom/snippets`). Possible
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
  arrays, objects, removal) and keeps comments. Next: a `colors` override
  editor (colour pickers per theme token), per-workspace settings
  (`.loom/settings.json` in the project, shown as a second scope), and editing
  custom language-server entries (command, args) in the screen.
- **Theme the History view. Done.** `src/graph/app.js` copies Loom's theme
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
  panel and F8 / ⇧F8. Next: "Peek Implementation". (Completions the
  grammar and the language server both offer are now listed once:
  `src/editor/completion.ts`.)
- **Source control: next steps.** Done: commit, diffs, branches, sync,
  stashes, merge/rebase with conflict resolution, pull requests, staging /
  unstaging / discarding single hunks and selected lines, change bars in the
  editor, blame (gutter, hover card, current line), interactive rebase.
  Next: PR review comments inline, cherry-pick from History, "edit" stops in
  the rebase editor (pause on a commit to amend it), splitting a commit,
  partial staging for files with `core.autocrlf` / clean filters (refused for
  now: the patch would be built from the raw bytes, not what git stores), blame that ignores whitespace / follows moved lines (`-w -M -C`)
  behind a toggle, and blame of unsaved edits (`git blame --contents -`).
- **Editor groups: next steps.** Done: split right (⌘\\), drag tabs between
  groups, ⌘1–3, session restore of groups. Next: split down (groups in a
  grid), "close other tabs / close group" menus on a tab's right-click, and a
  real shared document (one `Text` for both views) if replaying edits ever
  shows its limits.
- **Run configurations: next steps.** Done: run.json, detection, ⌘R,
  restart, stop, clickable errors. Next: a "running" indicator (shell
  integration via OSC 133 marks tells Loom when a command finishes),
  compound configurations (start the server and a worker together).

- **Preview: next steps.** Done: docked dev-server preview, element → template
  (with dev-build source locations), live reload and CSS swap, console and
  failed requests, Web Inspector. Next: use the file watcher (once Loom has
  one) so saves from other editors and `git checkout` reload too; Django's
  template name per element (a tiny middleware or django-debug-toolbar's
  template panel could tag `<!-- template: blog/post_list.html -->` comments
  the locator would read); a network panel with timings; open the preview in
  an editor group of its own once split editors land; remember the pane per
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
  `loom-module://` scheme that only hands out files directly in
  `~/.loom/modules`, the one extra `script-src` in the CSP. Next: a Settings
  page listing them with on/off switches, and unregistering what a module no
  longer registers on reload (today that waits for a restart).
- **Claude integration. Done** (`src/modules/claude/`): Claude Code in a
  sidebar terminal, editor actions that type `@file#L` prompts into it, and a
  read-only streaming Explain popover (`claude -p`, Haiku). All through the
  `claude` CLI and the user's subscription; no API key. Next: show Claude's
  edits as inline diffs (Claude Code's `--ide` integration speaks MCP over a
  local WebSocket; Loom could implement that server and get openDiff /
  selection sharing natively), a "Claude is working" dot on the activity
  icon, inline "Fix with Claude" on diagnostics, and a commit-message
  button in Source Control (`claude -p` over the staged diff).
