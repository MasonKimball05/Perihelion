// "Open in Umbra": a tab in the Umbra terminal app, in a folder of yours.
// Offered only while an Umbra that takes such links is installed
// (src-tauri/src/umbra.rs), and never for a folder on another machine.

import { invoke } from "@tauri-apps/api/core";
import { registerCommand } from "./commands";
import { refreshMenu } from "./menu";
import { isRemote } from "./remote";
import { getState, toast, update } from "./store";

export function openInUmbra(folder: string) {
  invoke("umbra_open", { folder }).catch((e) => toast(String(e), "error"));
}

async function check() {
  const umbra = await invoke<boolean>("umbra_installed").catch(() => false);
  if (umbra === getState().umbra) return;
  update({ umbra });
  if (!umbra) return;
  registerCommand({
    id: "terminal.openInUmbra",
    category: "Terminal",
    title: "Open Folder in Umbra",
    run: () => {
      const { root } = getState();
      if (!root) toast("Open a folder first.");
      else if (isRemote(root)) toast("This folder is on another machine, so Umbra can't open it from here.");
      else openInUmbra(root);
    },
  });
  refreshMenu();
}

/** Looks for Umbra now, and again when you come back to Perihelion (you may have just installed it). */
export function installUmbra() {
  void check();
  window.addEventListener("focus", () => void check());
}
