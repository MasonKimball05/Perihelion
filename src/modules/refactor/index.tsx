// Language-server refactoring and navigation: Rename Symbol (F2), Find All
// References (⇧F12), Go to Implementation (⌘F12), Go to Type Definition,
// Format Document (⇧⌥F), Format Selection, and format on save.
//
// The protocol work lives in src/lsp/ (rename.ts, locations.ts, format.ts,
// and apply.ts for WorkspaceEdits); this module only wires it into the app.

import type { EditorView } from "@codemirror/view";
import { startCompletion } from "@codemirror/autocomplete";
import { registerCommand, keyText } from "../../commands";
import { registerPanel, type PerihelionModule } from "../../moduleApi";
import { activeEditor, activeEditorReady, revealPosition } from "../../editor/registry";
import { activeFilePath, registerBeforeSave } from "../../workspace";
import { getState, toast } from "../../store";
import { stepProblem } from "../../lsp/problemNav";
import { renameSymbol } from "../../lsp/rename";
import { findReferences, goToLocations } from "../../lsp/locations";
import { formatDocument, formatOnSave, formatSelection } from "../../lsp/format";
import { codeActionsOnSave, quickFix, runSourceActions } from "../../lsp/codeActions";
import { ReferencesPanel } from "./ReferencesPanel";
import { peekLocations, peekReferences } from "../../lsp/peek";
import { registerEditorMenuItems } from "../../editor/contextMenu";
import "./refactor.css";

/** Runs `f` on the focused file editor; a no-op elsewhere (F2 in the terminal does nothing). */
const inEditor = (f: (view: EditorView, path: string) => unknown) => async () => {
  // A file opened a moment ago (or by a startup command) may still be mounting.
  const view = activeEditor() ?? (await activeEditorReady(5000));
  const path = activeFilePath();
  if (!view || !path) return;
  try {
    await f(view, path);
  } catch (e) {
    toast(e instanceof Error ? e.message : String(e), "error");
  }
};

/** F8 / ⇧F8: put the cursor on the next (previous) problem and say what it is. */
const goToProblem = (dir: 1 | -1) =>
  inEditor((view, path) => {
    const head = view.state.selection.main.head;
    const line = view.state.doc.lineAt(head);
    const d = stepProblem(getState().diagnostics[path] ?? [], line.number, head - line.from + 1, dir);
    if (!d) return toast("No problems in this file.");
    const tab = getState().active;
    if (tab) revealPosition(tab, { line: d.line, col: d.col });
    toast(`${d.message.split("\n")[0]}${d.source ? ` (${d.source})` : ""}  ·  ${keyText("editor.quickFix")} for fixes`, d.severity === "error" ? "error" : "info");
  });

export const refactorModule: PerihelionModule = {
  id: "refactor",
  name: "Refactor",
  description: "Rename symbol, find references, go to implementation and format, via language servers.",
  activate() {
    registerPanel({ id: "references", title: "References", order: 15, component: ReferencesPanel });
    // Code actions first (organize imports, fix all), then formatting: VS Code's order.
    registerBeforeSave("codeActionsOnSave", codeActionsOnSave);
    registerBeforeSave("formatOnSave", formatOnSave);
    const cmds: Parameters<typeof registerCommand>[0][] = [
      { id: "editor.rename", category: "Refactor", title: "Rename Symbol", key: "F2", run: inEditor(renameSymbol) },
      { id: "editor.quickFix", category: "Refactor", title: "Quick Fix…", key: "Mod-.", run: inEditor((v, p) => quickFix(v, p)) },
      // Ctrl-Space already does this in the editor; this puts it in the palette.
      { id: "editor.triggerSuggest", category: "Editor", title: "Trigger Suggest", run: inEditor((v) => void startCompletion(v)) },
      { id: "editor.nextProblem", category: "Go", title: "Go to Next Problem", key: "F8", run: goToProblem(1) },
      { id: "editor.previousProblem", category: "Go", title: "Go to Previous Problem", key: "Shift-F8", run: goToProblem(-1) },
      {
        id: "editor.organizeImports",
        category: "Source",
        title: "Organize Imports",
        key: "Alt-Shift-o",
        run: inEditor((v, p) => runSourceActions(v, p, ["source.organizeImports"]).then(() => undefined)),
      },
      { id: "editor.fixAll", category: "Source", title: "Fix All Auto-Fixable Problems", run: inEditor((v, p) => runSourceActions(v, p, ["source.fixAll"]).then(() => undefined)) },
      { id: "editor.peekDefinition", category: "Go", title: "Peek Definition", key: "Alt-F12", run: inEditor((v, p) => peekLocations(v, p, "definition")) },
      { id: "editor.peekImplementation", category: "Go", title: "Peek Implementation", key: "Mod-Shift-F12", run: inEditor((v, p) => peekLocations(v, p, "implementation")) },
      { id: "editor.peekReferences", category: "Go", title: "Peek References", key: "Alt-Shift-F12", run: inEditor((v, p) => peekReferences(v, p)) },
      { id: "editor.findReferences", category: "Go", title: "Find All References", key: "Shift-F12", run: inEditor((v, p) => findReferences(v, p)) },
      {
        id: "editor.goToImplementation",
        category: "Go",
        title: "Go to Implementation",
        key: "Mod-F12",
        run: inEditor((v, p) => goToLocations(v, p, "implementation")),
      },
      { id: "editor.goToTypeDefinition", category: "Go", title: "Go to Type Definition", run: inEditor((v, p) => goToLocations(v, p, "typeDefinition")) },
      { id: "editor.format", category: "Format", title: "Format Document", key: "Shift-Alt-f", run: inEditor((v, p) => formatDocument(v, p)) },
      { id: "editor.formatSelection", category: "Format", title: "Format Selection", run: inEditor(formatSelection) },
    ];
    for (const c of cmds) registerCommand(c);

    // The right-click menu: navigation and refactoring come first, like VS Code.
    registerEditorMenuItems("refactor", 0, () => [
      { label: "Go to Definition", command: "editor.goToDefinition" },
      { label: "Peek Definition", command: "editor.peekDefinition" },
      { label: "Peek Implementation", command: "editor.peekImplementation" },
      { label: "Find All References", command: "editor.findReferences" },
      { label: "Peek References", command: "editor.peekReferences" },
      { label: "Rename Symbol", command: "editor.rename" },
      { label: "Quick Fix…", command: "editor.quickFix" },
      { label: "Format Document", command: "editor.format" },
    ]);
  },
};
