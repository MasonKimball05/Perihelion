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
import { replaceTab } from "./editor/groups";
import { applySettingsToCss, parseSettings, SETTINGS_TEMPLATE, type Settings } from "./settings";
import {
  applyProjectSettings,
  describeHeld,
  parseProjectSettings,
  parseTrustStore,
  PROJECT_SETTINGS_FILE,
  recordTrust,
  type ProjectSettingsInfo,
  type TrustStore,
} from "./projectSettings";
import { lspManager } from "./lsp/manager";
import { editorText, withLineEndings } from "./backupText";
import { diskTextOf, rememberDiskText } from "./editor/diskSync";
import { recordVersions } from "./history";
import { afterFolderOpen, beforeFolderChange } from "./session";

const RECENTS_KEY = "loom.recentFolders";
let configDir = "";

export function settingsPath() {
  return `${configDir}/settings.json`;
}
/** The open folder's .loom/settings.json (null with no folder open). */
export function projectSettingsPath(root = getState().root) {
  return root ? `${root}/${PROJECT_SETTINGS_FILE}` : null;
}
/** Which folders you trusted to set commands (projectSettings.ts). Outside any project, so a repo can't write it. */
function trustPath() {
  return `${configDir}/trusted-folders.json`;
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

const remember = (folder: string) => setRecents([folder, ...recentFolders().filter((f) => f !== folder)].slice(0, 10));
/** Takes a folder off the recent list. The folder itself isn't touched. */
export const forgetFolder = (folder: string) => setRecents(recentFolders().filter((f) => f !== folder));

function setRecents(list: string[]) {
  try {
    localStorage.setItem(RECENTS_KEY, JSON.stringify(list));
  } catch {
    /* not critical */
  }
}

/**
 * Loads ~/.loom/settings.json (creating it the first time), the open folder's
 * .loom/settings.json on top of it, and ~/.loom/style.css.
 */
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
  let mine: Settings;
  try {
    mine = parseSettings(text);
  } catch (e) {
    update({ settingsError: String(e) });
    toast(`settings.json: ${e}`, "error");
    await loadUserCss();
    return;
  }
  const { settings, project } = await withProjectSettings(mine);
  update({ settings, settingsError: null, projectSettings: project });
  applySettingsToCss(settings);
  await loadUserCss();
  if (project?.trust === "ask") void offerTrust(false);
}

async function readTrustStore(): Promise<TrustStore> {
  try {
    return parseTrustStore((await api.readFile(trustPath())).text);
  } catch {
    return {};
  }
}

/** Your settings with the open folder's .loom/settings.json on top (only its safe part until you trust it). */
async function withProjectSettings(mine: Settings): Promise<{ settings: Settings; project: ProjectSettingsInfo | null }> {
  const root = getState().root;
  const path = projectSettingsPath(root);
  // With your home folder open, its .loom/settings.json is your own file.
  if (!root || !path || path === settingsPath()) return { settings: mine, project: null };
  let text: string;
  try {
    text = (await api.readFile(path)).text;
  } catch {
    return { settings: mine, project: null };
  }
  try {
    const { settings, info } = applyProjectSettings(mine, parseProjectSettings(text), await readTrustStore(), root);
    return { settings, project: { ...info, path, error: null } };
  } catch (e) {
    return { settings: mine, project: { path, fromProject: [], held: [], fingerprint: "", trust: "none", error: String(e) } };
  }
}

/** Held-back values already asked about in this window, so a reload doesn't ask twice. */
const offered = new Set<string>();

/**
 * Asks whether to trust the open folder with the settings its
 * .loom/settings.json holds back, showing each value exactly. The answer is
 * remembered (trusted-folders.json) until those values change. `again` asks
 * even if this window already did (Settings → Review).
 */
export async function offerTrust(again = true) {
  const root = getState().root;
  const project = getState().projectSettings;
  if (!root || !project?.fingerprint) return;
  const key = `${root}\n${project.fingerprint}`;
  if (offered.has(key) && !again) return;
  offered.add(key);
  const yes = await ask(
    `${basename(root)}/${PROJECT_SETTINGS_FILE} sets these, which let Loom run programs or change how it works:\n\n${describeHeld(project.held)}\n\n` +
      "Trust this folder only if you know what they do. Until then, Loom uses your own settings for them. If they change, Loom asks again.",
    { title: "Trust this folder's settings?", kind: "warning", okLabel: "Trust and apply", cancelLabel: "Keep them off" },
  );
  await setFolderTrust(yes);
}

/** Records your answer for the open folder's current held-back values, and reloads settings everywhere. */
export async function setFolderTrust(trusted: boolean) {
  const root = getState().root;
  const project = getState().projectSettings;
  if (!root || !project) return;
  const store = recordTrust(await readTrustStore(), root, project.fingerprint, trusted);
  try {
    await api.writeFile(trustPath(), JSON.stringify(store, null, 2) + "\n");
  } catch (e) {
    return toast(`Couldn't save trusted-folders.json: ${e}`, "error");
  }
  // Other windows with this folder open pick it up too.
  await broadcastSettingsChanged();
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
  // Its .loom/settings.json (if any) on top of yours.
  await loadSettings();
  await refreshGit();
  // Watch it for changes, and bring back its tabs and layout from last time.
  await afterFolderOpen(path);
}

/** Back to the home screen. The folder's tabs and layout return when you open it again. */
export async function closeFolder() {
  if (!getState().root) return;
  const resume = await beforeFolderChange();
  if (!(await closeAllTabs())) return resume();
  await lspManager.stopAll();
  await api.watchStop();
  update((s) => ({ root: null, tabs: [], active: null, diagnostics: {}, lsp: {}, git: { top: null, branch: null, changes: {} }, panelVisible: false, fsVersion: s.fsVersion + 1 }));
  document.title = "Loom";
  await loadSettings(); // without the folder's own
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

/** Makes a preview tab an ordinary one. */
export function keepTab(id = getState().active) {
  const t = getState().tabs.find((x) => x.id === id);
  if (t?.kind === "file" && t.preview) setTab(t.id, { preview: false });
}

/**
 * Opens a file, or focuses its tab. `preview` is for looking around (a click in
 * the explorer or in search results): it reuses the group's one preview tab.
 * Any other way of opening a file keeps its tab.
 */
export async function openFile(path: string, reveal?: Reveal, { preview = false } = {}) {
  // Like VS Code: a file opens in the focused group, even if another group has it too.
  const existing = activeGroupTabs().find((t) => t.kind === "file" && t.path === path);
  if (existing) {
    update({ active: existing.id });
    if (!preview) keepTab(existing.id);
    // Not mounted yet (a restored tab): reveal once its editor exists.
    if (reveal) editors.has(existing.id) ? revealPosition(existing.id, reveal) : pendingReveal.set(existing.id, reveal);
    return;
  }
  const tab: Tab = { id: newTabId(), kind: "file", path, title: basename(path), dirty: false, readOnly: false };
  pendingReveal.set(tab.id, reveal);
  if (preview && getState().settings.previewTabs) {
    tab.preview = true;
    const old = activeGroupTabs().find((t) => t.kind === "file" && t.preview && !t.dirty);
    if (old) return update((s) => ({ tabs: s.tabs.map((t) => (t === old ? tab : t)), groups: replaceTab(s.groups, old.id, tab.id), active: tab.id }));
  }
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
    const before = diskTextOf(tab.path);
    text = withLineEndings(text, before);
    rememberDiskText(tab.path, text);
    await api.writeFile(tab.path, text);
    // Local History: this version, and the one before if it's the file's first.
    void recordVersions([{ path: tab.path, text, ...(before !== undefined ? { before } : {}), source: "save" }]);
    // Typed while it was being written: that's still unsaved.
    setPathTabs(tab.path, { dirty: view.state.doc.toString() !== editorText(text), changedOnDisk: false, deleted: false });
    lspManager.didSave(tab.path, text);
    if (tab.path === settingsPath() || tab.path === projectSettingsPath()) await broadcastSettingsChanged();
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
