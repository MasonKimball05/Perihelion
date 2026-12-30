// Which keys a terminal keeps. commands.ts has already taken the ones bound
// to Perihelion's commands (see forShell in keys.ts for the ones it leaves); this
// is copying and pasting, and ⌘ keys xterm shouldn't send to the shell.

import type { Terminal } from "@xterm/xterm";
import { eventToBinding, terminalKey } from "../../keys";

/** `more` is what else to do with a key, by its name ("Mod-f"). */
export function usePerihelionKeys(term: Terminal, more: Record<string, () => void> = {}) {
  term.attachCustomKeyEventHandler((e) => {
    if (e.type !== "keydown") return true;
    const stroke = eventToBinding(e);
    if (more[stroke]) {
      e.preventDefault();
      more[stroke]();
      return false;
    }
    const does = terminalKey(stroke, term.hasSelection());
    if (does === "copy") {
      e.preventDefault();
      void navigator.clipboard.writeText(term.getSelection());
      term.clearSelection(); // so the next Ctrl+C interrupts
    }
    return does === "shell";
  });
}
