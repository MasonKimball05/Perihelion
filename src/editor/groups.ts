// Editor groups: the editor area split into side-by-side columns, each with
// its own tabs and its own active tab (⌘\ splits, ⌘1/⌘2/⌘3 focus one).
//
// The store keeps the flat `tabs` list and `active` id that the rest of Perihelion
// already reads, plus `groups` (which tab ids sit in which column, in order)
// and `activeGroup`. `reconcile` runs after every store update and keeps the
// two views consistent, so old code that only touches `tabs`/`active` keeps
// working: a new tab lands in the active group, a removed tab leaves its
// group (whose next tab takes over), an emptied group disappears, and setting
// `active` to a tab in another group focuses that group.
//
// Everything here is pure (no store, no React), so it's unit-tested.

export interface EditorGroup {
  id: string;
  /** Tab ids, in tab-bar order. */
  tabs: string[];
  active: string | null;
  /** Relative width (flex-grow); splitting halves the source group's. */
  size: number;
}

export interface GroupSlice {
  tabs: { id: string; pinned?: boolean }[];
  active: string | null;
  groups: EditorGroup[];
  activeGroup: string;
}

let nextGroup = 1;
export const newGroupId = () => `g${nextGroup++}`;
/** Keeps generated ids clear of ones read back from a saved session. */
export function seenGroupId(id: string) {
  const n = Number(id.slice(1));
  if (Number.isFinite(n) && n >= nextGroup) nextGroup = n + 1;
}

export const EMPTY_GROUP: EditorGroup = { id: "g0", tabs: [], active: null, size: 1 };

const sameList = (a: string[], b: string[]) => a.length === b.length && a.every((x, i) => x === b[i]);

/**
 * Makes `groups`/`activeGroup`/`active` agree with `tabs` after an update.
 * `activeSet` says the update assigned `active` itself (someone focused a tab),
 * as opposed to it being left over from before.
 */
export function reconcile(prev: GroupSlice, next: GroupSlice, activeSet: boolean): Pick<GroupSlice, "groups" | "activeGroup" | "active"> {
  const ids = new Set(next.tabs.map((t) => t.id));
  const pinned = new Set(next.tabs.filter((t) => t.pinned).map((t) => t.id));
  const placed = new Set<string>();
  let groups = next.groups.map((g) => {
    const tabs = g.tabs.filter((id) => ids.has(id) && !placed.has(id) && (placed.add(id), true));
    let active = g.active;
    if (active === null || !tabs.includes(active)) {
      // Like closing a browser tab: the one to its right takes over, else the one to its left.
      const before = prev.groups.find((p) => p.id === g.id)?.tabs ?? g.tabs;
      const at = active === null ? -1 : before.indexOf(active);
      const survivors = before.slice(at + 1).filter((id) => tabs.includes(id));
      active = at >= 0 ? (survivors[0] ?? [...before.slice(0, at)].reverse().find((id) => tabs.includes(id)) ?? null) : (tabs[tabs.length - 1] ?? null);
    }
    return sameList(tabs, g.tabs) && active === g.active ? g : { ...g, tabs, active };
  });
  if (!groups.length) groups = [{ ...EMPTY_GROUP, id: newGroupId() }];
  let activeGroup = groups.some((g) => g.id === next.activeGroup) ? next.activeGroup : null;

  // Tabs nobody placed (openFile and friends just append to `tabs`) join the active group.
  const orphans = next.tabs.filter((t) => !placed.has(t.id)).map((t) => t.id);
  if (orphans.length) {
    const target = activeGroup ?? groups[0].id;
    groups = groups.map((g) => (g.id === target ? { ...g, tabs: [...g.tabs, ...orphans], active: g.active ?? orphans[orphans.length - 1] } : g));
  }

  // Pinned tabs come first, whatever was dragged where.
  groups = groups.map((g) => {
    const tabs = [...g.tabs.filter((id) => pinned.has(id)), ...g.tabs.filter((id) => !pinned.has(id))];
    return sameList(tabs, g.tabs) ? g : { ...g, tabs };
  });

  // An emptied group closes (unless it's the last one); its neighbour takes focus.
  if (groups.length > 1 && groups.some((g) => !g.tabs.length)) {
    const order = next.groups.map((g) => g.id);
    const kept = groups.filter((g) => g.tabs.length);
    groups = kept.length ? kept : [groups[0]];
    if (activeGroup && !groups.some((g) => g.id === activeGroup)) {
      const at = order.indexOf(activeGroup);
      activeGroup =
        order.slice(0, at).reverse().find((id) => groups.some((g) => g.id === id)) ??
        order.slice(at + 1).find((id) => groups.some((g) => g.id === id)) ??
        null;
    }
  }
  activeGroup ??= groups[0].id;

  // Focusing a tab focuses its group.
  if (activeSet && next.active !== null) {
    const owner = groups.find((g) => g.tabs.includes(next.active!));
    if (owner) {
      activeGroup = owner.id;
      if (owner.active !== next.active) groups = groups.map((g) => (g === owner ? { ...g, active: next.active } : g));
    }
  }

  const unchanged = groups.length === next.groups.length && groups.every((g, i) => g === next.groups[i]);
  const focused = groups.find((g) => g.id === activeGroup)!;
  return { groups: unchanged ? next.groups : groups, activeGroup, active: focused.active };
}

/** Moves a tab into another group (at `index`, default the end) and focuses it there. */
export function moveTab(groups: EditorGroup[], tabId: string, to: string, index?: number): EditorGroup[] {
  const from = groups.find((g) => g.tabs.includes(tabId));
  if (!from || !groups.some((g) => g.id === to)) return groups;
  return groups.map((g) => {
    let tabs = g.tabs;
    if (g.id === from.id) tabs = tabs.filter((id) => id !== tabId);
    if (g.id === to) {
      // Dropping onto your own group re-orders: account for the gap the tab left.
      const fix = g.id === from.id && index !== undefined && g.tabs.indexOf(tabId) < index ? -1 : 0;
      const at = Math.max(0, Math.min((index ?? tabs.length) + fix, tabs.length));
      tabs = [...tabs.slice(0, at), tabId, ...tabs.slice(at)];
      return { ...g, tabs, active: tabId };
    }
    // If the moved tab was active here, reconcile picks its neighbour.
    return { ...g, tabs };
  });
}

/** Puts one tab where another was, so a preview changes in place. */
export function replaceTab(groups: EditorGroup[], oldId: string, newId: string): EditorGroup[] {
  return groups.map((g) =>
    g.tabs.includes(oldId) ? { ...g, tabs: g.tabs.map((id) => (id === oldId ? newId : id)), active: g.active === oldId ? newId : g.active } : g,
  );
}

/** Inserts a new group holding one tab right after `after`, splitting its width. */
export function splitAfter(groups: EditorGroup[], after: string, tabId: string): { groups: EditorGroup[]; id: string } {
  const id = newGroupId();
  const i = groups.findIndex((g) => g.id === after);
  const src = groups[i];
  const half = (src?.size ?? 1) / 2;
  const out = groups.map((g) => (g.id === after ? { ...g, size: half } : g));
  out.splice(i + 1, 0, { id, tabs: [tabId], active: tabId, size: half || 1 });
  return { groups: out, id };
}

/** Resizes two neighbouring groups by `delta` (in the same units as `size`), keeping each above `min`. */
export function resizePair(groups: EditorGroup[], left: number, delta: number, min = 0.15): EditorGroup[] {
  const a = groups[left];
  const b = groups[left + 1];
  if (!a || !b) return groups;
  const d = Math.max(min - a.size, Math.min(b.size - min, delta));
  return groups.map((g, i) => (i === left ? { ...g, size: a.size + d } : i === left + 1 ? { ...g, size: b.size - d } : g));
}

/** The common prefix/suffix diff of two texts: replacing one span keeps cursors and scroll outside it in place. */
export function minimalChange(a: string, b: string): { from: number; to: number; insert: string } | null {
  if (a === b) return null;
  let start = 0;
  const max = Math.min(a.length, b.length);
  while (start < max && a.charCodeAt(start) === b.charCodeAt(start)) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a.charCodeAt(endA - 1) === b.charCodeAt(endB - 1)) {
    endA--;
    endB--;
  }
  return { from: start, to: endA, insert: b.slice(start, endB) };
}
