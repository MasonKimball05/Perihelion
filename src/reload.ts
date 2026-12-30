// Reloading a window, and opening the same folder again afterwards.

import { flushBackups } from "./backup";
import { getState } from "./store";

const KEY = "perihelion.reopen";

/** Reloads this window. Unsaved edits come back with it (backup.ts). */
export async function reloadWindow() {
  // A copy that can't be written mustn't leave you with a broken window.
  await Promise.race([flushBackups().catch(console.error), new Promise((r) => setTimeout(r, 3000))]);
  const { root } = getState();
  if (root) sessionStorage.setItem(KEY, root);
  location.reload();
}

/** The folder that was open before a reload, once. */
export function folderBeforeReload(): string | null {
  const root = sessionStorage.getItem(KEY);
  sessionStorage.removeItem(KEY);
  return root;
}
