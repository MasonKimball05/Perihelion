// Fonts for code. A page can't ask which fonts are installed, but it can try a
// name and see whether the text comes out another width. Pure (pickers.test.ts).

/** Fonts made for code that people are likely to have. */
export const CODE_FONTS = [
  "IBM Plex Mono", "SF Mono", "Menlo", "Monaco", "Courier New", "Andale Mono", "PT Mono", // Perihelion's own, and macOS's
  "Cascadia Code", "Cascadia Mono", "Consolas", "Lucida Console", // Windows's
  "JetBrains Mono", "Fira Code", "Fira Mono", "Source Code Pro", "Hack", "Inconsolata", "Iosevka", "Geist Mono", "Commit Mono", "Monaspace Neon", "Monaspace Argon",
  "Roboto Mono", "Ubuntu Mono", "Noto Sans Mono", "DejaVu Sans Mono", "Victor Mono", "Space Mono", "Anonymous Pro", "Berkeley Mono", "Operator Mono", "MonoLisa", "Maple Mono", "Recursive Mono",
  "JetBrainsMono Nerd Font", "FiraCode Nerd Font", "Hack Nerd Font", "MesloLGS NF", "CaskaydiaCove Nerd Font",
];

const GENERIC = ["monospace", "serif", "sans-serif"];

/** The installed ones of `names`. `width` measures a sample in a CSS font list. */
export function installedFonts(names: string[], width: (family: string) => number): string[] {
  const without = GENERIC.map(width);
  return names.filter((n) => GENERIC.some((g, i) => width(`"${n}", ${g}`) !== without[i]));
}

/** '"Fira Code", Menlo' → ["Fira Code", "Menlo"]. */
export const fontNames = (list: string) =>
  list
    .split(",")
    .map((f) => f.trim().replace(/^(["'])(.*)\1$/, "$2"))
    .filter(Boolean);

/** The list with `font` first, and what it had before as the fallback. */
export function withFont(list: string, font: string): string {
  const rest = fontNames(list).filter((f) => f !== font);
  // The font it replaces was a choice too, not a fallback, unless it's one everybody has.
  const kept = rest.filter((f, i) => i > 0 || ["SF Mono", "Menlo", "Consolas", "monospace"].includes(f));
  return [font, ...kept].map((f) => (GENERIC.includes(f) || /^[A-Za-z][\w-]*$/.test(f) ? f : `"${f}"`)).join(", ");
}
