// The whole app's UI state in one plain object, plus a React hook to read it.
//
// No Redux/Zustand: `update()` replaces the state object and tells every
// subscribed component to re-render, and `useStore(selector)` re-renders a
// component only when the slice it selected changes. Read store.ts + one
// component and you've seen the entire state-management story.

import { useSyncExternalStore } from "react";
import type { Settings } from "./settings";
import { DEFAULT_SETTINGS } from "./settings";
import type { ProjectSettingsInfo } from "./projectSettings";
import { EMPTY_GROUP, reconcile, type EditorGroup } from "./editor/groups";

export type Tab =
  | {
      id: string;
      kind: "file";
      path: string;
      title: string;
      dirty: boolean;
      readOnly: boolean;
      note?: string;
      /** What the file is written in, when that isn't UTF-8. */
      encoding?: string;
      /** The file is gone from disk (the tab stays, struck through). */
      deleted?: boolean;
      /** A quick look: the next file you preview takes its place, unless you edit or keep it. */
      preview?: boolean;
      /** It changed on disk while this tab had unsaved edits: ask which to keep. */
      changedOnDisk?: boolean;
      pinned?: boolean;
    }
  | { id: string; kind: "view"; view: string; title: string; props: Record<string, string>; pinned?: boolean };

export interface Diagnostic {
  path: string;
  line: number; // 1-based
  col: number; // 1-based
  severity: "error" | "warning" | "info" | "hint";
  message: string;
  source?: string;
}

export interface WorkspaceGit {
  top: string | null;
  branch: string | null;
  changes: Record<string, string>;
}

export interface State {
  root: string | null;
  /** Every open tab, in every editor group. */
  tabs: Tab[];
  /** The focused tab: the active tab of the active group. */
  active: string | null;
  /** Side-by-side editor columns (see editor/groups.ts). Kept in step with `tabs`/`active`. */
  groups: EditorGroup[];
  activeGroup: string;
  /** Sidebar width and bottom-panel height, in px. */
  layout: { sidebarWidth: number; panelHeight: number };
  sidebar: string; // id of the visible sidebar view
  sidebarVisible: boolean;
  panel: string; // id of the visible bottom-panel view
  panelVisible: boolean;
  palette: null | { mode: "commands" | "files" | "line" | "pick"; initial?: string };
  git: WorkspaceGit;
  settings: Settings;
  settingsError: string | null;
  /** The open folder's .perihelion/settings.json, if it has one (see projectSettings.ts). */
  projectSettings: ProjectSettingsInfo | null;
  /** A theme being previewed in the picker (not saved yet). */
  themePreview: string | null;
  /** Diagnostics per file path, as the language servers last reported them. */
  diagnostics: Record<string, Diagnostic[]>;
  /** Per language: "starting" | "ready" | an error message. */
  lsp: Record<string, string>;
  cursor: { line: number; col: number } | null;
  /** Bumped to make the explorer re-read folders it has open. */
  fsVersion: number;
  toast: { text: string; tone: "info" | "error"; at: number; action?: { label: string; run: () => void } } | null;
  /** An Umbra that can open folders is installed (umbra.ts). */
  umbra: boolean;
  /** A command waiting to run in a new terminal tab (see runInTerminal). */
  terminalRequest: (TerminalRun & { at: number }) | null;
}

let state: State = {
  root: null,
  tabs: [],
  active: null,
  groups: [EMPTY_GROUP],
  activeGroup: EMPTY_GROUP.id,
  layout: { sidebarWidth: 260, panelHeight: 260 },
  sidebar: "explorer",
  sidebarVisible: true,
  panel: "terminal",
  panelVisible: false,
  palette: null,
  git: { top: null, branch: null, changes: {} },
  settings: DEFAULT_SETTINGS,
  settingsError: null,
  projectSettings: null,
  themePreview: null,
  diagnostics: {},
  lsp: {},
  cursor: null,
  fsVersion: 0,
  toast: null,
  umbra: false,
  terminalRequest: null,
};

const listeners = new Set<() => void>();

export function getState(): State {
  return state;
}

/** Shallow-merges a patch (or the result of a function of the old state). */
export function update(patch: Partial<State> | ((s: State) => Partial<State>)) {
  const p = typeof patch === "function" ? patch(state) : patch;
  const prev = state;
  state = { ...state, ...p };
  if ("tabs" in p || "active" in p || "groups" in p || "activeGroup" in p) state = { ...state, ...reconcile(prev, state, "active" in p) };
  listeners.forEach((l) => l());
}

export function subscribe(l: () => void) {
  listeners.add(l);
  return () => listeners.delete(l);
}

export function useStore<T>(select: (s: State) => T): T {
  return useSyncExternalStore(subscribe, () => select(state));
}

export function toast(text: string, tone: "info" | "error" = "info", action?: { label: string; run: () => void }) {
  update({ toast: { text, tone, at: Date.now(), action } });
}

export const activeTab = (s: State = state) => s.tabs.find((t) => t.id === s.active) ?? null;

export interface TerminalRun {
  command: string;
  /** Tab title; defaults to the command's first word. */
  title?: string;
  cwd?: string;
  env?: Record<string, string>;
  /**
   * Runs with the same key share one tab: running again stops the old
   * process (Ctrl-C) and replaces the tab. Used by run configurations.
   */
  key?: string;
}

/** Opens a terminal tab and types `command` into it (it runs, like pressing Enter). */
export function runInTerminal(command: string | TerminalRun) {
  const run = typeof command === "string" ? { command } : command;
  update({ terminalRequest: { ...run, at: Date.now() }, panel: "terminal", panelVisible: true });
}
