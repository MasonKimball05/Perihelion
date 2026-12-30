// The error list another app sent with a perihelion://errors link (Umbra, after a
// command failed). It shows above the problems in the Problems panel, and
// F4 / ⇧F4 step through it across files. The newest list replaces the last.
//
// The top half is pure (errorList.test.ts); the bottom keeps the current list.

import { useSyncExternalStore } from "react";

/** One place in the list, as Rust checked it (src-tauri/src/links.rs). */
export interface ErrorItem {
  path: string;
  line: number;
  col: number | null;
  message: string;
  kind: "error" | "warning";
}
export interface ErrorList {
  title: string;
  items: ErrorItem[];
}

/** Spells paths under `real` the way the window spells its folder, `shown` (it may be a symlink). */
export function respell(items: ErrorItem[], real: string, shown: string): ErrorItem[] {
  if (real === shown) return items;
  return items.map((i) => (i.path.startsWith(real + "/") ? { ...i, path: shown + i.path.slice(real.length) } : i));
}

/** By file, in the order they came. */
export function byFile(items: ErrorItem[]): { path: string; items: ErrorItem[] }[] {
  const files = new Map<string, ErrorItem[]>();
  for (const i of items) files.set(i.path, [...(files.get(i.path) ?? []), i]);
  return [...files].map(([path, items]) => ({ path, items }));
}

/** The next (previous) place, wrapping at the ends. `at` is -1 before the first step. */
export function stepIndex(at: number, dir: 1 | -1, count: number): number {
  if (at < 0) return dir === 1 ? 0 : count - 1;
  return (at + dir + count) % count;
}

/** The first error in the open folder, else the first anything there; -1 if they're all elsewhere. */
export function firstInside(items: ErrorItem[], root: string): number {
  const inside = (i: ErrorItem) => i.path.startsWith(root + "/");
  const error = items.findIndex((i) => inside(i) && i.kind === "error");
  return error >= 0 ? error : items.findIndex(inside);
}

export interface Shown extends ErrorList {
  /** The folder that was open when it came: the list goes away with it. */
  root: string;
  /** The place last opened, or -1. */
  at: number;
}

let shown: Shown | null = null;
const listeners = new Set<() => void>();
function set(next: Shown | null) {
  shown = next;
  listeners.forEach((l) => l());
}

export const errorList = () => shown;
export const clearErrorList = () => set(null);
export function setErrorList(list: ErrorList, root: string) {
  const items = byFile(list.items).flatMap((f) => f.items); // the order the panel shows
  set({ title: list.title, items, root, at: -1 });
}
export function setErrorAt(at: number) {
  if (shown) set({ ...shown, at });
}
export function useErrorList() {
  return useSyncExternalStore(
    (l) => (listeners.add(l), () => listeners.delete(l)),
    () => shown,
  );
}
