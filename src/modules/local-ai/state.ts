// The window's one Local AI conversation, wired to the real Ollama client and
// the real files. agent.ts holds the logic; this file supplies the IDE side.

import { useSyncExternalStore } from "react";
import * as api from "../../api";
import { getState, subscribe as subscribeStore } from "../../store";
import { isRemote } from "../../remote";
import { refreshAfterClaude } from "../claude/refresh";
import { chooseCheck, chooseTests, runCheck } from "./check";
import { embedModel, searchByMeaning } from "./semantic";
import { recordVersions } from "../../history";
import { invoke } from "@tauri-apps/api/core";
import { editorContext, type EditorContext } from "./editorContext";
import { activeEditor } from "../../editor/registry";
import { languageFor } from "../../editor/languages";
import { isWindows } from "../../platform";
import { Conversation, type SavedConversation, type ToolHost } from "./agent";
import { emptyStore, newId, parseStore, remove, titleOf, upsert, type ConversationStore, type StoredConversation } from "./conversations";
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
      const before = await api.readFile(path).then((f) => (f.note ? undefined : f.text), () => null);
      // New files may need their folder created first.
      const dir = path.slice(0, Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")));
      if (dir && dir.length > root.length) await api.createPath(dir, true).catch(() => {});
      await api.writeFile(path, text);
      // Local History: tagged with this message, so "Undo this message's changes" can find it.
      const task = [...conversation.items].reverse().find((i) => i.kind === "user");
      void recordVersions(
        [{ path, text, ...(before !== undefined ? { before } : {}), source: "local-ai", label: task?.kind === "user" ? task.text.slice(0, 80) : "", tag: localAiTag(conversation.turnNo) }],
        root,
      );
    },
    hasUnsavedEdits: (path) => getState().tabs.some((t) => t.kind === "file" && t.dirty && samePath(t.path, path)),
    afterWrite: () => void refreshAfterClaude(),
    globalRules: async () => {
      try {
        const f = await api.readFile(await globalRulesPath());
        return f.note ? null : f.text;
      } catch {
        return null; // not there: fine
      }
    },
  };
}

/** ~/.perihelion/QWEN.md: your instructions for the local model in every project. */
export async function globalRulesPath(): Promise<string> {
  return `${(await api.paths()).configDir.replace(/[\\/]+$/, "")}/QWEN.md`;
}

export const conversation = new Conversation(ollamaChat, host, () => {
  const s = localAiSettings();
  return { model: modelOverride ?? s.model, contextLength: s.contextLength, approval: approvalRules(s), maxToolCalls: s.maxToolCalls };
});

// Phase 4: after a message that changed files, run the project's check (check.ts).
conversation.checker = async (changed) => {
  const root = getState().root;
  // The check runs here, so not for a folder on another machine.
  if (!root || isRemote(root)) return null;
  const { files, pkg } = await rootFilesAndPackage(root);
  let command = chooseCheck(localAiSettings().checkCommand ?? "", files, pkg);
  if (!command) return null;
  // Ruff often isn't on PATH, but Perihelion's Ruff language server brings its own copy.
  if (command.startsWith("ruff ")) {
    const own = `${(await api.paths()).configDir.replace(/[\\/]+$/, "")}/extensions/charliermarsh.ruff/bundled/libs/bin/ruff${isWindows ? ".exe" : ""}`;
    if (await api.readFile(own).then(() => true, () => false)) command = `"${own}"${command.slice(4)}`;
  }
  return runCheck(root, command, changed);
};

// run_tests: the project's test command, run the same way as the check.
async function rootFilesAndPackage(root: string): Promise<{ files: string[]; pkg: string | null }> {
  const files = (await api.listFiles(root).catch(() => [] as string[])).filter((f) => !/[\\/]/.test(f));
  const pkg = files.includes("package.json") ? await api.readFile(`${root}/package.json`).then((f) => f.text, () => null) : null;
  return { files, pkg };
}
conversation.tester = {
  command: async () => {
    const root = getState().root;
    if (!root || isRemote(root)) return null;
    const { files, pkg } = await rootFilesAndPackage(root);
    return chooseTests(localAiSettings().testCommand ?? "", files, pkg);
  },
  run: (command) => invoke<{ code: number | null; output: string; timedOut: boolean; ms: number }>("run_check", { root: getState().root, command, timeoutSecs: 600 }),
};

// search_code: search by meaning, when it's on (semantic.ts).
conversation.finder = embedModel() ? (query) => searchByMeaning(query, 6) : null;
subscribeStore(() => {
  conversation.finder = embedModel() ? (query) => searchByMeaning(query, 6) : null;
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
  return { items, busy: conversation.busy, toolsOff: conversation.toolsOff, allowEdits: conversation.allowEdits, queued: conversation.queued, usage: conversation.usage, pair: conversation.pair };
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

// Saving: each folder's conversations live in ~/.perihelion/local-ai/ (one file
// per folder, conversations.ts) and come back when the folder opens again
// (also after quitting Perihelion). The open one is saved a moment after it changes
// (at most every 1.5 s while the model streams) and right away when an answer
// finishes. "New conversation" keeps the old one in the history list.

let savedRoot: string | null = null; // the folder the conversations belong to
let loading = false;
let timer: ReturnType<typeof setTimeout> | undefined;
let lastBody = "";
let store: ConversationStore = emptyStore();
let currentId = newId();
const historyListeners = new Set<() => void>();

/** The file must stay under the Rust side's limit (24 MB): the oldest go first. */
const MAX_STORE_CHARS = 20 * 1024 * 1024;

function writeStore() {
  if (!savedRoot) return;
  let text = JSON.stringify(store);
  while (text.length > MAX_STORE_CHARS && store.conversations.length > 1) {
    store = { ...store, conversations: store.conversations.slice(0, -1) };
    text = JSON.stringify(store);
  }
  api.localAiSave(savedRoot, text).catch((e) => console.warn(`Couldn't save the Local AI conversations: ${e}`));
  historyListeners.forEach((l) => l());
}

function saveNow() {
  clearTimeout(timer);
  timer = undefined;
  if (!savedRoot || loading) return;
  // An empty conversation isn't worth a place in the history.
  if (!conversation.items.length) return;
  const data = { ...conversation.snapshot(), ...(modelOverride ? { model: modelOverride } : {}) };
  const body = JSON.stringify(data);
  if (body === lastBody) return;
  lastBody = body;
  const now = Date.now();
  store = upsert(store, { id: currentId, title: titleOf(conversation.items), updatedAt: now, data: { ...data, savedAt: now } as SavedConversation });
  writeStore();
}

function show(entry: StoredConversation | undefined) {
  conversation.reset();
  currentId = entry?.id ?? newId();
  lastBody = "";
  if (entry && conversation.restore(entry.data)) {
    modelOverride = typeof entry.data.model === "string" ? entry.data.model : null;
    notify();
    lastBody = JSON.stringify({ ...conversation.snapshot(), ...(modelOverride ? { model: modelOverride } : {}) });
  }
}

async function openFolder(root: string | null) {
  saveNow(); // the folder being left
  savedRoot = root;
  lastBody = "";
  loading = true;
  conversation.reset();
  store = emptyStore();
  currentId = newId();
  try {
    const text = root ? await api.localAiLoad(root).catch(() => null) : null;
    // Still the same folder, and you haven't started something new meanwhile.
    if (savedRoot === root && !conversation.items.length) {
      store = parseStore(text);
      show(store.conversations.find((c) => c.id === store.current));
    }
  } catch (e) {
    console.warn(`Couldn't restore the Local AI conversations: ${e}`);
  } finally {
    if (savedRoot === root) loading = false;
    historyListeners.forEach((l) => l());
  }
}

/** Starts a new conversation; the one you were in stays in the history. */
export function newConversation() {
  saveNow();
  show(undefined);
  // Reopening the folder should land here, not in the old one.
  if (store.current) {
    store = { ...store, current: null };
    writeStore();
  }
}

/** Goes back to an earlier conversation from the history. */
export function openConversation(id: string) {
  if (id === currentId) return;
  if (conversation.busy) conversation.stop();
  saveNow();
  const entry = store.conversations.find((c) => c.id === id);
  if (!entry) return;
  show(entry);
  store = { ...store, current: id };
  writeStore();
}

export function deleteConversation(id: string) {
  store = remove(store, id);
  if (id === currentId) show(undefined);
  writeStore();
}

/** This folder's conversations, newest first, and which one is open. */
export function conversationHistory(): { current: string; list: StoredConversation[] } {
  return { current: currentId, list: store.conversations };
}
export function onHistoryChange(l: () => void): () => void {
  historyListeners.add(l);
  return () => historyListeners.delete(l);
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

/** What's open in the editor right now, for the message being written (editorContext.ts). */
export function currentEditorContext(): EditorContext | null {
  const st = getState();
  const view = activeEditor();
  const tab = st.tabs.find((t) => t.id === st.active);
  if (!view || !tab || tab.kind !== "file" || !st.root) return null;
  const root = st.root.replace(/[\\/]+$/, "");
  // Only files in the project: the model can't open anything else anyway.
  if (!tab.path.startsWith(root + "/")) return null;
  const doc = view.state.doc;
  const sel = view.state.selection.main;
  return editorContext({
    rel: tab.path.slice(root.length + 1),
    language: languageFor(tab.path).id,
    cursorLine: doc.lineAt(sel.head).number,
    lineCount: doc.lines,
    selection: sel.empty ? undefined : { fromLine: doc.lineAt(sel.from).number, toLine: doc.lineAt(sel.to).number, text: view.state.sliceDoc(sel.from, sel.to) },
    problems: (st.diagnostics[tab.path] ?? []).map((d) => ({ line: d.line, severity: d.severity, message: d.message, source: d.source })),
  });
}

/** The Local History tag for a message of the open conversation ("<conversation>:<message>"). */
export function localAiTag(turn: number): string {
  return `${currentId}:${turn}`;
}
