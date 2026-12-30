// Format Document (⇧⌥F), Format Selection and format on save.
//
// textDocument/formatting answers with TextEdits rather than new text, so
// the cursor, folds and undo history survive: only the changed spots change.
// Not every server formats. A Python file is open in basedpyright (no
// formatter) and Ruff (a formatter), so the request goes to the first server
// that advertises documentFormattingProvider.
//
// Languages Prettier handles (JS/TS, JSON, CSS, Markdown, YAML, HTML, Vue)
// go to the built-in Prettier instead, unless "prettier": false
// (src/editor/prettier.ts).

import type { EditorView } from "@codemirror/view";
import { getState, toast } from "../store";
import { languageSetting } from "../settings";
import { languageFor } from "../editor/languages";
import { formatWithPrettier, prettierParser } from "../editor/prettier";
import { lspManager } from "./manager";
import { toLsp } from "./positions";
import { applyEditsToView } from "./apply";
import type { TextEdit } from "./edits";
import { keyText } from "../commands";

/** FormattingOptions from settings, honouring "[python]": { "tabSize": … } blocks. */
function options(languageId: string) {
  const s = getState().settings;
  return {
    tabSize: languageSetting(s, languageId, "tabSize"),
    insertSpaces: languageSetting(s, languageId, "insertSpaces"),
    trimTrailingWhitespace: s.trimTrailingWhitespace,
  };
}

interface FormatOpts {
  /** Only these lines (Format Selection). */
  range?: { from: number; to: number };
  /** Format on save: no "no formatter" toast, and a shorter wait. */
  quiet?: boolean;
}

/** Formats the document (or a range) in place. Resolves true if anything changed. */
/** Whether Prettier formats this file (it handles the language, and the setting is on). */
export function usesPrettier(path: string): boolean {
  return getState().settings.prettier && prettierParser(languageFor(path).id, path) !== null;
}

const notedSkipped = new Set<string>();

async function prettierFormat(view: EditorView, path: string, o: FormatOpts): Promise<boolean> {
  try {
    const { changed, config } = await formatWithPrettier(view, path, languageFor(path).id, getState().root, o.range);
    if (config.skipped && !config.source && !o.quiet && !notedSkipped.has(config.skipped)) {
      notedSkipped.add(config.skipped);
      toast(`Formatted with Prettier's defaults: Perihelion doesn't run ${config.skipped.slice(config.skipped.lastIndexOf("/") + 1)}. Put the settings in .prettierrc to use them.`);
    }
    return changed;
  } catch (e) {
    // A syntax error: Prettier says where. Show the first line, not the code frame.
    const msg = String(e instanceof Error ? e.message : e).split("\n")[0];
    if (!o.quiet) toast(`Prettier couldn't format this file: ${msg}`, "error");
    else toast(`Saved without formatting: ${msg}`, "error");
    return false;
  }
}

export async function formatDocument(view: EditorView, path: string, o: FormatOpts = {}): Promise<boolean> {
  if (usesPrettier(path)) return prettierFormat(view, path, o);
  const lang = languageFor(path);
  const capability = o.range ? "documentRangeFormattingProvider" : "documentFormattingProvider";
  const [server] = await lspManager.handles(path, capability);
  if (!server) {
    if (o.range) return formatDocument(view, path, { quiet: o.quiet }); // no range formatter: do the whole file
    if (!o.quiet) toast(`No language server formats ${lang.name} here${lang.id === "python" ? ` (install Ruff from ${keyText("view.extensions")} → Languages)` : ""}.`);
    return false;
  }
  const before = view.state.doc;
  const params: Record<string, unknown> = { options: options(lang.id) };
  if (o.range) params.range = { start: toLsp(before, o.range.from), end: toLsp(before, o.range.to) };
  const edits = await server.request<TextEdit[] | null>(
    o.range ? "textDocument/rangeFormatting" : "textDocument/formatting",
    params,
    o.quiet ? 5_000 : 15_000,
  );
  // Typing while the server worked makes its edits stale; drop them.
  if (view.state.doc !== before || !edits?.length) return false;
  return applyEditsToView(view, edits, "lsp.format");
}

/** Format Selection: the whole lines the selection touches (the cursor's line if it's empty). */
export function formatSelection(view: EditorView, path: string) {
  const sel = view.state.selection.main;
  const doc = view.state.doc;
  return formatDocument(view, path, { range: { from: doc.lineAt(sel.from).from, to: doc.lineAt(sel.to).to } });
}

const warned = new Set<string>();

/** The before-save hook: formats when formatOnSave is on for the file's language. */
export async function formatOnSave(path: string, view: EditorView) {
  const lang = languageFor(path);
  if (!languageSetting(getState().settings, lang.id, "formatOnSave")) return;
  if (usesPrettier(path)) {
    await prettierFormat(view, path, { quiet: true });
    return;
  }
  if (!(await lspManager.handles(path, "documentFormattingProvider")).length) {
    // Say so once per language, not on every ⌘S.
    if (!warned.has(lang.id)) toast(`Format on save is on, but no language server formats ${lang.name} here.`);
    warned.add(lang.id);
    return;
  }
  try {
    await formatDocument(view, path, { quiet: true });
  } catch (e) {
    toast(`Couldn't format before saving: ${e instanceof Error ? e.message : e}`, "error");
  }
}
