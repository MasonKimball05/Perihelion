// The command registry: every action in Loom is a named command.
//
// The palette (Cmd+Shift+P) lists them, keybindings point at them by id, and
// modules add their own. This is the single most important idea for making
// an IDE customisable: if it's a command, it can be rebound, searched and
// called from anywhere.

import { getState } from "./store";
import { eventToBinding, normalize } from "./keys";

export interface Command {
  id: string;
  title: string;
  /** Shown before the title in the palette, e.g. "File", "View", "Git". */
  category?: string;
  /** Default key; settings.keybindings can override or unbind it. */
  key?: string;
  run: () => void | Promise<void>;
  /** Hide from the palette (still runnable by key). */
  hidden?: boolean;
}

const commands = new Map<string, Command>();

export function registerCommand(c: Command) {
  commands.set(c.id, c);
}

export function allCommands(): Command[] {
  return [...commands.values()];
}

export async function runCommand(id: string) {
  const c = commands.get(id);
  if (!c) throw new Error(`No command "${id}"`);
  await c.run();
}

/** The key a command is bound to after applying the user's overrides. */
export function keyFor(id: string): string {
  const user = getState().settings.keybindings;
  if (id in user) return user[id];
  return commands.get(id)?.key ?? "";
}

function keymap(): Map<string, string> {
  const m = new Map<string, string>();
  for (const c of commands.values()) {
    const k = keyFor(c.id);
    if (!k) continue;
    try {
      m.set(normalize(k), c.id);
    } catch (e) {
      console.warn(String(e));
    }
  }
  return m;
}

/**
 * Global shortcut handling. It listens in the capture phase so it sees keys
 * before the editor does, but only claims keys that are bound to a command;
 * everything else (typing, Cmd+F find, Cmd+Z undo) still reaches CodeMirror.
 */
export function installKeyHandler() {
  window.addEventListener(
    "keydown",
    (e) => {
      if (e.isComposing) return;
      const id = keymap().get(eventToBinding(e));
      if (!id) return;
      e.preventDefault();
      e.stopPropagation();
      runCommand(id).catch((err) => console.error(err));
    },
    true,
  );
}
