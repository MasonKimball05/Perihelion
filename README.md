# Loom

A small IDE you can read end to end and change however you like. Tauri
(Rust) for the OS work, React + CodeMirror 6 for the UI, real language
servers for code intelligence. Repo Radar's dashboard and KrakenLite's commit
graph are built in as the **Repos** module.

What works today:

- File explorer with git colours, inline new / rename, delete to Trash
- Tabs, unsaved-change dots, ⌘S, save-on-focus-loss (opt-in), trailing-whitespace trim
- Syntax highlighting for ~20 languages
- **Language servers**: diagnostics (squiggles + Problems panel), completion,
  hover docs, go to definition (F12 or ⌘-click). Pyright is bundled; more come
  from ⌘⇧X → Languages (basedpyright, Ruff, rust-analyzer, YAML, Svelte,
  Tailwind from Open VSX; clangd, gopls, TypeScript from your Mac). Several
  servers can serve one language, and Loom suggests one the first time you
  open a file that has none
- **Source control** (⌃⇧G): stage, unstage, discard and commit (with amend),
  side-by-side or inline diffs; sync / pull / push / fetch; branches (create,
  switch, rename, delete, merge, rebase onto); stashes; undo last commit;
  a banner to continue / skip / abort a paused merge or rebase; inline
  "Accept current / incoming / both" buttons on merge conflicts; and pull
  requests through the GitHub CLI (list with check status, create, check
  out, merge). Click the branch in the status bar to switch branches
- **Run configurations** (⌘R): `.loom/run.json` per project, or detected
  (Django, npm/pnpm/yarn scripts, Cargo, Go, make). Each runs in its own
  terminal tab; ⌘R again restarts it, ⌘. stops it, ⌥⌘R picks another.
  `file.py:12` and Python traceback lines in the terminal are clickable
- Integrated terminal (your real login shell, several at once)
- ⌘P quick open (fuzzy), ⌘⇧P command palette, ⌃G go to line, ⌘⇧F search in files
- 20 colour themes (Loom's own, VS Code's built-ins, One Dark, Dracula, Nord,
  Tokyo Night, Catppuccin, GitHub…) with live preview: ⌘⇧P → "Color Theme".
  `"autoTheme": true` follows macOS light/dark mode
- **Extensions** (⌘⇧X): language servers (Languages tab) and VS Code colour
  themes (Themes tab) from [Open VSX](https://open-vsx.org). Loom copies out only the theme JSON and
  converts it; extension code is never run (see below)
- Multiple windows, one project each: ⌘⇧N, "Open Folder in New Window…", or
  the new-window buttons in Recent and Repos. Each window has its own
  terminals and language servers
- Fonts, keybindings, language servers: all in `~/.loom/settings.json`
- `~/.loom/style.css`: restyle any part of the UI, applied on save
- Repos dashboard (⌘⇧R) and History / commit graph (⌘⇧H)

## Run it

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
npm run app -- -- -- ~/Documents/GitHub/Parliament
```

`--command=<id>` runs any command at startup, e.g. `--command=repos.dashboard`.

A standalone `.app` for your Applications folder:

```bash
npm run tauri build -- --bundles app
```

```bash
cp -R src-tauri/target/release/bundle/macos/Loom.app /Applications/
```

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
Loom reads to show the banner. Conflicts are parsed from the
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

Pull requests go through the GitHub CLI (`src-tauri/src/gh.rs`): Loom never
sees a GitHub token; `gh auth login` keeps it in the keychain.

A staged diff compares the last commit with the staged copy; a working-tree
diff compares the staged copy with the file on disk (that's what `git diff`
and `git diff --staged` show). The view is `@codemirror/merge`.

## Extensions

### Languages

A VS Code language extension is a small JavaScript client that starts a real
language server; the command lives in that JavaScript, so Loom can't learn it
without running extension code. Instead `src-tauri/src/language_servers.rs`
keeps a reviewed **catalog**: for each supported extension, which files to
extract and how to launch the server. Install downloads the right `.vsix`
(the `darwin-arm64` build for ones that ship binaries, like rust-analyzer and
Ruff), extracts only those files into `~/.loom/extensions/`, and the server
starts for open files immediately. Entries marked "on this Mac" (clangd from
Xcode, gopls, typescript-language-server) aren't downloaded; Loom finds them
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
they `include`) into `~/.loom/extensions/<publisher>.<name>/`. Nothing else is
unpacked, so an extension's JavaScript never touches the disk, let alone runs.
Paths that would escape the archive are rejected, and downloads are capped
at 50 MB (4 MB per theme file).

`src/modules/extensions/convert.ts` maps the VS Code theme onto Loom's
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

| Dracula Theme Official | Night Owl |
|---|---|
| ![Loom with Dracula](docs/screenshots/extensions-dracula.png) | ![Loom with Night Owl](docs/screenshots/extensions-night-owl.png) |

## Tests

```bash
npm test
```

34 frontend tests (Vitest: keybindings, settings parsing, fuzzy matching, LSP
positions, the JSON-RPC client, VS Code theme conversion) and 40 Rust tests
(file ops, search, LSP framing, UTF-8 terminal chunking, git status parsing,
.vsix unpacking and path checks, plus Repo Radar's originals). `cargo run --example lsp_smoke` (in `src-tauri/`) talks to real
pyright with no UI, so you can watch the protocol.

## Reading order

1. **docs/WALKTHROUGH.md**: how an IDE works, piece by piece, pointing at the code.
2. `src-tauri/src/lib.rs`: every Rust command in one list.
3. `src/store.ts`, `src/commands.ts`, `src/moduleApi.ts`: the three ideas the UI is built on.
4. `src/modules/core/index.tsx`: the built-in module, using the same API yours would.
5. **docs/MODULES.md**: write your own module (worked example).
6. `src/lsp/` + `src-tauri/src/lsp.rs`: the language-server client.
7. **docs/ROADMAP.md**: what to build next, roughly easiest first.

## Customising

| You want to… | Do this |
|---|---|
| Change theme | ⌘⇧P → "Color Theme" (↑↓ previews), or `"theme"` in settings |
| Follow light/dark mode | `"autoTheme": true`, with `"lightTheme"` and `"darkTheme"` |
| Tweak one colour | `"colors": { "accent": "#ff8800" }` |
| Rebind a key | `"keybindings": { "terminal.toggle": "Mod-j" }` (command ids are in the palette's source, `src/modules/*/index.tsx`) |
| Turn a module off | `"disabledModules": ["repos"]` |
| Restyle the UI | ⌘⇧P → "Open User Stylesheet" |
| Add a theme | install one from the Extensions view, or add a `theme(...)` call in `src/themes.ts`: core colours only, the rest is derived |
| Add a language server | `"languageServers": { "go": { "command": "gopls", "args": [] } }` |
| Add a feature | a module: see docs/MODULES.md |

## Relationship to repo-radar and krakenlite

`src-tauri/src/repos/{scan,git,ci,history}.rs` are copied from repo-radar
(only their `use` paths changed). `src/graph/app.js` and `app.css` are
KrakenLite's UI. Loom's copy of `app.js` has one addition: when it runs inside
an iframe it borrows the parent window's Tauri bridge, hides the "← Repo Radar"
button, and forwards ⌘-shortcuts to Loom. That change is safe to copy back to
krakenlite and repo-radar, which keeps all three identical.
