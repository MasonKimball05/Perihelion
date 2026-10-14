// Keybinding strings use CodeMirror's notation: "Mod-Shift-p", "Ctrl-`", "F12".
// "Mod" is Cmd on a Mac and Ctrl elsewhere. Modifiers can come in any order
// in settings.json; normalize() puts them in a canonical order so lookups match.

export const isMac = typeof navigator !== "undefined" && /Mac/.test(navigator.platform);

const ORDER: string[] = ["Mod", "Ctrl", "Alt", "Shift"];

export function normalize(binding: string, mac = isMac): string {
  const parts = binding.split(/-(?!$)/); // split on "-" but keep a trailing "-" key ("Mod--")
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
  else if (e.code === "Backquote") key = "`";
  if (key.length === 1) key = key.toLowerCase();
  return [...mods, key].join("-");
}

/** Pretty form for menus and the palette: ⌘⇧P on a Mac, Ctrl+Shift+P elsewhere. */
export function displayBinding(binding: string, mac = isMac): string {
  if (!binding) return "";
  const parts = normalize(binding, mac).split("-");
  const key = parts.pop()!;
  const sym: Record<string, string> = mac
    ? { Mod: "⌘", Ctrl: "⌃", Alt: "⌥", Shift: "⇧" }
    : { Mod: "Ctrl+", Ctrl: "Ctrl+", Alt: "Alt+", Shift: "Shift+" };
  return parts.map((p) => sym[p]).join("") + (key.length === 1 ? key.toUpperCase() : key);
}
