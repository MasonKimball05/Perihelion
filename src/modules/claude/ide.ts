// Perihelion as Claude Code's IDE, the editor side: answers Claude's MCP messages
// (ideProtocol.ts) with the real editor, shows its proposed edits as diff tabs
// (ClaudeDiffTab.tsx), and tells it what you've selected as you move around.
// src-tauri/src/claude_ide.rs is the socket; session.ts starts Claude Code
// with --ide and this window's port, so it connects here.

import { lspManager } from "../../lsp/manager";
import { useSyncExternalStore } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { basename } from "../../api";
import { getState, subscribe } from "../../store";
import { isRemote } from "../../remote";
import { activeEditor, viewForPath } from "../../editor/registry";
import { languageFor } from "../../editor/languages";
import { closeTab, openFile, openView, saveTab } from "../../workspace";
import { atMentioned, handleMessage, selectionChanged, type IdeEditor, type Selection } from "./ideProtocol";
import { pathOnDisk } from "../../editor/untitled";

// ---------------- connection state ----------------

let port: number | null = null;
const conns = new Set<number>();
let connected = 0;
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((l) => l());

/** How many Claude Code sessions are connected to this window. */
export const useIdeConnected = () =>
  useSyncExternalStore(
    (l) => (listeners.add(l), () => listeners.delete(l)),
    () => connected,
  );

/** Starts (or re-points) this window's server; the port for CLAUDE_CODE_SSE_PORT. */
export async function ensureIdeServer(): Promise<number | null> {
  const root = getState().root;
  // Claude Code here can't edit a folder on another machine.
  if (!root || isRemote(root)) return null;
  port = await invoke<number>("claude_ide_start", { root });
  return port;
}

const send = (msg: unknown, conn?: number) => invoke("claude_ide_send", { conn: conn ?? null, text: JSON.stringify(msg) }).catch(() => {});

// ---------------- proposed edits ----------------

interface PendingDiff {
  tabName: string;
  path: string;
  newText: string;
  resolve: (out: string | null | "closed") => void;
}
const pending = new Map<string, PendingDiff>();
const diffListeners = new Set<() => void>();

export const pendingDiff = (tabName: string) => pending.get(tabName);
export function onDiffsChange(l: () => void): () => void {
  diffListeners.add(l);
  return () => diffListeners.delete(l);
}

/** The diff tab's buttons: keep `text` (accepted, maybe edited) or reject (null). */
export function answerDiff(tabName: string, out: string | null) {
  const p = pending.get(tabName);
  if (!p) return;
  pending.delete(tabName);
  p.resolve(out);
  closeDiffTab(tabName);
  diffListeners.forEach((l) => l());
}

function closeDiffTab(tabName: string): boolean {
  const tab = getState().tabs.find((t) => t.kind === "view" && t.view === "claude.diff" && t.props.tab === tabName);
  if (tab) void closeTab(tab.id);
  return !!tab;
}

// You closed a diff tab without answering: that's a no.
let lastTabs = getState().tabs;
subscribe(() => {
  const tabs = getState().tabs;
  if (tabs === lastTabs) return;
  lastTabs = tabs;
  for (const name of [...pending.keys()]) {
    if (!tabs.some((t) => t.kind === "view" && t.view === "claude.diff" && t.props.tab === name)) answerDiff(name, null);
  }
});

// ---------------- the editor, for the tools ----------------

function currentSelection(): Selection | null {
  const st = getState();
  const tab = st.tabs.find((t) => t.id === st.active);
  const view = activeEditor();
  if (!view || tab?.kind !== "file") return null;
  const { doc, selection } = view.state;
  const sel = selection.main;
  const at = (pos: number) => {
    const line = doc.lineAt(pos);
    return { line: line.number - 1, character: pos - line.from };
  };
  return { filePath: tab.path, text: view.state.sliceDoc(sel.from, sel.to), selection: { start: at(sel.from), end: at(sel.to), isEmpty: sel.empty } };
}

const editor: IdeEditor = {
  root: () => getState().root,
  selection: currentSelection,
  openEditors: () => {
    const st = getState();
    return st.tabs.flatMap((t) => (pathOnDisk(t) && t.kind === "file" ? [{ path: t.path, active: t.id === st.active, dirty: t.dirty, language: languageFor(t.path).id }] : []));
  },
  diagnostics: async () => {
    if (lspManager.resting) {
      await lspManager.wake();
      await new Promise((r) => setTimeout(r, 1500)); // they send what they found once they've read the files
    }
    return Object.values(getState().diagnostics).flat();
  },
  openFile: async (path, startText, endText) => {
    await openFile(path);
    if (!startText) return;
    const view = viewForPath(path);
    if (!view) return;
    const doc = view.state.doc.toString();
    const from = doc.indexOf(startText);
    if (from < 0) return;
    const endAt = endText ? doc.indexOf(endText, from) : -1;
    const to = endAt >= 0 ? endAt + endText!.length : from + startText.length;
    view.dispatch({ selection: { anchor: from, head: to }, scrollIntoView: true });
  },
  save: async (path) => {
    const tab = getState().tabs.find((t) => t.kind === "file" && t.path === path);
    if (!tab) return false;
    await saveTab(tab.id);
    return !getState().tabs.some((t) => t.id === tab.id && t.kind === "file" && t.dirty);
  },
  showDiff: (tabName, path, newText) =>
    new Promise((resolve) => {
      pending.get(tabName)?.resolve("closed");
      pending.set(tabName, { tabName, path, newText, resolve });
      openView("claude.diff", `Claude: ${basename(path)}`, { tab: tabName, path });
      diffListeners.forEach((l) => l());
    }),
  closeDiff: (tabName) => {
    // Claude closes it (you answered in its terminal): the pending call ends as TAB_CLOSED.
    const p = pending.get(tabName);
    if (p) {
      pending.delete(tabName);
      p.resolve("closed");
      diffListeners.forEach((l) => l());
    }
    return closeDiffTab(tabName);
  },
  closeAllDiffs: () => {
    let n = 0;
    for (const name of [...pending.keys()]) if (editor.closeDiff(name)) n++;
    for (const t of getState().tabs) if (t.kind === "view" && t.view === "claude.diff") (void closeTab(t.id), n++);
    return n;
  },
};

// ---------------- messages ----------------

let latest: Selection | null = null;

let installed = false;
export function installIde() {
  if (installed) return;
  installed = true;
  void listen<{ conn: number; kind: "open" | "message" | "close"; text?: string }>("claude-ide", async (e) => {
    const { conn, kind, text } = e.payload;
    if (kind === "open") conns.add(conn);
    if (kind === "close") {
      conns.delete(conn);
      connected = Math.min(connected, conns.size);
      changed();
      return;
    }
    if (kind !== "message" || !text) return;
    let msg: { id?: string | number; method?: string; params?: Record<string, unknown> };
    try {
      msg = JSON.parse(text);
    } catch {
      return;
    }
    const reply = await handleMessage(editor, msg, latest, () => {
      connected = conns.size;
      changed();
      sendSelection(); // so Claude knows where you are from the start
    });
    if (reply) void send(reply, conn);
  });

  // Tell Claude what's selected, a moment after it settles.
  let timer: ReturnType<typeof setTimeout> | undefined;
  let last = { active: getState().active, cursor: getState().cursor };
  subscribe(() => {
    const st = getState();
    if (st.active === last.active && st.cursor === last.cursor) return;
    last = { active: st.active, cursor: st.cursor };
    clearTimeout(timer);
    timer = setTimeout(sendSelection, 250);
  });

  // Listen as soon as a folder is open, and follow it when it changes: Claude
  // started here (--ide), and a `claude` run in any terminal in this folder
  // (its /ide command), can connect.
  let root = getState().root;
  if (root) void ensureIdeServer().catch(() => {});
  subscribe(() => {
    const next = getState().root;
    if (next && next !== root) void ensureIdeServer().catch(() => {});
    root = next;
  });
}

let lastSent = "";
function sendSelection() {
  if (!connected) return;
  const s = currentSelection();
  if (!s) return;
  latest = s;
  const msg = JSON.stringify(selectionChanged(s));
  if (msg === lastSent) return;
  lastSent = msg;
  void invoke("claude_ide_send", { conn: null, text: msg }).catch(() => {});
}

/** "Add Selection to Claude" when connected: Claude puts the reference in its prompt itself. Returns false when not connected. */
export function mentionSelection(path: string, fromLine: number, toLine: number): boolean {
  if (!connected) return false;
  void send(atMentioned(path, fromLine - 1, toLine - 1));
  return true;
}
