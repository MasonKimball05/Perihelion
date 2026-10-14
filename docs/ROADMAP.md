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
- **Tier 2: snippets (next).** `contributes.snippets` gives
  `{ language, path }` pairs pointing at VS Code snippet JSON
  (`prefix` / `body` / `description`). Extract those files the same way, map
  VS Code language ids to CodeMirror's, and feed them to the completion
  source. `convertSnippet` in `src/lsp/positions.ts` already turns LSP/VS Code
  snippet syntax (`$1`, `${2:name}`) into CodeMirror's.
- **Tier 3: language servers. Done.** A reviewed catalog in
  `src-tauri/src/language_servers.rs` (basedpyright, Ruff, rust-analyzer,
  YAML, Svelte, Tailwind from Open VSX; clangd, gopls, TypeScript from the
  system), several servers per language, recommendations on first open.
  Next: ESLint (it only offers pull diagnostics, `textDocument/diagnostic`,
  which Loom doesn't request yet), Vue 3 (needs the tsserver plugin) and
  TOML (custom transport); update notifications by comparing versions.
- **Tier 4: TextMate grammars** (`contributes.grammars`), for syntax
  highlighting of languages CodeMirror lacks. Needs `vscode-textmate` plus
  Oniguruma compiled to WASM running beside CodeMirror: a big job.

## Small

- **Theme the History view.** `src/graph/app.css` hard-codes KrakenLite's dark
  palette. Map its variables (`--bg`, `--panel`, `--accent`…) to Loom's so it
  follows the theme, the way `repos.css` does. Known glitch: at narrower widths
  its column headers overlap ("GRAPH" / "COMMIT MESSAGE"); fix it in krakenlite
  too, since the files are shared.
- **Key chords** like `⌘K ⌘T`. `commands.ts` matches one key at a time; keep
  a "pending first key" with a timeout.
- **File icons** in the explorer and tabs, by extension.
- **Remember open tabs** per workspace (localStorage, like the expanded folders).
- **Format on save**: send `textDocument/formatting` and apply the edits.
  Ruff's server (`ruff server`) can format Python.

## Medium

- **File watching.** The tree refreshes on window focus and after Loom's own
  changes. The `notify` crate can push `fs-changed` events from Rust instead,
  and reload an open file that changed on disk (asking if it has unsaved edits).
- **Rename symbol (F2)** and **find references**. Both return a
  `WorkspaceEdit` / location list across files. The new part is applying edits
  to files that aren't open.
- **Source control: next steps.** Done: commit, diffs, branches, sync,
  stashes, merge/rebase with conflict resolution, pull requests. Next:
  staging single hunks (the merge view's revert controls can drive
  `git apply --cached`), blame in the gutter, interactive rebase (reorder /
  squash commits), PR review comments inline, cherry-pick from History.
- **Split editor.** Two editor groups side by side. Mostly a store change
  (`tabs` per group).
- **Run configurations: next steps.** Done: run.json, detection, ⌘R,
  restart, stop, clickable errors. Next: a "running" indicator (shell
  integration via OSC 133 marks tells Loom when a command finishes),
  compound configurations (start the server and a worker together).

## Large

- **Debugger** via the Debug Adapter Protocol: the LSP idea applied to
  debugging (debugpy for Python, delve for Go). Breakpoints in the gutter, a
  variables view, step controls.
- **User modules without rebuilding.** Load JS modules from `~/.loom/modules/`
  at runtime. Needs a CSP change (`script-src` for a custom protocol), and a
  real think about what an untrusted module may do, since it gets the same
  `invoke` access as everything else.
- **Claude integration**: explain or fix the selection with the Anthropic API
  (Haiku keeps it cheap), with the key in the macOS Keychain, never in
  settings.json.
