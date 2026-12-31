// How one file is indented: its project's .editorconfig says, else the file
// itself does (its first 500 lines), else your settings, where a "[python]"
// block for one language comes before the rest.

import { Compartment, EditorState, Facet, type Extension } from "@codemirror/state";
import { indentUnit } from "@codemirror/language";
import type { EditorView } from "@codemirror/view";
import * as api from "../api";
import { languageSetting, type Settings } from "../settings";
import { getState, update } from "../store";
import { parseEditorConfig, styleFor, type EditorConfigFile, type FileStyle } from "./editorconfig";
import { ownIndent } from "./indent";
import { isRemote } from "../remote";
import { languageFor } from "./languages";
import { isUntitled } from "./untitled";

export interface Indent {
  insertSpaces: boolean;
  tabSize: number;
}

const language = Facet.define<string, string>({ combine: (all) => all[0] ?? "" });
/** What the file, or its project, says over the settings. */
const says = Facet.define<Partial<Indent>, Partial<Indent>>({ combine: (all) => all[0] ?? {} });
const saysSlot = new Compartment();
const indentSlot = new Compartment();

/** The indentation in effect in an editor. */
export function indentOf(state: EditorState, s: Settings): Indent {
  const id = state.facet(language);
  return { insertSpaces: languageSetting(s, id, "insertSpaces"), tabSize: languageSetting(s, id, "tabSize"), ...state.facet(says) };
}

const extension = ({ insertSpaces, tabSize }: Indent): Extension => [EditorState.tabSize.of(tabSize), indentUnit.of(insertSpaces ? " ".repeat(tabSize) : "\t")];

/** For every editor: starts with the settings'. */
export const indentation = (s: Settings) => indentSlot.of(extension(s));
/** For a file's editor: lets the file have its say (settleIndent). */
export const fileIndentation = (path: string) => [language.of(languageFor(path).id), saysSlot.of([])];
/** After the settings changed. */
export const reindent = (state: EditorState, s: Settings) => indentSlot.reconfigure(extension(indentOf(state, s)));

function say(view: EditorView, what: Partial<Indent>) {
  view.dispatch({ effects: saysSlot.reconfigure(says.of(what)) });
  view.dispatch({ effects: reindent(view.state, getState().settings) });
  update((s) => ({ cursor: s.cursor && { ...s.cursor } })); // the status bar shows it
}

/** Works out a file's indentation once its editor is there, and again when its .editorconfig changes. */
export async function settleIndent(view: EditorView, path: string, still: () => boolean) {
  const { doc } = view.state;
  const s = getState().settings;
  const found = s.detectIndentation ? ownIndent((n) => doc.line(n).text, doc.lines, s.tabSize) : null;
  say(view, found ?? {}); // (also when it says nothing now, but did before)
  const { insertSpaces, tabSize } = await styleOf(path);
  if (!still() || (insertSpaces === undefined && tabSize === undefined)) return;
  say(view, { ...found, ...(insertSpaces === undefined ? {} : { insertSpaces }), ...(tabSize === undefined ? {} : { tabSize }) });
}

// ---------- reading .editorconfig ----------

const read = new Map<string, Promise<EditorConfigFile | null>>();
/** Call when an .editorconfig may have changed. */
export const forgetEditorConfigs = () => read.clear();

function configIn(dir: string) {
  let file = read.get(dir);
  if (!file) read.set(dir, (file = api.readFile(`${dir}/.editorconfig`).then((f) => parseEditorConfig(f.text, dir), () => null)));
  return file;
}

/** What the .editorconfig files above a file say about it. */
export async function styleOf(path: string): Promise<FileStyle> {
  const nowhere: boolean = isUntitled(path);
  if (nowhere) return {};
  const files: EditorConfigFile[] = [];
  const top = getState().root;
  for (let dir = path.slice(0, path.lastIndexOf("/")); dir && !dir.endsWith(":"); dir = dir.slice(0, dir.lastIndexOf("/"))) {
    const f = await configIn(dir);
    if (f) files.push(f);
    // Another machine's folder is all that's reachable there.
    if (f?.root || (dir === top && isRemote(path))) break;
  }
  return styleFor(files, path);
}
