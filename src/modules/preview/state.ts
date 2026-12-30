// The Preview's state (one per window) and its Rust commands. The pane, the
// module's commands and the message handler all read and change this.

import { useSyncExternalStore } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { SearchHit } from "../../api";
import type { Candidate, PickedElement } from "./locate";
import type { Device } from "./url";

export interface ConsoleEntry {
  id: number;
  level: "log" | "info" | "warn" | "error" | "debug" | "network" | "perihelion";
  text: string;
  at: number;
  /** For "blocked" entries: a URL the user can open in their browser. */
  url?: string;
}

export interface Matches {
  element: PickedElement;
  candidates: Candidate[];
  /** Which candidate is open in the editor. */
  current: number;
}

export interface PreviewState {
  open: boolean;
  /** The page shown (or about to be). Empty until you pick a URL. */
  url: string;
  title: string;
  /** The native webview exists. */
  created: boolean;
  loading: boolean;
  /** Polling a server that isn't answering yet (starting, or restarting after a .py save). */
  waiting: string | null;
  device: Device;
  picking: boolean;
  autoReload: boolean;
  /** The page has its own hot reload (Vite, Next): leave JS/CSS saves to it. */
  hmr: boolean;
  drawer: "console" | "matches" | null;
  console: ConsoleEntry[];
  unseenErrors: number;
  matches: Matches | null;
  /** A dev-server URL spotted in a terminal. */
  suggested: string | null;
  /** Bumped to focus the address bar. */
  focusAddress: number;
}

const persisted = <T>(key: string, fallback: T): T => {
  try {
    const v = localStorage.getItem(`perihelion.preview.${key}`);
    return v === null ? fallback : (JSON.parse(v) as T);
  } catch {
    return fallback;
  }
};
export const persist = (key: string, value: unknown) => {
  try {
    localStorage.setItem(`perihelion.preview.${key}`, JSON.stringify(value));
  } catch {
    /* not critical */
  }
};

let state: PreviewState = {
  open: false,
  url: "",
  title: "",
  created: false,
  loading: false,
  waiting: null,
  device: persisted<Device>("device", "desktop"),
  picking: false,
  autoReload: persisted("autoReload", true),
  hmr: false,
  drawer: null,
  console: [],
  unseenErrors: 0,
  matches: null,
  suggested: null,
  focusAddress: 0,
};
const listeners = new Set<() => void>();

export const preview = () => state;
export function setPreview(patch: Partial<PreviewState> | ((s: PreviewState) => Partial<PreviewState>)) {
  state = { ...state, ...(typeof patch === "function" ? patch(state) : patch) };
  listeners.forEach((l) => l());
}
export const subscribePreview = (l: () => void) => (listeners.add(l), () => listeners.delete(l));
export function usePreview<T>(select: (s: PreviewState) => T): T {
  return useSyncExternalStore(subscribePreview, () => select(state));
}

const MAX_CONSOLE = 500;
let nextEntry = 1;
export function log(level: ConsoleEntry["level"], text: string, url?: string) {
  setPreview((s) => ({
    console: [...s.console.slice(-(MAX_CONSOLE - 1)), { id: nextEntry++, level, text, at: Date.now(), url }],
    unseenErrors: s.drawer === "console" || (level !== "error" && level !== "network") ? s.unseenErrors : s.unseenErrors + 1,
  }));
}

// ---------------- Rust (src-tauri/src/preview.rs) ----------------

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export const bridge = {
  open: (url: string, r: Rect) => invoke<void>("preview_open", { url, ...r }),
  bounds: (r: Rect, visible: boolean) => invoke<void>("preview_bounds", { ...r, visible }),
  control: (action: "reload" | "back" | "forward" | "picker-on" | "picker-off" | "devtools" | "focus" | "close") =>
    invoke<void>("preview_control", { action }),
  css: (file: string) => invoke<void>("preview_css", { file }),
  /** The server's HTTP status, or null if nothing answers. */
  ping: (url: string) => invoke<number | null>("preview_ping", { url }),
  search: (root: string, pattern: string) => invoke<{ hits: SearchHit[]; truncated: boolean }>("preview_search", { root, pattern }),
};
