// VS Code's shortcuts in Perihelion's terms: how a key is written, and which of
// its commands do the same thing here. Pure.

/** VS Code's command → Perihelion's. Only ones that do the same thing. */
export const COMMANDS: Record<string, string> = {
  "workbench.action.quickOpen": "palette.files",
  "workbench.action.showCommands": "palette.commands",
  "workbench.action.gotoLine": "palette.line",
  "workbench.action.gotoSymbol": "editor.goToSymbol",
  "workbench.action.showAllSymbols": "workspace.goToSymbol",
  "workbench.action.navigateBack": "go.back",
  "workbench.action.navigateForward": "go.forward",
  "workbench.action.files.openFolder": "workspace.openFolder",
  "workbench.action.files.openFileFolder": "workspace.openFolder",
  "workbench.action.closeFolder": "workspace.closeFolder",
  "workbench.action.newWindow": "window.new",
  "workbench.action.reloadWindow": "app.reload",
  "workbench.action.files.newUntitledFile": "file.new",
  "workbench.action.files.save": "file.save",
  "workbench.action.files.saveAs": "file.saveAs",
  "workbench.action.files.saveAll": "file.saveAll",
  "saveAll": "file.saveAll",
  "workbench.action.files.revert": "file.revert",
  "workbench.action.closeActiveEditor": "tab.close",
  "workbench.action.closeAllEditors": "tab.closeAll",
  "workbench.action.reopenClosedEditor": "tab.reopen",
  "workbench.action.nextEditor": "tab.next",
  "workbench.action.previousEditor": "tab.prev",
  "workbench.action.keepEditor": "tab.keep",
  "workbench.action.pinEditor": "tab.pin",
  "workbench.action.splitEditor": "view.splitEditor",
  "workbench.action.splitEditorRight": "view.splitEditor",
  "workbench.action.moveEditorToNextGroup": "view.moveEditorRight",
  "workbench.action.moveEditorToPreviousGroup": "view.moveEditorLeft",
  "workbench.action.toggleSidebarVisibility": "view.toggleSidebar",
  "workbench.action.toggleZenMode": "view.zen",
  "workbench.view.explorer": "view.explorer",
  "workbench.view.search": "view.search",
  "workbench.action.findInFiles": "view.search",
  "workbench.action.replaceInFiles": "search.replace",
  "workbench.view.scm": "scm.show",
  "workbench.view.extensions": "view.extensions",
  "workbench.actions.view.problems": "view.problems",
  "workbench.action.openSettings": "preferences.settings",
  "workbench.action.openSettingsJson": "preferences.settingsJson",
  "workbench.action.openGlobalKeybindings": "preferences.keyboardShortcuts",
  "workbench.action.selectTheme": "preferences.theme",
  "workbench.action.terminal.toggleTerminal": "terminal.toggle",
  "workbench.action.terminal.new": "terminal.new",
  "workbench.action.terminal.split": "terminal.split",
  "actions.find": "edit.find",
  "editor.action.nextMatchFindAction": "edit.findNext",
  "editor.action.previousMatchFindAction": "edit.findPrevious",
  "editor.action.startFindReplaceAction": "edit.replace",
  "editor.action.commentLine": "edit.toggleComment",
  "editor.action.blockComment": "edit.toggleBlockComment",
  "editor.action.smartSelect.expand": "edit.expandSelection",
  "expandLineSelection": "edit.selectLine",
  "editor.action.copyLinesUpAction": "edit.copyLineUp",
  "editor.action.copyLinesDownAction": "edit.copyLineDown",
  "editor.action.moveLinesUpAction": "edit.moveLineUp",
  "editor.action.moveLinesDownAction": "edit.moveLineDown",
  "editor.action.deleteLines": "edit.deleteLine",
  "editor.action.indentLines": "edit.indent",
  "editor.action.outdentLines": "edit.outdent",
  "editor.action.addSelectionToNextFindMatch": "edit.addNextOccurrence",
  "editor.action.selectHighlights": "edit.selectAllOccurrences",
  "editor.action.jumpToBracket": "edit.goToBracket",
  "editor.fold": "edit.fold",
  "editor.unfold": "edit.unfold",
  "editor.foldAll": "edit.foldAll",
  "editor.unfoldAll": "edit.unfoldAll",
  "editor.emmet.action.expandAbbreviation": "edit.expandAbbreviation",
  "editor.action.insertSnippet": "snippets.insert",
  "editor.action.revealDefinition": "editor.goToDefinition",
  "editor.action.goToImplementation": "editor.goToImplementation",
  "editor.action.goToTypeDefinition": "editor.goToTypeDefinition",
  "editor.action.goToReferences": "editor.findReferences",
  "references-view.findReferences": "editor.findReferences",
  "editor.action.peekDefinition": "editor.peekDefinition",
  "editor.action.peekImplementation": "editor.peekImplementation",
  "editor.action.referenceSearch.trigger": "editor.peekReferences",
  "editor.action.rename": "editor.rename",
  "editor.action.quickFix": "editor.quickFix",
  "editor.action.formatDocument": "editor.format",
  "editor.action.formatSelection": "editor.formatSelection",
  "editor.action.organizeImports": "editor.organizeImports",
  "editor.action.fixAll": "editor.fixAll",
  "editor.action.triggerSuggest": "editor.triggerSuggest",
  "editor.action.triggerParameterHints": "editor.parameterHints",
  "editor.action.marker.nextInFiles": "editor.nextProblem",
  "editor.action.marker.next": "editor.nextProblem",
  "editor.action.marker.prevInFiles": "editor.previousProblem",
  "editor.action.marker.prev": "editor.previousProblem",
  "workbench.action.debug.stepOver": "debug.stepOver",
  "workbench.action.debug.stepInto": "debug.stepIn",
  "workbench.action.debug.stepOut": "debug.stepOut",
  "editor.debug.action.toggleBreakpoint": "debug.toggleBreakpoint",
  "bookmarks.toggle": "bookmarks.toggle",
  "bookmarks.jumpToNext": "bookmarks.next",
  "bookmarks.jumpToPrevious": "bookmarks.previous",
  "bookmarks.list": "bookmarks.list",
  "workbench.files.action.compareWithClipboard": "compare.clipboard",
  "workbench.files.action.compareWithSaved": "compare.saved",
  "markdown.showPreview": "markdown.preview",
  "markdown.showPreviewToSide": "markdown.previewToSide",
};

const NAMED: Record<string, string> = {
  up: "ArrowUp", down: "ArrowDown", left: "ArrowLeft", right: "ArrowRight",
  pageup: "PageUp", pagedown: "PageDown", home: "Home", end: "End", insert: "Insert",
  escape: "Escape", enter: "Enter", tab: "Tab", backspace: "Backspace", delete: "Delete",
};

/**
 * "cmd+k cmd+t" → "Mod-k Mod-t". Null for one that can't be a shortcut here: a
 * key with no name in Perihelion, or a plain letter, which would stop you typing it.
 */
export function toBinding(key: string, mac: boolean): string | null {
  const strokes: string[] = [];
  for (const s of key.trim().toLowerCase().split(/\s+/)) {
    const parts = s.split("+");
    const last = parts.pop()!;
    const name = NAMED[last] ?? (/^f([1-9]|1\d|2[0-4])$/.test(last) ? last.toUpperCase() : /^[a-z0-9`\-=[\]\\;',./]$/.test(last) ? last : null);
    if (!name) return null;
    const mods = new Set<string>();
    for (const p of parts) {
      if (p === "cmd" || p === "meta" || p === "win") {
        if (!mac) return null; // the Windows key belongs to Windows
        mods.add("Mod");
      } else if (p === "ctrl") mods.add(mac ? "Ctrl" : "Mod");
      else if (p === "alt" || p === "option") mods.add("Alt");
      else if (p === "shift") mods.add("Shift");
      else return null;
    }
    const strong = mods.has("Mod") || mods.has("Ctrl") || mods.has("Alt");
    if (!strokes.length && !strong && !/^F\d/.test(name)) return null;
    strokes.push([...["Mod", "Ctrl", "Alt", "Shift"].filter((m) => mods.has(m)), name].join("-"));
  }
  return strokes.join(" ");
}

/** Conditions that hold wherever the command makes sense at all. */
const ALWAYS = /^(editorTextFocus|textInputFocus|editorFocus|editorIsOpen|!editorReadonly|!terminalFocus|terminal\.active|terminalProcessSupported|editorHas\w+)$/;

/** Whether a shortcut's "when" leaves it working everywhere, as Perihelion's do. */
export const everywhere = (when: unknown) => !when || (typeof when === "string" && when.split("&&").every((w) => ALWAYS.test(w.trim())));
