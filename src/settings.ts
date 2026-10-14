// Settings: defaults here, your overrides in ~/.loom/settings.json.
//
// The file is JSON with comments ("JSONC", like VS Code's), and only needs
// the keys you want to change: it's deep-merged over DEFAULT_SETTINGS.

import { findTheme, type Theme, type ThemeColors } from "./themes";

export interface LanguageServer {
  command: string;
  args: string[];
  /** Language ids it serves; defaults to the settings key ("python"). */
  languages?: string[];
  initializationOptions?: unknown;
  /** Answers to the server's workspace/configuration requests, by section. */
  settings?: unknown;
}

export interface Settings {
  theme: string;
  /** Follow macOS light/dark mode, using lightTheme and darkTheme instead of theme. */
  autoTheme: boolean;
  lightTheme: string;
  darkTheme: string;
  /** Per-colour overrides on top of the chosen theme, e.g. { "accent": "#ff8800" }. */
  colors: Partial<ThemeColors>;
  fontFamily: string;
  fontSize: number;
  uiFontSize: number;
  lineHeight: number;
  tabSize: number;
  insertSpaces: boolean;
  wordWrap: boolean;
  lineNumbers: boolean;
  rulers: number[]; // vertical guide lines at these columns, e.g. [80, 100]
  autoSave: "off" | "onFocusChange";
  trimTrailingWhitespace: boolean;
  /** Command id → key, e.g. "palette.files": "Mod-p". "" unbinds. */
  keybindings: Record<string, string>;
  /**
   * Your own language servers, by name. Servers installed from extensions
   * (⌘⇧X → Languages) are added automatically; `"ruff": null` turns one off.
   */
  languageServers: Record<string, LanguageServer | null>;
  terminal: { fontSize: number; shell: string };
  /** Modules (by id) to leave switched off. */
  disabledModules: string[];
}

export const DEFAULT_SETTINGS: Settings = {
  theme: "Loom Dark",
  autoTheme: false,
  lightTheme: "Loom Light",
  darkTheme: "Loom Dark",
  colors: {},
  fontFamily: '"IBM Plex Mono", "SF Mono", Menlo, monospace',
  fontSize: 13,
  uiFontSize: 13,
  lineHeight: 1.6,
  tabSize: 4,
  insertSpaces: true,
  wordWrap: false,
  lineNumbers: true,
  rulers: [],
  autoSave: "off",
  trimTrailingWhitespace: true,
  keybindings: {},
  languageServers: {
    // Bundled with Loom (an npm dependency), so Python works out of the box.
    // Installing basedpyright from ⌘⇧X → Languages replaces it.
    python: { command: "pyright-langserver", args: ["--stdio"] },
  },
  terminal: { fontSize: 13, shell: "" },
  disabledModules: [],
};

/** What a brand-new ~/.loom/settings.json contains: a commented starting point. */
export const SETTINGS_TEMPLATE = `// Loom settings. Only list what you want to change; everything else uses
// the defaults in src/settings.ts. Saving this file applies it immediately.
{
  // "theme": "Loom Light",          // ⌘⇧P → "Color Theme" previews them all
  // "autoTheme": true,               // follow macOS light/dark mode, using:
  // "lightTheme": "GitHub Light",
  // "darkTheme": "Tokyo Night",
  // "colors": { "accent": "#ff8800" },
  // "fontSize": 14,
  // "tabSize": 4,
  // "wordWrap": true,
  // "autoSave": "onFocusChange",
  // "keybindings": { "terminal.toggle": "Mod-j" },
  // "languageServers": { "ruff": null }   // turn off a server, or add your own:
  // "languageServers": { "lua": { "command": "lua-language-server", "args": [], "languages": ["lua"] } }
}
`;

/** Strips // and /* *\/ comments and trailing commas, leaving strings alone. */
export function stripJsonc(src: string): string {
  let out = "";
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (c === '"') {
      // Copy a whole string literal, honouring \" escapes.
      let j = i + 1;
      while (j < src.length && src[j] !== '"') j += src[j] === "\\" ? 2 : 1;
      out += src.slice(i, j + 1);
      i = j + 1;
    } else if (c === "/" && src[i + 1] === "/") {
      while (i < src.length && src[i] !== "\n") i++;
    } else if (c === "/" && src[i + 1] === "*") {
      const end = src.indexOf("*/", i + 2);
      i = end === -1 ? src.length : end + 2;
    } else {
      out += c;
      i++;
    }
  }
  return out.replace(/,(\s*[}\]])/g, "$1");
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** Objects merge key by key; arrays and scalars replace. */
export function deepMerge<T>(base: T, over: unknown): T {
  if (!isObject(base) || !isObject(over)) return (over === undefined ? base : over) as T;
  const out: Record<string, unknown> = { ...base };
  for (const [k, v] of Object.entries(over)) out[k] = k in out ? deepMerge(out[k], v) : v;
  return out as T;
}

/**
 * Returns settings.json text with one top-level key set, touching only that
 * key's line so comments and formatting survive. Adds the key after the
 * opening brace if it isn't there (a commented-out copy doesn't count).
 */
export function setSettingInText(text: string, key: string, value: string | number | boolean): string {
  const line = `"${key}": ${JSON.stringify(value)}`;
  // The key, anywhere on a line (a one-line file is valid JSON too), followed by a scalar value.
  const re = new RegExp(`"${key}"\\s*:\\s*(?:"(?:[^"\\\\]|\\\\.)*"|true|false|-?\\d+(?:\\.\\d+)?)`, "g");
  for (const m of text.matchAll(re)) {
    const i = m.index!;
    const lineStart = text.lastIndexOf("\n", i) + 1;
    // Skip a commented-out example ("// \"theme\": ...") and keys inside other strings.
    if (text.slice(lineStart, i).includes("//")) continue;
    if (/[\w"]$/.test(text.slice(lineStart, i).trimEnd()) && !/[{,]\s*$/.test(text.slice(lineStart, i))) continue;
    return text.slice(0, i) + line + text.slice(i + m[0].length);
  }
  return text.replace(/^(\s*)\{/m, `$1{\n  ${line},`);
}

export function parseSettings(text: string): Settings {
  const user = JSON.parse(stripJsonc(text));
  if (!isObject(user)) throw new Error("settings.json must be an object");
  return deepMerge(DEFAULT_SETTINGS, user);
}

const systemDark = () => typeof matchMedia !== "undefined" && matchMedia("(prefers-color-scheme: dark)").matches;

/** The theme in effect: a preview (from the picker) wins, then light/dark auto, then "theme". */
export function activeTheme(s: Settings, preview: string | null = null): Theme {
  if (preview) return findTheme(preview);
  if (s.autoTheme) return findTheme(systemDark() ? s.darkTheme : s.lightTheme);
  return findTheme(s.theme);
}

export function resolveTheme(s: Settings, preview: string | null = null): ThemeColors {
  return { ...activeTheme(s, preview).colors, ...s.colors };
}

/** Pushes theme and font settings into CSS variables; every style reads them. */
export function applySettingsToCss(s: Settings, preview: string | null = null) {
  const root = document.documentElement.style;
  for (const [k, v] of Object.entries(resolveTheme(s, preview))) root.setProperty(`--${k}`, v);
  root.setProperty("--editor-font", s.fontFamily);
  root.setProperty("--editor-size", `${s.fontSize}px`);
  root.setProperty("--ui-size", `${s.uiFontSize}px`);
  root.setProperty("--line-height", String(s.lineHeight));
  document.documentElement.dataset.scheme = activeTheme(s, preview).dark ? "dark" : "light";
}
