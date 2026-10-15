// The window's one Local AI conversation, wired to the real Ollama client and
// the real files. agent.ts holds the logic; this file supplies the IDE side.

import { useSyncExternalStore } from "react";
import * as api from "../../api";
import { getState } from "../../store";
import { refreshAfterClaude } from "../claude/refresh";
import { Conversation, type ToolHost } from "./agent";
import { localAiSettings, ollamaChat, ollamaModels, ollamaVersion, type OllamaModel } from "./client";

const samePath = (a: string, b: string) => a.replace(/\\/g, "/") === b.replace(/\\/g, "/");

function host(): ToolHost | null {
  const root = getState().root;
  if (!root) return null;
  return {
    root,
    listFiles: () => api.listFiles(root),
    readText: async (path) => {
      try {
        const f = await api.readFile(path);
        // Binary or huge files come back empty with a note: never treat that as the content.
        if (f.note) throw new Error(f.note);
        return f.text;
      } catch (e) {
        // A file that isn't there yet (write_file creates it).
        if (/no such file|not found|cannot find|os error 2\b/i.test(String(e))) return null;
        throw e;
      }
    },
    realPath: (path) => api.realPath(path),
    search: async (query, regex) => (await api.search(root, query, regex, false)).hits,
    writeText: async (path, text) => {
      // New files may need their folder created first.
      const dir = path.slice(0, Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")));
      if (dir && dir.length > root.length) await api.createPath(dir, true).catch(() => {});
      await api.writeFile(path, text);
    },
    hasUnsavedEdits: (path) => getState().tabs.some((t) => t.kind === "file" && t.dirty && samePath(t.path, path)),
    afterWrite: () => void refreshAfterClaude(),
  };
}

export const conversation = new Conversation(ollamaChat, host, () => {
  const s = localAiSettings();
  return { model: modelOverride ?? s.model, contextLength: s.contextLength, autoApproveEdits: s.autoApproveEdits };
});

// The model picked in the panel for this window (settings.json keeps the default).
let modelOverride: string | null = null;
export function setModel(name: string | null) {
  modelOverride = name;
  notify();
}
export const currentModel = () => modelOverride ?? localAiSettings().model;

export interface ServerStatus {
  phase: "checking" | "ok" | "down";
  version?: string;
  models: OllamaModel[];
  error?: string;
}
let server: ServerStatus = { phase: "checking", models: [] };
let checking: Promise<ServerStatus> | null = null;
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((l) => l());

export function checkServer(): Promise<ServerStatus> {
  if (checking) return checking;
  server = { ...server, phase: "checking" };
  notify();
  checking = (async (): Promise<ServerStatus> => {
    try {
      const [version, models] = await Promise.all([ollamaVersion(), ollamaModels()]);
      return { phase: "ok", version, models };
    } catch (e) {
      return { phase: "down", models: [], error: String(e instanceof Error ? e.message : e) };
    }
  })().then((s) => {
    server = s;
    checking = null;
    notify();
    return s;
  });
  return checking;
}

export function useServer(): ServerStatus {
  return useSyncExternalStore(
    (l) => (listeners.add(l), () => listeners.delete(l)),
    () => server,
  );
}

export function useModel(): string {
  return useSyncExternalStore(
    (l) => (listeners.add(l), () => listeners.delete(l)),
    currentModel,
  );
}

export function useConversation() {
  const items = useSyncExternalStore(
    (l) => conversation.subscribe(l),
    () => conversation.items,
  );
  return { items, busy: conversation.busy, toolsOff: conversation.toolsOff, allowEdits: conversation.allowEdits, queued: conversation.queued, usage: conversation.usage };
}

// Text the editor actions leave in the input box ("Ask About This").
let draft = "";
const draftListeners = new Set<() => void>();
export function setDraft(text: string) {
  draft = text;
  draftListeners.forEach((l) => l());
}
export function takeDraft(): string {
  const d = draft;
  draft = "";
  return d;
}
export function onDraft(l: () => void): () => void {
  draftListeners.add(l);
  return () => draftListeners.delete(l);
}
