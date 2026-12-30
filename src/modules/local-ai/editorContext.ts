// What you're looking at, sent along with each message to the local model:
// the open file, where the cursor is, what's selected, and the problems in
// that file. Then "fix this", "why is this red?" and "what does this do?"
// work without naming the file or right-clicking first. The panel shows it
// as a chip above the input (× leaves it out of the next message).
//
// Pure (tested in local-ai.test.ts); state.ts reads the editor.

export interface EditorSnapshot {
  /** Path relative to the project. */
  rel: string;
  language?: string;
  cursorLine: number;
  lineCount: number;
  /** When something is selected. */
  selection?: { fromLine: number; toLine: number; text: string };
  /** Problems in the whole file. */
  problems: { line: number; severity: string; message: string; source?: string }[];
}

export interface EditorContext {
  /** "shop.py:12", "shop.py:3–8": for the chip and under the message. */
  label: string;
  /** What goes to the model after your message. */
  text: string;
}

const MAX_SELECTION_LINES = 80;
const MAX_SELECTION_CHARS = 4000;
const MAX_PROBLEMS = 10;

export function editorContext(s: EditorSnapshot): EditorContext {
  const sel = s.selection && s.selection.text.trim() ? s.selection : undefined;
  const label = sel ? `${s.rel}:${sel.fromLine}${sel.toLine > sel.fromLine ? `–${sel.toLine}` : ""}` : `${s.rel}:${s.cursorLine}`;
  const lines = [
    `(Perihelion: what I have open in the editor. Use it when my message says "this", "here" or doesn't name a file; otherwise ignore it.)`,
    `File: ${s.rel}, cursor on line ${s.cursorLine} of ${s.lineCount}`,
  ];
  if (sel) {
    let text = sel.text;
    const n = text.split("\n").length;
    let cut = "";
    if (n > MAX_SELECTION_LINES || text.length > MAX_SELECTION_CHARS) {
      text = text.split("\n").slice(0, MAX_SELECTION_LINES).join("\n").slice(0, MAX_SELECTION_CHARS);
      cut = `\n(the selection goes on; read the file for the rest)`;
    }
    lines.push(`Selected, lines ${sel.fromLine}–${sel.toLine}:`, "```" + (s.language ?? ""), text, "```" + cut);
  }
  const problems = [...s.problems].sort((a, b) => rank(a.severity) - rank(b.severity) || a.line - b.line).slice(0, MAX_PROBLEMS);
  if (problems.length) {
    lines.push(`Problems the editor shows in this file:`);
    for (const p of problems) lines.push(`- line ${p.line}, ${p.severity}: ${p.message}${p.source ? ` (${p.source})` : ""}`);
    if (s.problems.length > problems.length) lines.push(`- … and ${s.problems.length - problems.length} more`);
  }
  return { label, text: lines.join("\n") };
}

const rank = (severity: string) => (severity === "error" ? 0 : severity === "warning" ? 1 : 2);
