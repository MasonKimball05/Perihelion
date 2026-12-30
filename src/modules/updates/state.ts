// Where Perihelion's own update stands. src-tauri/src/updates.rs does the work and
// keeps the state, once for all windows; this mirrors it and says it in words.

import { useSyncExternalStore } from "react";
import { invoke } from "@tauri-apps/api/core";

export interface Found {
  version: string;
  build: number;
  size: number;
  notes: string;
}

export interface Status {
  phase: "idle" | "checking" | "current" | "available" | "blocked" | "unavailable" | "downloading" | "ready" | "failed";
  found: Found | null;
  reason: string;
  percent: number;
  step: string;
  onQuit: boolean;
}

export interface Info {
  /** "" when Perihelion runs from its source. */
  version: string;
  /** 0 for a copy built on this computer. */
  build: number;
  before: string;
  updated: boolean;
  seenVersion: string;
  seen: string[];
}

interface UpdateState {
  status: Status;
  info: Info;
}

const IDLE: Status = { phase: "idle", found: null, reason: "", percent: 0, step: "", onQuit: false };
let state: UpdateState = { status: IDLE, info: { version: "", build: 0, before: "", updated: false, seenVersion: "", seen: [] } };
const listeners = new Set<() => void>();

export const getUpdates = () => state;
export function setUpdates(patch: Partial<UpdateState>) {
  state = { ...state, ...patch };
  listeners.forEach((f) => f());
}
export function useUpdates(): UpdateState {
  return useSyncExternalStore((f) => (listeners.add(f), () => listeners.delete(f)), getUpdates);
}

export const act = {
  check: (manual: boolean, fetch = false) => void invoke("update_check", { manual, fetch }).catch(console.error),
  start: (onQuit: boolean) => void invoke("update_start", { onQuit }).catch(console.error),
  cancel: () => void invoke("update_cancel").catch(console.error),
  discard: () => void invoke("update_discard").catch(console.error),
  skip: () => invoke("update_skip").catch(console.error),
  restart: () => void invoke("update_restart").catch(console.error),
  closing: (ok: boolean) => void invoke("update_closing", { ok }).catch(console.error),
};

export function markSeen(version: string, area: string) {
  const { info } = state;
  const seen = info.seenVersion === version ? info.seen : [];
  if (seen.includes(area)) return;
  setUpdates({ info: { ...info, seenVersion: version, seen: [...seen, area] } });
  void invoke("update_seen", { version, area }).catch(console.error);
}

export function thisVersion(info: Info): string {
  if (!info.version) return "Perihelion, running from its source";
  return info.build ? `Perihelion ${info.version} (build ${info.build})` : `Perihelion ${info.version}, built on this computer`;
}

export function megabytes(size: number): string {
  return size ? `${Math.max(0.1, size / 1_000_000).toFixed(1)} MB` : "";
}

/** The status bar's words; "" when there's nothing to say. */
export function brief(s: Status): string {
  if (s.phase === "available") return "Update available";
  if (s.phase === "downloading") return `Updating ${s.percent}%`;
  if (s.phase === "ready") return "Update ready";
  if (s.phase === "failed") return "Update failed";
  return "";
}

/** The update page's heading. */
export function headline({ status: s, info }: UpdateState): string {
  const v = s.found?.version;
  switch (s.phase) {
    case "checking": return "Checking for updates…";
    case "current": return "Perihelion is up to date";
    case "available": return info.build ? `Perihelion ${v} is ready to install` : `The latest release is Perihelion ${v}`;
    case "blocked": return `Perihelion ${v} is out, but can't be installed`;
    case "unavailable": return "Couldn't check for updates";
    case "downloading": return `Getting Perihelion ${v}`;
    case "ready": return s.onQuit ? `Perihelion ${v} goes in when you quit` : `Restarting into Perihelion ${v}`;
    case "failed": return "The update didn't go in";
    default: return "Updates";
  }
}
