// Runs "Review changes" (Claude Code, read-only, your subscription) and keeps
// the result while you move between sidebar views. One review at a time.

import { useSyncExternalStore } from "react";
import { invoke } from "@tauri-apps/api/core";
import { ask, claudeSettings, type QuickRun } from "../claude/cli";
import { StreamParser } from "../claude/stream";
import type { CommitContext } from "./commitMessage";
import { parseFindings, reviewPrompt, type Finding } from "./reviewFindings";

export interface Review {
  top: string;
  /** Only the staged changes, or all of them. */
  staged: boolean;
  running: boolean;
  /** What Claude is doing ("Reading a.ts…"). */
  status: string | null;
  findings: Finding[];
  clean: boolean;
  /** The whole answer, for when it isn't in the form we asked for. */
  text: string;
  error: string | null;
}

let review: Review | null = null;
let run: QuickRun | null = null;
/** Counts reviews, so an answer to one that was stopped is ignored. */
let current = 0;
const listeners = new Set<() => void>();
const set = (r: Review | null) => {
  review = r;
  listeners.forEach((f) => f());
};
export const useReview = () => useSyncExternalStore((f) => (listeners.add(f), () => void listeners.delete(f)), () => review);

/** Stops the review if it's running, and clears it. */
export function dismissReview() {
  current++;
  run?.cancel();
  run = null;
  set(null);
}

export async function reviewChanges(top: string, staged: boolean) {
  dismissReview();
  const id = current;
  const base: Review = { top, staged, running: true, status: null, findings: [], clean: false, text: "", error: null };
  set(base);
  const parser = new StreamParser();
  const show = (more: Partial<Review>) => {
    if (id === current) set({ ...base, ...parseFindings(parser.state.text), text: parser.state.text, ...more });
  };
  try {
    const ctx = await invoke<CommitContext>("scm_commit_context", { top, staged });
    if (id !== current) return;
    const started = await ask(
      reviewPrompt(ctx),
      (line) => {
        if (parser.push(line)) show({ status: parser.state.status });
      },
      (code, stderr) => {
        parser.finish(code, stderr);
        show({ running: false, error: parser.state.error });
      },
      { model: claudeSettings().reviewModel || "sonnet", cwd: top },
    );
    if (id === current) run = started;
    else started.cancel();
  } catch (e) {
    show({ running: false, error: String(e instanceof Error ? e.message : e) });
  }
}
