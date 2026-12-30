// Your own modules, without rebuilding Loom: plain JavaScript files in
// ~/.loom/modules, loaded at startup (and again with "Reload Your Modules").
//
//   // ~/.loom/modules/word-count.js
//   export default {
//     name: "Word count",
//     activate(loom) {
//       loom.registerCommand({ id: "me.wordCount", title: "Count Words", run() {
//         const words = loom.activeEditor()?.state.doc.toString().split(/\s+/).filter(Boolean).length ?? 0;
//         loom.toast(`${words} words`);
//       } });
//     },
//   };
//
// `loom` (below) is the same API the built-in modules use, plus domView()
// for writing a view with plain DOM instead of React. Files load in name
// order; a module that throws is reported and skipped, the rest still load.
// src-tauri/src/user_modules.rs serves the files (and explains the security
// side: only that folder, never a project's files).

import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { createElement, useEffect, useRef, type ComponentType } from "react";
import * as React from "react";
import * as api from "./api";
import { registerCommand, runCommand, keyText } from "./commands";
import { registerPanel, registerSidebarView, registerStatusItem, registerTabView } from "./moduleApi";
import { getState, runInTerminal, subscribe, toast, update } from "./store";
import { activeFilePath, openFile, openView, registerBeforeSave } from "./workspace";
import { activeEditor } from "./editor/registry";
import { registerEditorMenuItems } from "./editor/contextMenu";
import { registerSessionPart } from "./sessionParts";
import { pick } from "./ui/Palette";
import { openDialog } from "./ui/Dialog";
import { ICONS } from "./ui/Icon";
import { refreshMenu } from "./menu";

/**
 * A view from plain DOM: `render(el)` fills the element (and may return a
 * cleanup function). For sidebar views, panels and status items.
 */
export function domView(render: (el: HTMLElement) => void | (() => void), className = "user-view"): ComponentType {
  return function DomView() {
    const ref = useRef<HTMLDivElement>(null);
    useEffect(() => (ref.current ? render(ref.current) || undefined : undefined), []);
    return createElement("div", { ref, className });
  };
}

/** What a module's activate(loom) receives. */
export const loom = {
  // Registering things (each replaces an earlier one with the same id).
  registerCommand,
  registerSidebarView,
  registerPanel,
  registerStatusItem,
  registerTabView,
  registerEditorMenuItems,
  registerSessionPart,
  registerBeforeSave,
  // Doing things.
  runCommand,
  openFile,
  openView,
  runInTerminal,
  toast,
  pick,
  openDialog,
  // Reading things.
  getState,
  subscribe,
  update,
  activeEditor,
  activeFilePath,
  /** Every Rust command Loom has: readFile, writeFile, listDir, … (src/api.ts). */
  api,
  icons: ICONS,
  // Building views.
  React,
  h: createElement,
  domView,
};

export interface UserModuleStatus {
  file: string;
  name: string;
  error: string | null;
}
let status: UserModuleStatus[] = [];
export const userModuleStatus = () => status;

export async function modulesDir(): Promise<string> {
  return invoke<string>("user_modules_dir");
}

/** Loads (or reloads) every module in ~/.loom/modules. */
export async function loadUserModules(announce = false) {
  const files = await invoke<string[]>("user_modules").catch(() => []);
  const results: UserModuleStatus[] = [];
  for (const file of files) {
    try {
      // A fresh URL each time, so "Reload" gets the file as it is now.
      const url = `${convertFileSrc(file, "loom-module")}?v=${Date.now()}`;
      const mod = await import(/* @vite-ignore */ url);
      const def = mod.default ?? mod;
      const activate: ((l: typeof loom) => unknown) | undefined = typeof def === "function" ? def : def?.activate;
      if (typeof activate !== "function") throw new Error("export default { activate(loom) { … } } (or a function) is missing");
      await activate.call(def, loom);
      results.push({ file, name: (typeof def === "object" && def?.name) || file, error: null });
    } catch (e) {
      const error = e instanceof Error ? e.message : String(e);
      results.push({ file, name: file, error });
      toast(`Your module ${file} didn't load: ${error}`, "error", { label: "Open it", run: () => void modulesDir().then((d) => openFile(`${d}/${file}`)) });
    }
  }
  status = results;
  // The shell reads the registry when it renders: nudge it to pick up new views.
  update((s) => ({ layout: { ...s.layout } }));
  refreshMenu(); // their commands can appear in the menu bar
  if (announce) {
    const ok = results.filter((r) => !r.error).length;
    toast(files.length ? `Loaded ${ok} of ${files.length} module${files.length === 1 ? "" : "s"} from ~/.loom/modules.` : "No modules in ~/.loom/modules yet.");
  }
}

const EXAMPLE = `// A Loom module: plain JavaScript, loaded when Loom starts.
// Reload after editing: ⌘⇧P → "Reload Your Modules". docs/MODULES.md lists
// everything \`loom\` offers; these are the common ones.

export default {
  name: "Hello",

  activate(loom) {
    // A command: ⌘⇧P → "Hello: Count Words".
    loom.registerCommand({
      id: "hello.countWords",
      category: "Hello",
      title: "Count Words",
      run() {
        const text = loom.activeEditor()?.state.doc.toString() ?? "";
        const words = text.split(/\\s+/).filter(Boolean).length;
        loom.toast(\`\${words} words in this file\`);
      },
    });

    // A sidebar view, written with plain DOM.
    loom.registerSidebarView({
      id: "hello",
      title: "Hello",
      icon: loom.icons.files,
      order: 90,
      component: loom.domView((el) => {
        const render = () => {
          const s = loom.getState();
          el.innerHTML = "";
          const p = document.createElement("p");
          p.style.padding = "12px";
          p.textContent = s.root ? \`\${s.tabs.length} tabs open in \${s.root}\` : "No folder open.";
          el.append(p);
        };
        render();
        return loom.subscribe(render); // unsubscribes when the view closes
      }),
    });
  },
};
`;

/** Creates ~/.loom/modules/<name>.js from the example and opens it. */
async function newModule() {
  const r = await openDialog({
    title: "New module",
    message: "A JavaScript file in ~/.loom/modules that Loom loads at startup. It starts as a working example: a command and a sidebar view.",
    submit: "Create",
    fields: [{ id: "name", label: "File name", type: "text", value: "hello", placeholder: "word-count" }],
  });
  if (!r) return;
  const base = String(r.name).trim().replace(/\.m?js$/, "");
  if (!/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(base)) return toast("Use letters, digits, - and _ for the name.", "error");
  const dir = await modulesDir();
  const path = `${dir}/${base}.js`;
  if (await api.readFile(path).then(() => true, () => false)) return openFile(path);
  await api.createPath(dir, true).catch(() => {});
  await api.writeFile(path, EXAMPLE);
  await openFile(path);
  toast(`Edit it, then ${keyText("palette.commands")} → Reload Your Modules.`, "info", { label: "Reload now", run: () => void loadUserModules(true) });
}

export function registerUserModuleCommands() {
  registerCommand({ id: "modules.reload", category: "Developer", title: "Reload Your Modules (~/.loom/modules)", run: () => loadUserModules(true) });
  registerCommand({ id: "modules.new", category: "Developer", title: "New Module…", run: newModule });
  registerCommand({
    id: "modules.list",
    category: "Developer",
    title: "Show Your Modules",
    run: async () => {
      const dir = await modulesDir();
      if (!status.length) return toast("No modules in ~/.loom/modules yet.", "info", { label: "New module", run: () => void newModule() });
      pick(
        "Your modules (~/.loom/modules)",
        status.map((s) => ({ label: s.name, detail: s.error ? `${s.file}: didn't load: ${s.error}` : s.file, run: () => void openFile(`${dir}/${s.file}`) })),
      );
    },
  });
}

// Saving a module file reloads modules, so edits show up straight away.
registerBeforeSave("userModulesReload", async (path) => {
  const dir = await modulesDir();
  if (path.startsWith(dir + "/") && /\.m?js$/.test(path)) setTimeout(() => void loadUserModules(true), 300);
});
