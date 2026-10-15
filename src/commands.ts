// The command registry: every action in Loom is a named command.
//
// The palette (Cmd+Shift+P) lists them, keybindings point at them by id, and
// modules add their own. This is the single most important idea for making
// an IDE customisable: if it's a command, it can be rebound, searched and
// called from anywhere.

import { getState } from "./store";
import { CHORD_TIMEOUT_MS, MODIFIER_KEYS, chordStep, chordTimeout, eventToBinding, normalize } from "./keys";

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

// The first key(s) of a chord, while Loom waits for the rest. The status bar
// shows it; useSyncExternalStore(onChordChange, pendingChord) reads it.
let pending: string | null = null;
let pendingTimer: ReturnType<typeof setTimeout> | undefined;
const chordListeners = new Set<() => void>();

export const pendingChord = () => pending;

// A chord that turned out to mean nothing ("⌘K X"), shown for a moment so the
// keys don't seem to vanish.
let unbound: string | null = null;
let unboundTimer: ReturnType<typeof setTimeout> | undefined;
export const unboundChord = () => unbound;
function setUnbound(keys: string | null) {
  clearTimeout(unboundTimer);
  unbound = keys;
  if (keys) unboundTimer = setTimeout(() => setUnbound(null), 3000);
  chordListeners.forEach((l) => l());
}
export function onChordChange(l: () => void) {
  chordListeners.add(l);
  return () => chordListeners.delete(l);
}

function setPending(keys: string | null) {
  clearTimeout(pendingTimer);
  pending = keys;
  if (keys) {
    pendingTimer = setTimeout(() => {
      const run = chordTimeout(keymap(), keys);
      setPending(null);
      run.forEach(runSafely);
    }, CHORD_TIMEOUT_MS);
  }
  chordListeners.forEach((l) => l());
}

function runSafely(id: string) {
  runCommand(id).catch((err) => console.error(err));
}

/**
 * Global shortcut handling. It listens in the capture phase so it sees keys
 * before the editor does, but only claims keys that are bound to a command
 * (or that start or continue a chord); everything else (typing, Cmd+F find,
 * Cmd+Z undo) still reaches CodeMirror.
 */
export function installKeyHandler() {
  window.addEventListener(
    "keydown",
    (e) => {
      if (e.isComposing || MODIFIER_KEYS.has(e.key)) return;
      const step = chordStep(keymap(), pending, eventToBinding(e));
      if (step.pending !== pending) setPending(step.pending);
      if (step.unbound) setUnbound(step.unbound);
      if (!step.consume) return;
      e.preventDefault();
      e.stopPropagation();
      step.run.forEach(runSafely);
    },
    true,
  );
}
