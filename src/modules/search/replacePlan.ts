// Replace across files, the pure half: which matches you kept, and the edits
// they make. Rust finds the matches (src-tauri/src/replace.rs); replace.ts
// asks for them and applies these edits.

import { lineStarts, offsetAt, type TextEdit } from "../../lsp/edits";

export interface ReplaceMatch {
  /** 0-based line and UTF-16 columns. */
  line: number;
  start: number;
  end: number;
  text: string;
  insert: string;
  before: string;
  after: string;
}
export interface ReplaceFile {
  /** Relative to the project. */
  path: string;
  matches: ReplaceMatch[];
}
export interface ReplacePreview {
  files: ReplaceFile[];
  tooMany: boolean;
}

export const matchKey = (path: string, m: ReplaceMatch) => `${path}:${m.line}:${m.start}`;

/** The files and matches still ticked, without those that would change nothing. */
export function kept(files: ReplaceFile[], skipped: ReadonlySet<string>): ReplaceFile[] {
  return files
    .map((f) => ({ path: f.path, matches: f.matches.filter((m) => m.text !== m.insert && !skipped.has(matchKey(f.path, m))) }))
    .filter((f) => f.matches.length);
}

export const countMatches = (files: ReplaceFile[]) => files.reduce((n, f) => n + f.matches.length, 0);

/** Whether every match is still where the preview found it. */
export function stillThere(text: string, matches: ReplaceMatch[]): boolean {
  const starts = lineStarts(text);
  return matches.every((m) => {
    if (m.line >= starts.length) return false;
    const from = offsetAt(text, starts, { line: m.line, character: m.start });
    const to = offsetAt(text, starts, { line: m.line, character: m.end });
    return to - from === m.end - m.start && text.slice(from, to) === m.text;
  });
}

export const editsFor = (matches: ReplaceMatch[]): TextEdit[] =>
  matches.map((m) => ({ range: { start: { line: m.line, character: m.start }, end: { line: m.line, character: m.end } }, newText: m.insert }));
