// Asks for symbols: a file's own (from its language server, else from its
// text: src/editor/symbols.ts) and, by name, the whole project's.

import * as api from "../api";
import { WORKSPACE_DECL_WORDS } from "../editor/localHover";
import { languageFor } from "../editor/languages";
import { viewForPath } from "../editor/registry";
import { fromServer, kindOf, symbolsInText, type CodeSymbol, type DocumentSymbol, type SymbolInformation, type SymbolKind } from "../editor/symbols";
import { getState } from "../store";
import { lspManager } from "./manager";
import { uriToPath } from "./positions";

/** An open file's symbols; null if it has no editor yet. */
export async function symbolsOf(path: string): Promise<CodeSymbol[] | null> {
  const answer = await lspManager.requestFirst<DocumentSymbol[] | SymbolInformation[]>(path, "textDocument/documentSymbol", "documentSymbolProvider", {}).catch(() => null);
  if (answer?.length) return fromServer(answer);
  const view = viewForPath(path);
  if (!view) return null;
  return languageFor(path).id === "plaintext" ? [] : symbolsInText(view.state);
}

export interface ProjectSymbol {
  name: string;
  kind: SymbolKind;
  path: string;
  line: number;
  col: number;
}

const MOST = 200;

/**
 * Declarations in the project whose names contain `query`. Servers only know
 * their own language and may still be reading the project, so a text search
 * for "class Que…", "fn que…" fills in the rest.
 */
export async function projectSymbols(query: string): Promise<ProjectSymbol[]> {
  const root = getState().root?.replace(/\/+$/, "");
  const word = query.trim();
  if (!root || !/^[\w$]+$/.test(word)) return [];
  const [answers, found] = await Promise.all([
    lspManager.askAll<SymbolInformation[]>("workspace/symbol", "workspaceSymbolProvider", { query: word }),
    api.search(root, `\\b(?:${WORKSPACE_DECL_WORDS})\\s+(?:mut\\s+|async\\s+)?\\w*${word.replace(/\$/g, "\\$")}\\w*`, true, false).catch(() => ({ hits: [] })),
  ]);
  const out = new Map<string, ProjectSymbol>();
  for (const s of answers.flat()) {
    const path = uriToPath(s.location.uri);
    if (!path.startsWith(root + "/") || !s.location.range) continue;
    const { line, character } = s.location.range.start;
    out.set(`${path}:${line + 1}`, { name: s.name, kind: kindOf(s.kind), path, line: line + 1, col: character + 1 });
  }
  const lower = word.toLowerCase();
  for (const h of found.hits) {
    // The hit runs from the keyword to the end of the name.
    const text = new TextDecoder().decode(new TextEncoder().encode(h.text).slice(h.start, h.end));
    const name = /[\w$]+$/.exec(text)?.[0];
    const key = `${root}/${h.path}:${h.line}`;
    if (!name?.toLowerCase().includes(lower) || out.has(key) || /^\s*(\/\/|#|\*|--)/.test(h.text)) continue;
    const kind = /^(class|struct|actor|extension|object|impl)\b/.test(text) ? "class" : /^(enum|protocol|interface|trait|type|typealias)\b/.test(text) ? "type" : /^(let|var|const|val)\b/.test(text) ? "variable" : "function";
    out.set(key, { name, kind, path: `${root}/${h.path}`, line: h.line, col: h.text.indexOf(name) + 1 });
  }
  // The closest names first: exact, then starting with it, then shorter.
  const rank = (s: ProjectSymbol) => (s.name.toLowerCase() === lower ? 0 : s.name.toLowerCase().startsWith(lower) ? 1 : 2);
  return [...out.values()].sort((a, b) => rank(a) - rank(b) || a.name.length - b.name.length || a.path.localeCompare(b.path)).slice(0, MOST);
}
