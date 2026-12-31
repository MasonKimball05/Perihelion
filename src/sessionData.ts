// What a workspace session looks like on disk (~/.perihelion/sessions/<folder>-<hash>.json),
// and the pure conversions to and from the store. session.ts does the I/O.
//
// Tabs are saved by what they show (a path, or a view id + props), never by
// tab id: ids are per page load. Positions are document offsets: the cursor
// (anchor/head) and the first visible character (top), so a restored editor
// scrolls to the same line whatever the font size.

import { basename, isLocalPath } from "./api";
import { isUntitled } from "./editor/untitled";
import type { EditorGroup } from "./editor/groups";
import type { State, Tab } from "./store";

export interface Position {
  anchor: number;
  head: number;
  /** Offset of the first line in view. */
  top: number;
}

export type SavedTab =
  | ({ kind: "file"; path: string; preview?: true; pinned?: true } & Partial<Position>)
  | { kind: "view"; view: string; title: string; props: Record<string, string>; pinned?: true };

export interface SavedGroup {
  tabs: SavedTab[];
  /** Index into tabs of the group's active tab. */
  active: number;
  size: number;
}

export interface SavedTerminal {
  cwd: string;
  title: string;
  /** Side by side with the one before it. */
  beside?: boolean;
}

export interface SessionData {
  version: 1;
  folder: string;
  groups: SavedGroup[];
  activeGroup: number;
  sidebar: string;
  sidebarVisible: boolean;
  panel: string;
  panelVisible: boolean;
  layout: State["layout"];
  terminals: SavedTerminal[];
  activeTerminal: number;
  /** Modules' own state, by part id (sessionParts.ts). */
  parts: Record<string, unknown>;
}

type SessionState = Pick<State, "tabs" | "groups" | "activeGroup" | "sidebar" | "sidebarVisible" | "panel" | "panelVisible" | "layout">;

export function serializeSession(
  s: SessionState,
  folder: string,
  positionOf: (tabId: string) => Position | undefined,
  terminals: SavedTerminal[] = [],
  activeTerminal = 0,
  parts: Record<string, unknown> = {},
): SessionData {
  const byId = new Map(s.tabs.map((t) => [t.id, t]));
  const groups: SavedGroup[] = [];
  let activeGroup = 0;
  for (const g of s.groups) {
    const tabs: SavedTab[] = [];
    let active = 0;
    for (const id of g.tabs) {
      const t = byId.get(id);
      // An unsaved new file comes back from its crash backup, or not at all.
      if (!t || (t.kind === "file" && isUntitled(t.path))) continue;
      if (id === g.active) active = tabs.length;
      const pinned = t.pinned ? { pinned: true as const } : {};
      tabs.push(t.kind === "file" ? { kind: "file", path: t.path, ...pinned, ...(t.preview ? { preview: true as const } : {}), ...positionOf(id) } : { kind: "view", view: t.view, title: t.title, props: t.props, ...pinned });
    }
    if (!tabs.length) continue;
    if (g.id === s.activeGroup) activeGroup = groups.length;
    groups.push({ tabs, active, size: g.size });
  }
  return {
    version: 1,
    folder,
    groups,
    activeGroup,
    sidebar: s.sidebar,
    sidebarVisible: s.sidebarVisible,
    panel: s.panel,
    panelVisible: s.panelVisible,
    layout: { ...s.layout },
    terminals,
    activeTerminal,
    parts,
  };
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const num = (v: unknown, fallback: number) => (typeof v === "number" && Number.isFinite(v) ? v : fallback);
const str = (v: unknown, fallback: string) => (typeof v === "string" ? v : fallback);
const bool = (v: unknown, fallback: boolean) => (typeof v === "boolean" ? v : fallback);

function parseTab(v: unknown): SavedTab | null {
  if (!isObj(v)) return null;
  if (v.kind === "file" && typeof v.path === "string" && isLocalPath(v.path)) {
    const t: SavedTab = { kind: "file", path: v.path };
    if (v.preview === true) t.preview = true;
    if (v.pinned === true) t.pinned = true;
    for (const k of ["anchor", "head", "top"] as const) if (typeof v[k] === "number" && v[k] >= 0) t[k] = Math.floor(v[k] as number);
    return t;
  }
  if (v.kind === "view" && typeof v.view === "string") {
    const props: Record<string, string> = {};
    if (isObj(v.props)) for (const [k, p] of Object.entries(v.props)) if (typeof p === "string") props[k] = p;
    return { kind: "view", view: v.view, title: str(v.title, v.view), props, ...(v.pinned === true ? { pinned: true } : {}) };
  }
  return null;
}

/**
 * Reads a saved session, dropping anything malformed rather than failing:
 * a hand-edited or older file should restore what it can. Returns null if
 * it isn't a session for `folder` at all.
 */
export function parseSession(text: string, folder: string): SessionData | null {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isObj(raw) || raw.version !== 1 || raw.folder !== folder) return null;
  const groups: SavedGroup[] = (Array.isArray(raw.groups) ? raw.groups : [])
    .filter(isObj)
    .map((g) => {
      const tabs = (Array.isArray(g.tabs) ? g.tabs : []).map(parseTab).filter((t): t is SavedTab => t !== null);
      return { tabs, active: Math.min(Math.max(0, Math.floor(num(g.active, 0))), Math.max(0, tabs.length - 1)), size: Math.max(0.05, num(g.size, 1)) };
    })
    .filter((g) => g.tabs.length);
  const layout = isObj(raw.layout) ? raw.layout : {};
  const terminals = (Array.isArray(raw.terminals) ? raw.terminals : [])
    .filter(isObj)
    .filter((t) => typeof t.cwd === "string" && isLocalPath(t.cwd))
    .map((t) => ({ cwd: t.cwd as string, title: str(t.title, basename(t.cwd as string)), ...(t.beside === true ? { beside: true } : {}) }));
  return {
    version: 1,
    folder,
    groups,
    activeGroup: Math.min(Math.max(0, Math.floor(num(raw.activeGroup, 0))), Math.max(0, groups.length - 1)),
    sidebar: str(raw.sidebar, "explorer"),
    sidebarVisible: bool(raw.sidebarVisible, true),
    panel: str(raw.panel, "terminal"),
    panelVisible: bool(raw.panelVisible, false),
    layout: {
      sidebarWidth: Math.min(700, Math.max(160, num(layout.sidebarWidth, 260))),
      panelHeight: Math.min(900, Math.max(80, num(layout.panelHeight, 260))),
    },
    terminals,
    activeTerminal: Math.max(0, Math.floor(num(raw.activeTerminal, 0))),
    parts: isObj(raw.parts) ? raw.parts : {},
  };
}

/** Turns a saved session back into tabs and groups (with fresh ids) plus where each editor was. */
export function sessionToState(
  d: SessionData,
  newTabId: () => string,
  newGroupId: () => string,
  keep: (t: SavedTab) => boolean = () => true,
): { patch: Partial<State>; positions: Map<string, Partial<Position>> } {
  const tabs: Tab[] = [];
  const groups: EditorGroup[] = [];
  const positions = new Map<string, Partial<Position>>();
  let activeGroup: string | null = null;
  d.groups.forEach((g, gi) => {
    const ids: string[] = [];
    let active: string | null = null;
    g.tabs.forEach((t, ti) => {
      if (!keep(t)) return;
      const id = newTabId();
      if (t.kind === "file") {
        tabs.push({ id, kind: "file", path: t.path, title: basename(t.path), dirty: false, readOnly: false, ...(t.preview ? { preview: true } : {}), ...(t.pinned ? { pinned: true } : {}) });
        const { anchor, head, top } = t;
        positions.set(id, { anchor, head, top });
      } else tabs.push({ id, kind: "view", view: t.view, title: t.title, props: t.props, ...(t.pinned ? { pinned: true } : {}) });
      ids.push(id);
      if (ti === g.active || active === null) active = id;
    });
    if (!ids.length) return;
    const id = newGroupId();
    if (gi === d.activeGroup || activeGroup === null) activeGroup = id;
    groups.push({ id, tabs: ids, active, size: g.size });
  });
  const patch: Partial<State> = {
    sidebar: d.sidebar,
    sidebarVisible: d.sidebarVisible,
    panel: d.panel,
    panelVisible: d.panelVisible,
    layout: d.layout,
  };
  if (groups.length) Object.assign(patch, { tabs, groups, activeGroup: activeGroup! });
  return { patch, positions };
}
