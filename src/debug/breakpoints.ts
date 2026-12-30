// Breakpoints: the source of truth for where they are, per file, remembered
// per workspace in its session file (a session part, see sessionParts.ts).
// The editor draws them (editorBreakpoints.ts) and the debug session sends
// them to the adapter (session.ts).

import { useSyncExternalStore } from "react";
import { isLocalPath } from "../api";
import { sessionPartChanged } from "../sessionParts";

export interface Breakpoint {
  /** 1-based. */
  line: number;
  enabled: boolean;
  /** Only stop when this expression is true. */
  condition?: string;
  /** A logpoint: print this (with {expressions}) instead of stopping. */
  logMessage?: string;
  /** Set by the adapter once a session is running: false = couldn't be placed. */
  verified?: boolean;
  message?: string;
}

let byPath = new Map<string, Breakpoint[]>();
const listeners = new Set<(path: string | null) => void>();
const notify = (path: string | null) => listeners.forEach((f) => f(path));

/** Runs `f(path)` when a file's breakpoints change (`null` = all of them). */
export function onBreakpointsChange(f: (path: string | null) => void) {
  listeners.add(f);
  return () => listeners.delete(f);
}

let version = 0;
const subscribe = (f: () => void) => onBreakpointsChange(() => f());
const snapshot = () => version;
/** Re-renders a component when any breakpoint changes. */
export const useBreakpointsVersion = () => useSyncExternalStore(subscribe, snapshot);

export const breakpointsFor = (path: string) => byPath.get(path) ?? [];
export const allBreakpoints = () => [...byPath.entries()].filter(([, l]) => l.length);

function save() {
  version++;
  sessionPartChanged();
}

/** What goes in the session file: no adapter verdicts, those are per run. */
export function snapshotBreakpoints(): Record<string, Breakpoint[]> {
  return Object.fromEntries([...byPath].map(([p, l]) => [p, l.map(({ verified: _v, message: _m, ...b }) => b)]));
}

/** Reads breakpoints back from a session file, dropping anything malformed. */
export function parseBreakpoints(raw: unknown): Map<string, Breakpoint[]> {
  const out = new Map<string, Breakpoint[]>();
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return out;
  for (const [path, list] of Object.entries(raw)) {
    if (!isLocalPath(path) || !Array.isArray(list)) continue;
    const clean = list
      .filter((b): b is Record<string, unknown> => typeof b === "object" && b !== null && Number.isInteger(b.line) && (b.line as number) >= 1)
      .map((b) => ({
        line: b.line as number,
        enabled: b.enabled !== false,
        ...(typeof b.condition === "string" && b.condition ? { condition: b.condition } : {}),
        ...(typeof b.logMessage === "string" && b.logMessage ? { logMessage: b.logMessage } : {}),
      }));
    if (clean.length) out.set(path, clean);
  }
  return out;
}

/**
 * Loads a workspace's breakpoints (the session part restore). Folders from
 * before breakpoints moved into session files still have them in
 * localStorage; those are read once and saved the new way from then on.
 */
export function loadBreakpoints(saved: unknown, folder: string) {
  let raw = saved;
  if (raw === undefined) {
    try {
      raw = JSON.parse(localStorage.getItem(`perihelion.breakpoints:${folder}`) ?? "{}");
    } catch {
      raw = {};
    }
  }
  byPath = parseBreakpoints(raw);
  version++;
  notify(null);
  if (saved === undefined && byPath.size) sessionPartChanged();
}

/** Replaces a file's breakpoints (sorted, one per line). */
export function setBreakpoints(path: string, list: Breakpoint[], quiet = false) {
  const seen = new Set<number>();
  const clean = [...list].sort((a, b) => a.line - b.line).filter((b) => b.line >= 1 && !seen.has(b.line) && seen.add(b.line));
  if (clean.length) byPath.set(path, clean);
  else byPath.delete(path);
  save();
  if (!quiet) notify(path);
}

export function toggleBreakpoint(path: string, line: number) {
  const list = breakpointsFor(path);
  setBreakpoints(path, list.some((b) => b.line === line) ? list.filter((b) => b.line !== line) : [...list, { line, enabled: true }]);
}

export function updateBreakpoint(path: string, line: number, patch: Partial<Breakpoint>) {
  setBreakpoints(
    path,
    breakpointsFor(path).map((b) => (b.line === line ? { ...b, ...patch } : b)),
  );
}

/** The editor moved lines around (typing above a breakpoint): follow them. */
export function moveBreakpoints(path: string, lines: number[]) {
  const old = breakpointsFor(path);
  if (old.length !== lines.length || old.every((b, i) => b.line === lines[i])) return;
  setBreakpoints(
    path,
    old.map((b, i) => ({ ...b, line: lines[i] })),
    true, // the editor already shows them where they are
  );
}

/** Files moved: their breakpoints move with them. */
export function repathBreakpoints(where: (path: string) => string) {
  if (![...byPath.keys()].some((p) => where(p) !== p)) return;
  byPath = new Map([...byPath].map(([p, l]) => [where(p), l]));
  save();
  notify(null);
}

/** The adapter's verdict per breakpoint, in the order they were sent. */
export function markVerified(path: string, results: { verified: boolean; line?: number; message?: string }[]) {
  const sent = breakpointsFor(path).filter((b) => b.enabled);
  sent.forEach((b, i) => {
    const r = results[i];
    if (r) Object.assign(b, { verified: r.verified, message: r.message });
  });
  version++;
  notify(path);
}

export function clearVerification() {
  for (const l of byPath.values()) for (const b of l) delete b.verified;
  version++;
  notify(null);
}

export function removeAll() {
  byPath = new Map();
  save();
  notify(null);
}
