// The Claude module: Claude Code inside Perihelion, through the `claude` CLI and
// your own Claude Code login (no API key; Perihelion never handles credentials).
//
//   panel.tsx     the Claude sidebar view, hosting Claude Code's terminal UI
//   session.ts    that terminal: start / continue / type a prompt into it
//   prompts.ts    the prompts editor actions send (@file#L1-5 references)
//   context.ts    reads the selection, file and problems from the editor
//   explain.ts    the quick Explain popover (`claude -p`, read-only, streaming)
//   stream.ts     parses `--output-format stream-json`
//   markdown.ts   renders answers without innerHTML
//   refresh.ts    picks up files Claude changed
//   cli.ts        install / login check and the Rust calls (src-tauri/src/claude.rs)

import { registerCommand } from "../../commands";
import { registerSidebarView, registerTabView, type PerihelionModule } from "../../moduleApi";
import { installIde, mentionSelection } from "./ide";
import { ClaudeDiffTab } from "./ClaudeDiffTab";
import { registerEditorMenuItems } from "../../editor/contextMenu";
import { registerExtraFixes } from "../../lsp/codeActions";
import { activeEditorReady } from "../../editor/registry";
import { getState, subscribe, toast } from "../../store";
import { checkClaude, isReady } from "./cli";
import { codeContext } from "./context";
import { closeExplain, quickExplain } from "./explain";
import { ClaudeView, CLAUDE_ICON, showClaude } from "./panel";
import { buildPrompt, rangeRef, type PromptKind } from "./prompts";
import { send, start, stop, selectedText } from "./session";
import "./claude.css";

// "Send Selection to Local AI": the hand-off to the local model.
import { conversation as localAiConversation } from "../local-ai/state";
import { showLocalAi } from "../local-ai/panel";

// Editor commands return at once and finish in the background (see
// activeEditorReady), so they also work as `perihelion file --command=claude.explain`.

/** Checks Claude Code is usable; if not, opens the panel, which says what to do. */
async function ready(): Promise<boolean> {
  if (isReady(await checkClaude())) return true;
  showClaude();
  return false;
}

async function sendFromEditor(kind: PromptKind | "add") {
  const ctx = codeContext(await activeEditorReady());
  if (!ctx) return toast("Open a file and select some code first.");
  if (!(await ready())) return;
  if (kind === "fix" && !ctx.diagnostics?.length) toast("No problem reported on this line; asking Claude to look anyway.");
  showClaude();
  // Connected as its IDE: Claude puts the reference into its prompt itself.
  if (kind === "add" && mentionSelection(ctx.path, ctx.fromLine, ctx.toLine)) return;
  const text = kind === "add" ? `${rangeRef(ctx)} ` : buildPrompt(kind, ctx);
  // "Ask" and "Add" leave the prompt for you to finish; the rest send.
  const submit = kind === "explain" || kind === "fix" || kind === "tests";
  try {
    await send(text, submit);
  } catch (e) {
    toast(String(e instanceof Error ? e.message : e), "error");
  }
}

async function explainInPopover() {
  const view = await activeEditorReady();
  const ctx = codeContext(view);
  if (!view || !ctx) return toast("Open a file and select some code first.");
  if (!(await ready())) return;
  quickExplain(view, ctx);
}

/**
 * Sends selected text from Claude panel to Local AI conversation.
 * If nothing is selected, shows a toast asking to select part of Claude's answer first.
 */
async function sendToLocalAI() {
  const text = selectedText().trim();
  if (!text) return toast("Select part of Claude's answer in the Claude panel first.");
  showLocalAi();
  // A new task for the local model: if it's busy, it goes after the current answer.
  const busy = localAiConversation.busy;
  localAiConversation.enqueue(text);
  toast(busy ? "Queued for the local model, after its current answer." : "Sent to the local model.");
}

export const claudeModule: PerihelionModule = {
  id: "claude",
  name: "Claude",
  description: "Claude Code in a sidebar panel, plus Explain / Fix / Write Tests from the editor. Uses the claude CLI and your Claude login.",
  activate() {
    registerSidebarView({ id: "claude", title: "Claude", icon: CLAUDE_ICON, order: 25, component: ClaudeView });
    // Perihelion as Claude Code's IDE: its edits as diffs here, your selection, diagnostics (ide.ts).
    registerTabView({ id: "claude.diff", component: ClaudeDiffTab });
    installIde();

    const cmds: Parameters<typeof registerCommand>[0][] = [
      { id: "claude.focus", title: "Show Claude", key: "Mod-Escape", run: showClaude },
      { id: "claude.new", title: "New Conversation", run: async () => (await ready()) && (showClaude(), start(false)) },
      { id: "claude.continue", title: "Continue Last Conversation", run: async () => (await ready()) && (showClaude(), start(true)) },
      { id: "claude.stop", title: "Stop Claude", run: stop },
      { id: "claude.addSelection", title: "Add Selection to Claude", key: "Mod-l", run: () => void sendFromEditor("add") },
      { id: "claude.ask", title: "Ask Claude About This", run: () => void sendFromEditor("ask") },
      { id: "claude.explain", title: "Explain This", run: () => void sendFromEditor("explain") },
      { id: "claude.quickExplain", title: "Quick Explain (Popover)", key: "Mod-Alt-e", run: () => void explainInPopover() },
      { id: "claude.fix", title: "Fix This Problem", run: () => void sendFromEditor("fix") },
      { id: "claude.tests", title: "Write Tests for This", run: () => void sendFromEditor("tests") },
      { id: "claude.closeExplain", title: "Close Explain Popover", hidden: true, run: closeExplain },
      {
        id: "claude.checkInstall",
        title: "Check Claude Code Installation",
        run: async () => {
          const s = await checkClaude(true);
          showClaude();
          if (isReady(s)) toast(`Claude Code ${s.version ?? ""} is ready${s.authMethod ? ` (${s.authMethod} login)` : ""}.`);
        },
      },
      // New command for Phase 2
      { id: "claude.sendToLocalAI", title: "Send to Local AI", run: () => void sendToLocalAI() },
    ];
    for (const c of cmds) registerCommand({ category: "Claude", ...c });

    // ⌘. on a problem: Claude can fix it too (after the language servers' own fixes).
    registerExtraFixes("claude", () => [{ label: "Fix with Claude", detail: "in the Claude panel", run: () => void sendFromEditor("fix") }]);

    registerEditorMenuItems("claude", 10, () => {
      const hasProblem = (codeContext()?.diagnostics?.length ?? 0) > 0;
      return [
        { label: "Ask Claude About This", command: "claude.ask" },
        { label: "Explain This", command: "claude.explain" },
        { label: "Quick Explain", command: "claude.quickExplain" },
        ...(hasProblem ? [{ label: "Fix This Problem with Claude", command: "claude.fix" }] : []),
        { label: "Write Tests for This", command: "claude.tests" },
        { label: "Add Selection to Claude", command: "claude.addSelection" },
      ];
    });

    // A settings change may point claude.command somewhere else.
    let command = getState().settings.claude?.command;
    subscribe(() => {
      const next = getState().settings.claude?.command;
      if (next !== command) {
        command = next;
        checkClaude(true);
      }
    });
  },
};
