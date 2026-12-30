// Hover info for files no language server understands (Swift outside a
// package, Ruby, Lua, TOML…): point at a name and see how it's declared, its
// doc comment, a link to where it's declared, and how often this file uses
// it. A guess from the text, not real analysis, so it's only used when no
// server answers hovers for the file (see hoverSource in src/lsp/extension.ts).
//
// The declaration is looked for in this file first (the nearest one above the
// hover wins, which is usually the one in scope). If this file doesn't
// declare the name, the project is searched for a `class X`, `func X`,
// `let X`… (workspaceDeclarationQuery + pickDeclaration) and that file is
// read for the details. Everything here is pure, so localHover.test.ts can
// check it against every language Perihelion highlights.

import type { EditorState } from "@codemirror/state";
import { ensureSyntaxTree } from "@codemirror/language";
import { classHighlighter, highlightTree } from "@lezer/highlight";

export type DeclKind = "declaration" | "assignment" | "function" | "loop variable" | "parameter" | "key" | "case";

export interface Declaration {
  /** The declaration as code: the whole statement, or "name: Type" for a parameter. */
  code: string;
  /** Its doc comment, markers stripped ("" when there's none). */
  docs: string;
  /** What kind of thing it is, for the card: "Parameter of has(…)", "Loop variable"… ("" for plain declarations). */
  context: string;
  kind: DeclKind;
  /** 1-based line and column of the name. */
  line: number;
  col: number;
  /** The hover is on this very line. */
  here: boolean;
  /** The file, relative to the project, when it isn't the hovered one. */
  path?: string;
}

export interface LocalSymbol {
  name: string;
  from: number;
  to: number;
  declaration: Declaration | null;
  uses: number;
}

const IDENT = /^[A-Za-z_$][\w$]*$/;
/** Highlight classes that mean "language syntax or literal", not a name. */
const NOT_A_NAME = /\btok-(keyword|string2?|comment|number|bool|null|atom|literal|meta|operator|punctuation)\b/;
const DECL_WORDS = "let|var|const|val|func|function|fn|def|class|struct|enum|protocol|interface|type|typealias|extension|module|trait|impl|object|local|my|our|sub|macro|alias|actor|signal";
const COMMENT_LINE = /^\s*(\/\/|#|\*|--|\/\*)/;

const esc = (s: string) => s.replace(/[$]/g, "\\$");

/** The ways a line can declare `name`, most explicit first. */
function declarationPatterns(name: string): { re: RegExp; kind: DeclKind }[] {
  const n = esc(name);
  const end = "(?![\\w$])";
  return [
    { re: new RegExp(`(?:^|[^\\w$.])(?:${DECL_WORDS})\\s+(?:mut\\s+|async\\s+)?${n}${end}`), kind: "declaration" }, // let x, def x, class X
    { re: new RegExp(`^\\s*(?:indirect\\s+)?case\\s+(?:[\\w$]+(?:\\([^)]*\\))?\\s*,\\s*)*${n}${end}(?!\\s*[:.])`), kind: "case" }, // Swift: case noun, verb
    { re: new RegExp(`^\\s*(?:export\\s+|readonly\\s+|static\\s+)*${n}\\s*(?::[^=]*)?=(?!=)`), kind: "assignment" }, // x = 1, x: Int = 1, X=1 (shell)
    { re: new RegExp(`^\\s*(?:function\\s+)?${n}\\s*\\(\\)\\s*\\{`), kind: "function" }, // shell: name() {
    { re: new RegExp(`\\bfor\\s+(?:\\(?\\s*)?(?:let\\s+|var\\s+|const\\s+)?${n}${end}`), kind: "loop variable" }, // for x in
    { re: new RegExp(`[(,]\\s*(?:_\\s+|[\\w$]+\\s+)?${n}\\s*:(?!:)`), kind: "parameter" }, // f(x: Int), f(_ x: Int), f(label x: Int)
    { re: new RegExp(`\\b(?:func|def|fn|function|sub)\\b[^(]*\\((?:[^)]*,)?\\s*${n}\\s*[,)=]`), kind: "parameter" }, // untyped: def f(x), function move(dt)
    { re: new RegExp(`^\\s*\\[?${n}\\]?\\s*=`), kind: "key" }, // TOML / INI keys
  ];
}

function isName(state: EditorState, from: number, to: number): boolean {
  const tree = ensureSyntaxTree(state, to, 50);
  if (!tree) return true;
  let syntax = false;
  highlightTree(tree, classHighlighter, (a, b, cls) => {
    if (a < to && b > from && NOT_A_NAME.test(cls)) syntax = true;
  }, from, to);
  return !syntax;
}

/** 1-based column of `name` as a whole word in `text` (1 if it isn't there). */
function columnOf(text: string, name: string): number {
  const m = new RegExp(`(?<![\\w$])${esc(name)}(?![\\w$])`).exec(text);
  return m ? m.index + 1 : 1;
}

/** Which kind of declaration `text` is for `name`, if any. */
export function declarationKind(text: string, name: string): DeclKind | null {
  if (COMMENT_LINE.test(text)) return null;
  return declarationPatterns(name).find((p) => p.re.test(text))?.kind ?? null;
}

/**
 * The doc comment right above line `line` (1-based): /// or // lines,
 * a /** … *\/ block, # or -- lines. Attribute lines (@MainActor, @Model) in
 * between are skipped; a blank line ends it.
 */
export function docCommentAbove(lineAt: (n: number) => string, line: number): string {
  const out: string[] = [];
  let n = line - 1;
  while (n >= 1 && /^\s*@\w/.test(lineAt(n))) n--; // attributes
  if (n >= 1 && /\*\/\s*$/.test(lineAt(n))) {
    // A block comment: walk up to its start.
    for (; n >= 1; n--) {
      const t = lineAt(n);
      out.unshift(t.replace(/^\s*\/\*\*?\s?/, "").replace(/\s*\*\/\s*$/, "").replace(/^\s*\*\s?/, ""));
      if (/^\s*\/\*/.test(t)) break;
    }
  } else {
    for (; n >= 1 && out.length < 12; n--) {
      const m = /^\s*(?:\/\/[/!]?|#(?!!)|--)\s?(.*)$/.exec(lineAt(n));
      if (!m) break;
      out.unshift(m[1]);
    }
  }
  return out.join("\n").replace(/^\s*MARK:.*$/gm, "").trim();
}

/**
 * A declaration starting on `line` as code. A statement whose brackets don't
 * close on its own line (a long signature) runs on, up to 8 lines; the body
 * (from a `{` that ends a line) is left out.
 */
function statementFrom(lineAt: (n: number) => string, lineCount: number, line: number): string {
  const lines: string[] = [];
  let depth = 0;
  for (let n = line; n <= lineCount && lines.length < 8; n++) {
    let t = lineAt(n);
    const body = /\{\s*$/.test(t);
    if (body) t = t.replace(/\s*\{\s*$/, "");
    lines.push(t);
    for (const ch of t) depth += "([".includes(ch) ? 1 : ")]".includes(ch) ? -1 : 0;
    if (depth <= 0 || body) break;
  }
  // Dedent to the first line's indentation.
  const indent = /^\s*/.exec(lines[0])![0].length;
  return lines.map((l) => l.slice(Math.min(indent, /^\s*/.exec(l)![0].length))).join("\n").trimEnd().slice(0, 600);
}

/** "name: Type" for a parameter, and the function it belongs to ("has(…)"). */
function parameterOf(text: string, name: string, lineAt: (n: number) => string, line: number): { code: string; owner: string } {
  const at = new RegExp(`(?<![\\w$])${esc(name)}\\s*:`).exec(text);
  let code = name;
  if (at) {
    // The type runs to the next comma or closing bracket at the same depth.
    let depth = 0;
    let i = at.index + at[0].length;
    const start = i;
    for (; i < text.length; i++) {
      const ch = text[i];
      if ("([<{".includes(ch)) depth++;
      else if (")]>}".includes(ch)) {
        if (depth === 0) break;
        depth--;
      } else if (ch === "," && depth === 0) break;
    }
    const type = text.slice(start, i).trim().replace(/\s*=.*$/, (d) => ` ${d.trim()}`);
    code = `${name}: ${type}`;
  }
  // The function: on this line before the parameter, or a few lines up.
  const fnRe = /\b(?:func|def|fn|function|init|subscript)\s*([\w$]*)\s*(?:<[^>]*>)?\s*\(/g;
  for (let n = line; n >= Math.max(1, line - 6); n--) {
    const before = n === line ? text.slice(0, at?.index ?? text.length) : lineAt(n);
    const all = [...before.matchAll(fnRe)];
    if (all.length) return { code, owner: `${all[all.length - 1][1] || "init"}(…)` };
  }
  return { code, owner: "" };
}

/** Everything the card shows about the declaration of `name` on line `line`. */
export function describeDeclaration(lineAt: (n: number) => string, lineCount: number, line: number, name: string, kind: DeclKind): Omit<Declaration, "here" | "path"> {
  const text = lineAt(line);
  const col = columnOf(text, name);
  if (kind === "parameter") {
    const p = parameterOf(text, name, lineAt, line);
    return { code: p.code, docs: "", context: p.owner ? `Parameter of ${p.owner}` : "Parameter", kind, line, col };
  }
  const context = kind === "loop variable" ? "Loop variable" : kind === "case" ? "Enum case" : "";
  const code = kind === "loop variable" ? text.trim().replace(/\s*\{\s*$/, "") : statementFrom(lineAt, lineCount, line);
  return { code, docs: docCommentAbove(lineAt, line), context, kind, line, col };
}

export function localSymbolAt(state: EditorState, pos: number): LocalSymbol | null {
  const word = state.wordAt(pos);
  if (!word) return null;
  const name = state.sliceDoc(word.from, word.to);
  if (!IDENT.test(name) || name === "_" || !isName(state, word.from, word.to)) return null;

  const doc = state.doc;
  const hoverLine = doc.lineAt(word.from).number;
  const ranks = declarationPatterns(name).map((p) => p.kind);
  const useRe = new RegExp(`(?<![\\w$])${esc(name)}(?![\\w$])`, "g");
  let uses = 0;
  // The best match per kind: the nearest declaration at or above the hover
  // (the one in scope, usually), else the first one below it.
  let best: { rank: number; kind: DeclKind; line: number } | null = null;
  for (let i = 1; i <= doc.lines; i++) {
    const text = doc.line(i).text;
    const count = text.match(useRe)?.length ?? 0;
    if (!count) continue;
    uses += count;
    let kind = declarationKind(text, name);
    // A parameter on its own line of a long signature: "    limit: Int = 10,".
    const prev = i > 1 ? doc.line(i - 1).text : "";
    if ((!kind || kind === "assignment") && /[(,]\s*$/.test(prev) && new RegExp(`^\\s*(?:_\\s+|[\\w$]+\\s+)?${esc(name)}\\s*:(?!:)`).test(text)) kind = "parameter";
    if (!kind) continue;
    const rank = ranks.indexOf(kind);
    const above = i <= hoverLine;
    const better = !best || rank < best.rank || (rank === best.rank && above && (best.line > hoverLine || i > best.line));
    if (better) best = { rank, kind, line: i };
  }
  const lineAt = (n: number) => doc.line(n).text;
  const declaration = best ? { ...describeDeclaration(lineAt, doc.lines, best.line, name, best.kind), here: best.line === hoverLine } : null;
  return { name, from: word.from, to: word.to, declaration, uses };
}

/** Every place in the file with the same name as the one at `pos`, outside strings and comments. */
export function sameName(state: EditorState, pos: number, most = 500): { from: number; to: number }[] {
  const word = state.wordAt(pos);
  if (!word) return [];
  const name = state.sliceDoc(word.from, word.to);
  if (!IDENT.test(name) || !isName(state, word.from, word.to)) return [];
  const re = new RegExp(`(?<![\\w$])${esc(name)}(?![\\w$])`, "g");
  const out: { from: number; to: number }[] = [];
  for (let i = 1; i <= state.doc.lines && out.length < most; i++) {
    const line = state.doc.line(i);
    for (const m of line.text.matchAll(re)) {
      const from = line.from + m.index;
      if (isName(state, from, from + name.length)) out.push({ from, to: from + name.length });
    }
  }
  return out;
}

/** Whether a card is worth showing: a declaration somewhere, or a name this file uses more than once. */
export function worthShowing(s: LocalSymbol): boolean {
  return !!s.declaration || s.uses > 1;
}

/** Keywords that declare a new name in another file (not `extension` or `impl`, which add to one). */
export const WORKSPACE_DECL_WORDS = DECL_WORDS.split("|").filter((w) => w !== "extension" && w !== "impl").join("|");

/**
 * A regex (Rust's flavour: no lookaround) for lines that explicitly declare
 * `name`, to hand to the project search. Null for names it can't match safely.
 */
export function workspaceDeclarationQuery(name: string): string | null {
  if (!/^[A-Za-z_]\w*$/.test(name)) return null;
  return `\\b(?:${WORKSPACE_DECL_WORDS})\\s+(?:mut\\s+|async\\s+)?${name}\\b`;
}

export interface SearchHit {
  path: string;
  line: number;
  text: string;
}

/**
 * The best declaration among project-search hits: not the current file and
 * not a comment, the same kind of file first (Swift for Swift), then the
 * nearest folder.
 */
export function pickDeclaration(hits: SearchHit[], currentRel: string): SearchHit | null {
  const ext = (p: string) => p.slice(p.lastIndexOf(".") + 1);
  const dirParts = (p: string) => p.split("/").slice(0, -1);
  const here = dirParts(currentRel);
  const distance = (p: string) => {
    const there = dirParts(p);
    let common = 0;
    while (common < here.length && common < there.length && here[common] === there[common]) common++;
    return here.length + there.length - 2 * common;
  };
  return (
    hits
      .filter((h) => h.path !== currentRel && !COMMENT_LINE.test(h.text))
      .map((h) => ({ h, score: (ext(h.path) === ext(currentRel) ? 0 : 1000) + distance(h.path) }))
      .sort((a, b) => a.score - b.score || a.h.path.localeCompare(b.h.path) || a.h.line - b.h.line)[0]?.h ?? null
  );
}

/** The card's footer: where it's declared (the link text) and the rest. */
export function cardFooter(s: LocalSymbol): { prefix: string; link: string | null; suffix: string } {
  const uses = `${s.uses} use${s.uses === 1 ? "" : "s"} in this file`;
  const d = s.declaration;
  if (!d) return { prefix: "", link: null, suffix: uses };
  const what = d.context ? `${d.context} · ` : "";
  if (d.here) return { prefix: `${what}Declared here · `, link: null, suffix: uses };
  const link = d.path ? `${d.path}:${d.line}` : `line ${d.line}`;
  return { prefix: `${what}Declared ${d.path ? "in" : "on"} `, link, suffix: ` · ${uses}` };
}
