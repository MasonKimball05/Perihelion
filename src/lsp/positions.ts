// Conversions between LSP's way of saying things and CodeMirror's.
//
// CodeMirror addresses text by a single offset from the start of the document.
// LSP addresses it by { line, character }, both 0-based, where `character`
// counts UTF-16 code units. JavaScript strings are UTF-16 too, so the two
// line up exactly: no re-encoding needed, just line arithmetic.

import type { Text } from "@codemirror/state";

export interface LspPosition {
  line: number;
  character: number;
}

export function toLsp(doc: Text, pos: number): LspPosition {
  const line = doc.lineAt(pos);
  return { line: line.number - 1, character: pos - line.from };
}

/** Servers can send positions past the end of a line or the file; clamp them. */
export function fromLsp(doc: Text, p: LspPosition): number {
  if (p.line >= doc.lines) return doc.length;
  const line = doc.line(Math.max(0, p.line) + 1);
  return Math.min(line.from + Math.max(0, p.character), line.to);
}

export function pathToUri(path: string): string {
  // Windows: C:/Users/me/a.py → file:///c%3A/Users/me/a.py (the drive letter
  // lower-cased and its colon encoded, as VS Code sends it).
  const drive = /^([a-zA-Z]):\//.exec(path);
  if (drive) return "file:///" + drive[1].toLowerCase() + "%3A/" + path.slice(3).split("/").map(encodeURIComponent).join("/");
  return "file://" + path.split("/").map(encodeURIComponent).join("/");
}

export function uriToPath(uri: string): string {
  const p = decodeURIComponent(uri.replace(/^file:\/\//, ""));
  // file:///c:/Users/me → C:/Users/me (we use upper-case drive letters, like the folder picker).
  const drive = /^\/([a-zA-Z]):\//.exec(p);
  return drive ? drive[1].toUpperCase() + p.slice(2) : p;
}

/** LSP snippets say ${1:name} and $0; CodeMirror's say ${name} and ${}. */
export function convertSnippet(s: string): string {
  return s.replace(/\$\{\d+:([^}]*)\}/g, "${$1}").replace(/\$\{\d+\}|\$\d+/g, "${}");
}
