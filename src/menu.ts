// The menu bar, live: builds it from menuSpec.ts with the commands that exist
// and the keys they're bound to, sends it to Rust (src-tauri/src/menu.rs),
// and runs what's clicked. Rebuilt when keybindings change or modules reload.

import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { allCommands, ownsKey, ranByKeyWithin, registerCommand, runCommand, shownKey, strokeWithin } from "./commands";
import { isMac, normalize } from "./keys";
import { buildMenus } from "./menuSpec";
import { getState, subscribe, toast } from "./store";

let timer: ReturnType<typeof setTimeout> | undefined;

/** Sends the menu bar again (soon, once, however many times it's asked). */
export function refreshMenu() {
  clearTimeout(timer);
  timer = setTimeout(() => {
    const byId = new Map(allCommands().map((c) => [c.id, c]));
    const menus = buildMenus(isMac ? "mac" : "windows", (id) => {
      const c = byId.get(id);
      return c ? { title: c.title, key: shownKey(id) } : null;
    });
    invoke("set_menu", { menus }).catch((e) => console.warn(`Couldn't set the menu bar: ${e}`));
  }, 150);
}

/** A text field that isn't the editor (the terminal, a search box): its keys are its own. */
function typingElsewhere(): boolean {
  const el = document.activeElement as HTMLElement | null;
  if (!el || el.closest(".cm-editor")) return false;
  return !!el.closest(".xterm") || el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.isContentEditable;
}

let installed = false;
/** Call once, after the modules have registered their commands. */
export async function installMenu() {
  if (installed) return;
  installed = true;
  registerCommand({
    id: "window.toggleFullScreen",
    category: "View",
    title: "Toggle Full Screen",
    run: () => void invoke("window_toggle_fullscreen").catch((e) => toast(String(e), "error")),
  });

  await listen<string>("menu-command", (e) => {
    const id = e.payload;
    // A shortcut Perihelion's key handler already ran: the menu saw the same key.
    if (ranByKeyWithin(id, 400)) return;
    // A menu shortcut pressed while typing in the terminal or a text box is
    // meant for that (⌘[ in a shell, ⌘F in a search box), not the editor.
    const key = shownKey(id);
    const stroke = strokeWithin(400);
    if (stroke && key && safeNormalize(key) === stroke && typingElsewhere()) return;
    // A row in the file tree has its own F2. The menu can take the key before
    // the page sees it, so it's handed on.
    const own = key ? safeNormalize(key) : "";
    if (own && ownsKey(document.activeElement, own)) {
      if (stroke !== own) document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: own, bubbles: true, cancelable: true }));
      return;
    }
    runCommand(id).catch((err) => toast(String(err instanceof Error ? err.message : err), "error"));
  });

  refreshMenu();
  let keys = getState().settings.keybindings;
  subscribe(() => {
    const next = getState().settings.keybindings;
    if (next !== keys) {
      keys = next;
      refreshMenu();
    }
  });
}

function safeNormalize(k: string): string {
  try {
    return normalize(k);
  } catch {
    return "";
  }
}
