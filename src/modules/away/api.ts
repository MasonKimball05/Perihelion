// The Away queue on the PC's Homebase (internal/away there): coding tasks the
// local model does while you're away, reviewed and fixed by Claude Code.
// src-tauri/src/remote.rs (away_call) is the HTTP, limited to these routes.

import { invoke } from "@tauri-apps/api/core";
import { remoteSettings } from "../../remote";

export type Mode = "off" | "on" | "idle";
export type Status = "queued" | "running" | "done" | "needs-you" | "failed" | "accepted" | "discarded" | "cancelled";
export type Action = "cancel" | "retry" | "accept" | "discard" | "delete";

export interface Round {
  who: "qwen" | "tests" | "check" | "review" | "claude-fix" | string;
  verdict?: string;
  notes?: string;
  seconds: number;
  commit?: string;
}

export interface Task {
  id: string;
  project: string;
  text: string;
  status: Status;
  stage?: string;
  branch?: string;
  base?: string;
  verdict?: "pass" | "fixed" | "fail" | "";
  notes?: string;
  rounds: Round[] | null;
  error?: string;
  changed: number;
  pushed?: boolean;
  created: string;
  started?: string;
  finished?: string;
}

export interface AwayState {
  mode: Mode;
  idleMinutes: number;
  /** null: the idle reporter isn't running on the PC. */
  idleSeconds: number | null;
  running?: string;
  /** Why Away switched itself off (the local model broke), until the mode is set again. */
  stopped?: string;
  tasks: Task[];
}

async function call<T>(path: string, body?: unknown, json = true): Promise<T> {
  const { homebase, token } = remoteSettings();
  if (!homebase) throw new Error('Set "remote": { "homebase": "http://<pc>:<port>" } in Settings (or a Local AI host ending in /ollama).');
  const text = await invoke<string>("away_call", { base: homebase, token, path, body: body === undefined ? null : JSON.stringify(body) });
  return (json ? JSON.parse(text) : text) as T;
}

export const awayState = () => call<AwayState>("/api/away");
export const setMode = (mode: Mode) => call<AwayState>("/api/away/mode", { mode });
export const addTask = (project: string, task: string) => call<Task>("/api/away/tasks", { project, task });
export const act = (id: string, action: Action) => call<AwayState>(`/api/away/tasks/${id}/${action}`, {});
export const taskDiff = (id: string) => call<string>(`/api/away/tasks/${id}/diff`, undefined, false);
export const taskLog = (id: string) => call<string>(`/api/away/tasks/${id}/log`, undefined, false);

export const STATUS_LABEL: Record<Status, string> = {
  queued: "Queued",
  running: "Working",
  done: "Ready to review",
  "needs-you": "Needs you",
  failed: "Failed",
  accepted: "Merged",
  discarded: "Discarded",
  cancelled: "Cancelled",
};

export const ROUND_LABEL: Record<string, string> = { qwen: "Local model", tests: "Its tests", check: "Quick check", review: "Claude reviewed", "claude-fix": "Claude fixed it" };

export function duration(s: number): string {
  if (s < 60) return `${Math.round(s)} s`;
  if (s < 3600) return `${Math.round(s / 60)} min`;
  return `${Math.floor(s / 3600)} h ${Math.round((s % 3600) / 60)} min`;
}

export const ago = (iso: string, now = Date.now()) => `${duration(Math.max(0, (now - Date.parse(iso)) / 1000))} ago`;

/** What the mode line says. */
export function modeNote(s: Pick<AwayState, "mode" | "idleMinutes" | "idleSeconds" | "stopped">): string {
  if (s.stopped) return `Switched itself off: ${s.stopped}. Tasks wait in the queue; fix it, then switch Away back on.`;
  if (s.mode === "off") return "Paused. Tasks wait in the queue.";
  if (s.mode === "on") return "Working through the queue now, even if someone is at the PC.";
  if (s.idleSeconds === null) return `Waits for the PC to be idle ${s.idleMinutes} min, but the idle reporter isn't running there (homebase -idle-report), so it won't start.`;
  return `Starts after ${s.idleMinutes} min without keyboard or mouse input on the PC, and stops when someone's back. Idle for ${duration(s.idleSeconds)}.`;
}

/** The buttons a task gets, in order. */
export function actionsFor(t: Pick<Task, "status" | "branch">): Action[] {
  switch (t.status) {
    case "done":
    case "needs-you":
      return ["accept", "discard", "retry"];
    case "queued":
    case "running":
      return ["cancel"];
    case "failed":
      // Work it committed before failing (a restart mid-task) can still be taken or thrown away.
      return t.branch ? ["accept", "discard", "retry", "delete"] : ["retry", "delete"];
    case "cancelled":
      return ["retry", "delete"];
    default:
      return ["delete"];
  }
}

/** Tasks waiting for you (the activity-bar badge). */
export const waiting = (tasks: Task[]) => tasks.filter((t) => t.status === "done" || t.status === "needs-you").length;
