// Go to Symbol: in this file (⇧⌘O, or @ in Go to File) and in the project
// (⌘T, or #). The lists come from src/lsp/symbols.ts and show in the palette.
// The outline under the explorer is Outline.tsx.

import { EditorSelection } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { relativePath } from "../../api";
import { registerCommand } from "../../commands";
import { registerEditorMenuItems } from "../../editor/contextMenu";
import { activeEditorReady, revealPosition } from "../../editor/registry";
import { flatten, symbolAt } from "../../editor/symbols";
import { projectSymbols, symbolsOf } from "../../lsp/symbols";
import { showParameterHints } from "../../lsp/signature";
import type { PerihelionModule } from "../../moduleApi";
import { getState, toast } from "../../store";
import { pick } from "../../ui/Palette";
import { activeFilePath, openFile } from "../../workspace";
import { KIND_LABEL } from "./kinds";
import "./symbols.css";

async function goToSymbol() {
  const view = await activeEditorReady(2000);
  const path = activeFilePath();
  const tab = getState().active;
  if (!view || !path || !tab) return toast("Open a file first.");
  const symbols = await symbolsOf(path);
  if (!symbols?.length) return toast("No symbols in this file.");
  const list = flatten(symbols);
  const before = { selection: view.state.selection, scroll: view.scrollSnapshot() };
  const here = symbolAt(symbols, view.state.doc.lineAt(before.selection.main.head).number);
  const place = (line: number) => view.state.doc.line(Math.min(line, view.state.doc.lines));
  pick(
    "Go to a symbol in this file",
    list.map(({ symbol, inside }) => ({
      label: symbol.name,
      detail: inside.length ? `${KIND_LABEL[symbol.kind]} in ${inside.join(" › ")}` : KIND_LABEL[symbol.kind],
      run: () => revealPosition(tab, { line: symbol.line, col: symbol.col }),
      // Look without taking the keyboard from the palette.
      preview: () => {
        const at = Math.min(place(symbol.line).from + symbol.col - 1, place(symbol.line).to);
        view.dispatch({ selection: EditorSelection.cursor(at), effects: EditorView.scrollIntoView(at, { y: "center" }) });
      },
    })),
    { selected: Math.max(0, list.findIndex((l) => l.symbol === here)), onCancel: () => view.dispatch({ selection: before.selection, effects: before.scroll }) },
  );
}

function goToProjectSymbol() {
  const { root } = getState();
  if (!root) return toast("Open a folder first.");
  pick("Go to a class, function or type anywhere in the project", [], {
    search: async (query) =>
      (await projectSymbols(query)).map((s) => ({
        label: s.name,
        detail: `${KIND_LABEL[s.kind]} · ${relativePath(root, s.path)}:${s.line}`,
        run: () => void openFile(s.path, { line: s.line, col: s.col }),
      })),
  });
}

export const symbolsModule: PerihelionModule = {
  id: "symbols",
  name: "Symbols",
  description: "Go to any function, class or heading in the file or the project, and see the call you're typing.",
  activate() {
    registerCommand({ id: "editor.goToSymbol", category: "Go", title: "Go to Symbol in File…", key: "Mod-Shift-o", run: goToSymbol });
    registerCommand({ id: "workspace.goToSymbol", category: "Go", title: "Go to Symbol in Project…", key: "Mod-t", run: goToProjectSymbol });
    registerCommand({
      id: "editor.parameterHints",
      category: "Editor",
      title: "Show Parameter Hints",
      run: async () => {
        const view = await activeEditorReady(2000);
        if (!view) return;
        view.focus();
        showParameterHints(view);
      },
    });
    registerEditorMenuItems("symbols", 1, () => [{ label: "Go to Symbol…", command: "editor.goToSymbol" }]);
  },
};
