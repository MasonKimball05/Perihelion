// Claude's review of a change, as shown under the change, and the buttons
// that ask for it (the pinned bar, the transcript row and the activity
// window all use these).

import { useEffect, useRef } from "react";
import { renderMarkdown } from "../claude/markdown";
import type { Item } from "./agent";
import { rejectWithNotes, reviewWithClaude } from "./claudeReview";
import type { Review } from "./review";

const HEADLINE: Record<Review["verdict"], string> = {
  ok: "Claude: looks right",
  problems: "Claude found problems",
  unclear: "Claude's review",
};

export function ReviewBox({ review }: { review: Review }) {
  const body = useRef<HTMLDivElement>(null);
  // The VERDICT line is shown as the headline instead.
  const text = review.text.replace(/^\s*\**VERDICT:[^\n]*\n?/im, "").trim();
  useEffect(() => {
    body.current?.replaceChildren(...(text ? [renderMarkdown(text)] : []));
  }, [text]);
  const running = review.status === "running";
  const headline =
    review.status === "error"
      ? "Claude couldn't review this"
      : running && review.verdict === "unclear"
        ? "Claude is checking the change…"
        : review.verdict === "problems" && review.problems.length
          ? `Claude found ${review.problems.length} problem${review.problems.length === 1 ? "" : "s"}`
          : HEADLINE[review.verdict];
  return (
    <div className={`lai-review lai-review-${review.status === "error" ? "error" : review.verdict}${running ? " running" : ""}`} aria-live="polite">
      <div className="lai-review-head">
        <span className="lai-review-dot" />
        <span className="lai-review-title">{headline}</span>
        {review.model && <span className="muted small">{review.model}</span>}
      </div>
      {review.status === "error" ? <p className="lai-review-error">{review.error}</p> : <div className="lai-review-body" ref={body} />}
    </div>
  );
}

/** "Ask Claude" before deciding, and, once Claude found problems, "Reject with Claude's notes". */
export function ClaudeButtons({ item }: { item: Extract<Item, { kind: "tool" }> }) {
  const r = item.review;
  if (r?.status === "done" && r.verdict !== "ok") {
    return (
      <button title="Reject, and tell the local model what Claude found so it can fix it" onClick={() => rejectWithNotes(item.id)}>
        Reject with Claude's notes
      </button>
    );
  }
  if (r?.status === "running") return null;
  return (
    <button title="Have Claude check this change against the project first (read-only, your Claude subscription)" onClick={() => void reviewWithClaude(item.id)}>
      {r ? "Ask Claude again" : "Ask Claude"}
    </button>
  );
}
