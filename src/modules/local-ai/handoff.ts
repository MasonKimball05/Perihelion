// "Ask Claude" on one of the local model's answers: hands the work so far to
// Claude Code (the Claude panel) when Qwen is stuck, going in circles, or you
// want a stronger model to take over. The prompt is typed into Claude's input
// but not sent, so you add what you want from it and press Enter.
//
// Pure (tested in local-ai.test.ts); the panel and the localAi.askClaude
// command call it and pass the text to the Claude module's send().

import type { Item } from "./agent";

const MAX_ANSWER = 4000;

/** The prompt for Claude about answer `itemId` (or the latest answer when it's missing). */
export function handoffPrompt(items: Item[], itemId?: number): string | null {
  let end = itemId === undefined ? -1 : items.findIndex((i) => i.id === itemId);
  if (end < 0) {
    for (let i = items.length - 1; i >= 0; i--) {
      const it = items[i];
      if (it.kind === "assistant" && it.text.trim()) {
        end = i;
        break;
      }
    }
  }
  const answer = items[end];
  if (!answer || answer.kind !== "assistant" || !answer.text.trim()) return null;

  let start = end;
  while (start >= 0 && items[start].kind !== "user") start--;
  const task = start >= 0 ? (items[start] as Extract<Item, { kind: "user" }>).text.trim() : "";
  const steps = items.slice(start + 1, end + 1).filter((i): i is Extract<Item, { kind: "tool" }> => i.kind === "tool");
  const changed = unique(steps.filter((t) => t.status === "done" && t.change).map((t) => t.change!.rel));
  const pending = unique(steps.filter((t) => t.status === "waiting" && t.change).map((t) => t.change!.rel));
  const rejected = unique(steps.filter((t) => t.status === "rejected" && t.change).map((t) => t.change!.rel));
  const read = unique(steps.filter((t) => t.name === "read_file" && t.status === "done").map((t) => String(t.args?.path ?? ""))).filter(
    (p) => p && !changed.includes(p),
  );

  let text = answer.text.trim();
  if (text.length > MAX_ANSWER) text = text.slice(0, MAX_ANSWER) + "\n… (cut off)";
  const lines = [
    `The local model (Qwen, running in Perihelion) has been working on this, and I'd like your help with it.`,
    ``,
    `What I asked it:`,
    quote(task || "(not shown)"),
    ``,
    `Its answer:`,
    quote(text),
  ];
  if (changed.length) lines.push(``, `Files it changed (already applied): ${changed.map((p) => `@${p}`).join(" ")}`);
  if (pending.length) lines.push(`Changes waiting for my approval: ${pending.join(", ")}`);
  if (rejected.length) lines.push(`Changes I rejected: ${rejected.join(", ")}`);
  if (read.length) lines.push(`Files it read: ${read.slice(0, 12).join(", ")}${read.length > 12 ? ", …" : ""}`);
  lines.push(``, `What I need from you: `);
  return lines.join("\n");
}

const unique = (xs: string[]) => [...new Set(xs)];
const quote = (t: string) =>
  t
    .split("\n")
    .map((l) => `> ${l}`)
    .join("\n");
