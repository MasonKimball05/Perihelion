# Perihelion status (October 14, 2026, late evening)

Where Perihelion stands after the parallel build, what's verified, what still needs
a human to click, and what's waiting on you. README.md describes every
feature; this file is the handoff.

## What landed tonight

Everything below is in the main checkout as **uncommitted changes** (50
modified and 56 new files). Nothing is committed or pushed.

| Area | What it is | Where the code is |
|---|---|---|
| Workspace | File watching, session restore per folder, split editors | `src-tauri/src/watcher.rs`, `sessions.rs`; `src/session*.ts`, `src/editor/groups.ts`, `groupActions.ts`, `diskSync.ts`, `src/ui/EditorGroups.tsx` |
| Settings | The Settings screen (⌘,), comment-preserving edits | `src/modules/settings-ui/`, `src/jsonc.ts` |
| Code intelligence | Rename (F2), references (⇧F12), format document / on save | `src/lsp/rename.ts`, `apply.ts`, `edits.ts`, `format.ts`, `locations.ts`, `src/modules/refactor/` |
| Git | Blame, hunk / line staging, change bars, interactive rebase | `src-tauri/src/blame.rs`, `hunks.rs`, `rebase.rs`; `src/modules/scm/` |
| Polish | File icons, key chords (⌘K ⌘T…) | `src/ui/FileIcon.tsx`, `fileIconFor.ts`, `tools/icons/`; `src/keys.ts`, `src/commands.ts` |
| Claude | Claude Code in a panel, editor actions, Quick Explain | `src-tauri/src/claude.rs`; `src/modules/claude/` |
| Preview | Localhost browser, element → source, live reload, Web Inspector | `src-tauri/src/preview.rs`, `preview_inspector.js`, `capabilities/preview.json`; `src/modules/preview/` |
| Debugger | Python (debugpy) and Go (Delve) over DAP | `src-tauri/src/dap.rs`; `src/debug/`, `src/modules/debug/` |

### Added after that (the "fill in the gaps" round)

| Feature | How to use it | Where the code is |
|---|---|---|
| Code actions | ⌘. on a problem line ("Quick fix ⌘." shows at its end), ⇧⌥O Organize Imports, "Fix All", `"codeActionsOnSave"` | `src/lsp/codeActions.ts`, `lightbulb.ts` |
| Peek | ⌥F12 Peek Definition, ⇧⌥F12 Peek References, or right-click | `src/lsp/peek.ts` |
| Debugger hover | While paused, hover a name (or `self.order.total`) | `src/debug/hoverExpr.ts`, `editorBreakpoints.ts` |
| Run to Cursor | ⌘F10, or right-click while debugging | `src/debug/session.ts` (`runToCursor`) |
| Breakpoints per folder | Saved in the session file now, not localStorage (old ones are carried over once) | `src/sessionParts.ts`, `src/debug/breakpoints.ts` |
| Editor right-click menu | Definition, references, rename, quick fix, format, breakpoints | `src/modules/refactor`, `src/modules/debug` |
| Chord hint | "(⌘K, X) is not a command" in the status bar | `src/commands.ts`, `src/keys.ts` |
| `perihelion file.py:12:5` | Opens at that line and column | `src-tauri/src/lib.rs` (`split_line_suffix`) |
| Attach to a running program | "Attach to Python (debugpy on port 5678)" or "Attach to a Go process…" in the Run and Debug picker, or `"request": "attach"` in run.json | `src/debug/config.ts`, `src-tauri/src/dap.rs` (`connect`, `processes`) |
| Debug any run configuration | A run.json entry like `${python} manage.py runserver 8001` appears in the debugger as "Debug: <name>" | `src/debug/config.ts` (`debugFromRun`) |
| Problems: fixes and F8 | Hover a problem for "Quick fix" (or right-click); F8 / ⇧F8 go to the next / previous problem | `src/modules/core/ProblemsPanel.tsx`, `src/lsp/problemNav.ts` |
| Split keeps your place | ⌘\ opens the copy at the same cursor | `src/editor/groupActions.ts` |

Bugs found and fixed on the way:

- Opening `file.py:12` when the session had that file open put the cursor
  back where the session left it. An explicit line now wins.
- Every run and debug terminal was saved in the session and came back as an
  extra plain shell on the next launch, so shells piled up. Only real shells
  are saved now.
- ⌘. used to be Stop for run configurations; Stop moved to ⇧⌘. so ⌘. can be
  Quick Fix like everywhere else. Shortcuts with ⇧/⌥ plus punctuation work now.
- Debug commands run at startup (or right after opening a file) ran before
  the editor existed and did nothing. They wait for it now.
- A broken `.perihelion/run.json` made the debugger quietly offer only its detected
  configurations. It now says the file couldn't be read.

### Added after that (the "do all of those" round)

| Feature | How to use it | Where the code is |
|---|---|---|
| Snippets | Type a prefix; ⌘⇧P → Insert Snippet…; yours in `~/.perihelion/snippets/<language>.json` (⌘⇧P → Configure Your Snippets…); packs from ⌘⇧X → Snippets | `src/snippets/`, `src/modules/snippets/`, `snippet_files()` in `extensions.rs` |
| Node / TypeScript debugging | F5 in a .js/.ts file, or "Debug: <name>" for `node …` / `npm run …` run configs; installs js-debug on first use | `NODE_ADAPTER` in `src/debug/config.ts`, `startChild` in `session.ts`, `install_js_debug` in `dap.rs` |
| Rust / C / C++ debugging | "Debug cargo run" in a Cargo project (builds first); C needs `"program"` in run.json | `ADAPTERS.lldb`, `cargo_build` in `dap.rs` |
| ⌘Z across files | ⌘Z right after a rename undoes it in every file | `workspaceUndo` in `src/lsp/apply.ts` |
| Editable peek | Type in a peek; open files get the edit in their tab, others save with ⌘S in the peek | `src/lsp/peek.ts`, `registerSaveHandler` in `workspace.ts` |
| Your own modules | ⌘⇧P → New Module… (a working example), saved files reload | `src/userModules.ts`, `src-tauri/src/user_modules.rs`, docs/MODULES.md |
| Trigger Suggest | ⌘⇧P → Trigger Suggest (Ctrl-Space still works) | `src/modules/refactor` |

Found and fixed on the way:

- **Language-server completions were being dropped.** Each lookup created a
  new completion source, and CodeMirror tracks sources by identity, so it
  often threw basedpyright's suggestions away. Completion should feel much
  fuller now, and a name the grammar and the server both offer is listed
  once (`src/editor/completion.ts` routes the sources).
- An unsaved dot stayed after undoing back to the saved text. "Unsaved" now
  means "differs from the disk".

Verified in the app (screenshots): your snippet and the Python Snippets 3
pack in completion and in Insert Snippet; Node paused on a breakpoint with
closure variables and the async call stack; Rust built with cargo and paused
with locals and the call stack; rename across 2 files then ⌘Z restored both
with no unsaved dots; peek edits both ways (an open file's tab got the edit;
a closed file saved with ⌘S in the peek, the outer file untouched); a module
added a sidebar view and a command, and a broken one was reported while the
others loaded.

Tests: 204 frontend (Vitest) and 112 Rust, all passing, `cargo clippy` clean.
The installed `/Applications/Perihelion.app` is a release build of all of it.

### Added on December 31, 2026 (bugs, then features)

| Feature | How to use it | Where the code is |
|---|---|---|
| Saving never replaces a newer file | Change a file you have open from another program, then save | `writeTab` in `src/workspace.ts`, `src/editor/saveGuard.ts`, `inTurn` in `diskSync.ts` |
| Imports follow a moved file | Rename or drag a .ts file with a file of the project open | `src/editor/moveFiles.ts`, `src/lsp/fileOperations.ts`, `beforeMove` in `manager.ts` |
| Several files at once | ⌘-click and ⇧-click in the explorer; ⌘C, ⌘X, ⌘V | `src/modules/explorer/selection.ts`, `Explorer.tsx` |
| Command marks in terminals | Dots beside commands; ⌘↑ and ⌘↓ | `src-tauri/src/shell_marks.rs`, `src/modules/terminal/marks.ts`, `showMarks.ts` |
| Edit in place | ⌥⌘I | `src/modules/edit-here/` |
| Output can't outrun the drawing | `yes`, then Ctrl-C | `src-tauri/src/flow.rs`, `show` in `TerminalPanel.tsx` |

Fixed besides: Git colors in a folder inside a repository (`watcher.rs`), menus
that stayed open or ran off the window (`src/ui/ContextMenu.tsx`), and language
servers that weren't told about files changed on disk (`filesChanged` in
`manager.ts`).

Verified in the app: each of those bugs, before and after; a file and a folder
renamed with TypeScript's imports in open and closed files, and undone; moving,
copying and pasting; marks in zsh; an edit accepted, undone, rejected, and closed
because its lines changed; 166 MB printed at once with none of it dropped, and
Ctrl-C during `yes` answered in 0.1 s (3.3 s before); 40 MB with the window
hidden, in 4 s. bash's marks are tested with a real bash, not in the
app. Not tried: edit in place with the real Claude or a real Ollama (stand-ins
answered); the explorer's ⌘C, ⌘X and ⌘V and the terminal's ⌘↑ and ⌘↓ pressed on a
keyboard (scripts sent them); dragging several files, or moving them to the
Trash; a branch's menu in Source Control; saving from a peek after its file
changed; fish; and anything on Windows, where terminals have no marks yet. Imports in a
file that's open change there unsaved, as with Rename Symbol.

### Added on December 30, 2026 (the "problems and features" round)

| Feature | How to use it | Where the code is |
|---|---|---|
| Unsaved edits survive a crash | Nothing to do: they come back when the folder opens | `src-tauri/src/backups.rs`; `src/backup.ts`, `backupText.ts` |
| Error screens | A part that fails says so, with Try again and Reload | `src/ui/Boundary.tsx`, `src/reload.ts` |
| Windows keys, tests on GitHub | docs/WINDOWS.md, "Keys" | `src/keys.ts`, `src/otherSystems.test.ts`, `.github/workflows/tests.yml` |
| Images | Click one in the explorer | `src-tauri/src/images.rs`; `src/editor/ImageView.tsx` |
| Lists from the keyboard | Tab, arrows, Return | `src/ui/pressable.ts` |
| Debug one test, Jest results | ⌘; D, or the bug button in the Tests panel | `src/modules/tests/debugTest.ts`, `cargo_tests` in `dap.rs` |
| ESLint | ⌘⇧X → Languages → ESLint | `src/lsp/pulled.ts`, `pull` in `manager.ts`, `language_servers.rs` |
| Inline hints | Settings → Inline hints | `src/lsp/hints.ts`, `inlayHints.ts` |
| Terminal find, side by side | ⌘F in a terminal; ⌃⇧5 | `src/modules/terminal/search.ts`, `FindBar.tsx`, `panes.ts` |

Verified in the app: edits back after `kill -9` (twice in a row, with a file
that changed, one that was deleted and one with Windows line endings), and gone
after each way of saying no; one test paused on a breakpoint in Jest, Vitest,
Rust, Go and pytest; ESLint's problems, fix-all and a configuration change;
hints from TypeScript and Go; find and split in the terminal, restored on the
next launch. Not tried: anything on Windows, rust-analyzer's hints, ESLint 9 or
later with an `eslint.config.*` file (only ESLint 8 was), debugging one unittest
or Django test, and the reload after macOS ends the window's web process.

### Added after that (files, search and moving around)

| Feature | How to use it | Where the code is |
|---|---|---|
| Programs that don't read can't freeze Perihelion | Paste a lot while something is busy | `src-tauri/src/outbox.rs`, for terminals, language servers and debuggers |
| Encodings | Open a UTF-16 or Windows-1252 file | `src-tauri/src/encoding.rs`, `workspace.rs` |
| Tabs follow a moved file | Rename, or drag in the explorer | `src/editor/follow.ts`, `movedPath.ts`; `src/modules/explorer/drag.ts` |
| Back, forward | ⌃- and ⌃⇧- (Alt with an arrow on Windows) | `src/editor/navigation.ts`, `places.ts` |
| Unnamed files, Save As, reopen | ⌘N, ⇧⌘S, ⇧⌘T | `src/workspace.ts`, `src/editor/untitled.ts` |
| Search filters, every match | The … button in the search box | `FileFilter` and `find` in `workspace.rs` |

Verified in the app: 28,000 characters pasted into a sleeping program arrived
whole while another terminal and the files answered within 5 ms; a folder renamed
and a file dragged with unsaved edits in them; undo after a rename; a refused
save; a Windows-1252 file and a link saved byte for byte as they should be; an
unnamed file back after `kill -9`, and saved from the question at quitting; F2
and ⌘⌫ in the explorer. Not tried: dragging with a real mouse (only simulated),
a mouse's side buttons, and any of it on Windows.

The editing extras: Emmet in HTML, TSX and CSS, and Tab left alone in a sentence
and in code; bookmarks through typing, a change on disk, a deleted line and a
restart with unsaved edits; every kind of comparison, following edits, with a
stand-in for the clipboard (its text wasn't in the session file); Peek
Implementation with TypeScript. Not tried: the real clipboard.

Seen on the way: a program that prints much faster than the terminal can draw
(`yes`) loses some of its output, as there's no flow control in `pty.rs`.

### Added after that (settings, everyday gaps and start-up)

| Feature | How to use it | Where the code is |
|---|---|---|
| `.editorconfig`, a file's own indentation | Open a file; the status bar says "Tabs: 4" or "Spaces: 2" | `src/editor/editorconfig.ts`, `fileIndent.ts` |
| Tags renamed together | Change a tag's name in HTML or JSX | `src/editor/linkedTags.ts` |
| Spaces and tabs | Select text, or ⌘⇧P → Toggle Spaces and Tabs | `src/editor/whitespace.ts` |
| Pinned tabs | ⌘K ⇧Return, or the tab's menu | `src/editor/groups.ts`, `src/ui/EditorGroups.tsx` |
| Recent files | ⌘P with nothing typed | `src/recentFiles.ts` |
| Colors, fonts, models, your own servers | Settings | `src/modules/settings-ui/pickers.tsx`, `CustomServer.tsx` |
| Snoozing language servers | Leave the window for 15 minutes, or ⌘⇧P → Snooze This Window | `src/lsp/snooze.ts`, `snooze` and `wake` in `manager.ts` |
| Low memory mode | Settings → Editor, or ⌘⇧P | `src/lowMemory.ts` |
| Memory by process | `node tools/memory/memory.ts` (`--low`) | `tools/memory/memory.ts` |
| Bookmarks | ⌥⌘K, ⌥⌘L, ⌥⌘J, or Go → Bookmarks | `src/bookmarks.ts`, `src/editor/bookmarkMarks.ts`, `src/modules/bookmarks` |
| Compare | File → Compare, a file's or tab's menu, ⌘K C, ⌘K D | `src/modules/compare`, `src/modules/scm/diffView.tsx` |
| Emmet | `ul>li*3` and Tab in HTML, JSX or CSS | `src/editor/emmet.ts` |
| Peek Implementation | ⇧⌘F12, or right-click | `src/lsp/peek.ts` |
| Move in from VS Code | Foot of Settings, or ⌘⇧P | `src/modules/move-in` (`vscode.ts` plans, `keys.ts` maps commands, `load.ts` reads and writes) |
| Faster start-up | Nothing to do | `find_system` in `language_servers.rs` |

Verified in the app: tabs and spaces told apart in five files, and an
`.editorconfig` followed, changed on disk, changed in Perihelion and emptied; a
save with its line endings; both halves of a tag; a pinned tab that ⌘W and Close
All leave alone; recent files; a font, a color and a server of your own changed
in Settings; the model list, against a stand-in for Ollama. The first file is on
screen 0.23 s after the page starts, down from 1.41 s (medians of 8 starts).
Snoozing: by itself in the background, by command, and for a server with no open
files; problems and colors stayed, and Go to Definition pressed while asleep
woke TypeScript and arrived in 0.3 s (a two-file project). Not tried: snoozing
servers other than TypeScript, or with a big project, or while Claude works;
low memory mode with ESLint, Ruff or a real Ollama (what it does with them is only
in the unit tests); the system's color window (its value was set by a script), a real Ollama,
and any of it on Windows.

## How it was built

Seven Claude sessions worked in parallel, each in its own git worktree
(branched from your "Initial commit"), each on one area. None of them
committed. The coordinator session exported each worktree's changes as a
patch, applied them one by one to the main checkout with `git apply --3way`,
resolved the overlaps (all "both sides added something": module lists, the
Rust command list, README paragraphs), and ran the full test suite after each
merge. The debugger came after, built directly on the merged code.

Merging found two real cross-session bugs, both fixed:

1. The Preview adds a second webview inside the window. Tauri then refuses
   `WebviewWindow` as a command parameter, so commands written in parallel
   (file watching, Claude's Quick Explain) would have failed the moment a
   preview opened. They now take `tauri::Webview`, like the rest.
2. The blame gutter reserved its full width in files outside any git repo.
   It now only appears for files inside one.

Afterwards: the Settings screen gained the settings other sessions added
(file icons, format on save, current-line blame, Claude command and model).

## Verified in the running app (screenshots)

- Merged app opens on the Perihelion repo: blame gutter, file icons, Claude and
  Debug in the activity bar, run configuration detected, session restore.
- Settings screen with the theme gallery and the new Git & Claude section.
- Run configuration spots a dev server's address and offers "Open preview".
- Python debugging end to end: paused at the right line, inline values,
  Variables (Locals / Globals expandable), Call stack, Breakpoints with
  debugpy's exception options, the program in a terminal tab.
- Go (after you enabled Developer Tools access): paused on a breakpoint with
  the call stack, variables and inline values; no password prompt.
- Attach: Perihelion joined a Python script started with `debugpy --listen` (after
  154 loop passes) and a running Go program by process id; both paused on
  their breakpoints and both kept running after Perihelion closed.
- Code actions with Ruff: Organize Imports and Fix All rewrote a messy file
  (sorted imports, unused ones removed); the "Quick fix ⌘." hint on a line
  with a warning.
- Peek Definition (basedpyright, across files) and Peek References (4
  results in 2 files, the list beside the preview).
- Run to Cursor stopped on the first pass through a loop; a breakpoint set in
  one launch was saved, restored and hit in the next.
- Diff tab with Stage hunk / Discard hunk on each change; split editors with
  the blame gutter and change bars; the Claude panel's "not logged in" screen
  (tested with an empty home folder; your own login wasn't touched).

## Please try these by hand (not clicked through yet)

Each takes under a minute. If one misbehaves, tell me which step.

1. **Split editors**: open a file, ⌘\\, type in one group, see it in the
   other. Drag a tab to the other group.
2. **File watching**: with a file open, change it in another editor and save.
   Perihelion's copy updates. Do it again with unsaved edits in Perihelion: the "changed
   on disk" bar appears.
3. **Session restore**: open a few tabs, quit, reopen the folder.
4. **Settings**: ⌘, → change the font size, open settings.json, check your
   comments survived.
5. **Rename**: in a Python project with basedpyright, F2 on a function used
   in two files.
6. **Format on save**: turn it on in Settings with Ruff installed, save a
   messy Python file.
7. **Hunk staging**: in a diff tab, stage one hunk of a file with two.
8. **Interactive rebase**: ⌘⇧P → "Git: Interactive Rebase…" on a branch with
   a few local commits (try it on a throwaway branch first).
9. **Merge conflict view**: merge two branches that touch the same line; check
   the labels read right and "Keep …" does what it says.
10. **Claude panel**: ⌘Esc, start a conversation; then select code,
    right-click → "Explain This". (Uses your subscription; keep it short.)
11. **Preview**: run your Django server with ⌘R, open the preview, ⌘⇧C and
    click an element; the template should open at the right line. Save a
    template and watch the page reload.
12. **Debugger with a gutter breakpoint**: click left of a line number in a
    Python file, F5, step with F10, type an expression in the Debug Console.
13. **Key chords**: ⌘K then ⌘T opens the theme picker. ⌘K then X says it
    isn't a command.
14. **Quick fix**: in a Python file with an unused import (Ruff installed),
    put the cursor on it, ⌘., pick "Remove unused import".
15. **Peek**: ⌥F12 on a function call; ↑/↓ and Enter in Peek References.
16. **Debugger hover and Run to Cursor**: while paused, hover a variable;
    put the cursor a few lines down, ⌘F10.
17. **Problems panel**: hover a problem, click "Quick fix".
18. **Snippets**: ⌘⇧X → Snippets → install "Python Snippets 3", then type
    `ifmain` in a Python file and press Tab through the fields.
19. **Your module**: ⌘⇧P → New Module… → Create; a "Hello" icon appears.
20. **Node**: F5 in a .js file with a breakpoint (Perihelion offers to install js-debug).

## Waiting on you

- **Commit.** Everything is uncommitted. One commit is fine; if you want
  history that tells the story, the table above is a natural split (one
  commit per area). Review in GitHub Desktop first.
- **iCloud made duplicate files.** `~/Documents` syncs to iCloud, and with
  this many files changing at once it created " 2" copies (`lib 2.rs`,
  `README 2.md`…). All 36 were identical to your last commit; they're in the
  Trash under `loom-icloud-duplicate-copies-*`, recoverable. Fixed on
  2026-10-26: the repos moved to `~/projects/GitHub`, which iCloud doesn't
  sync. The Repos folder is now a setting (Settings → Git & Repos → Repos
  folder, or `"repos": { "root": "…" }`).
- **Night Owl theme**: the theme-import session's test installed it into
  your real `~/.perihelion/extensions`. Keep it or remove it under Extensions →
  Themes.

## Next steps

docs/ROADMAP.md has the full list. Still parked: the portfolio page. Natural
next picks:

- Rust values in the debugger: CodeLLDB (Open VSX) pretty-prints Rust types;
  Apple's LLDB shows structs as addresses.
- A Settings page for your modules and snippets (on/off, where each came from).
