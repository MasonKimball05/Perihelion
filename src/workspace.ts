// Workspace actions: opening folders and files, saving, closing tabs.
// UI components call these; they update the store and talk to Rust.

import { ask, open as openDialog, save as saveDialog } from "@tauri-apps/plugin-dialog";
import { emit } from "@tauri-apps/api/event";
import * as api from "./api";
import { basename, dirname, joinPath } from "./api";
import { isRemote } from "./remote";
import { toWebPath } from "./platform";
import { activeTab, getState, toast, update, type Tab } from "./store";
import type { EditorView } from "@codemirror/view";
import { editors, revealPosition } from "./editor/registry";
import { minimalChange, replaceTab } from "./editor/groups";
import { isImage } from "./editor/imageFiles";
import { applySettingsToCss, parseSettings, SETTINGS_TEMPLATE, type Settings } from "./settings";
import {
  applyProjectSettings,
  describeHeld,
  parseProjectSettings,
  parseTrustStore,
  recordTrust,
  type ProjectSettingsInfo,
  type TrustStore,
} from "./projectSettings";
import { lspManager } from "./lsp/manager";
import { editorText, withLineEndings } from "./backupText";
import { styleOf } from "./editor/fileIndent";
import { asProjectWants } from "./editor/editorconfig";
import { diskTextOf, editorConfigChanged, forgetDiskText, inTurn, lookAtDisk, rememberDiskText } from "./editor/diskSync";
import { maySave } from "./editor/saveGuard";
import { swapTabs } from "./editor/follow";
import { isUntitled, untitledPath } from "./editor/untitled";
import { recordVersions } from "./history";
import { afterFolderOpen, beforeFolderChange } from "./session";
import { projectFiles, readProjectFile } from "./oldName";

const RECENTS_KEY = "perihelion.recentFolders";
let configDir = "";

export function settingsPath() {
  return `${configDir}/settings.json`;
}
/** Whether this is the open folder's .perihelion/settings.json. */
function isProjectSettings(path: string) {
  const { root } = getState();
  return !!root && projectFiles(root, "settings.json").includes(path);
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
 * Loads ~/.perihelion/settings.json (creating it the first time), the open folder's
 * .perihelion/settings.json on top of it, and ~/.perihelion/style.css.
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

/** Your settings with the open folder's .perihelion/settings.json on top (only its safe part until you trust it). */
async function withProjectSettings(mine: Settings): Promise<{ settings: Settings; project: ProjectSettingsInfo | null }> {
  const root = getState().root;
  // With your home folder open, its .perihelion/settings.json is your own file.
  if (!root || isProjectSettings(settingsPath())) return { settings: mine, project: null };
  const file = await readProjectFile(root, "settings.json", api.readFile);
  if (!file) return { settings: mine, project: null };
  const { path, text } = file;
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
 * .perihelion/settings.json holds back, showing each value exactly. The answer is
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
    `${basename(root)}/${project.path.slice(root.length + 1)} sets these, which let Perihelion run programs or change how it works:\n\n${describeHeld(project.held)}\n\n` +
      "Trust this folder only if you know what they do. Until then, Perihelion uses your own settings for them. If they change, Perihelion asks again.",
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

/** ~/.perihelion/style.css is injected last, so it can restyle anything in the UI. */
async function loadUserCss() {
  let css = "";
  try {
    css = (await api.readFile(userCssPath())).text;
  } catch {
    /* no user stylesheet: fine */
  }
  let el = document.getElementById("perihelion-user-css");
  if (!el) {
    el = document.createElement("style");
    el.id = "perihelion-user-css";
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
  closed = [];
  update((s) => ({ root: path, tabs: [], active: null, diagnostics: {}, lsp: {}, fsVersion: s.fsVersion + 1 }));
  document.title = `${basename(path)} — Perihelion`;
  // Its .perihelion/settings.json (if any) on top of yours.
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
  closed = [];
  update((s) => ({ root: null, tabs: [], active: null, diagnostics: {}, lsp: {}, git: { top: null, branch: null, changes: {} }, panelVisible: false, fsVersion: s.fsVersion + 1 }));
  document.title = "Perihelion";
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

/** Pins a tab (its group then keeps it in front, and closing the others leaves it), or unpins it. */
export function pinTab(id = getState().active) {
  keepTab(id);
  update((s) => ({ tabs: s.tabs.map((t) => (t.id === id ? { ...t, pinned: !t.pinned } : t)) }));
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

/** Gives an open view tab another title and other props. */
export function setViewProps(id: string, title: string, props: Record<string, string>) {
  update((s) => ({ tabs: s.tabs.map((t) => (t.id === id && t.kind === "view" ? { ...t, title, props } : t)) }));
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

/** `auto` is a save you didn't ask for (auto save): it never replaces or brings back anything. */
export async function saveTab(id = getState().active, how: { utf8?: boolean; auto?: boolean } = {}): Promise<void> {
  const tab = getState().tabs.find((t) => t.id === id);
  if (!tab || tab.kind !== "file" || !editors.has(tab.id)) return;
  if (isUntitled(tab.path)) return saveAs(tab.id);
  if (tab.readOnly) return toast("This file is read-only in Perihelion.", "error");
  await inTurn(tab.path, () => writeTab(tab.id, how));
}

async function writeTab(id: string, { utf8 = false, auto = false }): Promise<void> {
  const find = () => getState().tabs.find((t) => t.id === id);
  // What's there may be newer than what was opened, and nobody may have said so:
  // only the open folder is watched.
  const opened = find();
  if (opened?.kind === "file" && diskTextOf(opened.path) !== undefined) await lookAtDisk(opened.path);
  const tab = find();
  const view = editors.get(id);
  if (tab?.kind !== "file" || !view) return;
  const may = maySave(tab, auto);
  if (may === "ask") {
    update({ active: tab.id });
    return toast(`${tab.title} wasn't saved: it changed on disk. Choose which version to keep, above the text.`, "error");
  }
  if (may === "wait") return;
  for (const hook of beforeSave.values()) await hook(tab.path, view).catch((e) => console.warn("before-save hook failed:", e));
  const style = await styleOf(tab.path);
  let text = view.state.doc.toString();
  const tidy = asProjectWants(text, style, getState().settings.trimTrailingWhitespace);
  // Inside the editor too, so undo works and the view matches the file. Only
  // what differs, so the cursor stays where it is.
  const change = minimalChange(text, tidy);
  if (change) view.dispatch({ changes: change });
  text = tidy;
  const before = diskTextOf(tab.path);
  text = style.lineEnding ? text.replace(/\n/g, style.lineEnding) : withLineEndings(text, before);
  // Remembered first: the file watcher will report this write, and that's not news.
  rememberDiskText(tab.path, text);
  try {
    await api.writeFile(tab.path, text, utf8);
  } catch (e) {
    // The disk still has what it had, so that's what "unsaved" is measured against.
    if (before === undefined) forgetDiskText(tab.path);
    else rememberDiskText(tab.path, before);
    setPathTabs(tab.path, { dirty: before === undefined || view.state.doc.toString() !== editorText(before) });
    const encoded = /which has no “/.test(String(e));
    return toast(`Couldn't save ${tab.title}: ${e}`, "error", encoded ? { label: "Save as UTF-8", run: () => void saveTab(tab.id, { utf8: true }) } : undefined);
  }
  if (utf8) setPathTabs(tab.path, { encoding: undefined });
  try {
    // Local History: this version, and the one before if it's the file's first.
    void recordVersions([{ path: tab.path, text, ...(before !== undefined ? { before } : {}), source: "save" }]);
    // Typed while it was being written: that's still unsaved.
    setPathTabs(tab.path, { dirty: view.state.doc.toString() !== editorText(text), changedOnDisk: false, deleted: false });
    lspManager.didSave(tab.path, text);
    if (basename(tab.path) === ".editorconfig") editorConfigChanged();
    if (tab.path === settingsPath() || isProjectSettings(tab.path)) await broadcastSettingsChanged();
    if (tab.path === userCssPath()) await loadUserCss();
    refreshGit();
  } catch (e) {
    console.error(`After saving ${tab.path}:`, e);
  }
}

/** ⌘N: an empty file that gets its name when you save it. */
export function newFile() {
  const open = getState().tabs.flatMap((t) => (t.kind === "file" ? [t.path] : []));
  const path = untitledPath(open, crypto.randomUUID().slice(0, 8));
  const tab: Tab = { id: newTabId(), kind: "file", path, title: basename(path), dirty: false, readOnly: false };
  update((s) => ({ tabs: [...s.tabs, tab], active: tab.id }));
}

/** ⇧⌘S: saves the tab's text as another file and carries on in that one. */
export async function saveAs(id = getState().active): Promise<void> {
  const tab = getState().tabs.find((t) => t.id === id);
  const view = id ? editors.get(id) : undefined;
  if (!tab || tab.kind !== "file") return;
  if (!view || tab.readOnly) return toast("Perihelion can only save a copy of a text file.", "error");
  const { root } = getState();
  const isNew = isUntitled(tab.path);
  const folder = isNew || isRemote(tab.path) ? (root && !isRemote(root) ? root : null) : dirname(tab.path);
  const picked = await saveDialog({ title: "Save As", defaultPath: folder ? joinPath(folder, isNew ? `${tab.title}.txt` : tab.title) : tab.title });
  if (!picked) return;
  const path = toWebPath(picked);
  if (path === tab.path) return saveTab(tab.id);
  if (getState().tabs.some((t) => t.kind === "file" && t.path === path)) return toast(`${basename(path)} is open in another tab. Close it first, or pick another name.`, "error");
  const text = withLineEndings(view.state.doc.toString(), diskTextOf(tab.path));
  const replaced = await api.readFile(path).then((f) => (f.readOnly ? undefined : f.text), () => undefined);
  try {
    await api.writeFile(path, text, true);
  } catch (e) {
    return toast(`Couldn't save ${basename(path)}: ${e}`, "error");
  }
  rememberDiskText(path, text);
  if (root && path.startsWith(root + "/")) void recordVersions([{ path, text, ...(replaced !== undefined ? { before: replaced } : {}), source: "save" }]);
  // A new file is this one now, in every group; another file's own tabs elsewhere stay with it.
  const ids = getState().tabs.flatMap((t) => (t.id === tab.id || (isNew && t.kind === "file" && t.path === tab.path) ? [t.id] : []));
  const dirty = view.state.doc.toString() !== editorText(text); // typed while it was being written
  await swapTabs(ids.map((i) => ({ id: i, path, patch: { dirty, changedOnDisk: false, preview: false, encoding: undefined } })));
  bumpFs();
  void refreshGit();
}

export async function saveAll() {
  // A file open in two groups is saved once (the first save cleans both tabs).
  for (const { id } of getState().tabs) {
    const t = getState().tabs.find((x) => x.id === id);
    if (t?.kind === "file" && t.dirty) await saveTab(t.id);
  }
}

/** Files closed in this folder, newest last, for Reopen Closed Tab. */
let closed: { path: string; line: number; col: number }[] = [];
/** Files moved: reopening one opens it where it is now. */
export const repathClosed = (where: (path: string) => string) => void (closed = closed.map((c) => ({ ...c, path: where(c.path) })));

/** ⇧⌘T: the last closed file again, with the cursor where it was. */
export async function reopenClosed() {
  for (let c = closed.pop(); c; c = closed.pop()) {
    const { path, line, col } = c;
    if (getState().tabs.some((t) => t.kind === "file" && t.path === path)) continue;
    if (!isImage(path) && !(await api.readFile(path).then(() => true, () => false))) continue; // deleted since
    return openFile(path, { line, col });
  }
  toast("There are no closed files to reopen.");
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
  if (tab.kind === "file" && !isUntitled(tab.path)) {
    const state = editors.get(tab.id)?.state;
    const line = state?.doc.lineAt(state.selection.main.head);
    closed.push({ path: tab.path, line: line?.number ?? 1, col: state && line ? state.selection.main.head - line.from + 1 : 1 });
    if (closed.length > 30) closed.shift();
  }
  // Its group picks the next tab (and closes if this was its last): see editor/groups.ts.
  update((st) => ({ tabs: st.tabs.filter((t) => t.id !== id) }));
  return true;
}

export async function closeAllTabs(): Promise<boolean> {
  for (const t of [...getState().tabs]) if (!(await closeTab(t.id))) return false;
  return true;
}

/** ⇧⌘W: every tab but the pinned ones. */
export async function closeUnpinned() {
  for (const t of [...getState().tabs]) if (!t.pinned && !(await closeTab(t.id))) return;
}

/** ⌘W: a pinned tab stays until you say so. */
export async function closeActiveTab() {
  const t = activeTab();
  if (t?.pinned) return toast(`${t.title} is pinned.`, "info", { label: "Unpin and Close", run: () => void (pinTab(t.id), closeTab(t.id)) });
  await closeTab();
}

export function cycleTab(step: 1 | -1) {
  const { active } = getState();
  const tabs = activeGroupTabs();
  if (!tabs.length) return;
  const i = tabs.findIndex((t) => t.id === active);
  update({ active: tabs[(i + step + tabs.length) % tabs.length].id });
}

/** Null for a new file that has no place on disk yet. */
export function activeFilePath(): string | null {
  const t = activeTab();
  return t?.kind === "file" && !isUntitled(t.path) ? t.path : null;
}

export function bumpFs() {
  update((s) => ({ fsVersion: s.fsVersion + 1 }));
  refreshGit();
}
