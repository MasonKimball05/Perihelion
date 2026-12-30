// Built-in colour themes. Each key becomes a CSS variable (--bg, --kw, ...)
// that the UI and the editor's syntax highlighting both read, so switching
// themes is just rewriting variables: nothing is rebuilt.
//
// Perihelion's own two themes borrow from natural dyes, the colours thread on a
// perihelion was traditionally dyed with: indigo for the surfaces, weld (a yellow)
// for the accent thread, madder, cochineal and walnut for syntax. The rest are
// close renditions of popular themes, including VS Code's built-ins.
//
// To add a theme: add a `theme(...)` call below (only the core colours are
// required; the rest are derived), then pick it with ⌘⇧P → "Color Theme".
// Or install a VS Code theme from the Extensions view: it's converted to the
// same shape and listed after these.

import { themeNow } from "./oldName";

export interface ThemeColors {
  chrome: string; // the canvas: title bar, activity bar, sidebar, status bar
  bg: string; // the editor sheet
  panel: string; // the terminal sheet
  raised: string; // popovers: palette, menus, tooltips
  border: string;
  text: string;
  muted: string;
  accent: string; // marks what's active
  onAccent: string; // text on an accent background
  selection: string;
  lineHighlight: string;
  cursor: string;
  // syntax
  kw: string;
  str: string;
  num: string;
  comment: string;
  fn: string;
  type: string;
  variable: string;
  prop: string;
  op: string;
  constant: string;
  // feedback
  error: string;
  warning: string;
  info: string;
  added: string;
  modified: string;
}

export interface Theme {
  name: string;
  dark: boolean;
  /** Shown next to the name in the picker. */
  family: string;
  colors: ThemeColors;
}

// ---- colour helpers ----

function rgb(hex: string): [number, number, number] {
  const h = hex.replace("#", "");
  const n = parseInt(h.length === 3 ? [...h].map((c) => c + c).join("") : h.slice(0, 6), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/** `amount` of b mixed into a (0 = all a, 1 = all b). */
export function mix(a: string, b: string, amount: number): string {
  const [r1, g1, b1] = rgb(a);
  const [r2, g2, b2] = rgb(b);
  const ch = (x: number, y: number) => Math.round(x + (y - x) * amount).toString(16).padStart(2, "0");
  return `#${ch(r1, r2)}${ch(g1, g2)}${ch(b1, b2)}`;
}

/** WCAG relative luminance, for picking readable text on the accent. */
export function luminance(hex: string): number {
  const lin = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  const [r, g, b] = rgb(hex);
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

export type Core = Pick<ThemeColors, "chrome" | "bg" | "border" | "text" | "muted" | "accent" | "selection"> & Partial<ThemeColors>;
export type Syntax = Pick<ThemeColors, "kw" | "str" | "num" | "comment" | "fn" | "type" | "prop" | "op"> & Partial<ThemeColors>;
export type Feedback = Pick<ThemeColors, "error" | "warning" | "added"> & Partial<ThemeColors>;

export function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/** White or a near-black (tinted by the canvas), whichever reads better on the accent. */
function textOn(accent: string, chrome: string): string {
  const dark = mix(chrome, "#000000", 0.6);
  return contrast("#ffffff", accent) >= contrast(dark, accent) ? "#ffffff" : dark;
}

/** Fills in every colour a theme leaves out (panel, raised, cursor, ...) from the ones it gives. */
export function theme(name: string, family: string, dark: boolean, core: Core, syntax: Syntax, feedback: Feedback): Theme {
  const c = { ...core, ...syntax, ...feedback };
  return {
    name,
    family,
    dark,
    colors: {
      panel: mix(c.bg, c.chrome, 0.35),
      raised: dark ? mix(c.bg, c.text, 0.06) : mix(c.bg, "#ffffff", 0.6),
      lineHighlight: mix(c.bg, c.text, dark ? 0.04 : 0.03),
      cursor: c.accent,
      onAccent: textOn(c.accent, c.chrome),
      variable: c.text,
      constant: c.num,
      info: c.fn,
      modified: c.warning,
      ...c,
    },
  };
}

// VS Code's Dark+ / Light+ token colours, shared by its modern themes.
export const DARK_PLUS: Syntax = {
  kw: "#569cd6", str: "#ce9178", num: "#b5cea8", comment: "#6a9955", fn: "#dcdcaa",
  type: "#4ec9b0", prop: "#9cdcfe", op: "#d4d4d4", variable: "#9cdcfe", constant: "#4fc1ff",
};
export const LIGHT_PLUS: Syntax = {
  kw: "#0000ff", str: "#a31515", num: "#098658", comment: "#008000", fn: "#795e26",
  type: "#267f99", prop: "#001080", op: "#3b3b3b", variable: "#001080", constant: "#0070c1",
};
const SOLARIZED: Syntax = {
  kw: "#859900", str: "#2aa198", num: "#d33682", comment: "#93a1a1", fn: "#268bd2", type: "#b58900", prop: "#cb4b16", op: "#6c71c4",
};

export const THEMES: Theme[] = [
  // ---- Perihelion ----
  theme(
    "Perihelion Dark", "Perihelion", true,
    { chrome: "#0e1222", bg: "#151a2c", panel: "#131829", raised: "#1d2338", border: "#252b44", text: "#dde1ee", muted: "#7c84a3",
      accent: "#e4b65c", onAccent: "#1b1608", selection: "#2a3462", lineHighlight: "#1a2034" },
    { kw: "#e2786d", str: "#a3c98a", num: "#d68bc6", comment: "#656c8c", fn: "#82a6ec", type: "#e6c46e", prop: "#eba67a", op: "#8f99bd" },
    { error: "#ef6f6c", warning: "#e4b65c", added: "#86c78a" },
  ),
  theme(
    "Perihelion Light", "Perihelion", false,
    { chrome: "#e8ebf3", bg: "#ffffff", panel: "#fafbfd", raised: "#ffffff", border: "#d6dbe8", text: "#1b2033", muted: "#636b86",
      accent: "#3d4fb5", selection: "#d6defb", lineHighlight: "#f4f6fc" },
    { kw: "#b4443a", str: "#3e7a39", num: "#9c3f8c", comment: "#8a90a8", fn: "#2f53b2", type: "#94680a", prop: "#b0552a", op: "#596182" },
    { error: "#c9302c", warning: "#94680a", added: "#2f7d3a" },
  ),

  // ---- VS Code ----
  theme(
    "Dark Modern", "VS Code", true,
    { chrome: "#181818", bg: "#1f1f1f", border: "#2b2b2b", text: "#cccccc", muted: "#9d9d9d", accent: "#0078d4", selection: "#264f78", cursor: "#aeafad" },
    DARK_PLUS,
    { error: "#f14c4c", warning: "#cca700", info: "#3794ff", added: "#81b88b", modified: "#e2c08d" },
  ),
  theme(
    "Dark+", "VS Code", true,
    { chrome: "#252526", bg: "#1e1e1e", border: "#3c3c3c", text: "#d4d4d4", muted: "#969696", accent: "#007acc", selection: "#264f78", cursor: "#aeafad" },
    DARK_PLUS,
    { error: "#f48771", warning: "#cca700", info: "#75beff", added: "#81b88b", modified: "#e2c08d" },
  ),
  theme(
    "Light Modern", "VS Code", false,
    { chrome: "#f8f8f8", bg: "#ffffff", border: "#e5e5e5", text: "#3b3b3b", muted: "#767676", accent: "#005fb8", selection: "#add6ff", cursor: "#000000" },
    LIGHT_PLUS,
    { error: "#e51400", warning: "#bf8803", info: "#1a85ff", added: "#587c0c", modified: "#895503" },
  ),
  theme(
    "Light+", "VS Code", false,
    { chrome: "#f3f3f3", bg: "#ffffff", border: "#e4e4e4", text: "#000000", muted: "#6f6f6f", accent: "#007acc", selection: "#add6ff", cursor: "#000000" },
    LIGHT_PLUS,
    { error: "#e51400", warning: "#bf8803", info: "#1a85ff", added: "#587c0c", modified: "#895503" },
  ),
  theme(
    "Monokai", "VS Code", true,
    { chrome: "#1e1f1c", bg: "#272822", border: "#3e3d32", text: "#f8f8f2", muted: "#90908a", accent: "#66d9ef", selection: "#49483e", lineHighlight: "#3e3d32", cursor: "#f8f8f0" },
    { kw: "#f92672", str: "#e6db74", num: "#ae81ff", comment: "#88846f", fn: "#a6e22e", type: "#66d9ef", prop: "#fd971f", op: "#f92672" },
    { error: "#f92672", warning: "#e6db74", added: "#a6e22e" },
  ),
  theme(
    "Solarized Dark", "VS Code", true,
    { chrome: "#00212b", bg: "#002b36", border: "#0b3a46", text: "#93a1a1", muted: "#657b83", accent: "#268bd2", selection: "#0f4a59", lineHighlight: "#073642" },
    { ...SOLARIZED, comment: "#586e75" },
    { error: "#dc322f", warning: "#b58900", added: "#859900" },
  ),
  theme(
    "Solarized Light", "VS Code", false,
    { chrome: "#eee8d5", bg: "#fdf6e3", border: "#ddd6c1", text: "#586e75", muted: "#839496", accent: "#268bd2", selection: "#e4dcc4", lineHighlight: "#f5efdc", cursor: "#657b83" },
    SOLARIZED,
    { error: "#dc322f", warning: "#b58900", added: "#859900" },
  ),
  theme(
    "Quiet Light", "VS Code", false,
    { chrome: "#ececec", bg: "#f5f5f5", border: "#d8d8d8", text: "#333333", muted: "#777777", accent: "#705697", selection: "#c9d0d9", lineHighlight: "#e4f6d4" },
    { kw: "#4b83cd", str: "#448c27", num: "#ab6526", comment: "#9a9a9a", fn: "#aa3731", type: "#7a3e9d", prop: "#7a3e9d", op: "#777777" },
    { error: "#e51400", warning: "#bf8803", added: "#448c27" },
  ),
  theme(
    "High Contrast Dark", "VS Code", true,
    { chrome: "#000000", bg: "#000000", border: "#6fc3df", text: "#ffffff", muted: "#d0d0d0", accent: "#f38518", selection: "#264f78", lineHighlight: "#0e0e0e", cursor: "#ffffff" },
    { ...DARK_PLUS, comment: "#7ca668", op: "#ffffff" },
    { error: "#f48771", warning: "#ffd700", added: "#81b88b" },
  ),

  // ---- Popular ----
  theme(
    "One Dark", "Atom", true,
    { chrome: "#21252b", bg: "#282c34", border: "#181a1f", text: "#abb2bf", muted: "#7f848e", accent: "#528bff", selection: "#3e4451", lineHighlight: "#2c313c" },
    { kw: "#c678dd", str: "#98c379", num: "#d19a66", comment: "#5c6370", fn: "#61afef", type: "#e5c07b", prop: "#e06c75", op: "#56b6c2" },
    { error: "#e06c75", warning: "#e5c07b", added: "#98c379" },
  ),
  theme(
    "Dracula", "Dracula", true,
    { chrome: "#21222c", bg: "#282a36", border: "#191a21", text: "#f8f8f2", muted: "#6272a4", accent: "#bd93f9", selection: "#44475a", lineHighlight: "#323442" },
    { kw: "#ff79c6", str: "#f1fa8c", num: "#bd93f9", comment: "#6272a4", fn: "#50fa7b", type: "#8be9fd", prop: "#ffb86c", op: "#ff79c6" },
    { error: "#ff5555", warning: "#ffb86c", added: "#50fa7b" },
  ),
  theme(
    "Nord", "Nord", true,
    { chrome: "#272c36", bg: "#2e3440", border: "#3b4252", text: "#d8dee9", muted: "#7b88a1", accent: "#88c0d0", selection: "#434c5e", lineHighlight: "#3b4252" },
    { kw: "#81a1c1", str: "#a3be8c", num: "#b48ead", comment: "#616e88", fn: "#88c0d0", type: "#8fbcbb", prop: "#d8dee9", op: "#81a1c1" },
    { error: "#bf616a", warning: "#ebcb8b", added: "#a3be8c" },
  ),
  theme(
    "Tokyo Night", "Tokyo Night", true,
    { chrome: "#16161e", bg: "#1a1b26", border: "#292e42", text: "#c0caf5", muted: "#565f89", accent: "#7aa2f7", selection: "#283457", lineHighlight: "#1e202e" },
    { kw: "#bb9af7", str: "#9ece6a", num: "#ff9e64", comment: "#565f89", fn: "#7aa2f7", type: "#2ac3de", prop: "#73daca", op: "#89ddff" },
    { error: "#f7768e", warning: "#e0af68", added: "#9ece6a" },
  ),
  theme(
    "Catppuccin Mocha", "Catppuccin", true,
    { chrome: "#181825", bg: "#1e1e2e", border: "#313244", text: "#cdd6f4", muted: "#7f849c", accent: "#cba6f7", selection: "#45475a", lineHighlight: "#2a2b3c" },
    { kw: "#cba6f7", str: "#a6e3a1", num: "#fab387", comment: "#7f849c", fn: "#89b4fa", type: "#f9e2af", prop: "#b4befe", op: "#89dceb" },
    { error: "#f38ba8", warning: "#f9e2af", added: "#a6e3a1" },
  ),
  theme(
    "Catppuccin Latte", "Catppuccin", false,
    { chrome: "#e6e9ef", bg: "#eff1f5", border: "#ccd0da", text: "#4c4f69", muted: "#7c7f93", accent: "#8839ef", selection: "#ccd0da", lineHighlight: "#e6e9ef" },
    { kw: "#8839ef", str: "#40a02b", num: "#fe640b", comment: "#8c8fa1", fn: "#1e66f5", type: "#df8e1d", prop: "#7287fd", op: "#04a5e5" },
    { error: "#d20f39", warning: "#df8e1d", added: "#40a02b" },
  ),
  theme(
    "GitHub Dark", "GitHub", true,
    { chrome: "#010409", bg: "#0d1117", border: "#30363d", text: "#e6edf3", muted: "#7d8590", accent: "#2f81f7", selection: "#1d3b66", lineHighlight: "#161b22" },
    { kw: "#ff7b72", str: "#a5d6ff", num: "#79c0ff", comment: "#8b949e", fn: "#d2a8ff", type: "#ffa657", prop: "#79c0ff", op: "#ff7b72" },
    { error: "#f85149", warning: "#d29922", added: "#3fb950" },
  ),
  theme(
    "GitHub Light", "GitHub", false,
    { chrome: "#f6f8fa", bg: "#ffffff", border: "#d0d7de", text: "#1f2328", muted: "#656d76", accent: "#0969da", selection: "#cce4ff", lineHighlight: "#f6f8fa" },
    { kw: "#cf222e", str: "#0a3069", num: "#0550ae", comment: "#6e7781", fn: "#8250df", type: "#953800", prop: "#0550ae", op: "#cf222e" },
    { error: "#cf222e", warning: "#9a6700", added: "#1a7f37" },
  ),
  theme(
    "Gruvbox", "Gruvbox", true,
    { chrome: "#1d2021", bg: "#282828", border: "#3c3836", text: "#ebdbb2", muted: "#928374", accent: "#d79921", selection: "#504945", lineHighlight: "#32302f" },
    { kw: "#fb4934", str: "#b8bb26", num: "#d3869b", comment: "#928374", fn: "#fabd2f", type: "#83a598", prop: "#8ec07c", op: "#fe8019" },
    { error: "#fb4934", warning: "#fabd2f", added: "#b8bb26" },
  ),
];

// Themes from installed VS Code extensions (src/modules/extensions/), after the built-ins.
let extensionThemes: Theme[] = [];

export function setExtensionThemes(list: Theme[]) {
  extensionThemes = list;
}

/** Built-in themes, then installed ones. */
export function allThemes(): Theme[] {
  return [...THEMES, ...extensionThemes];
}

export function findTheme(name: string): Theme {
  const now = themeNow(name);
  return allThemes().find((t) => t.name === now) ?? THEMES[0];
}
