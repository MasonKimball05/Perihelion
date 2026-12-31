// What to ask for, and what to make of the answer (pure, see proposal.test.ts).

import { Chunk } from "@codemirror/merge";
import { Text } from "@codemirror/state";
import { displayPath, fence, lineLabel } from "../claude/prompts";

export interface Request {
  root: string | null;
  path: string;
  fromLine: number;
  toLine: number;
  /** The whole lines as they are now, saved or not. */
  code: string;
  language: string;
  instruction: string;
}

/** `around`: a model that can't read the file itself gets some of it. */
export function editPrompt(r: Request, around?: { before: string; after: string }): string {
  const where = `${lineLabel(r.fromLine, r.toLine)} of ${displayPath(r.root, r.path)}`;
  return [
    `Rewrite ${where} as asked below. Someone will look at your version and decide whether to use it: change nothing yourself.`,
    `What to do: ${r.instruction.trim()}`,
    ...(around?.before.trim() ? [`The lines before them, only so you know what's there:\n${fence(around.before, r.language)}`] : []),
    `The lines to rewrite, as they are in the editor (the file on disk may be older):\n${fence(r.code, r.language)}`,
    ...(around?.after.trim() ? [`The lines after them:\n${fence(around.after, r.language)}`] : []),
    "Answer with one code block holding just the new version of those lines, complete and with the same indentation, and nothing else. Leave alone what you weren't asked to change.",
  ].join("\n\n");
}

/** The code in an answer: its first code block, or null if it has none (or it's cut off). */
export function codeIn(answer: string): string | null {
  const lines = answer.replace(/\r\n?/g, "\n").split("\n");
  for (let i = 0; i < lines.length; i++) {
    const open = /^\s*(`{3,}|~{3,})[^`]*$/.exec(lines[i]);
    if (!open) continue;
    // It ends at a fence at least as long, so code with fences in it stays whole.
    const close = new RegExp(`^\\s*${open[1][0]}{${open[1].length},}\\s*$`);
    const end = lines.findIndex((l, j) => j > i && close.test(l));
    return end < 0 ? null : lines.slice(i + 1, end).join("\n");
  }
  return null;
}

const indentOf = (text: string): string => {
  const all = text.split("\n").filter((l) => l.trim()).map((l) => /^[ \t]*/.exec(l)![0]);
  return all.reduce((a, b) => (b.length < a.length ? b : a), all[0] ?? "");
};

/** Models like to start at the left edge: puts back the indentation the old lines have. */
export function sameIndent(old: string, text: string): string {
  const want = indentOf(old);
  if (!want || indentOf(text) !== "") return text;
  // The first line set in and the rest not: only that one was cut short, not all of them.
  return text.split("\n").map((l) => (l.trim() ? want + l : l)).join("\n");
}

export interface Change {
  /** Lines of the old text that go, as offsets into it. Empty if lines are only added. */
  from: number;
  to: number;
  /** The lines that come instead, or null if none do. */
  added: string | null;
}

/** Which lines differ, to show each where it happens. */
export function changedLines(old: string, text: string): Change[] {
  const [a, b] = [Text.of(old.split("\n")), Text.of(text.split("\n"))];
  if (!text) return old ? [{ from: 0, to: old.length, added: null }] : [];
  return Chunk.build(a, b).map((c) => ({
    from: Math.min(c.fromA, a.length),
    to: Math.max(Math.min(c.fromA, a.length), c.endA),
    added: c.fromB === c.toB ? null : b.sliceString(c.fromB, c.endB),
  }));
}
