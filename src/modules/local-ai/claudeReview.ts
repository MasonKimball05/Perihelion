// Claude's review of a change (the "Ask Claude" button, and pair mode in
// agent.ts, which asks for every change): claude -p (read-only tools, the
// quick model, the subscription login) with the prompt from review.ts,
// streaming Claude's answer into the change's row. One review per change at a
// time; answering the change (Apply / Reject) or Stop cancels it.

import { ask, type QuickRun } from "../claude/cli";
import { StreamParser } from "../claude/stream";
import type { Item } from "./agent";
import { parseReview, rejectionNotes, reviewContext, reviewPrompt, type Review } from "./review";
import { conversation } from "./state";

/** Reviews in progress: the Claude run (once started) and how to report the result. */
const runs = new Map<number, { run: QuickRun | null; settle: (r: Review | null) => void }>();

type ToolItem = Extract<Item, { kind: "tool" }>;
const find = (id: number) => conversation.items.find((i): i is ToolItem => i.id === id && i.kind === "tool");

export const reviewing = (id: number) => runs.has(id);

/**
 * Asks Claude about change `itemId` and streams the answer into its row.
 * Resolves with the finished review (status "done" or "error"), or null if
 * it was cancelled or there's nothing to review. Pair mode (agent.ts) waits
 * on this; the "Ask Claude" button doesn't need to.
 */
export function reviewWithClaude(itemId: number): Promise<Review | null> {
  const item = find(itemId);
  if (!item?.change || runs.has(itemId)) return Promise.resolve(null);
  const change = item.change;
  const { task, reasoning } = reviewContext(conversation.items, itemId);
  const parser = new StreamParser();
  const base: Review = { status: "running", text: "", verdict: "unclear", problems: [] };
  conversation.setReview(itemId, base);

  return new Promise<Review | null>((resolve) => {
    let settled = false;
    const settle = (r: Review | null) => {
      if (settled) return;
      settled = true;
      runs.delete(itemId);
      resolve(r);
    };
    runs.set(itemId, { run: null, settle });

    let frame = 0;
    const current = (): Review => {
      const st = parser.state;
      return {
        status: st.error ? "error" : st.done ? "done" : "running",
        text: st.text,
        ...parseReview(st.text),
        model: st.model?.replace(/^claude-/, "").replace(/-\d{8}$/, "") ?? undefined,
        error: st.error ?? undefined,
      };
    };
    const publish = () => {
      frame = 0;
      if (!settled) conversation.setReview(itemId, current());
    };
    const soon = () => (frame ||= requestAnimationFrame(publish));

    ask(
      reviewPrompt(change, task, reasoning),
      (line) => parser.push(line) && soon(),
      (code, stderr) => {
        parser.finish(code, stderr);
        cancelAnimationFrame(frame);
        if (settled) return; // cancelled meanwhile
        const review = current();
        conversation.setReview(itemId, review);
        settle(review);
      },
    ).then(
      (run) => {
        const entry = runs.get(itemId);
        if (entry) entry.run = run;
        else run.cancel(); // cancelled while Claude was starting
      },
      (e) => {
        const review: Review = { ...base, status: "error", error: claudeError(e) };
        conversation.setReview(itemId, review);
        settle(review);
      },
    );
  });
}

/** Stops a review that's still running (the change was decided, or Stop). */
export function cancelReview(itemId: number) {
  const entry = runs.get(itemId);
  if (!entry) return;
  entry.run?.cancel();
  entry.settle(null);
  const item = find(itemId);
  if (item?.review?.status === "running") conversation.setReview(itemId, { ...item.review, status: "error", error: "Stopped" });
}

/** Reject the change and tell the local model what Claude found. */
export function rejectWithNotes(itemId: number) {
  const review = find(itemId)?.review;
  cancelReview(itemId);
  conversation.answer(itemId, false, false, review && review.status === "done" ? rejectionNotes(review) : undefined);
}

// Once a change is decided (Apply, Reject, Stop, New conversation), its review isn't needed.
// While it's being reviewed (pair mode) or waiting for you, it is.
conversation.subscribe(() => {
  for (const id of [...runs.keys()]) {
    const status = find(id)?.status;
    if (status !== "waiting" && status !== "reviewing") cancelReview(id);
  }
});

// Pair mode's reviewer.
conversation.reviewer = (itemId) => reviewWithClaude(itemId);

function claudeError(e: unknown): string {
  const msg = String(e instanceof Error ? e.message : e);
  return /not found|no such file|os error 2/i.test(msg) ? "Claude Code isn't installed here (the claude command wasn't found)." : msg;
}
