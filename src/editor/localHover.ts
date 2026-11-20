// Hover info for files no language server understands (Swift without a
// package, Ruby, Lua, TOML…): point at a name and see the line that declares
// it in this file, plus how often it's used. A guess from the text, not real
// analysis, so it's only used when no server answers hovers for the file
// (see hoverSource in src/lsp/extension.ts). Pure, so localHover.test.ts can
// check it against every language Loom highlights.

import type { EditorState } from "@codemirror/state";
import { ensureSyntaxTree } from "@codemirror/language";
import { classHighlighter, highlightTree } from "@lezer/highlight";

export interface LocalSymbol {
  name: string;
  from: number;
  to: number;
  /** The declaring line (trimmed), its 1-based number, and whether the hover is on it. */
  declaration: { text: string; line: number; here: boolean } | null;
  uses: number;
}

const IDENT = /^[A-Za-z_$][\w$]*$/;
/** Highlight classes that mean "language syntax or literal", not a name. */
const NOT_A_NAME = /\btok-(keyword|string2?|comment|number|bool|null|atom|literal|meta|operator|punctuation)\b/;
const DECL_WORDS = "let|var|const|val|func|function|fn|def|class|struct|enum|protocol|interface|type|typealias|extension|module|trait|impl|object|local|my|our|sub|macro|alias|actor|signal";

const esc = (s: string) => s.replace(/[$]/g, "\\$");

/** The ways a line can declare `name`, most explicit first. */
function declarationPatterns(name: string): RegExp[] {
  const n = esc(name);
  const end = "(?![\\w$])";
  return [
    new RegExp(`(?:^|[^\\w$.])(?:${DECL_WORDS})\\s+(?:mut\\s+|async\\s+)?${n}${end}`), // let x, def x, class X
    new RegExp(`^\\s*(?:export\\s+|readonly\\s+|static\\s+)*${n}\\s*(?::[^=]*)?=(?!=)`), // x = 1, x: Int = 1, X=1 (shell)
    new RegExp(`^\\s*(?:function\\s+)?${n}\\s*\\(\\)\\s*\\{`), // shell: name() {
    new RegExp(`\\bfor\\s+(?:\\(?\\s*)?(?:let\\s+|var\\s+|const\\s+)?${n}${end}`), // for x in
    new RegExp(`[(,]\\s*(?:_\\s+|\\w+\\s+)?${n}\\s*:`), // a parameter: f(x: Int), f(_ x: Int)
    new RegExp(`^\\s*\\[?${n}\\]?\\s*=`), // TOML / INI keys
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

export function localSymbolAt(state: EditorState, pos: number): LocalSymbol | null {
  const word = state.wordAt(pos);
  if (!word) return null;
  const name = state.sliceDoc(word.from, word.to);
  if (!IDENT.test(name) || name === "_" || !isName(state, word.from, word.to)) return null;

  const doc = state.doc;
  const hoverLine = doc.lineAt(word.from).number;
  const patterns = declarationPatterns(name);
  const useRe = new RegExp(`(?<![\\w$])${esc(name)}(?![\\w$])`, "g");
  let uses = 0;
  // The best match per pattern rank: the nearest declaration at or above the
  // hover (the one in scope, usually), else the first one below it.
  let best: { rank: number; line: number; text: string } | null = null;
  for (let i = 1; i <= doc.lines; i++) {
    const text = doc.line(i).text;
    const count = text.match(useRe)?.length ?? 0;
    if (!count) continue;
    uses += count;
    const rank = patterns.findIndex((re) => re.test(text));
    if (rank < 0) continue;
    const above = i <= hoverLine;
    const better =
      !best ||
      rank < best.rank ||
      (rank === best.rank && above && (best.line > hoverLine || i > best.line));
    if (better) best = { rank, line: i, text };
  }
  const declaration = best ? { text: best.text.trim().slice(0, 200), line: best.line, here: best.line === hoverLine } : null;
  if (!declaration && uses < 2) return null; // a lone word: nothing worth saying
  return { name, from: word.from, to: word.to, declaration, uses };
}

/** The hover card's text, as Markdown. */
export function localSymbolMarkdown(s: LocalSymbol, fence: string): string {
  const uses = `${s.uses} use${s.uses === 1 ? "" : "s"} in this file`;
  if (!s.declaration) return `\`${s.name}\` · ${uses}`;
  const where = s.declaration.here ? "Declared here" : `Declared on line ${s.declaration.line}`;
  return `\`\`\`${fence}\n${s.declaration.text}\n\`\`\`\n\n${where} · ${uses}`;
}
