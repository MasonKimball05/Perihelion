# Local AI (and Claude) in Perihelion

The Local AI panel (the chip icon in the activity bar) talks to a model in
Ollama, on this Mac or the desktop (through homebase:
`http://my-pc:8090/ollama`). It can list, read and search the open folder,
and edit files after you approve each change. Everything is in
`src/modules/local-ai/`; the settings are under Settings → Git & AI, and the
menu bar's AI → Local AI has every command.

## Working with it

- **What you're looking at goes along.** Each message includes the open file,
  the cursor line or selection, and that file's problems (the "Including
  shop.py:12" chip above the input; × leaves it out of one message). So "fix
  this" and "why is this red?" just work. (`editorContext.ts`)
- **Steer it while it works.** What you type while it's busy reaches it at its
  next step ("Send at next step"). Editor actions and hand-offs wait for the
  answer to finish instead.
- **Approvals.** Every change waits for Apply unless Settings says otherwise
  ("Local model: changes that wait for you", plus always-ask / never-ask
  patterns). Changes to `.github`, `.vscode`, `.perihelion`, `.idea`, AGENTS.md /
  QWEN.md and build files (package.json, tsconfig, Cargo.toml, build.rs…)
  always wait. A change waiting for you is pinned above the input, and the
  Local AI icon shows a badge.
- **Check after changes.** When it finishes a message in which it changed
  files, Perihelion runs the project's check (`npx tsc --noEmit`, `cargo check`,
  `go vet`, ruff) and sends errors in those files back to it, up to 3 times.
  (`check.ts`, `src-tauri/src/check.rs`)
- **Tests.** It can ask to run the project's tests (`run_tests`); you approve
  the command, once per conversation if you like.
- **Limits.** A message pauses after 30 tool calls (Settings), when it repeats
  itself, or when it writes the same file a 4th time. Send "continue" to go on.
- **Conversations** are saved per folder and come back after quitting Perihelion;
  the clock button lists earlier ones. (`conversations.ts`)
- **See everything it did:** the expand button opens every step, input,
  output and diff, with the timer and token counts.

## Per-project settings

A `.perihelion/settings.json` at the top of a folder overrides your
`~/.perihelion/settings.json` while that folder is open (same format, comments
allowed; saving it applies it). Settings marks each value that comes from the
project with **Project**. (`src/projectSettings.ts`)

A cloned repo's file is someone else's, so it doesn't get everything at once:

- **Applies straight away:** editor and appearance options (theme, fonts,
  tabSize, insertSpaces, wordWrap, rulers, formatOnSave, codeActionsOnSave,
  autoSave, `"[python]": { "tabSize": 4 }` blocks, terminal.fontSize), turning
  a language server off (`"ruff": null`), and approval rules that only make the
  local model ask you more: `localAi.approve` no looser than yours,
  `localAi.askFor` (added to your patterns, not replacing them) and a lower
  `localAi.maxToolCalls`.
- **Waits until you trust the folder:** everything else, and in particular
  what runs programs or sends your code somewhere: `localAi.checkCommand` and
  `testCommand`, `localAi.host`, `claude.command`, `languageServers` entries,
  `terminal.shell`, `keybindings`, `disabledModules`, and `localAi.skipFor` or
  a looser `approve`.

When a folder's file holds any of those back, Perihelion asks once, showing each
value exactly ("Trust and apply" / "Keep them off"). The answer is remembered
per folder in `~/.perihelion/trusted-folders.json`, outside every project, and Perihelion
asks again whenever one of those values changes (a `git pull` that edits the
check command, say). Settings → the note at the top has **Review…** and
**Stop trusting**. The local model can't change `.perihelion/` without you
approving it either.

## Search by meaning

Search (⌘⇧F) → **Meaning** finds code by what it does ("where is the tax
added", "how do users log in"), whatever it's called. The local model gets
the same as a `search_code` tool. An embedding model in Ollama on the Local AI
host turns each project's files into vectors, kept in
`~/.perihelion/semantic/<project>/`; the first search indexes the folder (a minute
or two), later ones only re-embed files that changed. One-time setup on the
machine running Ollama:

```bash
ollama pull nomic-embed-text
```

Settings → "Local model: search by meaning" picks the model (or `off`).
(`src/modules/local-ai/semantic.ts`, `src-tauri/src/semantic.rs`)

## Local History

Every version of a file Perihelion sees is kept in `~/.perihelion/history/` (outside the
project and git): your saves, each of the local model's edits (tagged with
the message that made them), and changes from outside to files you have open
(Claude, git, another editor). 30 days, 100 versions per file.

- **A file's history:** right-click it in the Explorer or the editor → Show
  Local History (or File → Local History for This File). Each version is shown
  as a diff against the file now, with Restore.
- **Undo a message:** "Undo its changes" under a message in the Local AI panel
  puts back every file the model changed for it (a file it created goes to the
  Trash).
- **Recent changes:** File → Recent Changes lists the folder's last 7 days,
  each local-model message as one row with "Undo these changes", and "Undo
  everything the local model changed in the last 15 minutes / hour / today".

Restoring asks first, warns when a file changed after the AI's edit, and is
itself recorded, so a restore can be undone too. (`src/history.ts`,
`src/modules/history/`, `src-tauri/src/history.rs`)

## Its instructions

At the start of each conversation it reads, in order:

1. `~/.perihelion/QWEN.md`: yours, for every project (AI → Local AI → Your
   Instructions creates it from Perihelion's template).
2. The project's `AGENTS.md` (for any coding agent) and `QWEN.md` (for the
   local model), at the top of the folder.

Perihelion's own QWEN.md keeps a list of the mistakes the model made here before;
add to it when you see a new one.

## With Claude

All through the Claude Code CLI and your subscription; never an API key.

- **Ask Claude** on a waiting change: a read-only review (Haiku) beside the
  diff. **Reject with Claude's notes** sends the problems back to the model.
- **Pair with Claude** (the toolbar toggle): Claude reviews every change
  first and sends flawed ones back (up to twice per file); the rest reach you
  with the review attached.
- **Ask Claude about this** on any answer: hands the task, the answer and the
  files it touched to the Claude panel.
- **Send Selection to Local AI** (AI → Claude): the other direction.
- **Fix with Local AI / Fix with Claude** in the ⌘. menu on any problem.
- **✦** in Source Control writes the commit message from the diff.
- **Perihelion is Claude Code's IDE.** Claude started from the Claude panel connects
  to Perihelion (`--ide`; a `claude` in any terminal in the folder can too, with
  `/ide`). Its edits open as diff tabs ("Claude wants to change…") you can
  edit before Accept or Reject; it sees your selection and the editor's
  problems; "Add Selection to Claude" drops the reference into its prompt.
  The panel says "Connected to Perihelion". (`src/modules/claude/ide.ts`,
  `ideProtocol.ts`, `src-tauri/src/claude_ide.rs`; it's the same protocol as
  Claude Code's VS Code and JetBrains extensions, a WebSocket on localhost
  advertised in `~/.claude/ide/<port>.lock` with a random token.)

## Inline completions

While you type, a small code model (`qwen2.5-coder:1.5b` by default) suggests
the rest of the line as gray text: Tab accepts, Esc dismisses. Settings →
"Local model: inline completions" picks the model or turns it off;
AI → Local AI → Pause / Resume pauses it for now. (`inline.ts`)

## Trying it outside the app

`tools/qwen/run.test.ts` runs the same agent loop (tools, limits, check after
changes) against the real model on a throwaway copy of a repo, approving
everything, and writes the transcript. It's how the model's habits in
QWEN.md were found:

```bash
QWEN_DIR=/tmp/copy QWEN_TASK="…" npx vitest run --config tools/qwen/vitest.config.ts
```
