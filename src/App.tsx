// Startup: settings first (theme, keybindings), then modules, then the UI.

import { useEffect, useState } from "react";
import * as api from "./api";
import { listen } from "@tauri-apps/api/event";
import { installKeyHandler, runCommand } from "./commands";
import { activateModules } from "./moduleApi";
import { MODULES } from "./modules/index";
import { getState, subscribe, update } from "./store";
import { applySettingsToCss } from "./settings";
import { editors } from "./editor/registry";
import { reconfigureAll } from "./editor/setup";
import { loadSettings, openFile, openFolder, recentFolders } from "./workspace";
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
  installKeyHandler();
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
      last = s;
      reconfigureAll(editors.values(), s);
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

  // A window opened with ⌘⇧N / "Open in New Window" gets its folder (or null,
  // for the welcome screen) from open_window in Rust.
  const fromWindow = (window as { __LOOM_FOLDER__?: string | null }).__LOOM_FOLDER__;
  if (fromWindow !== undefined) {
    if (fromWindow) await openFolder(fromWindow).catch(() => {});
    return;
  }

  // The first window: `loom <folder>` / `loom <file>` on the command line,
  // else the last folder you had open.
  const initial = paths.initialFolder ?? recentFolders()[0];
  if (initial) await openFolder(initial).catch(() => {});
  if (paths.initialFile) await openFile(paths.initialFile);
  for (const id of paths.commands) await runCommand(id).catch((e) => console.error(e));
}

export function App() {
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    start()
      .then(() => setReady(true))
      .catch((e) => setError(String(e)));
  }, []);
  if (error) return <pre className="fatal">Loom couldn't start: {error}</pre>;
  return ready ? <Shell /> : null;
}
