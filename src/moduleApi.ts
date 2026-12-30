// The module system. Everything you see in Perihelion (the explorer, search, the
// terminal, Repos, History) is a module that registers pieces into the shell:
//
//   sidebar views  – the panels behind the icons on the far left
//   panel views    – tabs in the bottom panel (Terminal, Problems)
//   tab views      – things that open as editor tabs but aren't files (Repos dashboard, History)
//   status items   – bits of the status bar
//   side panes     – a pane docked right of the editor (the Preview)
//   editor actions – buttons at the right end of a tab bar (Markdown's Open Preview)
//   commands       – via registerCommand (commands.ts)
//
// To add your own: make a folder in src/modules/, export a PerihelionModule, and
// list it in src/modules/index.ts. docs/MODULES.md walks through one.

import type { ComponentType } from "react";
import type { Tab } from "./store";
import { getState } from "./store";

export interface SidebarView {
  id: string;
  title: string;
  /** An SVG path (24×24 viewBox, stroked) for the activity-bar icon. */
  icon: string;
  order: number;
  component: ComponentType;
  /** Optional count on the icon (Source Control's number of changes). Renders null for none. */
  badge?: ComponentType;
}

export interface PanelView {
  id: string;
  title: string;
  order: number;
  component: ComponentType;
}

export type ViewTab = Extract<Tab, { kind: "view" }>;

export interface TabView {
  id: string;
  component: ComponentType<{ tab: ViewTab; active: boolean }>;
}

export interface StatusItem {
  id: string;
  align: "left" | "right";
  order: number;
  component: ComponentType;
}

/** Rendered right of the editor and panel; it sizes itself and returns null when hidden. */
export interface SidePane {
  id: string;
  order: number;
  component: ComponentType;
}

/**
 * A button at the right end of an editor group's tab bar, for that group's
 * active tab (VS Code's editor title actions). Clicking it focuses the group
 * and runs the command, so the command sees that tab as the active one.
 */
export interface EditorAction {
  id: string;
  order: number;
  /** An SVG path (24×24 viewBox, stroked), like a sidebar view's icon. */
  icon: string;
  /** The command it runs; its title and key make the tooltip. */
  command: string;
  /** Shown only when this is true for the group's active tab. */
  when: (tab: Tab) => boolean;
}

export interface PerihelionModule {
  id: string;
  name: string;
  description: string;
  /**
   * Called once at startup. Register views and commands here. If it returns a
   * promise, startup waits for it before showing the window (keep it quick).
   */
  activate(): void | Promise<void>;
}

export const registry = {
  sidebar: [] as SidebarView[],
  panels: [] as PanelView[],
  tabViews: new Map<string, TabView>(),
  status: [] as StatusItem[],
  sidePanes: [] as SidePane[],
  editorActions: [] as EditorAction[],
  modules: [] as PerihelionModule[],
};

/** Adds an item, replacing any earlier one with the same id (so re-registering is harmless). */
function upsert<T extends { id: string; order: number }>(list: T[], v: T) {
  const i = list.findIndex((x) => x.id === v.id);
  if (i >= 0) list[i] = v;
  else list.push(v);
  list.sort((a, b) => a.order - b.order);
}

export function registerSidebarView(v: SidebarView) {
  upsert(registry.sidebar, v);
}
export function registerPanel(v: PanelView) {
  upsert(registry.panels, v);
}
export function registerTabView(v: TabView) {
  registry.tabViews.set(v.id, v);
}
export function registerStatusItem(v: StatusItem) {
  upsert(registry.status, v);
}
export function registerSidePane(v: SidePane) {
  upsert(registry.sidePanes, v);
}

export function registerEditorAction(v: EditorAction) {
  upsert(registry.editorActions, v);
}

export async function activateModules(mods: PerihelionModule[]) {
  const off = new Set(getState().settings.disabledModules);
  const pending: Promise<void>[] = [];
  for (const m of mods) {
    if (registry.modules.some((x) => x.id === m.id)) continue;
    registry.modules.push(m);
    if (off.has(m.id)) continue;
    try {
      const p = m.activate();
      if (p) pending.push(p.catch((e) => console.error(`Module ${m.id} failed to start`, e)));
    } catch (e) {
      console.error(`Module ${m.id} failed to start`, e);
    }
  }
  await Promise.all(pending);
}
