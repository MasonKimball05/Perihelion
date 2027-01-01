// The menu bar: on a Mac the one at the top of the screen, on Windows the bar
// under the window's title. Laid out like VS Code's, with PyCharm's Git menu
// and an AI menu for Claude and the local model. Every item runs a Perihelion
// command (so it obeys the user's keybindings), except the standard edit and
// window items, which are the system's own ("roles").
//
// This file is pure (tested in menu.test.ts): it turns the layout into what
// Rust builds (src-tauri/src/menu.rs). menu.ts sends it and runs the clicks.

import { displayBinding, normalize } from "./keys";

export type Role =
  | "about" | "services" | "hide" | "hideOthers" | "showAll" | "quit"
  | "undo" | "redo" | "cut" | "copy" | "paste" | "selectAll"
  | "minimize" | "maximize" | "fullscreen" | "closeWindow";

/** One line of a menu as laid out below. */
export type Entry =
  | string // a command id
  | { command: string; label: string } // a command with a menu-specific label
  | "-"
  | { role: Role; label?: string }
  | { submenu: string; items: Entry[] };

/** What Rust gets. */
export type NativeItem =
  | { kind: "command"; id: string; label: string; accelerator?: string }
  | { kind: "separator" }
  | { kind: "role"; role: Role; label?: string }
  | { kind: "submenu"; label: string; items: NativeItem[] };

export interface NativeMenu {
  label: string;
  items: NativeItem[];
  /** macOS: the Window menu lists open windows; the Help menu gets the search box. */
  special?: "window" | "help";
}

export interface CommandInfo {
  title: string;
  /** The binding (after the user's overrides), or a hint for keys the editor handles itself. */
  key: string;
}

type Platform = "mac" | "windows";

const MAC_ONLY = new Set<Role>(["about", "services", "hide", "hideOthers", "showAll", "fullscreen"]);

/** The layout. Commands that don't exist (a module turned off) are left out. */
export function layout(platform: Platform): { label: string; items: Entry[]; special?: NativeMenu["special"] }[] {
  const mac = platform === "mac";
  const app = { label: "Perihelion", items: [
    { role: "about", label: "About Perihelion" },
    { command: "updates.check", label: "Check for Updates…" },
    "-",
    { command: "preferences.settings", label: "Settings…" },
    { command: "preferences.keyboardShortcuts", label: "Keyboard Shortcuts" },
    { command: "preferences.theme", label: "Color Theme…" },
    { command: "preferences.moveIn", label: "Move In from VS Code…" },
    "-",
    { role: "services" },
    "-",
    { role: "hide", label: "Hide Perihelion" },
    { role: "hideOthers" },
    { role: "showAll" },
    "-",
    { role: "quit", label: "Quit Perihelion" },
  ] as Entry[] };

  const file: Entry[] = [
    "file.new",
    "window.new",
    "-",
    "workspace.openFolder",
    "window.openFolder",
    "workspace.closeFolder",
    "workspace.openRemoteFolder",
    "-",
    "file.save",
    "file.saveAs",
    "file.saveAll",
    "file.revert",
    { submenu: "Compare", items: [
      { command: "compare.file", label: "Active File With…" },
      { command: "compare.clipboard", label: "With Clipboard" },
      { command: "compare.saved", label: "With Saved" },
    ] },
    { command: "history.file", label: "Local History for This File" },
    { command: "history.project", label: "Recent Changes (Local History)" },
    "-",
    ...(mac
      ? []
      : ([
          { submenu: "Preferences", items: ["preferences.settings", "preferences.keyboardShortcuts", "preferences.theme", { command: "preferences.moveIn", label: "Move In from VS Code…" }, "preferences.settingsJson", "preferences.css"] },
          "-",
        ] as Entry[])),
    "tab.keep",
    "tab.pin",
    { command: "tab.close", label: "Close Editor" },
    { command: "tab.closeAll", label: "Close All Editors" },
    "tab.reopen",
    { role: "closeWindow", label: "Close Window" },
    ...(mac ? [] : (["-", { role: "quit", label: "Exit" }] as Entry[])),
  ];

  const edit: Entry[] = [
    { role: "undo" },
    { role: "redo" },
    "-",
    { role: "cut" },
    { role: "copy" },
    { role: "paste" },
    "-",
    { command: "edit.find", label: "Find" },
    { command: "edit.findNext", label: "Find Next" },
    { command: "edit.findPrevious", label: "Find Previous" },
    { command: "edit.replace", label: "Replace" },
    "-",
    { command: "view.search", label: "Find in Files" },
    { command: "search.replace", label: "Replace in Files" },
    "-",
    { command: "edit.toggleComment", label: "Toggle Line Comment" },
    { command: "edit.toggleBlockComment", label: "Toggle Block Comment" },
    "-",
    "snippets.insert",
    { command: "edit.expandAbbreviation", label: "Expand Abbreviation" },
    "editor.parameterHints",
    { command: "editor.format", label: "Format Document" },
    { command: "editor.formatSelection", label: "Format Selection" },
  ];

  const selection: Entry[] = [
    { role: "selectAll" },
    { command: "edit.expandSelection", label: "Expand Selection" },
    { command: "edit.selectLine", label: "Select Line" },
    "-",
    { command: "edit.copyLineUp", label: "Copy Line Up" },
    { command: "edit.copyLineDown", label: "Copy Line Down" },
    { command: "edit.moveLineUp", label: "Move Line Up" },
    { command: "edit.moveLineDown", label: "Move Line Down" },
    { command: "edit.deleteLine", label: "Delete Line" },
    "-",
    { command: "edit.indent", label: "Indent Line" },
    { command: "edit.outdent", label: "Outdent Line" },
    "-",
    { command: "edit.addNextOccurrence", label: "Add Next Occurrence" },
    { command: "edit.selectAllOccurrences", label: "Select All Occurrences" },
  ];

  const view: Entry[] = [
    "palette.commands",
    "-",
    { command: "view.explorer", label: "Explorer" },
    { command: "view.search", label: "Search" },
    { command: "scm.show", label: "Source Control" },
    { command: "debug.show", label: "Run and Debug" },
    { command: "view.extensions", label: "Extensions" },
    { command: "claude.focus", label: "Claude" },
    { command: "localAi.focus", label: "Local AI" },
    "-",
    { command: "view.problems", label: "Problems" },
    { command: "tests.show", label: "Tests" },
    { command: "debug.console", label: "Debug Console" },
    { command: "terminal.toggle", label: "Terminal" },
    "-",
    { command: "view.toggleSidebar", label: "Toggle Sidebar" },
    { command: "view.zen", label: "Focus on the Editor" },
    { command: "view.splitEditor", label: "Split Editor Right" },
    { command: "preview.toggle", label: "Toggle Preview" },
    { command: "markdown.previewToSide", label: "Open Markdown Preview to the Side" },
    "-",
    { submenu: "Folding", items: [
      { command: "edit.fold", label: "Fold" },
      { command: "edit.unfold", label: "Unfold" },
      { command: "edit.foldAll", label: "Fold All" },
      { command: "edit.unfoldAll", label: "Unfold All" },
    ] },
    "-",
    mac ? { role: "fullscreen" } : { command: "window.toggleFullScreen", label: "Toggle Full Screen" },
  ];

  const go: Entry[] = [
    "go.back",
    "go.forward",
    "-",
    "palette.files",
    "editor.goToSymbol",
    "workspace.goToSymbol",
    "palette.line",
    "-",
    "tab.next",
    "tab.prev",
    { command: "edit.goToBracket", label: "Go to Bracket" },
    "-",
    "editor.goToDefinition",
    "editor.goToTypeDefinition",
    "editor.goToImplementation",
    "editor.findReferences",
    "editor.peekDefinition",
    "editor.peekReferences",
    "editor.peekImplementation",
    "-",
    "editor.nextProblem",
    "editor.previousProblem",
    "view.nextListedError",
    "view.previousListedError",
    { submenu: "Bookmarks", items: [
      { command: "bookmarks.toggle", label: "Toggle Bookmark" },
      { command: "bookmarks.next", label: "Next" },
      { command: "bookmarks.previous", label: "Previous" },
      { command: "bookmarks.list", label: "List…" },
      "-",
      { command: "bookmarks.clear", label: "Remove All" },
    ] },
    "git.nextChange",
    "git.previousChange",
  ];

  const refactor: Entry[] = [
    "editor.rename",
    "editor.quickFix",
    "-",
    "editor.organizeImports",
    "editor.fixAll",
  ];

  const run: Entry[] = [
    { command: "debug.start", label: "Start Debugging" },
    { command: "run.run", label: "Run Without Debugging" },
    "debug.stop",
    "debug.restart",
    "-",
    { command: "run.choose", label: "Choose Run Configuration…" },
    { command: "run.edit", label: "Edit Run Configurations" },
    { command: "run.stop", label: "Stop Run" },
    "-",
    "debug.stepOver",
    "debug.stepIn",
    "debug.stepOut",
    "debug.runToCursor",
    "debug.pause",
    "-",
    "debug.toggleBreakpoint",
    "debug.removeAllBreakpoints",
  ];

  const git: Entry[] = [
    { command: "scm.show", label: "Source Control" },
    { command: "repos.history", label: "History" },
    { command: "repos.dashboard", label: "Repos Dashboard" },
    "-",
    "git.fetch",
    "git.pullRebase",
    "git.switchBranch",
    "git.stash",
    "-",
    "scm.stageAll",
    "scm.unstageAll",
    "git.undoCommit",
    "-",
    "git.toggleBlame",
    "git.toggleLineBlame",
    "git.showLineCommit",
    "-",
    "git.createPr",
    "git.interactiveRebase",
    { submenu: "Merge / Rebase", items: ["git.continue", "git.skip", "git.abort", "-", "git.acceptAllCurrent", "git.acceptAllIncoming", "git.acceptAllBoth"] },
  ];

  const ai: Entry[] = [
    { command: "editHere.start", label: "Edit in Place…" },
    "-",
    { submenu: "Claude", items: [
      { command: "claude.focus", label: "Show Claude" },
      { command: "claude.new", label: "New Conversation" },
      { command: "claude.continue", label: "Continue Last Conversation" },
      "-",
      { command: "claude.ask", label: "Ask About This" },
      { command: "claude.explain", label: "Explain This" },
      { command: "claude.quickExplain", label: "Quick Explain" },
      { command: "claude.fix", label: "Fix This Problem" },
      { command: "claude.tests", label: "Write Tests for This" },
      { command: "claude.addSelection", label: "Add Selection to Claude" },
      { command: "claude.sendToLocalAI", label: "Send Selection to Local AI" },
      "-",
      { command: "claude.stop", label: "Stop" },
    ] },
    { submenu: "Local AI", items: [
      { command: "localAi.focus", label: "Show Local AI" },
      { command: "localAi.new", label: "New Conversation" },
      { command: "localAi.history", label: "Earlier Conversations…" },
      { command: "localAi.activity", label: "Show Full Activity" },
      { command: "localAi.pickModel", label: "Choose Model…" },
      "-",
      { command: "localAi.ask", label: "Ask About This" },
      { command: "localAi.explain", label: "Explain This" },
      { command: "localAi.fix", label: "Fix This Problem" },
      { command: "localAi.tests", label: "Write Tests for This" },
      { command: "localAi.askClaude", label: "Ask Claude About the Last Answer" },
      { command: "localAi.togglePair", label: "Pair with Claude" },
      "-",
      { command: "localAi.stop", label: "Stop" },
      "-",
      { command: "localAi.editInstructions", label: "Your Instructions (Every Project)…" },
      { command: "localAi.editProjectInstructions", label: "This Project's Instructions…" },
      { command: "preferences.localAi", label: "Settings…" },
    ] },
  ];

  const terminal: Entry[] = ["terminal.new", "terminal.split", "terminal.toggle", "terminal.find", "terminal.previousCommand", "terminal.nextCommand", "terminal.openInUmbra", "-", "run.run", "run.stop"];

  const window: Entry[] = [
    { role: "minimize" },
    { role: "maximize", label: mac ? "Zoom" : "Maximize" },
    "-",
    "view.focusGroup1",
    "view.focusGroup2",
    "view.focusGroup3",
    "view.moveEditorLeft",
    "view.moveEditorRight",
  ];

  const help: Entry[] = [
    { command: "palette.commands", label: "Show All Commands" },
    { command: "preferences.keyboardShortcuts", label: "Keyboard Shortcuts" },
    "-",
    "modules.list",
    "modules.new",
    "-",
    { command: "updates.releaseNotes", label: "Release Notes" },
    { command: "help.licenses", label: "Third-Party Licenses" },
    "-",
    "app.reload",
    "preview.devtools",
    ...(mac ? [] : (["-", { role: "about", label: "About Perihelion" }] as Entry[])),
  ];

  return [
    ...(mac ? [app] : []),
    { label: mac ? "File" : "&File", items: file },
    { label: mac ? "Edit" : "&Edit", items: edit },
    { label: mac ? "Selection" : "&Selection", items: selection },
    { label: mac ? "View" : "&View", items: view },
    { label: mac ? "Go" : "&Go", items: go },
    { label: mac ? "Refactor" : "Re&factor", items: refactor },
    { label: mac ? "Run" : "&Run", items: run },
    { label: mac ? "Git" : "G&it", items: git },
    { label: mac ? "AI" : "&AI", items: ai },
    { label: mac ? "Terminal" : "&Terminal", items: terminal },
    { label: mac ? "Window" : "&Window", items: window, special: "window" },
    { label: mac ? "Help" : "&Help", items: help, special: "help" },
  ];
}

/**
 * Builds the menus for Rust. `lookup` gives a command's title and key (or
 * null if it isn't registered). On a Mac a key becomes the item's native
 * shortcut; on Windows it's shown after a tab (Windows' own convention) and
 * Perihelion's key handler does the work, so a key never runs a command twice.
 */
export function buildMenus(platform: Platform, lookup: (id: string) => CommandInfo | null): NativeMenu[] {
  const mac = platform === "mac";
  const convert = (entries: Entry[]): NativeItem[] => {
    const out: NativeItem[] = [];
    for (const e of entries) {
      if (e === "-") out.push({ kind: "separator" });
      else if (typeof e === "object" && "role" in e) {
        if (mac || !MAC_ONLY.has(e.role)) out.push({ kind: "role", role: e.role, ...(e.label ? { label: e.label } : {}) });
      } else if (typeof e === "object" && "submenu" in e) {
        const items = convert(e.items);
        if (items.some((i) => i.kind !== "separator")) out.push({ kind: "submenu", label: e.submenu, items });
      } else {
        const id = typeof e === "string" ? e : e.command;
        const info = lookup(id);
        if (!info) continue;
        const label = typeof e === "string" ? info.title : e.label;
        const accel = mac ? toAccelerator(info.key) : null;
        const shown = mac ? "" : displayBinding(firstStroke(info.key), false);
        out.push({
          kind: "command",
          id,
          label: escapeAmp(label, mac) + (shown ? `\t${shown}` : ""),
          ...(accel ? { accelerator: accel } : {}),
        });
      }
    }
    return tidy(out);
  };
  return layout(platform)
    .map((m) => ({ label: m.label, items: convert(m.items), ...(m.special ? { special: m.special } : {}) }))
    .filter((m) => m.items.length > 0);
}

/** Separators only between items: none first, last or doubled (left behind by missing commands). */
function tidy(items: NativeItem[]): NativeItem[] {
  const out: NativeItem[] = [];
  for (const i of items) {
    if (i.kind === "separator" && (out.length === 0 || out[out.length - 1].kind === "separator")) continue;
    out.push(i);
  }
  while (out.length && out[out.length - 1].kind === "separator") out.pop();
  return out;
}

/** Windows reads "&" as "underline the next letter"; a literal one is "&&". */
const escapeAmp = (label: string, mac: boolean) => (mac ? label : label.replace(/&/g, "&&"));

/** A single-stroke binding, or "" for a chord ("⌘K ⌘T"), which a menu can't show as its shortcut. */
function firstStroke(binding: string): string {
  const b = binding.trim();
  return b && !/\s/.test(b) ? b : "";
}

const ACCEL_KEYS: Record<string, string> = {
  ArrowUp: "Up", ArrowDown: "Down", ArrowLeft: "Left", ArrowRight: "Right",
  "`": "Backquote", "\\": "Backslash", "[": "BracketLeft", "]": "BracketRight",
  ",": "Comma", ".": "Period", "/": "Slash", ";": "Semicolon", "'": "Quote", "-": "Minus", "=": "Equal",
};

/** "Mod-Shift-p" → "Cmd+Shift+P" (macOS). Chords and empty bindings have none. */
export function toAccelerator(binding: string): string | null {
  const b = firstStroke(binding);
  if (!b) return null;
  let stroke: string;
  try {
    stroke = normalize(b, true);
  } catch {
    return null;
  }
  const parts = stroke.split(/-(?!$)/);
  const key = parts.pop()!;
  const mods = parts.map((p) => (p === "Mod" ? "Cmd" : p));
  const k = ACCEL_KEYS[key] ?? (key.length === 1 ? key.toUpperCase() : key);
  return [...mods, k].join("+");
}
