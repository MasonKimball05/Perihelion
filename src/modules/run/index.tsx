// The Run module: ⌘R runs the selected run configuration in its own terminal
// tab (running it again restarts it), ⌥⌘R picks one, ⇧⌘. stops it. See
// config.ts for the .perihelion/run.json format and what gets detected.

import { PROJECT_FOLDER, projectFiles, readProjectFile } from "../../oldName";
import { useSyncExternalStore } from "react";
import * as api from "../../api";
import { registerCommand, keyText, withKey } from "../../commands";
import { registerStatusItem, type PerihelionModule } from "../../moduleApi";
import { getState, runInTerminal, subscribe, toast } from "../../store";
import { openFile } from "../../workspace";
import { pick } from "../../ui/Palette";
import { Icon, ICONS } from "../../ui/Icon";
import { findPython } from "../../lsp/manager";
import { terminalControl } from "../terminal/TerminalPanel";
import { currentFileConfig, detect, expand, parseRunFile, runFileTemplate, type RunConfig } from "./config";
import { displayBinding } from "../../keys";
import { pathOnDisk } from "../../editor/untitled";

interface Loaded {
  root: string | null;
  configs: RunConfig[];
  /** A problem reading .perihelion/run.json, shown instead of failing silently. */
  error: string | null;
  hasFile: boolean;
}

let loaded: Loaded = { root: null, configs: [], error: null, hasFile: false };
let selectedName: string | null = null;
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((f) => f());
const useLoaded = () => useSyncExternalStore((f) => (listeners.add(f), () => listeners.delete(f)), () => loaded);
const useSelected = () => useSyncExternalStore((f) => (listeners.add(f), () => listeners.delete(f)), () => selectedName);

const readRunFile = (root: string) => readProjectFile(root, "run.json", api.readFile);
const selectedKey = (root: string) => `perihelion.run.selected:${root}`;

async function load(): Promise<Loaded> {
  const root = getState().root;
  if (!root) return (loaded = { root: null, configs: [], error: null, hasFile: false });
  let configs: RunConfig[] = [];
  let error: string | null = null;
  const file = await readRunFile(root);
  const hasFile = file !== null;
  try {
    if (file) configs = parseRunFile(file.text);
  } catch (e) {
    error = `${file?.label}: ${e instanceof Error ? e.message : e}`;
  }
  if (!hasFile) {
    const names = new Set((await api.listDir(root).catch(() => [])).map((e) => e.name));
    const json = async (name: string) => (names.has(name) ? JSON.parse((await api.readFile(`${root}/${name}`)).text) : null);
    const text = async (name: string) => (names.has(name) ? (await api.readFile(`${root}/${name}`)).text : null);
    configs = detect({
      names,
      packageJson: await json("package.json").catch(() => null),
      makefile: await text("Makefile").catch(() => null),
    });
  }
  loaded = { root, configs, error, hasFile };
  try {
    selectedName = localStorage.getItem(selectedKey(root));
  } catch {
    /* fine */
  }
  notify();
  return loaded;
}

/** Everything runnable right now: the project's configurations plus "Current file". */
function available(l: Loaded): RunConfig[] {
  const t = getState().tabs.find((x) => x.id === getState().active);
  const current = currentFileConfig(pathOnDisk(t));
  return current ? [...l.configs, current] : l.configs;
}

function selected(l: Loaded): RunConfig | null {
  const all = available(l);
  return all.find((c) => c.name === selectedName) ?? l.configs[0] ?? all[0] ?? null;
}

function select(c: RunConfig) {
  selectedName = c.name;
  const root = getState().root;
  if (root) {
    try {
      localStorage.setItem(selectedKey(root), c.name);
    } catch {
      /* fine */
    }
  }
  notify();
}

async function runConfig(c: RunConfig) {
  const root = getState().root;
  if (!root) return toast("Open a folder first.");
  const t = getState().tabs.find((x) => x.id === getState().active);
  const vars = {
    workspaceFolder: root,
    file: pathOnDisk(t),
    python: (await findPython(root)) ?? "python3",
  };
  try {
    runInTerminal({
      command: expand(c.command, vars),
      cwd: c.cwd ? expand(c.cwd, vars, false) : root,
      env: c.env,
      title: c.name,
      // "Current file" runs get one tab per file; configurations one tab each.
      key: c.source === "file" ? `run:file:${vars.file}` : `run:${c.name}`,
    });
  } catch (e) {
    toast(String(e instanceof Error ? e.message : e), "error");
  }
}

async function run() {
  const l = await load();
  if (l.error) return toast(l.error, "error");
  const c = selected(l);
  if (!c) {
    return toast("This project has no run configurations yet.", "info", { label: "Create run.json", run: editConfigs });
  }
  await runConfig(c);
}

async function choose() {
  const l = await load();
  if (l.error) return toast(l.error, "error");
  const all = available(l);
  const sel = selected(l);
  pick(
    l.hasFile ? "Run configuration (from .perihelion/run.json)" : `Run configuration (detected; ${keyText("palette.commands")} → Edit Run Configurations to customise)`,
    [
      ...all.map((c) => ({
        label: c.name,
        detail: c.command,
        run: () => {
          select(c);
          runConfig(c);
        },
      })),
      { label: "Edit run configurations…", detail: ".perihelion/run.json", run: editConfigs },
    ],
    { selected: Math.max(0, all.findIndex((c) => c.name === sel?.name)) },
  );
}

function stop() {
  const l = loaded;
  const c = selected(l);
  const keys = terminalControl.openRuns();
  // Stop the selected configuration if it's running, else the most recent run.
  const key = c && keys.includes(`run:${c.name}`) ? `run:${c.name}` : keys[keys.length - 1];
  if (!key || !terminalControl.stop(key)) return toast("Nothing is running.");
}

async function editConfigs() {
  const root = getState().root;
  if (!root) return toast("Open a folder first.");
  let path = (await readRunFile(root))?.path;
  if (!path) {
    path = projectFiles(root, "run.json")[0];
    // Start from what Perihelion detected, so the file is useful immediately.
    const l = await load();
    await api.createPath(`${root}/${PROJECT_FOLDER}`, true).catch(() => {});
    await api.writeFile(path, runFileTemplate(l.configs));
  }
  await openFile(path);
}

function RunStatus() {
  const l = useLoaded();
  useSelected();
  useSyncExternalStore(subscribe, () => getState().active); // "Current file" follows the active tab
  if (!l.root) return null;
  const c = selected(l);
  return (
    <span className="run-status">
      <button className="status-item run-play" title={withKey(c ? `Run ${c.name}` : "Run", "run.run")} onClick={run}>
        <Icon d={ICONS.play} size={11} />
      </button>
      <button className="status-item" title={withKey("Choose a run configuration", "run.choose")} onClick={choose}>
        {c ? c.name : "No run configuration"}
      </button>
    </span>
  );
}

export const runModule: PerihelionModule = {
  id: "run",
  name: "Run",
  description: `Run configurations: ${displayBinding("Mod-r")} runs your project's commands in a terminal tab.`,
  activate() {
    registerCommand({ id: "run.run", category: "Run", title: "Run (or Restart)", key: "Mod-r", run });
    registerCommand({ id: "run.choose", category: "Run", title: "Choose Run Configuration…", key: "Mod-Alt-r", run: choose });
    registerCommand({ id: "run.stop", category: "Run", title: "Stop", key: "Mod-Shift-.", run: stop });
    registerCommand({ id: "run.edit", category: "Run", title: "Edit Run Configurations (.perihelion/run.json)", run: editConfigs });
    registerStatusItem({ id: "run", align: "left", order: 5, component: RunStatus });

    // Re-read when the folder changes or files are saved (both refresh git state).
    let git = getState().git;
    let root = getState().root;
    subscribe(() => {
      const s = getState();
      if (s.git !== git || s.root !== root) {
        git = s.git;
        root = s.root;
        load().catch(console.error);
      }
    });
    load().catch(console.error);
  },
};
