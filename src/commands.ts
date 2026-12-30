// The command registry: every action in Perihelion is a named command.
//
// The palette (Cmd+Shift+P) lists them, keybindings point at them by id, and
// modules add their own. This is the single most important idea for making
// an IDE customisable: if it's a command, it can be rebound, searched and
// called from anywhere.

import { getState } from "./store";
import { CHORD_TIMEOUT_MS, MODIFIER_KEYS, chordStep, chordTimeout, displayBinding, eventToBinding, forShell, isMac, normalize } from "./keys";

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
  /**
   * A key something else handles (the editor's own Mod-f, Mod-/), shown in
   * menus only. Perihelion's key handler ignores it. Per platform when they differ.
   */
  hint?: string | { mac: string; other: string };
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

/** The key to show for a command in menus: its binding, or else its hint. */
export function shownKey(id: string, mac = isMac): string {
  const bound = keyFor(id);
  if (bound) return bound;
  const h = commands.get(id)?.hint;
  return !h ? "" : typeof h === "string" ? h : mac ? h.mac : h.other;
}

/** The key a command is bound to after applying the user's overrides. */
export function keyFor(id: string): string {
  const user = getState().settings.keybindings;
  if (id in user) return user[id];
  return commands.get(id)?.key ?? "";
}

/** A command's key as this system writes it: ⌘P on a Mac, Ctrl+P on Windows. "" if it has none. */
export const keyText = (id: string) => displayBinding(shownKey(id));

/** A tooltip with the command's key after it: "Close (⌘W)". */
export function withKey(title: string, id: string): string {
  const k = keyText(id);
  return k ? `${title} (${k})` : title;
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

// The first key(s) of a chord, while Perihelion waits for the rest. The status bar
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
  lastByKey = { id, at: Date.now() };
  runCommand(id).catch((err) => console.error(err));
}

// For the menu bar (menu.ts): a native menu shortcut can fire for a key Perihelion
// just handled itself, or for a key meant for the terminal.
let lastByKey = { id: "", at: 0 };
let lastStroke = { stroke: "", at: 0 };
/** The command the key handler ran in the last `ms`, if any. */
export const ranByKeyWithin = (id: string, ms: number) => lastByKey.id === id && Date.now() - lastByKey.at < ms;
/** The last key pressed (as a binding), if it was in the last `ms`. */
export const strokeWithin = (ms: number) => (Date.now() - lastStroke.at < ms ? lastStroke.stroke : "");

/** Whether what has focus has its own use for this key: a row in the file tree renames with F2 (`data-keys="F2 …"`). */
export function ownsKey(target: EventTarget | null, stroke: string): boolean {
  const keys = (target as HTMLElement | null)?.dataset?.keys;
  return !!keys?.split(" ").includes(stroke);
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
      const stroke = eventToBinding(e);
      lastStroke = { stroke, at: Date.now() };
      // Where Perihelion's keys use Ctrl, the shell's own (Ctrl+C, Ctrl+R) come first in a terminal.
      if (!pending && forShell(stroke) && (e.target as Element | null)?.closest?.(".xterm")) return;
      if (!pending && ownsKey(e.target, stroke)) return;
      const step = chordStep(keymap(), pending, stroke);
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
