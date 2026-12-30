// Session restore: reopening a folder brings back its tabs (in their editor
// groups, with cursors and scroll positions), the sidebar and panel as you
// left them, and its terminals (fresh shells in the same folders; commands
// aren't re-run). The format and the pure conversions are in sessionData.ts;
// the files live in ~/.perihelion/sessions/ (src-tauri/src/sessions.rs).
//
// Saved shortly after anything relevant changes, every 15 s (terminals can
// `cd` without telling anyone), and when the window closes.

import { getCurrentWindow } from "@tauri-apps/api/window";
import { EditorSelection } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import * as api from "./api";
import { restoreBackups } from "./backup";
import { getState, subscribe, update, type State } from "./store";
import { editors } from "./editor/registry";
import { newGroupId, seenGroupId } from "./editor/groups";
import { watchWorkspace } from "./editor/diskSync";
import { parseSession, serializeSession, sessionToState, type Position } from "./sessionData";
import { restoreTerminals, terminalControl } from "./modules/terminal/TerminalPanel";
import { newTabId } from "./workspace";
import { installUnsaved, mayLeave } from "./unsaved";
import { onSessionPartChange, restoreParts, snapshotParts } from "./sessionParts";

/** Where restored editors should put their cursor and scroll once they mount. */
const pendingPosition = new Map<string, Partial<Position>>();
/** Each editor's first visible offset, recorded while it's on screen (a hidden editor can't be measured). */
const lastTop = new Map<string, number>();

let suspended = true; // until a folder has been opened (and restored)
let timer: ReturnType<typeof setTimeout> | undefined;
const lastWritten = new Map<string, string>();

function positionOf(tabId: string): Position | undefined {
  const pending = pendingPosition.get(tabId);
  const view = editors.get(tabId);
  if (!view) return pending && { anchor: pending.anchor ?? 0, head: pending.head ?? 0, top: pending.top ?? 0 };
  const sel = view.state.selection.main;
  return { anchor: sel.anchor, head: sel.head, top: pending?.top ?? lastTop.get(tabId) ?? 0 };
}

export async function saveSession() {
  const root = getState().root;
  if (suspended || !root) return;
  const terms = await terminalControl.snapshot();
  if (suspended || getState().root !== root) return; // the folder changed while we asked
  const data = serializeSession(getState(), root, positionOf, terms.list, terms.current, snapshotParts());
  const json = JSON.stringify(data);
  if (json === lastWritten.get(root)) return;
  lastWritten.set(root, json);
  await api.sessionSave(root, json).catch((e) => console.warn(`Couldn't save the session: ${e}`));
}

export function scheduleSessionSave() {
  if (suspended) return;
  clearTimeout(timer);
  timer = setTimeout(() => void saveSession(), 500);
}

/** Saves the folder being left and pauses saving; returns a function that resumes (if opening is cancelled). */
export async function beforeFolderChange(): Promise<() => void> {
  clearTimeout(timer);
  await saveSession();
  const was = suspended;
  suspended = true;
  return () => {
    suspended = was;
  };
}

export async function afterFolderOpen(root: string) {
  pendingPosition.clear();
  lastTop.clear();
  await watchWorkspace(root);
  const text = await api.sessionLoad(root).catch(() => null);
  const data = text ? parseSession(text, root) : null;
  if (data) {
    // A file that's gone since isn't worth a tab that only says "Couldn't open".
    const exists = new Set<string>();
    await Promise.all(
      data.groups.flatMap((g) => g.tabs).map((t) => (t.kind === "file" ? api.readFile(t.path).then(() => exists.add(t.path), () => {}) : null)),
    );
    const { patch, positions } = sessionToState(data, newTabId, newGroupId, (t) => t.kind === "view" || exists.has(t.path));
    patch.groups?.forEach((g) => seenGroupId(g.id));
    for (const [id, p] of positions) pendingPosition.set(id, p);
    update(patch);
    if (data.panelVisible && data.terminals.length) restoreTerminals(data.terminals, data.activeTerminal);
    lastWritten.set(root, JSON.stringify(data));
  }
  await restoreBackups(root);
  restoreParts(data?.parts, root);
  suspended = false;
}

/** One tab is taking another's place (editor/follow.ts): it starts where the old one was. */
export function keepPosition(from: string, to: string) {
  const p = positionOf(from);
  if (p) pendingPosition.set(to, p);
}

/** Called by FileEditor once a tab's view exists: put the cursor back. */
export function restoreSelection(tabId: string, view: EditorView) {
  const p = pendingPosition.get(tabId);
  if (!p) return;
  const len = view.state.doc.length;
  const clamp = (n: number | undefined) => Math.min(Math.max(0, n ?? 0), len);
  view.dispatch({ selection: EditorSelection.single(clamp(p.anchor), clamp(p.head)) });
}

/** Called by FileEditor when a tab becomes visible: scroll where it was (only possible once it has a size). */
export function restoreScroll(tabId: string, view: EditorView) {
  const p = pendingPosition.get(tabId);
  if (!p) return;
  pendingPosition.delete(tabId);
  const top = Math.min(Math.max(0, p.top ?? 0), view.state.doc.length);
  if (top > 0) view.dispatch({ effects: EditorView.scrollIntoView(top, { y: "start" }) });
  lastTop.set(tabId, top);
}

/** Called by FileEditor on scroll. */
export function recordScroll(tabId: string, view: EditorView) {
  if (pendingPosition.get(tabId)?.top !== undefined) return; // not restored yet
  lastTop.set(tabId, view.lineBlockAtHeight(view.scrollDOM.scrollTop).from);
  scheduleSessionSave();
}

export function forgetTab(tabId: string) {
  pendingPosition.delete(tabId);
  lastTop.delete(tabId);
}

let installed = false;
/** Hooks saving to store changes, a timer and the window closing. Call once at startup. */
export function installSessionSaving() {
  if (installed) return;
  installed = true;
  const keys: (keyof State)[] = ["tabs", "groups", "activeGroup", "sidebar", "sidebarVisible", "panel", "panelVisible", "layout", "cursor"];
  let last = getState();
  subscribe(() => {
    const s = getState();
    if (keys.some((k) => s[k] !== last[k])) scheduleSessionSave();
    last = s;
  });
  onSessionPartChange(scheduleSessionSave);
  setInterval(() => void saveSession(), 15_000);
  getCurrentWindow()
    .onCloseRequested(async (event) => {
      if (!(await mayLeave("Close this window?"))) return event.preventDefault();
      clearTimeout(timer);
      await saveSession();
    })
    .catch(() => {});
  installUnsaved(saveSession);
  // Reload Window: no time to wait, but the request usually gets out.
  window.addEventListener("beforeunload", () => void saveSession());
}
