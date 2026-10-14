// Workspace actions: opening folders and files, saving, closing tabs.
// UI components call these; they update the store and talk to Rust.

import { ask, open as openDialog } from "@tauri-apps/plugin-dialog";
import { emit } from "@tauri-apps/api/event";
import * as api from "./api";
import { basename } from "./api";
import { activeTab, getState, toast, update, type Tab } from "./store";
import { editors, revealPosition } from "./editor/registry";
import { applySettingsToCss, parseSettings, SETTINGS_TEMPLATE } from "./settings";
import { lspManager } from "./lsp/manager";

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
  return typeof picked === "string" ? picked : null;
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
  if (!(await closeAllTabs())) return;
  await lspManager.stopAll();
  remember(path);
  update((s) => ({ root: path, tabs: [], active: null, diagnostics: {}, lsp: {}, fsVersion: s.fsVersion + 1 }));
  document.title = `${basename(path)} — Loom`;
  await refreshGit();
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

export interface Reveal {
  line: number; // 1-based
  col?: number; // 1-based
  /** Select this many characters from the position (search results). */
  length?: number;
}

export async function openFile(path: string, reveal?: Reveal) {
  const existing = getState().tabs.find((t) => t.kind === "file" && t.path === path);
  if (existing) {
    update({ active: existing.id });
    if (reveal) revealPosition(existing.id, reveal);
    return;
  }
  const tab: Tab = { id: `t${nextTabId++}`, kind: "file", path, title: basename(path), dirty: false, readOnly: false };
  pendingReveal.set(tab.id, reveal);
  update((s) => ({ tabs: [...s.tabs, tab], active: tab.id }));
}

/** Where to put the cursor once a newly opened file's editor has mounted. */
export const pendingReveal = new Map<string, Reveal | undefined>();

/** Opens a non-file tab provided by a module (or focuses it if it's already open). */
export function openView(view: string, title: string, props: Record<string, string> = {}) {
  const key = JSON.stringify(props);
  const existing = getState().tabs.find((t) => t.kind === "view" && t.view === view && JSON.stringify(t.props) === key);
  if (existing) return update({ active: existing.id });
  const tab: Tab = { id: `t${nextTabId++}`, kind: "view", view, title, props };
  update((s) => ({ tabs: [...s.tabs, tab], active: tab.id }));
}

export function setTab(id: string, patch: Partial<Extract<Tab, { kind: "file" }>>) {
  update((s) => ({ tabs: s.tabs.map((t) => (t.id === id && t.kind === "file" ? { ...t, ...patch } : t)) }));
}

export async function saveTab(id = getState().active) {
  const tab = getState().tabs.find((t) => t.id === id);
  const view = id ? editors.get(id) : undefined;
  if (!tab || tab.kind !== "file" || !view) return;
  if (tab.readOnly) return toast("This file is read-only in Loom.", "error");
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
    await api.writeFile(tab.path, text);
    setTab(tab.id, { dirty: false });
    lspManager.didSave(tab.path, text);
    if (tab.path === settingsPath()) await broadcastSettingsChanged();
    if (tab.path === userCssPath()) await loadUserCss();
    refreshGit();
  } catch (e) {
    toast(`Couldn't save ${tab.title}: ${e}`, "error");
  }
}

export async function saveAll() {
  for (const t of getState().tabs) if (t.kind === "file" && t.dirty) await saveTab(t.id);
}

/** Returns false if the user cancelled because of unsaved changes. */
export async function closeTab(id = getState().active): Promise<boolean> {
  const s = getState();
  const tab = s.tabs.find((t) => t.id === id);
  if (!tab) return true;
  if (tab.kind === "file" && tab.dirty) {
    const discard = await ask(`${tab.title} has unsaved changes. Close it anyway and lose them?`, {
      title: "Unsaved changes",
      kind: "warning",
      okLabel: "Discard changes",
      cancelLabel: "Keep editing",
    });
    if (!discard) return false;
  }
  const idx = s.tabs.findIndex((t) => t.id === id);
  const tabs = s.tabs.filter((t) => t.id !== id);
  const active = s.active === id ? (tabs[idx] ?? tabs[idx - 1] ?? null)?.id ?? null : s.active;
  update({ tabs, active });
  return true;
}

export async function closeAllTabs(): Promise<boolean> {
  for (const t of [...getState().tabs]) if (!(await closeTab(t.id))) return false;
  return true;
}

export function cycleTab(step: 1 | -1) {
  const { tabs, active } = getState();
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
