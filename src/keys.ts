// Keybinding strings use CodeMirror's notation: "Mod-Shift-p", "Ctrl-`", "F12".
// "Mod" is Cmd on a Mac and Ctrl elsewhere. Modifiers can come in any order
// in settings.json; normalize() puts them in a canonical order so lookups match.
// A chord is several keys separated by spaces: "Mod-k Mod-t" means press ⌘K,
// let go, then press ⌘T.

export const isMac = typeof navigator !== "undefined" && /Mac/.test(navigator.platform);

const ORDER: string[] = ["Mod", "Ctrl", "Alt", "Shift"];

export function normalize(binding: string, mac = isMac): string {
  return binding
    .trim()
    .split(/\s+/)
    .map((stroke) => normalizeStroke(stroke, binding, mac))
    .join(" ");
}

function normalizeStroke(stroke: string, binding: string, mac: boolean): string {
  const parts = stroke.split(/-(?!$)/); // split on "-" but keep a trailing "-" key ("Mod--")
  const key = parts.pop()!;
  const mods = new Set<string>(
    parts.map((p) => {
      const m = p.toLowerCase();
      if (m === "cmd" || m === "meta" || m === "mod") return "Mod";
      if (m === "ctrl" || m === "control") return mac ? "Ctrl" : "Mod";
      if (m === "alt" || m === "option" || m === "opt") return "Alt";
      if (m === "shift") return "Shift";
      throw new Error(`Unknown modifier "${p}" in "${binding}"`);
    }),
  );
  const k = key.length === 1 ? key.toLowerCase() : key;
  return [...ORDER.filter((m) => mods.has(m)), k].join("-");
}

/** The canonical binding string a keydown event corresponds to. */
/**
 * Punctuation by physical key. With ⇧ or ⌥ held, macOS reports the character
 * typed (⇧. is ">", ⌥. is "≥"), so a binding like "Mod-Shift-." would never
 * match e.key. e.code names the key itself.
 */
const PUNCTUATION: Record<string, string> = {
  Backquote: "`",
  Minus: "-",
  Equal: "=",
  BracketLeft: "[",
  BracketRight: "]",
  Backslash: "\\",
  Semicolon: ";",
  Quote: "'",
  Comma: ",",
  Period: ".",
  Slash: "/",
};

export function eventToBinding(e: Pick<KeyboardEvent, "key" | "code" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey">, mac = isMac): string {
  const mods: string[] = [];
  if (mac ? e.metaKey : e.ctrlKey) mods.push("Mod");
  if (mac && e.ctrlKey) mods.push("Ctrl");
  if (e.altKey) mods.push("Alt");
  if (e.shiftKey) mods.push("Shift");
  // With Alt (Option) held, macOS turns "p" into "π"; e.code still says KeyP.
  let key = e.key;
  if (/^Key[A-Z]$/.test(e.code)) key = e.code.slice(3);
  else if (/^Digit\d$/.test(e.code)) key = e.code.slice(5);
  else if (e.code in PUNCTUATION) key = PUNCTUATION[e.code];
  if (key.length === 1) key = key.toLowerCase();
  return [...mods, key].join("-");
}

/**
 * Whether a key pressed in a terminal is the shell's, even if a command has
 * it. On a Mac Perihelion's keys use ⌘, which no shell does. Elsewhere both use
 * Ctrl, so Ctrl with a letter or bracket goes to the shell, and so does
 * copying and pasting there; Ctrl+Shift+P, Ctrl+` and the rest stay Perihelion's.
 */
export function forShell(stroke: string, mac = isMac): boolean {
  return !mac && /^Mod-([a-z[\]\\ ]|Shift-[cv])$/.test(stroke);
}

/**
 * What a key does inside a terminal. "page" leaves it to the webview, which
 * is how pasting works, and ⌘C on a Mac. Ctrl+C copies only when text is
 * selected; otherwise it interrupts, as always.
 */
export function terminalKey(stroke: string, hasSelection: boolean, mac = isMac): "shell" | "page" | "copy" {
  if (mac) return stroke.startsWith("Mod-") ? "page" : "shell";
  if (stroke === "Mod-Shift-c" || (stroke === "Mod-c" && hasSelection)) return hasSelection ? "copy" : "page";
  return stroke === "Mod-v" || stroke === "Mod-Shift-v" ? "page" : "shell";
}

/** ⌘↩ on a Mac, Ctrl+Enter elsewhere: sends a form from a text box with several lines. */
export const isSubmitKey = (e: Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey">, mac = isMac) => e.key === "Enter" && (mac ? e.metaKey : e.ctrlKey);

/** Pretty form for menus and the palette: ⌘⇧P on a Mac, Ctrl+Shift+P elsewhere. */
export function displayBinding(binding: string, mac = isMac): string {
  if (!binding.trim()) return "";
  const sym: Record<string, string> = mac
    ? { Mod: "⌘", Ctrl: "⌃", Alt: "⌥", Shift: "⇧" }
    : { Mod: "Ctrl+", Ctrl: "Ctrl+", Alt: "Alt+", Shift: "Shift+" };
  return normalize(binding, mac)
    .split(" ")
    .map((stroke) => {
      const parts = stroke.split(/-(?!$)/);
      const key = parts.pop()!;
      return parts.map((p) => sym[p]).join("") + (key.length === 1 ? key.toUpperCase() : key);
    })
    .join(" ");
}

/** Keys that only modify another key; pressing one alone never starts or ends a chord. */
export const MODIFIER_KEYS = new Set(["Meta", "Control", "Alt", "Shift", "CapsLock", "Fn"]);

/** How long a chord waits for its next key. */
export const CHORD_TIMEOUT_MS = 1500;

/** What to do with one keypress, given the keys of a chord already pressed. */
export interface ChordStep {
  /** Command ids to run, in order. */
  run: string[];
  /** Whether Perihelion takes the key (so the editor never sees it). */
  consume: boolean;
  /** The keys of a chord still waiting for more, e.g. "Mod-k", or null. */
  pending: string | null;
  /** A finished chord nothing is bound to ("Mod-k x"), to say so. */
  unbound?: string;
}

/** True if some binding in the keymap starts with these keys and goes on. */
export function isChordPrefix(keymap: ReadonlyMap<string, string>, keys: string): boolean {
  for (const k of keymap.keys()) if (k.startsWith(keys + " ")) return true;
  return false;
}

/**
 * The chord state machine, kept pure so it can be tested without a DOM.
 * `keymap` maps normalized bindings ("Mod-k Mod-t") to command ids,
 * `pending` is what's been pressed so far, `stroke` the key just pressed.
 *
 * A key that is both bound and the start of a chord waits like a chord; if
 * the next key doesn't continue it, its own command runs after all (and the
 * next key is handled as if nothing were pending).
 */
export function chordStep(keymap: ReadonlyMap<string, string>, pending: string | null, stroke: string): ChordStep {
  if (pending) {
    const keys = `${pending} ${stroke}`;
    if (isChordPrefix(keymap, keys)) return { run: [], consume: true, pending: keys };
    const id = keymap.get(keys);
    if (id) return { run: [id], consume: true, pending: null };
    if (stroke === "Escape") return { run: [], consume: true, pending: null };
    const own = keymap.get(pending);
    if (own) {
      const next = chordStep(keymap, null, stroke);
      return { ...next, run: [own, ...next.run] };
    }
    // Not a chord anything is bound to: drop the key rather than type it.
    return { run: [], consume: true, pending: null, unbound: keys };
  }
  if (isChordPrefix(keymap, stroke)) return { run: [], consume: true, pending: stroke };
  const id = keymap.get(stroke);
  return id ? { run: [id], consume: true, pending: null } : { run: [], consume: false, pending: null };
}

/** The commands to run when a pending chord times out: the prefix's own, if it has one. */
export function chordTimeout(keymap: ReadonlyMap<string, string>, pending: string): string[] {
  const own = keymap.get(pending);
  return own ? [own] : [];
}
