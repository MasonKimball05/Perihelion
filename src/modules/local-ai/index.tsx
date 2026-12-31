// The Local AI module: chat with a model running in Ollama (Qwen, gpt-oss,
// Llama…) on this computer or another one, without the cloud. It can read and
// search the open folder, and edit files after you approve each change.
//
//   panel.tsx    the sidebar view: model picker, transcript, approvals, input
//   agent.ts     the conversation and its tool loop (pure, tested)
//   tools.ts     the tools, path checks, edits and diffs (pure, tested)
//   prompts.ts   what the editor actions ask (pure, tested)
//   state.ts     the window's conversation, wired to real files and Ollama
//   client.ts    the Rust calls (src-tauri/src/ollama.rs) and streaming
//
// Settings: "localAi": { "host", "model", "contextLength", "approve", "askFor", "skipFor" }.

import { stayAwakeWhile } from "../../lsp/snooze";
import { registerCommand } from "../../commands";
import { registerSidePane, registerSidebarView, type PerihelionModule } from "../../moduleApi";
import { ActivityWindow, showActivity } from "./activity";
import { askClaude } from "./askClaude";
import { toggleInlinePause } from "./inline";
import { editGlobalInstructions, editProjectInstructions } from "./instructions";
import { registerEditorMenuItems } from "../../editor/contextMenu";
import { registerExtraFixes } from "../../lsp/codeActions";
import { activeEditorReady } from "../../editor/registry";
import { pick } from "../../ui/Palette";
import { getState, subscribe, toast } from "../../store";
import { codeContext } from "../claude/context";
import { formatSize } from "./client";
import { LocalAiView, LOCAL_AI_ICON, showLocalAi, WaitingBadge } from "./panel";
import { localPrompt, type LocalPromptKind } from "./prompts";
import { checkServer, conversation, currentModel, installSaving, newConversation, setDraft, setModel } from "./state";
import { deleteFromHistory, showHistory } from "./history";
import "./local-ai.css";

async function fromEditor(kind: LocalPromptKind) {
  const ctx = codeContext(await activeEditorReady());
  if (!ctx) return toast("Open a file and select some code first.");
  showLocalAi();
  const text = localPrompt(kind, ctx);
  if (kind === "ask") return setDraft(text);
  if (conversation.busy) {
    // It's still answering: this goes after it (the panel shows the queue).
    conversation.enqueue(text);
    return toast("Queued: the local model will get to it after the current answer.");
  }
  const server = await checkServer();
  if (server.phase !== "ok") return; // the panel explains what's wrong
  conversation.enqueue(text);
}

async function pickModel() {
  const server = await checkServer();
  if (server.phase !== "ok") return showLocalAi();
  if (!server.models.length) return toast("Ollama has no models yet. Pull one first, e.g. ollama pull qwen3-coder:30b");
  const current = currentModel();
  pick(
    "Model for the local AI",
    server.models.map((m) => ({
      label: m.name,
      detail: [m.parameterSize, m.quantization, formatSize(m.size), m.name === current ? "current" : ""].filter(Boolean).join(" · "),
      run: () => setModel(m.name),
    })),
    { selected: Math.max(0, server.models.findIndex((m) => m.name === current)) },
  );
}

export const localAiModule: PerihelionModule = {
  id: "local-ai",
  name: "Local AI",
  description: "Chat with a model running in Ollama (e.g. Qwen) on this computer or another one. It can read the open folder and, with your approval, edit files.",
  activate() {
    // Each folder's conversation is saved and comes back when the folder opens again.
    installSaving();
    stayAwakeWhile(() => conversation.busy); // it reads the problems after each edit
    registerSidebarView({ id: "local-ai", title: "Local AI", icon: LOCAL_AI_ICON, order: 26, component: LocalAiView, badge: WaitingBadge });
    // The full activity window: always mounted, so it survives switching the sidebar.
    registerSidePane({ id: "local-ai-activity", order: 999, component: ActivityWindow });

    const cmds: Parameters<typeof registerCommand>[0][] = [
      { id: "localAi.focus", title: "Show Local AI", run: showLocalAi },
      { id: "localAi.activity", title: "Show Full Activity (every step, input and edit)", run: () => showActivity() },
      { id: "localAi.new", title: "New Conversation", run: () => (newConversation(), showLocalAi()) },
      { id: "localAi.history", title: "Earlier Conversations…", run: () => (showLocalAi(), showHistory()) },
      { id: "localAi.deleteConversation", title: "Delete a Conversation…", run: () => deleteFromHistory() },
      { id: "localAi.stop", title: "Stop", run: () => conversation.stop() },
      { id: "localAi.editInstructions", title: "Edit Your Instructions for Every Project (~/.perihelion/QWEN.md)", run: () => void editGlobalInstructions() },
      { id: "localAi.editProjectInstructions", title: "Edit This Project's Instructions (QWEN.md)", run: () => void editProjectInstructions() },
      { id: "localAi.togglePair", title: "Toggle Pair with Claude (Claude checks each change first)", run: () => {
        conversation.setPair(!conversation.pair);
        toast(conversation.pair ? "Pair with Claude is on: Claude checks each change before it comes to you." : "Pair with Claude is off.");
      } },
      { id: "localAi.toggleInline", title: "Pause / Resume Inline Completions", run: () => toast(toggleInlinePause() ? "Inline completions paused until Perihelion restarts (or run this again)." : "Inline completions are back on.") },
      { id: "localAi.askClaude", title: "Ask Claude About the Last Answer", run: () => void askClaude() },
      { id: "localAi.pickModel", title: "Choose Model…", run: () => void pickModel() },
      { id: "localAi.check", title: "Check Ollama Connection", run: async () => {
        const s = await checkServer();
        if (s.phase === "ok") toast(`Ollama ${s.version} is answering, with ${s.models.length} model${s.models.length === 1 ? "" : "s"}.`);
        else showLocalAi();
      } },
      { id: "localAi.ask", title: "Ask Local AI About This", run: () => void fromEditor("ask") },
      { id: "localAi.explain", title: "Explain This (Local AI)", run: () => void fromEditor("explain") },
      { id: "localAi.fix", title: "Fix This Problem (Local AI)", run: () => void fromEditor("fix") },
      { id: "localAi.tests", title: "Write Tests for This (Local AI)", run: () => void fromEditor("tests") },
    ];
    for (const c of cmds) registerCommand({ category: "Local AI", ...c });

    // ⌘. on a problem: let the local model have a go (after the language servers' own fixes).
    registerExtraFixes("local-ai", (problems) => [
      { label: "Fix with Local AI", detail: problems.length === 1 ? problems[0].message.slice(0, 60) : `${problems.length} problems on these lines`, run: () => void fromEditor("fix") },
    ]);

    registerEditorMenuItems("local-ai", 11, () => {
      const hasProblem = (codeContext()?.diagnostics?.length ?? 0) > 0;
      return [
        { label: "Ask Local AI About This", command: "localAi.ask" },
        { label: "Explain with Local AI", command: "localAi.explain" },
        ...(hasProblem ? [{ label: "Fix with Local AI", command: "localAi.fix" }] : []),
      ];
    });

    // A new host in settings: look again.
    let host = getState().settings.localAi?.host;
    subscribe(() => {
      const next = getState().settings.localAi?.host;
      if (next !== host) {
        host = next;
        checkServer();
      }
    });
  },
};
