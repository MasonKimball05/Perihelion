// Startup: settings first (theme, keybindings), then modules, then the UI.

import { useEffect, useState } from "react";
import * as api from "./api";
import { listen } from "@tauri-apps/api/event";
import { installKeyHandler, runCommand } from "./commands";
import { installLinks, openStartingLinks } from "./links";
import { installMenu } from "./menu";
import { activateModules } from "./moduleApi";
import { MODULES } from "./modules/index";
import { installUmbra } from "./umbra";
import { loadUserModules, registerUserModuleCommands } from "./userModules";
import { getState, subscribe, update } from "./store";
import { applySettingsToCss } from "./settings";
import { editors } from "./editor/registry";
import { editorConfigChanged } from "./editor/diskSync";
import { reconfigureAll } from "./editor/setup";
import { loadSettings, openFile, openFolder, recentFolders } from "./workspace";
import { folderBeforeReload, reloadWindow } from "./reload";
import { installBackups, restoreBackups } from "./backup";
import { installNavigation } from "./editor/navigation";
import { installSnooze } from "./lsp/snooze";
import { installRecentFiles } from "./recentFiles";
import { Shell } from "./ui/Shell";

let started = false;

async function start() {
  if (started) return;
  started = true;
  // A reload (⌘⇧P → Reload Window, or a code change in dev) leaves the old
  // page's shells and language servers running in Rust; end them first.
  await api.sessionReset();
  const paths = await api.paths();
  await loadSettings(paths.configDir);
  await activateModules(MODULES);
  // Yours, from ~/.perihelion/modules, after the built-in ones (src/userModules.ts).
  registerUserModuleCommands();
  await loadUserModules().catch((e) => console.error("Couldn't load your modules", e));
  installKeyHandler();
  // The menu bar, from the commands that now exist (src/menu.ts).
  void installMenu();
  // A module may have added themes (Extensions does), including the one in settings.
  applySettingsToCss(getState().settings);

  // When settings change, push them into every open editor, and repaint the
  // theme (settings, a picker preview, or macOS switching light/dark).
  let last = getState().settings;
  let lastPreview = getState().themePreview;
  const repaint = () => applySettingsToCss(getState().settings, getState().themePreview);
  subscribe(() => {
    const { settings: s, themePreview } = getState();
    if (s !== last) {
      const detect = s.detectIndentation !== last.detectIndentation;
      last = s;
      reconfigureAll(editors.values(), s);
      if (detect) editorConfigChanged();
      repaint();
    }
    if (themePreview !== lastPreview) {
      lastPreview = themePreview;
      repaint();
    }
  });
  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => {
    repaint();
    update((s) => ({ settings: { ...s.settings } })); // nudge the terminal to recolour
  });

  // Another window changed settings.json (or the theme): pick it up here too.
  listen("settings-changed", () => loadSettings());

  installUmbra();
  installBackups();
  installNavigation();
  installRecentFiles();
  installSnooze();
  await openFirstFolder(paths);
  if (!getState().root) await restoreBackups("");
  await installLinks();
}

/** What a new window starts with. */
async function openFirstFolder(paths: api.Paths) {
  startupCommands = paths.commands;
  const reopen = folderBeforeReload();
  if (reopen) {
    startupCommands = []; // already run
    await openFolder(reopen).catch(() => {});
    return;
  }
  // A perihelion:// link that started Perihelion (src/links.ts) comes before the rest.
  if (await openStartingLinks()) return;

  // A window opened with ⌘⇧N / "Open in New Window" gets its folder (or null,
  // for the welcome screen) from open_window in Rust.
  const fromWindow = (window as { __PERIHELION_FOLDER__?: string | null }).__PERIHELION_FOLDER__;
  if (fromWindow !== undefined) {
    startupCommands = []; // those were for the first window
    if (fromWindow) await openFolder(fromWindow).catch(() => {});
    return;
  }

  // The first window: `perihelion <folder>` / `perihelion <file>` on the command line,
  // else the last folder you had open (or the home screen: the `startup` setting).
  const last = getState().settings.startup === "home" ? undefined : recentFolders()[0];
  const initial = paths.initialFolder ?? last;
  if (initial) await openFolder(initial).catch(() => {});
  if (paths.initialFile) await openFile(paths.initialFile, paths.initialLine ? { line: paths.initialLine, col: paths.initialCol ?? 1 } : undefined);
}

/**
 * `--command=<id>` flags. They run after the first render, not during
 * start(), so a command can wait for the editor a file opens in (e.g.
 * `perihelion app.py --command=editor.organizeImports`).
 */
let startupCommands: string[] = [];
async function runStartupCommands() {
  const ids = startupCommands;
  startupCommands = [];
  for (const id of ids) await runCommand(id).catch((e) => console.error(e));
}

export function App() {
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    start()
      .then(() => setReady(true))
      .catch((e) => setError(String(e)));
  }, []);
  useEffect(() => {
    if (ready) runStartupCommands();
  }, [ready]);
  if (error) return (
      <div className="fatal">
        <pre>Perihelion couldn't start: {error}</pre>
        <button onClick={() => void reloadWindow()}>Try again</button>
      </div>
    );
  return ready ? <Shell /> : null;
}
