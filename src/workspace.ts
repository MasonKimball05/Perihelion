// Workspace actions: opening folders and files, saving, closing tabs.
// UI components call these; they update the store and talk to Rust.

import { ask, open as openDialog } from "@tauri-apps/plugin-dialog";
import { emit } from "@tauri-apps/api/event";
import * as api from "./api";
import { basename } from "./api";
import { toWebPath } from "./platform";
import { activeTab, getState, toast, update, type Tab } from "./store";
import type { EditorView } from "@codemirror/view";
import { editors, revealPosition } from "./editor/registry";
import { applySettingsToCss, parseSettings, SETTINGS_TEMPLATE } from "./settings";
import { lspManager } from "./lsp/manager";
import { rememberDiskText } from "./editor/diskSync";
import { afterFolderOpen, beforeFolderChange } from "./session";

const RECENTS_KEY = "loom.recentFolders";
let configDir = "";

export function settingsPath() {
  return `${configDir}/settings.json`;
}
export function userCssPath() {
  return `${configDir}/style.css`;
}

export function recentFolders(): string[] {
  try {
    return JSON.parse(localStorage.getItem(RECENTS_KEY) ?? "[]");
  } catch {
    return [];
  }
}

function remember(folder: string) {
  const list = [folder, ...recentFolders().filter((f) => f !== folder)].slice(0, 10);
  try {
    localStorage.setItem(RECENTS_KEY, JSON.stringify(list));
  } catch {
    /* not critical */
  }
}

/** Loads ~/.loom/settings.json (creating it the first time) and ~/.loom/style.css. */
export async function loadSettings(dir?: string) {
  if (dir) configDir = dir;
  let text: string;
  try {
    text = (await api.readFile(settingsPath())).text;
  } catch {
    await api.createPath(configDir, true).catch(() => {});
    await api.writeFile(settingsPath(), SETTINGS_TEMPLATE);
    text = SETTINGS_TEMPLATE;
  }
  try {
    const settings = parseSettings(text);
    update({ settings, settingsError: null });
    applySettingsToCss(settings);
  } catch (e) {
    update({ settingsError: String(e) });
    toast(`settings.json: ${e}`, "error");
  }
  await loadUserCss();
}

/** ~/.loom/style.css is injected last, so it can restyle anything in the UI. */
async function loadUserCss() {
  let css = "";
  try {
    css = (await api.readFile(userCssPath())).text;
  } catch {
    /* no user stylesheet: fine */
  }
  let el = document.getElementById("loom-user-css");
  if (!el) {
    el = document.createElement("style");
    el.id = "loom-user-css";
    document.head.appendChild(el);
  }
  el.textContent = css;
}

async function pickFolder(): Promise<string | null> {
  const picked = await openDialog({ directory: true, multiple: false, title: "Open Folder" });
  return typeof picked === "string" ? toWebPath(picked) : null;
}

/** Opens a folder in a new window (asking which one if none is given). */
export async function openFolderInNewWindow(path?: string) {
  const folder = path ?? (await pickFolder());
  if (folder) {
    remember(folder);
    await api.openWindow(folder);
  }
}

/** Tells every window (this one included) to re-read settings.json. */
export function broadcastSettingsChanged() {
  return emit("settings-changed");
}

export async function openFolder(path?: string) {
  if (!path) {
    const picked = await pickFolder();
    if (!picked) return;
    path = picked;
  }
  // Remember how this folder looked (tabs, layout…) before closing it.
  const resume = await beforeFolderChange();
  if (!(await closeAllTabs())) return resume();
  await lspManager.stopAll();
  remember(path);
  update((s) => ({ root: path, tabs: [], active: null, diagnostics: {}, lsp: {}, fsVersion: s.fsVersion + 1 }));
  document.title = `${basename(path)} — Loom`;
  await refreshGit();
  // Watch it for changes, and bring back its tabs and layout from last time.
  await afterFolderOpen(path);
}

export async function refreshGit() {
  const root = getState().root;
  if (!root) return;
  try {
    update({ git: await api.workspaceGit(root) });
  } catch {
    update({ git: { top: null, branch: null, changes: {} } });
  }
}

let nextTabId = 1;
export const newTabId = () => `t${nextTabId++}`;

/** The tabs of the focused editor group, in order. */
function activeGroupTabs(): Tab[] {
  const s = getState();
  const ids = s.groups.find((g) => g.id === s.activeGroup)?.tabs ?? [];
  return ids.map((id) => s.tabs.find((t) => t.id === id)).filter((t): t is Tab => !!t);
}

export interface Reveal {
  line: number; // 1-based
  col?: number; // 1-based
  /** Select this many characters from the position (search results). */
  length?: number;
}

export async function openFile(path: string, reveal?: Reveal) {
  // Like VS Code: a file opens in the focused group, even if another group has it too.
  const existing = activeGroupTabs().find((t) => t.kind === "file" && t.path === path);
  if (existing) {
    update({ active: existing.id });
    // Not mounted yet (a restored tab): reveal once its editor exists.
    if (reveal) editors.has(existing.id) ? revealPosition(existing.id, reveal) : pendingReveal.set(existing.id, reveal);
    return;
  }
  const tab: Tab = { id: newTabId(), kind: "file", path, title: basename(path), dirty: false, readOnly: false };
  pendingReveal.set(tab.id, reveal);
  update((s) => ({ tabs: [...s.tabs, tab], active: tab.id }));
}

/** Where to put the cursor once a newly opened file's editor has mounted. */
export const pendingReveal = new Map<string, Reveal | undefined>();

/** Opens a non-file tab provided by a module (or focuses it if it's already open). */
export function openView(view: string, title: string, props: Record<string, string> = {}) {
  const key = JSON.stringify(props);
  const existing = activeGroupTabs().find((t) => t.kind === "view" && t.view === view && JSON.stringify(t.props) === key);
  if (existing) return update({ active: existing.id });
  const tab: Tab = { id: newTabId(), kind: "view", view, title, props };
  update((s) => ({ tabs: [...s.tabs, tab], active: tab.id }));
}

export function setTab(id: string, patch: Partial<Extract<Tab, { kind: "file" }>>) {
  update((s) => ({ tabs: s.tabs.map((t) => (t.id === id && t.kind === "file" ? { ...t, ...patch } : t)) }));
}

/** Patches every tab showing `path` (a file open in two groups is one document). */
export function setPathTabs(path: string, patch: Partial<Extract<Tab, { kind: "file" }>>) {
  const hit = (t: Tab) => t.kind === "file" && t.path === path && Object.entries(patch).some(([k, v]) => t[k as keyof Tab] !== v);
  if (!getState().tabs.some(hit)) return; // nothing to change: don't wake every subscriber
  update((s) => ({ tabs: s.tabs.map((t) => (hit(t) ? ({ ...t, ...patch } as Tab) : t)) }));
}

/**
 * Runs before a file is written, in order, and may edit the view (format on
 * save is one: see src/modules/refactor). A hook that throws doesn't stop the save.
 */
export type BeforeSave = (path: string, view: EditorView) => Promise<void>;
const beforeSave = new Map<string, BeforeSave>();
export function registerBeforeSave(id: string, hook: BeforeSave) {
  beforeSave.set(id, hook);
}

/**
 * ⌘S for something other than the active tab, e.g. a peek's editor when it
 * has focus. A handler returns true if it saved (or handled) it.
 */
const saveHandlers = new Set<() => boolean | Promise<boolean>>();
export function registerSaveHandler(f: () => boolean | Promise<boolean>) {
  saveHandlers.add(f);
  return () => void saveHandlers.delete(f);
}

/** ⌘S: whatever has focus, else the active tab. */
export async function saveFocused() {
  for (const f of saveHandlers) if (await f()) return;
  await saveTab();
}

export async function saveTab(id = getState().active) {
  const tab = getState().tabs.find((t) => t.id === id);
  const view = id ? editors.get(id) : undefined;
  if (!tab || tab.kind !== "file" || !view) return;
  if (tab.readOnly) return toast("This file is read-only in Loom.", "error");
  for (const hook of beforeSave.values()) await hook(tab.path, view).catch((e) => console.warn("before-save hook failed:", e));
  let text = view.state.doc.toString();
  if (getState().settings.trimTrailingWhitespace) {
    const trimmed = text.replace(/[ \t]+$/gm, "");
    if (trimmed !== text) {
      // Apply the trim inside the editor too, so undo works and the view matches the file.
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: trimmed } });
      text = trimmed;
    }
  }
  try {
    // Remembered first: the file watcher will report this write, and that's not news.
    rememberDiskText(tab.path, text);
    await api.writeFile(tab.path, text);
    setPathTabs(tab.path, { dirty: false, changedOnDisk: false, deleted: false });
    lspManager.didSave(tab.path, text);
    if (tab.path === settingsPath()) await broadcastSettingsChanged();
    if (tab.path === userCssPath()) await loadUserCss();
    refreshGit();
  } catch (e) {
    toast(`Couldn't save ${tab.title}: ${e}`, "error");
  }
}

export async function saveAll() {
  // A file open in two groups is saved once (the first save cleans both tabs).
  for (const { id } of getState().tabs) {
    const t = getState().tabs.find((x) => x.id === id);
    if (t?.kind === "file" && t.dirty) await saveTab(t.id);
  }
}

/** Returns false if the user cancelled because of unsaved changes. */
export async function closeTab(id = getState().active): Promise<boolean> {
  const s = getState();
  const tab = s.tabs.find((t) => t.id === id);
  if (!tab) return true;
  // Unsaved edits live on in another group's view of the same file, if there is one.
  const twin = tab.kind === "file" && s.tabs.some((t) => t.id !== id && t.kind === "file" && t.path === tab.path);
  if (tab.kind === "file" && tab.dirty && !twin) {
    const discard = await ask(`${tab.title} has unsaved changes. Close it anyway and lose them?`, {
      title: "Unsaved changes",
      kind: "warning",
      okLabel: "Discard changes",
      cancelLabel: "Keep editing",
    });
    if (!discard) return false;
  }
  // Its group picks the next tab (and closes if this was its last): see editor/groups.ts.
  update((st) => ({ tabs: st.tabs.filter((t) => t.id !== id) }));
  return true;
}

export async function closeAllTabs(): Promise<boolean> {
  for (const t of [...getState().tabs]) if (!(await closeTab(t.id))) return false;
  return true;
}

export function cycleTab(step: 1 | -1) {
  const { active } = getState();
  const tabs = activeGroupTabs();
  if (!tabs.length) return;
  const i = tabs.findIndex((t) => t.id === active);
  update({ active: tabs[(i + step + tabs.length) % tabs.length].id });
}

export function activeFilePath(): string | null {
  const t = activeTab();
  return t?.kind === "file" ? t.path : null;
}

export function bumpFs() {
  update((s) => ({ fsVersion: s.fsVersion + 1 }));
  refreshGit();
}
