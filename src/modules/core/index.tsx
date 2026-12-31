// The core module: Perihelion's built-in commands, panels and status-bar items.
// It uses exactly the same registration API as any other module, so it's
// also the best example of how to write one.

import { EDIT_COMMANDS } from "./editCommands";
import { useSyncExternalStore } from "react";
import { ask } from "@tauri-apps/plugin-dialog";
import { allCommands, keyFor, onChordChange, pendingChord, registerCommand, runCommand, unboundChord, withKey } from "../../commands";
import { displayBinding, isMac, normalize } from "../../keys";
import { registerPanel, registerSidebarView, registerStatusItem, type PerihelionModule } from "../../moduleApi";
import { activeTab, getState, toast, update, useStore } from "../../store";
import { activeTheme, setSettingInText } from "../../settings";
import { allThemes } from "../../themes";
import * as api from "../../api";
import { activeEditor, editors } from "../../editor/registry";
import { indentOf } from "../../editor/fileIndent";
import { languageFor } from "../../editor/languages";
import { goToDefinition } from "../../lsp/extension";
import { lspManager, SNOOZED } from "../../lsp/manager";
import { snoozeWindow } from "../../lsp/snooze";
import { useCatalog } from "../../lsp/catalog";
import {
  closeActiveTab,
  closeUnpinned,
  pinTab,
  cycleTab,
  keepTab,
  openFile,
  closeFolder,
  openFolder,
  saveAll,
  saveFocused,
  settingsPath,
  userCssPath,
  activeFilePath,
  loadSettings,
  broadcastSettingsChanged,
  openFolderInNewWindow,
  newFile,
  reopenClosed,
  saveAs,
  saveTab,
} from "../../workspace";
import { pick } from "../../ui/Palette";
import { remotePath, remoteProjects, remoteSettings } from "../../remote";
import { ICONS } from "../../ui/Icon";
import { Explorer } from "../explorer/Explorer";
import { SearchView, focusReplace, focusSearch } from "../search/SearchView";
import { TerminalPanel, terminalControl } from "../terminal/TerminalPanel";
import { stepError } from "../../links";
import { reloadWindow } from "../../reload";
import { mayLeave } from "../../unsaved";
import { ProblemsPanel } from "./ProblemsPanel";
import { goPlace } from "../../editor/navigation";

function showPanel(id: string) {
  update({ panel: id, panelVisible: true });
}

async function editSettingsFile(path: string, template: string) {
  try {
    await api.readFile(path);
  } catch {
    await api.writeFile(path, template);
  }
  openFile(path);
}

export const coreModule: PerihelionModule = {
  id: "core",
  name: "Core",
  description: "Explorer, search, terminal, problems, and the basic editor commands.",
  activate() {
    registerSidebarView({ id: "explorer", title: "Explorer", icon: ICONS.files, order: 0, component: Explorer });
    registerSidebarView({ id: "search", title: "Search", icon: ICONS.search, order: 10, component: SearchView });
    registerPanel({ id: "terminal", title: "Terminal", order: 0, component: TerminalPanel });
    registerPanel({ id: "problems", title: "Problems", order: 10, component: ProblemsPanel });

    const cmds: Parameters<typeof registerCommand>[0][] = [
      // File
      { id: "workspace.openFolder", category: "File", title: "Open Folder…", key: "Mod-o", run: () => openFolder() },
      { id: "window.new", category: "File", title: "New Window", key: "Mod-Shift-n", run: () => api.openWindow() },
      { id: "workspace.closeFolder", category: "File", title: "Close Folder", run: () => closeFolder() },
      { id: "window.openFolder", category: "File", title: "Open Folder in New Window…", run: () => openFolderInNewWindow() },
      { id: "workspace.openRemoteFolder", category: "File", title: "Open Folder on Another Machine…", run: () => void openRemoteFolder() },
      { id: "file.save", category: "File", title: "Save", key: "Mod-s", run: () => saveFocused() },
      { id: "file.saveAll", category: "File", title: "Save All", key: "Mod-Alt-s", run: saveAll },
      { id: "tab.close", category: "View", title: "Close Tab", key: "Mod-w", run: () => void closeActiveTab() },
      { id: "tab.keep", category: "View", title: "Keep Preview Tab Open", key: "Mod-k Enter", run: () => keepTab() },
      { id: "tab.closeAll", category: "View", title: "Close All Tabs", key: "Mod-Shift-w", run: () => void closeUnpinned() },
      { id: "tab.pin", category: "View", title: "Pin or Unpin Tab", key: "Mod-k Shift-Enter", run: () => pinTab() },
      { id: "view.whitespace", category: "View", title: "Toggle Spaces and Tabs", run: () => setSetting("showWhitespace", getState().settings.showWhitespace === "all" ? "selection" : "all") },
      { id: "tab.next", category: "View", title: "Next Tab", key: "Ctrl-Tab", run: () => cycleTab(1) },
      { id: "tab.prev", category: "View", title: "Previous Tab", key: "Ctrl-Shift-Tab", run: () => cycleTab(-1) },
      // Palette
      { id: "palette.files", category: "Go", title: "Go to File…", key: "Mod-p", run: () => update({ palette: { mode: "files" } }) },
      { id: "palette.commands", category: "View", title: "Command Palette…", key: "Mod-Shift-p", run: () => update({ palette: { mode: "commands" } }) },
      { id: "palette.line", category: "Go", title: "Go to Line…", key: "Ctrl-g", run: () => update({ palette: { mode: "line" } }) },
      // Views
      {
        id: "view.explorer",
        category: "View",
        title: "Show Explorer",
        key: "Mod-Shift-e",
        run: () => update({ sidebar: "explorer", sidebarVisible: true }),
      },
      {
        id: "view.search",
        category: "View",
        title: "Search in Files",
        key: "Mod-Shift-f",
        run: () => {
          update({ sidebar: "search", sidebarVisible: true });
          setTimeout(() => focusSearch.current(), 0);
        },
      },
      {
        id: "search.replace",
        category: "Edit",
        title: "Replace in Files",
        run: () => {
          update({ sidebar: "search", sidebarVisible: true });
          setTimeout(() => focusReplace.current(), 0);
        },
      },
      { id: "view.toggleSidebar", category: "View", title: "Toggle Sidebar", key: "Mod-b", run: () => update((s) => ({ sidebarVisible: !s.sidebarVisible })) },
      { id: "file.new", category: "File", title: "New File", key: "Mod-n", run: newFile },
      { id: "file.saveAs", category: "File", title: "Save As…", key: "Mod-Shift-s", run: () => saveAs() },
      { id: "tab.reopen", category: "File", title: "Reopen Closed Editor", key: "Mod-Shift-t", run: reopenClosed },
      { id: "go.back", category: "Go", title: "Go Back", key: isMac ? "Ctrl--" : "Alt-ArrowLeft", run: () => goPlace(-1) },
      { id: "go.forward", category: "Go", title: "Go Forward", key: isMac ? "Ctrl-Shift--" : "Alt-ArrowRight", run: () => goPlace(1) },
      { id: "view.zen", category: "View", title: "Toggle Sidebar and Panel (Focus on the Editor)", key: "Mod-k z", run: toggleZen },
      {
        id: "terminal.toggle",
        category: "Terminal",
        title: "Toggle Terminal",
        key: "Ctrl-`",
        run: () =>
          update((s) => (s.panelVisible && s.panel === "terminal" ? { panelVisible: false } : { panel: "terminal", panelVisible: true })),
      },
      {
        id: "terminal.new",
        category: "Terminal",
        title: "New Terminal",
        key: "Ctrl-Shift-`",
        run: () => {
          showPanel("terminal");
          setTimeout(() => terminalControl.newTerminal(), 0);
        },
      },
      {
        id: "terminal.split",
        category: "Terminal",
        title: "Split Terminal",
        key: "Ctrl-Shift-5",
        run: () => {
          showPanel("terminal");
          setTimeout(() => void terminalControl.split(), 0);
        },
      },
      {
        id: "terminal.find",
        category: "Terminal",
        title: "Find in Terminal",
        hint: "Mod-f",
        run: () => {
          showPanel("terminal");
          setTimeout(() => terminalControl.find(), 0);
        },
      },
      { id: "terminal.previousCommand", category: "Terminal", title: "Go to Previous Command", hint: "Mod-ArrowUp", run: () => terminalControl.jump(-1) },
      { id: "terminal.nextCommand", category: "Terminal", title: "Go to Next Command", hint: "Mod-ArrowDown", run: () => terminalControl.jump(1) },
      { id: "terminal.focusNext", category: "Terminal", title: "Focus Next Side-by-Side Terminal", run: () => terminalControl.focusNext() },
      { id: "view.problems", category: "View", title: "Show Problems", key: "Mod-Shift-m", run: () => showPanel("problems") },
      { id: "view.nextListedError", category: "Go", title: "Go to Next Error in List", key: "F4", run: () => stepError(1) },
      { id: "view.previousListedError", category: "Go", title: "Go to Previous Error in List", key: "Shift-F4", run: () => stepError(-1) },
      // Code intelligence
      {
        id: "editor.goToDefinition",
        category: "Go",
        title: "Go to Definition",
        run: () => {
          const v = activeEditor();
          const p = activeFilePath();
          if (v && p) goToDefinition(v, p);
        },
      },
      { id: "view.lowMemory", category: "View", title: "Turn Low Memory Mode On or Off", run: toggleLowMemory },
      { id: "window.snooze", category: "View", title: "Snooze This Window", run: snoozeWindow },
      { id: "lsp.restart", category: "Language Server", title: "Restart Language Servers", run: () => lspManager.restart() },
      // Preferences
      // The Settings module (settings-ui) replaces this with its screen; without it, ⌘, opens the file.
      { id: "preferences.settings", category: "Preferences", title: "Open Settings", key: "Mod-,", run: () => openFile(settingsPath()) },
      { id: "preferences.settingsJson", category: "Preferences", title: "Open Settings (JSON)", run: () => openFile(settingsPath()) },
      {
        // The settings module replaces this with its keyboard-shortcuts screen
        // (same id, registered later); until then it opens settings.json.
        id: "preferences.keyboardShortcuts",
        category: "Preferences",
        title: "Keyboard Shortcuts",
        key: "Mod-k Mod-s",
        run: () => openFile(settingsPath()),
      },
      {
        id: "preferences.css",
        category: "Preferences",
        title: "Open User Stylesheet (style.css)",
        run: () =>
          editSettingsFile(
            userCssPath(),
            "/* Perihelion user stylesheet: loaded after the built-in styles, so anything here wins.\n   Saving applies it immediately. Example:\n\n.tab.active { border-top: 2px solid var(--accent); }\n*/\n",
          ),
      },
      {
        id: "preferences.theme",
        category: "Preferences",
        title: "Color Theme…",
        key: "Mod-k Mod-t",
        run: () => chooseTheme(),
      },
      {
        id: "preferences.autoTheme",
        category: "Preferences",
        title: "Toggle Follow System Light/Dark Mode",
        run: async () => {
          const on = !getState().settings.autoTheme;
          await setSetting("autoTheme", on);
          const s = getState().settings;
          toast(on ? `Following macOS: ${s.lightTheme} by day, ${s.darkTheme} by night` : `Using ${s.theme} all the time`);
        },
      },
      { id: "app.reload", category: "Developer", title: "Reload Window", run: async () => void ((await mayLeave("Reload this window?")) && reloadWindow()) },
    ];
    for (const c of cmds) registerCommand(c);
    // Find, Toggle Comment, Move Line…: for the menu bar and the palette.
    for (const c of EDIT_COMMANDS) registerCommand(c);

    registerStatusItem({ id: "branch", align: "left", order: 0, component: BranchStatus });
    registerStatusItem({ id: "problems", align: "left", order: 10, component: ProblemsStatus });
    registerStatusItem({ id: "chord", align: "left", order: 20, component: ChordStatus });
    registerStatusItem({ id: "lsp", align: "right", order: 0, component: LspStatus });
    registerStatusItem({ id: "lowMemory", align: "right", order: 2, component: LowMemoryStatus });
    registerStatusItem({ id: "cursor", align: "right", order: 10, component: CursorStatus });
    registerStatusItem({ id: "encoding", align: "right", order: 15, component: EncodingStatus });
    registerStatusItem({ id: "language", align: "right", order: 20, component: LanguageStatus });
  },
};

// What ⌘K Z hid, so pressing it again brings back the same things.
let beforeZen: { sidebarVisible: boolean; panelVisible: boolean } | null = null;

function toggleZen() {
  const s = getState();
  if (s.sidebarVisible || s.panelVisible) {
    beforeZen = { sidebarVisible: s.sidebarVisible, panelVisible: s.panelVisible };
    update({ sidebarVisible: false, panelVisible: false });
  } else {
    update(beforeZen ?? { sidebarVisible: true, panelVisible: true });
    beforeZen = null;
  }
}

/**
 * The VS Code-style theme picker: light themes, then dark; the highlighted
 * one is applied live, Enter keeps it, Esc goes back. With autoTheme on, the
 * choice becomes the light or dark half of the pair.
 */
export function chooseTheme(highlight?: string) {
  const s = getState().settings;
  const themes = allThemes();
  const ordered = [...themes.filter((t) => !t.dark), ...themes.filter((t) => t.dark)];
  const current = highlight ?? activeTheme(s).name;
  pick(
    s.autoTheme ? "Select a color theme for this mode (↑↓ to preview)" : "Select a color theme (↑↓ to preview)",
    ordered.map((t) => ({
      label: t.name,
      detail: `${t.family}, ${t.dark ? "dark" : "light"}`,
      preview: () => update({ themePreview: t.name }),
      run: async () => {
        const key = getState().settings.autoTheme ? (t.dark ? "darkTheme" : "lightTheme") : "theme";
        await setSetting(key, t.name);
        update({ themePreview: null });
      },
    })),
    { selected: ordered.findIndex((t) => t.name === current), onCancel: () => update({ themePreview: null }) },
  );
}

/**
 * Sets one top-level key in settings.json, editing only that line so the
 * user's comments and formatting survive. Values must be strings, numbers or booleans.
 */
async function setSetting(key: string, value: string | number | boolean) {
  const path = settingsPath();
  const text = setSettingInText((await api.readFile(path)).text, key, value);
  await api.writeFile(path, text);
  await loadSettings();
  await broadcastSettingsChanged();
}

/** "⌘K was pressed. Waiting for the second key…" while a chord is half-typed. */
function ChordStatus() {
  const keys = useSyncExternalStore(onChordChange, pendingChord);
  const missed = useSyncExternalStore(onChordChange, unboundChord);
  if (!keys && missed) {
    return <span className="status-item chord-status">The key combination ({displayBinding(missed).replace(" ", ", ")}) is not a command.</span>;
  }
  if (!keys) return null;
  return (
    <span className="status-item chord-status" title={chordContinuations(keys)}>
      {displayBinding(keys)} was pressed. Waiting for the {keys.includes(" ") ? "next" : "second"} key…
    </span>
  );
}

/** The chords that start with `keys`, for the tooltip: "⌘K ⌘T  Color Theme…". */
function chordContinuations(keys: string): string {
  return allCommands()
    .map((c) => ({ c, k: keyFor(c.id) }))
    .filter(({ k }) => {
      try {
        return k && normalize(k).startsWith(keys + " ");
      } catch {
        return false; // a typo in settings.json; keymap() already warned
      }
    })
    .map(({ c, k }) => `${displayBinding(k)}  ${c.title}`)
    .join("\n");
}

function BranchStatus() {
  const branch = useStore((s) => s.git.branch);
  const changes = useStore((s) => Object.keys(s.git.changes).length);
  if (!branch) return null;
  return (
    // The Source Control module provides the branch switcher; without it, this is just a label.
    <button className="status-item" title={`Switch branch (${changes} changed files)`} onClick={() => runCommand("git.switchBranch").catch(() => {})}>
      ⎇ {branch}
      {changes > 0 && <span className="muted"> • {changes}</span>}
    </button>
  );
}

function ProblemsStatus() {
  const counts = useStore((s) => {
    let e = 0,
      w = 0;
    for (const l of Object.values(s.diagnostics))
      for (const d of l) {
        if (d.severity === "error") e++;
        else if (d.severity === "warning") w++;
      }
    return `${e}/${w}`;
  });
  const [e, w] = counts.split("/");
  return (
    <button className="status-item" onClick={() => showPanel("problems")} title={withKey("Problems", "view.problems")}>
      ✕ {e} &nbsp;! {w}
    </button>
  );
}

function LspStatus() {
  const tab = useStore((s) => activeTab(s));
  const lsp = useStore((s) => s.lsp);
  useStore((s) => s.settings.languageServers); // re-render when servers change
  useCatalog();
  if (tab?.kind !== "file") return null;
  const configs = lspManager.configsFor(languageFor(tab.path).id);
  return (
    <>
      {configs.map((c) => {
        const status = lsp[c.name];
        if (!status) return null;
        const ok = status === "ready";
        return (
          <span
            key={c.name}
            className={`status-item ${ok ? "" : status === "starting" || status === SNOOZED ? "muted" : "error-text"}`}
            title={`${c.label} language server: ${status}`}
          >
            {ok ? "●" : status === "starting" ? "◌" : status === SNOOZED ? "☾" : "✕"} {c.label}
          </span>
        );
      })}
    </>
  );
}

async function toggleLowMemory() {
  const on = !getState().settings.lowMemory;
  await setSetting("lowMemory", on);
  toast(on ? "Low memory mode is on. Settings lists what it does without." : "Low memory mode is off.");
}

function LowMemoryStatus() {
  if (!useStore((s) => s.settings.lowMemory)) return null;
  return (
    <button className="status-item" title="Low memory mode is on: see what it does without" onClick={() => runCommand("preferences.memory")}>
      Low memory
    </button>
  );
}

function CursorStatus() {
  const cursor = useStore((s) => s.cursor);
  const isFile = useStore((s) => activeTab(s)?.kind === "file");
  if (!cursor || !isFile) return null;
  return (
    <button className="status-item" onClick={() => update({ palette: { mode: "line" } })}>
      Ln {cursor.line}, Col {cursor.col}
    </button>
  );
}

/** Only for a file that isn't UTF-8: what it's written in, and a way to change that. */
function EncodingStatus() {
  const tab = useStore((s) => activeTab(s));
  if (tab?.kind !== "file" || !tab.encoding) return null;
  const convert = async () => {
    const ok = await ask(`${tab.title} is written in ${tab.encoding}, and saving keeps it that way.\n\nSave it as UTF-8 instead? Most programs today expect that.`, { title: "Encoding", okLabel: "Save as UTF-8" });
    if (ok) await saveTab(tab.id, { utf8: true });
  };
  return (
    <button className="status-item" title="How this file's text is stored" onClick={() => void convert()}>
      {tab.encoding}
    </button>
  );
}

function LanguageStatus() {
  const tab = useStore((s) => activeTab(s));
  useStore((s) => s.cursor); // it moves once the file's editor is there
  const settings = useStore((s) => s.settings);
  if (tab?.kind !== "file") return null;
  const view = editors.get(tab.id);
  const { insertSpaces, tabSize } = view ? indentOf(view.state, settings) : settings;
  return (
    <span className="status-item">
      {insertSpaces ? "Spaces" : "Tabs"}: {tabSize} &nbsp; {languageFor(tab.path).name}
    </span>
  );
}

/** The projects on the machine running Homebase (remote.ts); the one you pick opens here. */
async function openRemoteFolder() {
  let list;
  try {
    list = await remoteProjects();
  } catch (e) {
    return toast(String(e instanceof Error ? e.message : e), "error");
  }
  if (!list.length) return toast(`Homebase at ${remoteSettings().homebase} lists no projects.`, "info");
  pick(
    `A folder on ${remoteSettings().homebase.replace(/^https?:\/\//, "")}`,
    list.map((p) => ({ label: p.name, detail: [p.branch, p.path].filter(Boolean).join("  "), run: () => void openFolder(remotePath(p.id)) })),
  );
}
