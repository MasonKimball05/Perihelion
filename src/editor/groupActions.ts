// Commands on editor groups: split, focus, move a tab between groups.
// The pure list operations are in groups.ts; these apply them to the store.

import { activeTab, getState, update, type Tab } from "../store";
import { editors } from "./registry";
import { moveTab, splitAfter } from "./groups";
import { keepTab, newTabId, pendingReveal } from "../workspace";

const sameContent = (a: Tab, b: Tab) =>
  a.kind === "file" ? b.kind === "file" && a.path === b.path : b.kind === "view" && a.view === b.view && JSON.stringify(a.props) === JSON.stringify(b.props);

/** ⌘\: opens the active tab again in a new group to the right of its own. */
export function splitEditor() {
  const s = getState();
  const t = activeTab(s);
  if (!t) return;
  const copy: Tab = t.kind === "file" ? { ...t, id: newTabId(), changedOnDisk: false, preview: false, pinned: false } : { ...t, id: newTabId(), pinned: false };
  // The copy starts where you were in the original, not at the top.
  const view = editors.get(t.id);
  if (view) {
    const head = view.state.selection.main.head;
    const line = view.state.doc.lineAt(head);
    pendingReveal.set(copy.id, { line: line.number, col: head - line.from + 1 });
  }
  const { groups, id } = splitAfter(s.groups, s.activeGroup, copy.id);
  update({ tabs: [...s.tabs, copy], groups, activeGroup: id });
}

/** ⌘1/⌘2/⌘3: focuses a group (⌘2 with one group splits, like VS Code). */
export function focusGroup(index: number) {
  const s = getState();
  const g = s.groups[index];
  if (!g) {
    if (index === s.groups.length) splitEditor();
    return;
  }
  update({ activeGroup: g.id });
  if (g.active) editors.get(g.active)?.focus();
}

/**
 * Moves a tab into a group, at `index` (default: the end). If that group
 * already shows the same file or view, the moved tab just closes into it.
 */
export function moveTabTo(tabId: string, groupId: string, index?: number) {
  keepTab(tabId); // you placed it, so it stays
  const s = getState();
  const tab = s.tabs.find((t) => t.id === tabId);
  const target = s.groups.find((g) => g.id === groupId);
  if (!tab || !target) return;
  const dup = target.tabs.map((id) => s.tabs.find((t) => t.id === id)).find((t) => t && t.id !== tabId && sameContent(t, tab));
  if (dup) return update({ tabs: s.tabs.filter((t) => t.id !== tabId), active: dup.id });
  update({ groups: moveTab(s.groups, tabId, groupId, index), activeGroup: groupId });
}

/** Moves a tab into a brand-new group right of `afterGroup`. */
export function moveTabToNewGroup(tabId: string, afterGroup: string) {
  keepTab(tabId);
  const s = getState();
  const from = s.groups.find((g) => g.tabs.includes(tabId));
  if (!from || (from.id === afterGroup && from.tabs.length === 1)) return; // it would only move into itself
  const without = s.groups.map((g) => (g === from ? { ...g, tabs: g.tabs.filter((id) => id !== tabId) } : g));
  const { groups, id } = splitAfter(without, afterGroup, tabId);
  update({ groups, activeGroup: id });
}

/** ⌃⌘→ / ⌃⌘←: moves the active tab to the next or previous group (a new one past the right edge). */
export function moveActiveTab(step: 1 | -1) {
  const s = getState();
  const i = s.groups.findIndex((g) => g.id === s.activeGroup);
  const tab = s.active;
  if (!tab || i < 0) return;
  const target = s.groups[i + step];
  if (target) moveTabTo(tab, target.id);
  else if (step === 1) moveTabToNewGroup(tab, s.activeGroup);
}
