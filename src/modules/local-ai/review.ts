// "Ask Claude" on a change the local model proposed: a second opinion from
// Claude (claude -p, read-only tools, the quick model) before you Apply.
// This file is the pure part: what Claude is asked, how its answer is read,
// and what goes back to the local model when you reject with Claude's notes.
// claudeReview.ts runs it; local-ai.test.ts tests it.

import type { Item, ProposedChange } from "./agent";

export interface Review {
  status: "running" | "done" | "error";
  /** Claude's answer so far (Markdown). */
  text: string;
  verdict: "ok" | "problems" | "unclear";
  /** One per line of Claude's list, when it found problems. */
  problems: string[];
  /** "haiku-4-5", for the label. */
  model?: string;
  error?: string;
}

/** Diff lines sent to Claude; it can read the whole file itself if it needs more. */
const MAX_DIFF_LINES = 600;
const MAX_REASONING = 2500;

/** What the user asked for and what the model said on the way, from the transcript up to `itemId`. */
export function reviewContext(items: Item[], itemId: number): { task: string; reasoning: string } {
  const end = items.findIndex((i) => i.id === itemId);
  const before = end < 0 ? items : items.slice(0, end);
  let start = before.length - 1;
  while (start >= 0 && before[start].kind !== "user") start--;
  const task = start >= 0 ? (before[start] as Extract<Item, { kind: "user" }>).text : "";
  const said = before
    .slice(start + 1)
    .filter((i): i is Extract<Item, { kind: "assistant" }> => i.kind === "assistant" && !!i.text.trim())
    .map((i) => i.text.trim())
    .join("\n\n");
  return { task, reasoning: said.length > MAX_REASONING ? "…" + said.slice(-MAX_REASONING) : said };
}

export function reviewPrompt(change: ProposedChange, task: string, reasoning: string): string {
  const lines = change.diff.slice(0, MAX_DIFF_LINES).map((d) => (d.kind === "add" ? "+ " : d.kind === "del" ? "- " : "  ") + d.text);
  if (change.diff.length > MAX_DIFF_LINES) lines.push(`… ${change.diff.length - MAX_DIFF_LINES} more lines (read the file for the rest)`);
  return [
    `A local coding model (Qwen) working in this project proposed the change below. The user wants your review before deciding whether to apply it.`,
    ``,
    `The user's request to Qwen:`,
    quote(task || "(not shown)"),
    ...(reasoning ? [``, `What Qwen said while working:`, quote(reasoning)] : []),
    ``,
    `The change: ${change.before === null ? "a NEW file" : "an edit to"} ${change.rel} (+${change.added} −${change.removed})`,
    "```diff",
    ...lines,
    "```",
    ``,
    `Check it against the project: read the files it touches or imports, and AGENTS.md / QWEN.md if they exist. Look for:`,
    `- names, imports, files, settings or APIs it uses that don't exist`,
    `- anything that wouldn't compile or would break existing behaviour`,
    `- placeholder code pretending to work, and changes beyond what the user asked for`,
    ``,
    `Don't change anything yourself. Answer in this format and keep it under 150 words:`,
    `VERDICT: OK   (or)   VERDICT: PROBLEMS`,
    `- one problem per line, specific (file, name, what's wrong), most important first`,
    `FIX: one or two sentences on what Qwen should do instead (only with PROBLEMS)`,
  ].join("\n");
}

const quote = (t: string) =>
  t
    .trim()
    .split("\n")
    .map((l) => `> ${l}`)
    .join("\n");

/** Reads Claude's answer (also while it's still streaming). */
export function parseReview(text: string): Pick<Review, "verdict" | "problems"> {
  const m = text.match(/VERDICT:\s*\**\s*(OK|PROBLEMS?)\b/i);
  const verdict = !m ? "unclear" : /^ok$/i.test(m[1]) ? "ok" : "problems";
  const after = m ? text.slice((m.index ?? 0) + m[0].length) : text;
  const problems = verdict === "problems" ? after.split("\n").flatMap((l) => (/^\s*[-*•]\s+\S/.test(l) ? [l.replace(/^\s*[-*•]\s+/, "").trim()] : [])) : [];
  return { verdict, problems };
}

/** The FIX: line, if Claude gave one. */
export function reviewFix(text: string): string {
  return text.match(/^\s*\**FIX:?\**\s*(.+(?:\n(?!\s*$).+)*)/im)?.[1].trim() ?? "";
}

/** What the local model is told when you reject a change with Claude's notes. */
export function rejectionNotes(review: Review): string {
  const fix = reviewFix(review.text);
  const list = review.problems.length ? review.problems.map((p) => `- ${p}`).join("\n") : review.text.trim();
  return `A reviewer found these problems:\n${list}${fix ? `\nSuggested fix: ${fix}` : ""}\nFix them and propose the change again, or explain why the change is right.`;
}
