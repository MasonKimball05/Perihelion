// Settings: defaults here, your overrides in ~/.perihelion/settings.json.
//
// The file is JSON with comments ("JSONC", like VS Code's), and only needs
// the keys you want to change: it's deep-merged over DEFAULT_SETTINGS.

import { themeNow } from "./oldName";
import { findTheme, type Theme, type ThemeColors } from "./themes";
import { setJsoncValue } from "./jsonc";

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
  /** Follow how a file is already indented. (A project's .editorconfig always counts.) */
  detectIndentation: boolean;
  /** Spaces as dots and tabs as lines: in what's selected, or everywhere. */
  showWhitespace: "off" | "selection" | "all";
  /** Does without what uses the most memory (lowMemory.ts). */
  lowMemory: boolean;
  /** Minutes in the background, or with none of its files open, before a language server stops to save memory. 0: never. */
  snoozeAfter: number;
  /** Renaming an HTML or JSX tag renames its other half. */
  linkedTags: boolean;
  /** Renaming or moving a file updates the imports that name it. */
  updateImports: boolean;
  /** Tab expands Emmet abbreviations: "ul>li*3" in HTML and JSX, "m10" in CSS. */
  emmet: boolean;
  wordWrap: boolean;
  lineNumbers: boolean;
  rulers: number[]; // vertical guide lines at these columns, e.g. [80, 100]
  /** Faint lines showing how deeply code is indented. */
  indentGuides: boolean;
  /** Keep the lines you're inside of (class, function, if…) at the top while scrolling. */
  stickyScroll: boolean;
  /** What the first window shows: the folder you had open last, or the home screen. */
  startup: "lastFolder" | "home";
  /** The path to the file, and to the code the cursor is in, above the editor. */
  breadcrumbs: boolean;
  /** Light up the other uses of the symbol under the cursor. */
  symbolHighlight: boolean;
  /** Color names by what the language server says they are (semantic tokens). */
  semanticColors: boolean;
  /** Small text the language server adds between the code: parameter names, or types too. */
  inlayHints: "off" | "names" | "all";
  /** One click in the explorer or search shows a file in a tab the next one reuses. */
  previewTabs: boolean;
  /** Colour (), [] and {} by how deeply they're nested (rainbow brackets). */
  bracketColors: boolean;
  /** File-type icons in the explorer, tabs, quick open and search results. */
  fileIcons: boolean;
  autoSave: "off" | "onFocusChange";
  trimTrailingWhitespace: boolean;
  /**
   * Format with the language server (textDocument/formatting) before saving.
   * Per language: "[python]": { "formatOnSave": true } (see languageSetting).
   */
  formatOnSave: boolean;
  /**
   * Format JavaScript, TypeScript, JSON, CSS, Markdown, YAML, HTML and Vue with
   * the built-in Prettier (using the project's .prettierrc) instead of a
   * language server. See src/editor/prettier.ts.
   */
  prettier: boolean;
  /** Code action kinds to run on save, e.g. ["source.organizeImports", "source.fixAll"]. */
  codeActionsOnSave: string[];
  /** Command id → key, e.g. "palette.files": "Mod-p". "" unbinds. */
  keybindings: Record<string, string>;
  /**
   * Your own language servers, by name. Servers installed from extensions
   * (⌘⇧X → Languages) are added automatically; `"ruff": null` turns one off.
   */
  languageServers: Record<string, LanguageServer | null>;
  /** `marks`: each command gets a mark that says how it ended (zsh and bash; src-tauri/src/shell_marks.rs). */
  terminal: { fontSize: number; shell: string; marks: boolean };
  /** The Claude module: `command` is the Claude Code CLI; `quickModel` answers quick Explain popovers; `reviewModel` reviews your changes; `editModel` edits in place. */
  claude: { command: string; quickModel: string; reviewModel: string; editModel: string };
  /**
   * The Local AI module: a model run by Ollama. `host` is where Ollama listens
   * (another machine works too, e.g. over Tailscale); `contextLength` is
   * Ollama's num_ctx (0 = the server's setting). `approve`, `askFor` and
   * `skipFor` decide which changes wait for you (local-ai/tools.ts, skipsApproval);
   * `maxToolCalls` is how many tool calls one message may make before it pauses.
   * `checkCommand` runs after the model changes files ("" picks one, "off" never).
   */
  localAi: { host: string; model: string; contextLength: number; approve: "ask" | "edits" | "all"; askFor: string; skipFor: string; maxToolCalls: number; checkCommand: string; testCommand: string; inlineModel: string; embedModel: string };
  /** The Repos module: `root` is the folder of repos it lists ("" = ~/projects/GitHub; "~/…" works). */
  repos: { root: string };
  /** Perihelion's own updates (src-tauri/src/updates.rs): look for them, and fetch each one to go in when you quit. */
  updates: { check: boolean; installOnQuit: boolean };
  /** Modules (by id) to leave switched off. */
  disabledModules: string[];
  /** Who last changed the cursor's line, shown at the end of it (like GitLens). */
  gitLineBlame: boolean;
}

export const DEFAULT_SETTINGS: Settings = {
  theme: "Perihelion Dark",
  autoTheme: false,
  lightTheme: "Perihelion Light",
  darkTheme: "Perihelion Dark",
  colors: {},
  fontFamily: '"IBM Plex Mono", "SF Mono", Menlo, monospace',
  fontSize: 13,
  uiFontSize: 13,
  lineHeight: 1.6,
  tabSize: 4,
  insertSpaces: true,
  detectIndentation: true,
  showWhitespace: "selection",
  linkedTags: true,
  updateImports: true,
  emmet: true,
  lowMemory: false,
  snoozeAfter: 15,
  wordWrap: false,
  lineNumbers: true,
  rulers: [],
  indentGuides: true,
  stickyScroll: true,
  startup: "lastFolder",
  breadcrumbs: true,
  symbolHighlight: true,
  semanticColors: true,
  inlayHints: "all",
  previewTabs: true,
  bracketColors: true,
  fileIcons: true,
  autoSave: "off",
  trimTrailingWhitespace: true,
  formatOnSave: false,
  prettier: true,
  codeActionsOnSave: [],
  keybindings: {},
  languageServers: {
    // Bundled with Perihelion (an npm dependency), so Python works out of the box.
    // Installing basedpyright from ⌘⇧X → Languages replaces it.
    python: { command: "pyright-langserver", args: ["--stdio"] },
  },
  terminal: { fontSize: 13, shell: "", marks: true },
  claude: { command: "claude", quickModel: "haiku", reviewModel: "sonnet", editModel: "sonnet" },
  localAi: { host: "http://localhost:11434", model: "qwen3-coder:30b", contextLength: 0, approve: "ask", askFor: "", skipFor: "", maxToolCalls: 30, checkCommand: "", testCommand: "", inlineModel: "qwen2.5-coder:1.5b", embedModel: "nomic-embed-text" },
  repos: { root: "" },
  updates: { check: true, installOnQuit: false },
  disabledModules: [],
  gitLineBlame: false,
};

/** What a brand-new ~/.perihelion/settings.json contains: a commented starting point. */
export const SETTINGS_TEMPLATE = `// Perihelion settings. Only list what you want to change; everything else uses
// the defaults in src/settings.ts. Saving this file applies it immediately.
{
  // "theme": "Perihelion Light",          // ⌘⇧P → "Color Theme" previews them all
  // "autoTheme": true,               // follow macOS light/dark mode, using:
  // "lightTheme": "GitHub Light",
  // "darkTheme": "Tokyo Night",
  // "colors": { "accent": "#ff8800" },
  // "fontSize": 14,
  // "tabSize": 4,
  // "wordWrap": true,
  // "autoSave": "onFocusChange",
  // "formatOnSave": true,            // or per language: "[python]": { "formatOnSave": true }
  // "keybindings": { "terminal.toggle": "Mod-j" },
  // "repos": { "root": "~/projects/GitHub" },   // the folder the Repos sidebar lists
  // "languageServers": { "ruff": null }   // turn off a server, or add your own:
  // "languageServers": { "lua": { "command": "lua-language-server", "args": [], "languages": ["lua"] } }
  // "remote": { "token": "…", "sshHost": "Admin@my-pc" }   // File → Open Folder on Another Machine (src/remote.ts)
}
// A project can have its own .perihelion/settings.json, which overrides this file
// while that folder is open. Editor and appearance options from it apply at
// once; anything that runs a command (localAi.checkCommand / testCommand,
// claude.command, languageServers, terminal.shell) waits until you trust the
// folder. See docs/LOCAL-AI.md, "Per-project settings".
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
 * Returns settings.json text with one setting changed, touching only that
 * value so comments and formatting survive. `key` is a top-level name or a
 * path into nested objects (["keybindings", "palette.files"]); `undefined`
 * removes the key (back to the default). Missing keys are added (a
 * commented-out copy doesn't count). See jsonc.ts.
 */
export function setSettingInText(text: string, key: string | string[], value: unknown): string {
  return setJsoncValue(text, typeof key === "string" ? [key] : key, value);
}

/** Settings a "[language]" block may override, e.g. "[python]": { "tabSize": 4 }. */
export type LanguageOverridable = "formatOnSave" | "tabSize" | "insertSpaces";

/** A setting for one language id: its "[language]" block if it sets it, else the global value. */
export function languageSetting<K extends LanguageOverridable>(s: Settings, languageId: string, key: K): Settings[K] {
  const block = (s as unknown as Record<string, unknown>)[`[${languageId}]`];
  if (isObject(block) && key in block) return block[key] as Settings[K];
  return s[key];
}

export function parseSettings(text: string): Settings {
  const user = JSON.parse(stripJsonc(text));
  if (!isObject(user)) throw new Error("settings.json must be an object");
  const settings = deepMerge(DEFAULT_SETTINGS, user);
  for (const key of ["theme", "lightTheme", "darkTheme"] as const) if (typeof settings[key] === "string") settings[key] = themeNow(settings[key]);
  return settings;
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
