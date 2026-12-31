// The Claude Code CLI as seen from TypeScript: is it installed and logged
// in (claude_status), and one-shot read-only runs for the Explain popover
// (claude_ask). Both are in src-tauri/src/claude.rs.

import { useSyncExternalStore } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { getState } from "../../store";

export interface ClaudeStatus {
  installed: boolean;
  version: string | null;
  /** null when `claude auth status` couldn't be read (older versions): assume yes and let Claude say. */
  loggedIn: boolean | null;
  authMethod: string | null;
  error: string | null;
}

export const claudeSettings = () => getState().settings.claude ?? { command: "claude", quickModel: "haiku", reviewModel: "sonnet", editModel: "sonnet" };
export const claudeCommand = () => claudeSettings().command || "claude";

// The last status check, shared by the panel and the commands.
let status: ClaudeStatus | null = null;
let checking: Promise<ClaudeStatus> | null = null;
const listeners = new Set<() => void>();

export function checkClaude(force = false): Promise<ClaudeStatus> {
  if (status && !force) return Promise.resolve(status);
  if (checking) return checking;
  checking = invoke<ClaudeStatus>("claude_status", { command: claudeCommand() })
    .catch((e) => ({ installed: false, version: null, loggedIn: null, authMethod: null, error: String(e) }))
    .then((s) => {
      status = s;
      checking = null;
      listeners.forEach((l) => l());
      return s;
    });
  return checking;
}

export const isReady = (s: ClaudeStatus | null) => !!s && s.installed && s.loggedIn !== false;

export function useClaudeStatus(): ClaudeStatus | null {
  return useSyncExternalStore(
    (l) => (listeners.add(l), () => listeners.delete(l)),
    () => status,
  );
}

export interface QuickRun {
  cancel: () => void;
}

/**
 * Runs `claude -p` (read-only tools; the quick model in the workspace, unless
 * `opts` says otherwise) and calls `onLine` with each stream-json line, then
 * `onDone` once.
 */
export async function ask(
  prompt: string,
  onLine: (line: string) => void,
  onDone: (code: number | null, stderr: string) => void,
  opts: { model?: string; cwd?: string } = {},
): Promise<QuickRun> {
  const model = opts.model ?? claudeSettings().quickModel ?? "";
  const cwd = opts.cwd ?? getState().root ?? (await invoke<{ home: string }>("paths")).home;
  let id: number | null = null;
  // Lines can arrive before claude_ask returns the id: hold them until then.
  type Event = { id: number; line?: string; done?: { code: number | null; stderr: string } };
  const held: Event[] = [];
  const unlisten: UnlistenFn[] = [];
  const cleanup = () => unlisten.forEach((u) => u());
  const deliver = (e: Event) => {
    if (e.line !== undefined) onLine(e.line);
    if (e.done) {
      cleanup();
      onDone(e.done.code, e.done.stderr);
    }
  };
  unlisten.push(
    await listen<{ id: number; line: string }>("claude-line", (e) => {
      if (id === null) held.push({ id: e.payload.id, line: e.payload.line });
      else if (e.payload.id === id) deliver({ id, line: e.payload.line });
    }),
    await listen<{ id: number; code: number | null; stderr: string }>("claude-done", (e) => {
      if (id === null) held.push({ id: e.payload.id, done: e.payload });
      else if (e.payload.id === id) deliver({ id, done: e.payload });
    }),
  );
  try {
    id = await invoke<number>("claude_ask", { command: claudeCommand(), model, cwd, prompt });
  } catch (e) {
    cleanup();
    throw e;
  }
  held.splice(0).filter((e) => e.id === id).forEach(deliver);
  const runId = id;
  return {
    cancel: () => {
      cleanup();
      invoke("claude_cancel", { id: runId }).catch(() => {});
    },
  };
}
