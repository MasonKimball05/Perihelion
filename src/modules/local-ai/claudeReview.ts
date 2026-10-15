// Runs "Ask Claude" for a waiting change: claude -p (read-only tools, the
// quick model, the subscription login) with the prompt from review.ts,
// streaming Claude's answer into the change's row. One review per change at a
// time; answering the change (Apply / Reject) or Stop cancels it.

import { ask, type QuickRun } from "../claude/cli";
import { StreamParser } from "../claude/stream";
import type { Item } from "./agent";
import { parseReview, rejectionNotes, reviewContext, reviewPrompt, type Review } from "./review";
import { conversation } from "./state";

const runs = new Map<number, QuickRun | null>();

type ToolItem = Extract<Item, { kind: "tool" }>;
const find = (id: number) => conversation.items.find((i): i is ToolItem => i.id === id && i.kind === "tool");

export const reviewing = (id: number) => runs.has(id);

export async function reviewWithClaude(itemId: number) {
  const item = find(itemId);
  if (!item?.change || runs.has(itemId)) return;
  const { task, reasoning } = reviewContext(conversation.items, itemId);
  const parser = new StreamParser();
  const base: Review = { status: "running", text: "", verdict: "unclear", problems: [] };
  conversation.setReview(itemId, base);
  runs.set(itemId, null);

  let frame = 0;
  const publish = () => {
    frame = 0;
    if (!runs.has(itemId) && parser.state.done === false) return; // cancelled
    const s = parser.state;
    const review: Review = {
      status: s.error ? "error" : s.done ? "done" : "running",
      text: s.text,
      ...parseReview(s.text),
      model: s.model?.replace(/^claude-/, "").replace(/-\d{8}$/, "") ?? undefined,
      error: s.error ?? undefined,
    };
    conversation.setReview(itemId, review);
  };
  const soon = () => (frame ||= requestAnimationFrame(publish));

  try {
    const run = await ask(
      reviewPrompt(item.change, task, reasoning),
      (line) => parser.push(line) && soon(),
      (code, stderr) => {
        parser.finish(code, stderr);
        runs.delete(itemId);
        cancelAnimationFrame(frame);
        publish();
      },
    );
    if (runs.has(itemId)) runs.set(itemId, run);
    else run.cancel(); // answered or stopped while Claude was starting
  } catch (e) {
    runs.delete(itemId);
    conversation.setReview(itemId, { ...base, status: "error", error: claudeError(e) });
  }
}

/** Stops a review that's still running (the change was answered, or Stop). */
export function cancelReview(itemId: number) {
  if (!runs.has(itemId)) return;
  runs.get(itemId)?.cancel();
  runs.delete(itemId);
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
conversation.subscribe(() => {
  for (const id of [...runs.keys()]) if (find(id)?.status !== "waiting") cancelReview(id);
});

function claudeError(e: unknown): string {
  const msg = String(e instanceof Error ? e.message : e);
  return /not found|no such file|os error 2/i.test(msg) ? "Claude Code isn't installed here (the claude command wasn't found)." : msg;
}
