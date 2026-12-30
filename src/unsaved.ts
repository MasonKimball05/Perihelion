// Unsaved edits when a window or Perihelion itself is about to go. Rust asks when
// Perihelion quits (src-tauri/src/unsaved.rs), so it's told which files have some;
// closing or reloading one window asks here.

import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { message } from "@tauri-apps/plugin-dialog";
import { getState, subscribe, type State } from "./store";
import { discardBackups } from "./backup";
import { saveAll } from "./workspace";

/** The names of files with unsaved edits, each once however many groups show it. */
export function unsavedNames(tabs: State["tabs"]): string[] {
  const byPath = new Map(tabs.flatMap((t) => (t.kind === "file" && t.dirty ? [[t.path, t.title] as const] : [])));
  return [...byPath.values()];
}
export const unsaved = () => unsavedNames(getState().tabs);

const SAVE = "Save All";
const DISCARD = "Don't Save";

/** Saves everything. False if something couldn't be (it says so itself). */
export async function saveEverything(): Promise<boolean> {
  await saveAll();
  return unsaved().length === 0;
}

/** Before this window closes or reloads: false means stay. */
export async function mayLeave(title: string): Promise<boolean> {
  const names = unsaved();
  if (!names.length) return true;
  const shown = names.length > 8 ? [...names.slice(0, 8), `and ${names.length - 8} more`] : names;
  const text =
    names.length === 1
      ? `${names[0]} has unsaved changes. If you don't save, you'll lose them.`
      : `${names.length} files have unsaved changes. If you don't save, you'll lose them.\n\n${shown.join("\n")}`;
  const answer = await message(text, { title, kind: "warning", buttons: { yes: SAVE, no: DISCARD, cancel: "Cancel" } });
  if (answer === DISCARD) {
    await discardBackups();
    return true;
  }
  return answer === SAVE && (await saveEverything());
}

let installed = false;
/** Call once at startup. `beforeQuit` runs once this window's files are saved. */
export function installUnsaved(beforeQuit: () => Promise<unknown>) {
  if (installed) return;
  installed = true;
  let told = "";
  const tell = () => {
    const names = unsaved();
    const key = names.join("\n");
    if (key === told) return;
    told = key;
    void invoke("unsaved_files", { names }).catch(console.error);
  };
  let last = getState().tabs;
  subscribe(() => {
    if (getState().tabs === last) return;
    last = getState().tabs;
    tell();
  });
  // Also after a reload, when Rust still has the old page's answer.
  void invoke("unsaved_files", { names: unsaved() }).catch(console.error);
  void listen(
    "save-and-quit",
    async () => {
      const ok = await saveEverything().catch(() => false);
      if (ok) await beforeQuit().catch(() => {});
      void invoke("unsaved_saved", { ok }).catch(console.error);
    },
    { target: { kind: "WebviewWindow", label: getCurrentWindow().label } },
  );
}
