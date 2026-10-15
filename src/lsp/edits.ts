// Text edits and workspace edits: how a language server changes your files.
//
// Rename, format and code actions all answer with edits instead of new text:
//   TextEdit       { range, newText }       – replace one range of one file
//   WorkspaceEdit  { changes }              – uri → TextEdit[] (the simple form)
//                  { documentChanges }      – an ordered list of
//                     TextDocumentEdit { textDocument: { uri, version }, edits }
//                     CreateFile / RenameFile / DeleteFile (kind: "create" …)
//
// Every range in one TextEdit[] refers to the document *before* any of them
// is applied, so they can't be applied one by one front to back (the first
// insertion would shift everything after it). `resolveEdits` turns them into
// sorted, non-overlapping offset changes; applying those back to front, or
// handing them to CodeMirror in one transaction, gives the right result.
//
// This file is pure (no editor, no Rust) so it can be unit-tested; apply.ts
// does the I/O.

import type { LspPosition } from "./positions";

export interface LspRange {
  start: LspPosition;
  end: LspPosition;
}

export interface TextEdit {
  range: LspRange;
  newText: string;
}

export interface TextDocumentEdit {
  textDocument: { uri: string; version?: number | null };
  edits: TextEdit[];
}

interface FileOptions {
  overwrite?: boolean;
  ignoreIfExists?: boolean;
  ignoreIfNotExists?: boolean;
  recursive?: boolean;
}
export interface CreateFile {
  kind: "create";
  uri: string;
  options?: FileOptions;
}
export interface RenameFile {
  kind: "rename";
  oldUri: string;
  newUri: string;
  options?: FileOptions;
}
export interface DeleteFile {
  kind: "delete";
  uri: string;
  options?: FileOptions;
}

export interface WorkspaceEdit {
  changes?: Record<string, TextEdit[]>;
  documentChanges?: (TextDocumentEdit | CreateFile | RenameFile | DeleteFile)[];
}

/** One step of a workspace edit, in the order it must happen. */
export type EditOp =
  | { kind: "edit"; uri: string; version: number | null; edits: TextEdit[] }
  | CreateFile
  | RenameFile
  | DeleteFile;

/** A change in CodeMirror's terms: replace [from, to) with insert. */
export interface Change {
  from: number;
  to: number;
  insert: string;
}

/**
 * Where each line starts. LSP lines end at "\n", "\r\n" or "\r"; files on disk
 * can have any of them (CodeMirror's own text always uses "\n").
 */
export function lineStarts(text: string): number[] {
  const starts = [0];
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c === 10) starts.push(i + 1); // \n
    else if (c === 13) {
      if (text.charCodeAt(i + 1) === 10) i++; // \r\n is one line break
      starts.push(i + 1);
    }
  }
  return starts;
}

/**
 * LSP { line, character } → offset into `text`. `character` counts UTF-16
 * code units, which is exactly what JavaScript string indices count. Positions
 * past the end of a line clamp to the line's end (before its line break), and
 * lines past the end of the file clamp to the end of the file, as the spec says.
 */
export function offsetAt(text: string, starts: number[], p: LspPosition): number {
  if (p.line < 0) return 0;
  if (p.line >= starts.length) return text.length;
  const from = starts[p.line];
  let end = p.line + 1 < starts.length ? starts[p.line + 1] : text.length;
  // Step back over the line break: "\r\n", "\n" or "\r".
  if (end > from && text.charCodeAt(end - 1) === 10) end--;
  if (end > from && text.charCodeAt(end - 1) === 13) end--;
  return Math.min(from + Math.max(0, p.character), end);
}

/**
 * TextEdit[] → sorted, non-overlapping changes against the original text.
 * Edits may arrive in any order. Inserts at the same position keep their
 * array order (the spec's rule) and are joined into one change; an insert
 * that sits where a replacement starts goes before it. Truly overlapping
 * edits are a server bug and throw rather than corrupt the file.
 */
export function resolveEdits(text: string, edits: TextEdit[]): Change[] {
  const starts = lineStarts(text);
  const raw = edits.map((e, i) => {
    const from = offsetAt(text, starts, e.range.start);
    const to = Math.max(from, offsetAt(text, starts, e.range.end));
    return { from, to, insert: e.newText, i };
  });
  // Stable order: by position, inserts before a replacement starting at the same place.
  raw.sort((a, b) => a.from - b.from || Number(a.to > a.from) - Number(b.to > b.from) || a.i - b.i);
  const out: Change[] = [];
  for (const c of raw) {
    const prev = out[out.length - 1];
    if (prev && c.from < prev.to) {
      throw new Error(`Overlapping edits at offset ${c.from} (the language server sent conflicting changes)`);
    }
    if (prev && prev.from === prev.to && prev.to === c.from) {
      // An insert followed by an edit at the same spot: one change, inserts first.
      prev.to = c.to;
      prev.insert += c.insert;
      continue;
    }
    out.push({ from: c.from, to: c.to, insert: c.insert });
  }
  return out.filter((c) => c.from !== c.to || c.insert !== "");
}

/** Applies TextEdits to a string (for files that aren't open in an editor). */
export function applyTextEdits(text: string, edits: TextEdit[]): string {
  let out = text;
  // Back to front, so earlier offsets stay valid.
  for (const c of resolveEdits(text, edits).reverse()) out = out.slice(0, c.from) + c.insert + out.slice(c.to);
  return out;
}

/**
 * Flattens either form of WorkspaceEdit into ordered steps. When both are
 * present, `documentChanges` wins (the spec says clients that support it
 * must ignore `changes`). Several edits to one file in a row are merged, so
 * each file is read and written once.
 */
export function workspaceEditOps(edit: WorkspaceEdit | null | undefined): EditOp[] {
  if (!edit) return [];
  const ops: EditOp[] = [];
  if (edit.documentChanges) {
    for (const dc of edit.documentChanges) {
      if ("kind" in dc && dc.kind) ops.push(dc);
      else {
        const td = dc as TextDocumentEdit;
        const prev = ops[ops.length - 1];
        const version = td.textDocument.version ?? null;
        if (prev?.kind === "edit" && prev.uri === td.textDocument.uri && prev.version === version) prev.edits = [...prev.edits, ...td.edits];
        else ops.push({ kind: "edit", uri: td.textDocument.uri, version, edits: [...td.edits] });
      }
    }
  } else if (edit.changes) {
    for (const [uri, edits] of Object.entries(edit.changes)) if (edits.length) ops.push({ kind: "edit", uri, version: null, edits });
  }
  return ops;
}

/** "7 places across 3 files": counts text edits and the files they touch. */
export function summarizeOps(ops: EditOp[]): { edits: number; files: number } {
  const files = new Set<string>();
  let edits = 0;
  for (const op of ops) {
    if (op.kind === "edit") {
      if (op.edits.length) files.add(op.uri);
      edits += op.edits.length;
    } else files.add(op.kind === "rename" ? op.newUri : op.uri);
  }
  return { edits, files: files.size };
}

export const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

// ---- Locations (find references, implementations) ----

export interface Location {
  uri: string;
  range: LspRange;
}
export interface LocationLink {
  targetUri: string;
  targetRange: LspRange;
  targetSelectionRange: LspRange;
}

/** Definition-style answers come as one Location, a list, or LocationLinks; make them a list. */
export function normalizeLocations(res: Location | Location[] | LocationLink[] | null | undefined): Location[] {
  if (!res) return [];
  const list = Array.isArray(res) ? res : [res];
  return list.map((l) => ("targetUri" in l ? { uri: l.targetUri, range: l.targetSelectionRange } : l));
}

/** Groups locations by file (files in first-seen order), each sorted by position, duplicates dropped. */
export function groupLocations(locs: Location[]): { uri: string; ranges: LspRange[] }[] {
  const byFile = new Map<string, LspRange[]>();
  for (const l of locs) {
    const list = byFile.get(l.uri) ?? [];
    if (!list.some((r) => sameRange(r, l.range))) list.push(l.range);
    byFile.set(l.uri, list);
  }
  return [...byFile].map(([uri, ranges]) => ({
    uri,
    ranges: ranges.sort((a, b) => a.start.line - b.start.line || a.start.character - b.start.character),
  }));
}

const sameRange = (a: LspRange, b: LspRange) =>
  a.start.line === b.start.line && a.start.character === b.start.character && a.end.line === b.end.line && a.end.character === b.end.character;

/** The text of one 0-based line (no line break), for showing a reference in context. */
export function lineText(text: string, starts: number[], line: number): string {
  if (line < 0 || line >= starts.length) return "";
  return text.slice(starts[line], offsetAt(text, starts, { line, character: Number.MAX_SAFE_INTEGER }));
}
