// Editor actions as commands, so the menu bar (and the palette) can run them:
// Find, Toggle Comment, Move Line, Fold… They call CodeMirror's own
// commands on the active editor. Their keys stay CodeMirror's (the editor
// handles them while it has focus); `hint` only shows those keys in menus.

import { closeSearchPanel, findNext, findPrevious, openSearchPanel, selectNextOccurrence, selectSelectionMatches } from "@codemirror/search";
import {
  copyLineDown,
  copyLineUp,
  cursorMatchingBracket,
  deleteLine,
  indentLess,
  indentMore,
  moveLineDown,
  moveLineUp,
  selectLine,
  selectParentSyntax,
  toggleBlockComment,
  toggleComment,
} from "@codemirror/commands";
import { foldAll, foldCode, unfoldAll, unfoldCode } from "@codemirror/language";
import type { EditorView } from "@codemirror/view";
import type { Command } from "../../commands";
import { activeEditor } from "../../editor/registry";
import { expandAbbreviation } from "../../editor/emmet";
import { toast } from "../../store";

type Run = (view: EditorView) => boolean;

/** Runs a CodeMirror command on the active editor, and gives the editor focus (a menu click takes it away). */
function inEditor(run: Run) {
  return () => {
    const view = activeEditor();
    if (!view) return toast("Open a file first.");
    view.focus();
    run(view);
  };
}

/** Open the find panel with the replace field focused. */
const openReplace: Run = (view) => {
  openSearchPanel(view);
  requestAnimationFrame(() => view.dom.querySelector<HTMLInputElement>(".cm-search input[name=replace]")?.focus());
  return true;
};

const C = (id: string, title: string, run: Run, hint?: Command["hint"], category = "Edit"): Command => ({
  id,
  title,
  category,
  run: inEditor(run),
  ...(hint ? { hint } : {}),
});

export const EDIT_COMMANDS: Command[] = [
  C("edit.find", "Find", openSearchPanel, "Mod-f"),
  C("edit.findNext", "Find Next", findNext, "Mod-g"),
  C("edit.findPrevious", "Find Previous", findPrevious, "Mod-Shift-g"),
  C("edit.replace", "Replace", openReplace),
  C("edit.closeFind", "Close Find", closeSearchPanel),
  C("edit.toggleComment", "Toggle Line Comment", toggleComment, "Mod-/"),
  C("edit.toggleBlockComment", "Toggle Block Comment", toggleBlockComment, { mac: "Ctrl-Shift-a", other: "Alt-Shift-a" }),
  // No key hint: in the Mac's menu bar Tab would become a shortcut for the whole app.
  C("edit.expandAbbreviation", "Expand Abbreviation (Emmet)", expandAbbreviation),
  C("edit.expandSelection", "Expand Selection", selectParentSyntax, "Mod-i", "Selection"),
  C("edit.selectLine", "Select Line", selectLine, { mac: "Ctrl-l", other: "Alt-l" }, "Selection"),
  C("edit.copyLineUp", "Copy Line Up", copyLineUp, "Alt-Shift-ArrowUp", "Selection"),
  C("edit.copyLineDown", "Copy Line Down", copyLineDown, "Alt-Shift-ArrowDown", "Selection"),
  C("edit.moveLineUp", "Move Line Up", moveLineUp, "Alt-ArrowUp", "Selection"),
  C("edit.moveLineDown", "Move Line Down", moveLineDown, "Alt-ArrowDown", "Selection"),
  C("edit.deleteLine", "Delete Line", deleteLine, "Mod-Shift-k", "Selection"),
  C("edit.indent", "Indent Line", indentMore, "Mod-]", "Selection"),
  C("edit.outdent", "Outdent Line", indentLess, "Mod-[", "Selection"),
  C("edit.addNextOccurrence", "Add Next Occurrence", selectNextOccurrence, "Mod-d", "Selection"),
  C("edit.selectAllOccurrences", "Select All Occurrences", selectSelectionMatches, "Mod-Shift-l", "Selection"),
  C("edit.goToBracket", "Go to Bracket", cursorMatchingBracket, "Mod-Shift-\\", "Go"),
  C("edit.fold", "Fold", foldCode, { mac: "Mod-Alt-[", other: "Ctrl-Shift-[" }, "View"),
  C("edit.unfold", "Unfold", unfoldCode, { mac: "Mod-Alt-]", other: "Ctrl-Shift-]" }, "View"),
  C("edit.foldAll", "Fold All", foldAll, "Ctrl-Alt-[", "View"),
  C("edit.unfoldAll", "Unfold All", unfoldAll, "Ctrl-Alt-]", "View"),
];
