// Language servers use more memory than the rest of Perihelion together, so
// they stop when nobody needs them: after a while with none of their files
// open, and all of them once the window has been in the background that long.
// Coming back starts them again, and what they last said stays on screen.

import { getCurrentWindow } from "@tauri-apps/api/window";
import { snoozeMinutes } from "../lowMemory";
import { getState, toast } from "../store";
import { lspManager } from "./manager";

const reasons = new Set<() => boolean>();
/** The window doesn't snooze by itself while this says true (Claude is working in it, say). */
export function stayAwakeWhile(f: () => boolean): () => void {
  reasons.add(f);
  return () => void reasons.delete(f);
}

/** Whether to snooze now. `awaySince` is null while you're in the window; 0 minutes is never. */
export function timeToSnooze(now: number, awaySince: number | null, minutes: number, needed: boolean): boolean {
  return minutes > 0 && !needed && awaySince !== null && now - awaySince >= minutes * 60_000;
}

/** "Snooze This Window": until you next type, click or come back. */
export async function snoozeWindow() {
  toast("Language servers are snoozing. They start again when you type, click or come back.");
  await lspManager.snooze();
}

/** Call once at startup. */
export function installSnooze() {
  const wake = () => void lspManager.wake().catch(console.error);
  let awaySince: number | null = null;
  const win = getCurrentWindow();
  const focus = (here: boolean) => {
    awaySince = here ? null : (awaySince ?? Date.now());
    if (here) wake();
  };
  win.isFocused().then(focus, () => {});
  win.onFocusChanged((e) => focus(e.payload)).catch(console.error);
  // Before anything else sees the key, so a command that needs a server waits for it.
  window.addEventListener("keydown", wake, true);
  window.addEventListener("pointerdown", wake, true);
  setInterval(() => {
    const minutes = snoozeMinutes(getState().settings);
    if (minutes > 0) void lspManager.stopUnused(minutes * 60_000).catch(console.error);
    if (timeToSnooze(Date.now(), awaySince, minutes, [...reasons].some((f) => f()))) void lspManager.snooze().catch(console.error);
  }, 20_000);
}
