// The window's one Local AI conversation, wired to the real Ollama client and
// the real files. agent.ts holds the logic; this file supplies the IDE side.

import { useSyncExternalStore } from "react";
import * as api from "../../api";
import { getState, subscribe as subscribeStore } from "../../store";
import { refreshAfterClaude } from "../claude/refresh";
import { Conversation, type SavedConversation, type ToolHost } from "./agent";
import { approvalRules, localAiSettings, ollamaChat, ollamaModels, ollamaVersion, type OllamaModel } from "./client";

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
  return { model: modelOverride ?? s.model, contextLength: s.contextLength, approval: approvalRules(s), maxToolCalls: s.maxToolCalls };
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

// Saving: each folder's conversation lives in ~/.loom/local-ai/ and comes back
// when the folder opens again (also after quitting Loom). Saved a moment after
// it changes (at most every 1.5 s while the model streams) and right away when
// an answer finishes. "New conversation" saves the empty one.

let savedRoot: string | null = null; // the folder the conversation belongs to
let loading = false;
let timer: ReturnType<typeof setTimeout> | undefined;
let lastBody = "";

function saveNow() {
  clearTimeout(timer);
  timer = undefined;
  if (!savedRoot || loading) return;
  const data = { ...conversation.snapshot(), ...(modelOverride ? { model: modelOverride } : {}) };
  const body = JSON.stringify(data);
  if (body === lastBody) return;
  lastBody = body;
  const full: SavedConversation = { ...data, savedAt: Date.now() };
  api.localAiSave(savedRoot, JSON.stringify(full)).catch((e) => console.warn(`Couldn't save the Local AI conversation: ${e}`));
}

async function openFolder(root: string | null) {
  saveNow(); // the folder being left
  savedRoot = root;
  lastBody = "";
  loading = true;
  conversation.reset();
  try {
    const text = root ? await api.localAiLoad(root).catch(() => null) : null;
    // Still the same folder, and you haven't started something new meanwhile.
    if (text && savedRoot === root && !conversation.items.length) {
      const saved = JSON.parse(text) as SavedConversation;
      if (conversation.restore(saved)) {
        modelOverride = typeof saved.model === "string" ? saved.model : null;
        notify();
        lastBody = JSON.stringify({ ...conversation.snapshot(), ...(modelOverride ? { model: modelOverride } : {}) });
      }
    }
  } catch (e) {
    console.warn(`Couldn't restore the Local AI conversation: ${e}`);
  } finally {
    if (savedRoot === root) loading = false;
  }
}

let installed = false;
/** Call once (the module's activate). */
export function installSaving() {
  if (installed) return;
  installed = true;
  let busy = conversation.busy;
  conversation.subscribe(() => {
    const finished = busy && !conversation.busy;
    busy = conversation.busy;
    if (finished) saveNow();
    else if (!timer) timer = setTimeout(saveNow, 1500);
  });
  let root = getState().root;
  if (root) void openFolder(root);
  subscribeStore(() => {
    const next = getState().root;
    if (next === root) return;
    root = next;
    void openFolder(next);
  });
  // The picked model is part of what's saved.
  listeners.add(() => {
    if (!timer) timer = setTimeout(saveNow, 1500);
  });
}
