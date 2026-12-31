// Ollama as seen from TypeScript. The HTTP happens in Rust
// (src-tauri/src/ollama.rs) because the page may only talk to Perihelion itself;
// these wrap those commands and turn the streamed lines back into objects.

import { withoutSmallModels } from "../../lowMemory";
import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { getState } from "../../store";
import type { ChatChunk, ChatFn, ChatRequest, ChatRun, Settings } from "./agent";
import type { MachineStats } from "./machine";
import type { ApprovalRules } from "./tools";

export interface LocalAiSettings extends Omit<Settings, "approval">, ApprovalRules {
  /** Where Ollama listens: this machine, or another one (http://desktop:11434 over Tailscale). */
  host: string;
  /** Run after the model changes files: "" picks one for the project, "off" never (check.ts). */
  checkCommand?: string;
  /** For the run_tests tool: "" picks one, "off" never offers it (check.ts). */
  testCommand?: string;
  /** Inline completions' model (inline.ts); "" or "off" turns them off. */
  inlineModel?: string;
  /** Search by meaning's embedding model (semantic.ts); "" or "off" turns it off. */
  embedModel?: string;
  /** Before approve existed: true meant "all". */
  autoApproveEdits?: boolean;
}

export const DEFAULTS: LocalAiSettings = { host: "http://localhost:11434", model: "qwen3-coder:30b", contextLength: 0, approve: "ask", askFor: "", skipFor: "", maxToolCalls: 30, checkCommand: "", testCommand: "", inlineModel: "qwen2.5-coder:1.5b", embedModel: "nomic-embed-text" };

/** The approval rules in effect (an old autoApproveEdits: true still counts, unless approve was set). */
export function approvalRules(s = localAiSettings()): ApprovalRules {
  const user = (getState().settings.localAi ?? {}) as Partial<LocalAiSettings>;
  const approve = user.approve ?? (user.autoApproveEdits ? "all" : s.approve);
  return { approve: approve === "edits" || approve === "all" ? approve : "ask", askFor: s.askFor ?? "", skipFor: s.skipFor ?? "" };
}

export function localAiSettings(): LocalAiSettings {
  return { ...DEFAULTS, ...(getState().settings.localAi ?? {}) };
}

export interface OllamaModel {
  name: string;
  size: number;
  parameterSize: string | null;
  quantization: string | null;
  family: string | null;
}

export const ollamaVersion = (host = localAiSettings().host) => invoke<string>("ollama_version", { host });
export const ollamaModels = (host = localAiSettings().host) => invoke<OllamaModel[]>("ollama_models", { host });
/** The PC's load and what's loaded (see machine.ts). */
export const ollamaMachine = (host = localAiSettings().host) => invoke<MachineStats>("ollama_machine", { host });

/** Streams one /api/chat request. */
export const ollamaChat: ChatFn = (req: ChatRequest, onChunk: (c: ChatChunk) => void): ChatRun => {
  let id: number | null = null;
  let cancelled = false;
  const unlisten: UnlistenFn[] = [];
  let finished = false;
  const cleanup = () => {
    finished = true;
    unlisten.splice(0).forEach((u) => u());
  };
  // Events can arrive before ollama_chat returns the id: hold them until then.
  type Ev = { id: number; line?: string; done?: { error: string | null; cancelled: boolean } };
  const held: Ev[] = [];
  let finish!: (err: string | null) => void;
  const done = new Promise<void>((resolve, reject) => {
    finish = (err) => {
      cleanup();
      if (err) reject(new Error(err));
      else resolve();
    };
  });
  const deliver = (e: Ev) => {
    if (e.line !== undefined && !cancelled) {
      try {
        onChunk(JSON.parse(e.line) as ChatChunk);
      } catch {
        // Not JSON: ignore the line.
      }
    }
    if (e.done) finish(e.done.error);
  };

  (async () => {
    unlisten.push(
      await listen<{ id: number; line: string }>("ollama-line", (e) => {
        if (id === null) held.push({ id: e.payload.id, line: e.payload.line });
        else if (e.payload.id === id) deliver({ id, line: e.payload.line });
      }),
      await listen<{ id: number; error: string | null; cancelled: boolean }>("ollama-done", (e) => {
        const d = { error: e.payload.error, cancelled: e.payload.cancelled };
        if (id === null) held.push({ id: e.payload.id, done: d });
        else if (e.payload.id === id) deliver({ id, done: d });
      }),
    );
    // Stopped before the listeners were in place: take them down again, start nothing.
    if (finished) return cleanup();
    id = await invoke<number>("ollama_chat", { host: localAiSettings().host, request: withoutSmallModels(getState().settings) ? { ...req, keep_alive: "1m" } : req });
    if (cancelled) invoke("ollama_cancel", { id }).catch(() => {});
    held.splice(0).filter((e) => e.id === id).forEach(deliver);
  })().catch((e) => finish(e instanceof Error ? e.message : String(e)));

  return {
    done,
    cancel: () => {
      cancelled = true;
      if (id !== null) invoke("ollama_cancel", { id }).catch(() => {});
      // Don't wait for Rust to notice: the conversation can move on now.
      finish(null);
    },
  };
};

/** "18.6 GB" */
export function formatSize(bytes: number): string {
  if (!bytes) return "";
  const gb = bytes / 1e9;
  return gb >= 1 ? `${gb.toFixed(1)} GB` : `${Math.round(bytes / 1e6)} MB`;
}
