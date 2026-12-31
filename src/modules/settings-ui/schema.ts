// What the Settings screen shows: the pages in its left rail and the plain
// settings on each (one row per key). Keyboard shortcuts, language servers and
// modules are lists built from live data, so they live in SettingsView.tsx;
// this file is pure so the search and "modified" logic can be unit-tested.

import { DEFAULT_SETTINGS, type Settings } from "../../settings";
import { displayBinding } from "../../keys";
import { ICONS } from "../../ui/Icon";

export type SectionId = "appearance" | "editor" | "terminal" | "git" | "claude" | "localAi" | "languages" | "keyboard" | "updates" | "modules";

export const SECTIONS: { id: SectionId; title: string; icon: string }[] = [
  { id: "appearance", title: "Appearance", icon: "M12 21a9 9 0 1 1 9-9c0 2-1.5 3-3 3h-2a2 2 0 0 0-1.5 3.3c.8 1 .3 2.7-2.5 2.7zM7.5 11h.01M11 7.5h.01M15.5 9h.01" },
  { id: "editor", title: "Editor", icon: "M9 8l-4 4 4 4M15 8l4 4-4 4" },
  { id: "terminal", title: "Terminal", icon: "M5 7l5 5-5 5M12 18h7" },
  { id: "git", title: "Git & Repos", icon: ICONS.branch },
  { id: "claude", title: "Claude", icon: ICONS.sparkle },
  { id: "localAi", title: "Local AI", icon: "M7 7h10v10H7zM10 3v4M14 3v4M10 17v4M14 17v4M3 10h4M3 14h4M17 10h4M17 14h4" },
  { id: "languages", title: "Language Servers", icon: ICONS.files },
  { id: "keyboard", title: "Keyboard Shortcuts", icon: "M4 6h16a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1zM7 10h.01M11 10h.01M15 10h.01M8 14h8" },
  { id: "updates", title: "Updates", icon: ICONS.download },
  { id: "modules", title: "Modules", icon: ICONS.extensions },
];

export type Control =
  | { kind: "bool" }
  | { kind: "number"; min: number; max: number; step?: number }
  | { kind: "text"; placeholder?: string; mono?: boolean; wide?: boolean }
  /** Typed, or picked in Finder or File Explorer. */
  | { kind: "path"; pick: "folder" | "file"; placeholder: string }
  | { kind: "select"; options: [value: string | boolean, label: string][] }
  /** One of the fonts installed here, or any list of them. */
  | { kind: "font" }
  /** One of the models Ollama has, or any name. `off`: it can be turned off. */
  | { kind: "model"; placeholder: string; off?: boolean }
  | { kind: "colors" }
  /** A switch, with a list of what it changes. */
  | { kind: "lowMemory" }
  | { kind: "numberList"; placeholder?: string }
  | { kind: "theme"; dark?: boolean };

export interface SettingDef {
  /** Where it lives in settings.json, e.g. ["terminal", "fontSize"]. */
  path: string[];
  section: SectionId;
  /** The heading over its card. Settings of one group stand together in the list. */
  group?: string;
  label: string;
  description: string;
  control: Control;
  /** Only shown when this returns true (the light/dark pair needs autoTheme). */
  when?: (s: Settings) => boolean;
}

export const SETTINGS: SettingDef[] = [
  {
    path: ["theme"],
    section: "appearance",
    group: "Theme",
    label: "Color theme",
    description: "Click a theme to use it. With “Follow system appearance” on, it becomes the light or dark half of the pair.",
    control: { kind: "theme" },
  },
  {
    path: ["autoTheme"],
    section: "appearance",
    group: "Theme",
    label: "Follow system appearance",
    description: "Switch between a light and a dark theme when macOS does.",
    control: { kind: "bool" },
  },
  {
    path: ["lightTheme"],
    section: "appearance",
    group: "Theme",
    label: "Light theme",
    description: "Used while macOS is in light mode.",
    control: { kind: "theme", dark: false },
    when: (s) => s.autoTheme,
  },
  {
    path: ["darkTheme"],
    section: "appearance",
    group: "Theme",
    label: "Dark theme",
    description: "Used while macOS is in dark mode.",
    control: { kind: "theme", dark: true },
    when: (s) => s.autoTheme,
  },
  {
    path: ["colors"],
    section: "appearance",
    group: "Colors",
    label: "Your own colors",
    description: "Changes to the theme in use. They stay when you switch themes, until you reset them.",
    control: { kind: "colors" },
  },
  {
    path: ["uiFontSize"],
    section: "appearance",
    group: "Text",
    label: "Interface font size",
    description: "Text size of the sidebar, tabs, status bar and menus, in pixels.",
    control: { kind: "number", min: 9, max: 24 },
  },
  {
    path: ["fontFamily"],
    section: "appearance",
    group: "Text",
    label: "Editor font",
    description: "Pick one, or type any list of fonts in the box; the first one installed is used.",
    control: { kind: "font" },
  },
  {
    path: ["fontSize"],
    section: "appearance",
    group: "Text",
    label: "Editor font size",
    description: "In pixels.",
    control: { kind: "number", min: 8, max: 40 },
  },
  {
    path: ["lineHeight"],
    section: "appearance",
    group: "Text",
    label: "Editor line height",
    description: "A multiple of the font size.",
    control: { kind: "number", min: 1, max: 3, step: 0.1 },
  },
  {
    path: ["startup"],
    section: "appearance",
    group: "Window",
    label: "At startup",
    description: "Open the folder you had open last, or the home screen with your recent folders.",
    control: {
      kind: "select",
      options: [
        ["lastFolder", "Open the last folder"],
        ["home", "Show the home screen"],
      ],
    },
  },
  {
    path: ["fileIcons"],
    section: "appearance",
    group: "Window",
    label: "File icons",
    description: "Show a small icon for each file type in the explorer, tabs, quick open and search.",
    control: { kind: "bool" },
  },
  {
    path: ["tabSize"],
    section: "editor",
    group: "Indentation",
    label: "Tab size",
    description: "How many columns a tab takes up, and how far Tab indents.",
    control: { kind: "number", min: 1, max: 16 },
  },
  {
    path: ["insertSpaces"],
    section: "editor",
    group: "Indentation",
    label: "Indent with",
    description: "What Tab and auto-indent insert.",
    control: {
      kind: "select",
      options: [
        [true, "Spaces"],
        [false, "Tabs"],
      ],
    },
  },
  {
    path: ["detectIndentation"],
    section: "editor",
    group: "Indentation",
    label: "Follow the file",
    description: "Use the tabs or spaces a file already has. A project's .editorconfig comes first, and the two settings above are for when neither says.",
    control: { kind: "bool" },
  },
  {
    path: ["indentGuides"],
    section: "editor",
    group: "Indentation",
    label: "Indent guides",
    description: "Faint vertical lines that show how deeply code is indented.",
    control: { kind: "bool" },
  },
  {
    path: ["showWhitespace"],
    section: "editor",
    group: "Indentation",
    label: "Show spaces and tabs",
    description: "Draws spaces as dots and tabs as lines.",
    control: {
      kind: "select",
      options: [
        ["selection", "In selected text"],
        ["all", "Everywhere"],
        ["off", "Never"],
      ],
    },
  },
  {
    path: ["previewTabs"],
    section: "editor",
    group: "Layout",
    label: "Preview tabs",
    description: "One click in the explorer or search shows a file in a tab (its name in italics) that the next click reuses. Double-click or edit it to keep it.",
    control: { kind: "bool" },
  },
  {
    path: ["breadcrumbs"],
    section: "editor",
    group: "Layout",
    label: "Path above the editor",
    description: "Shows where the file is and which class or function the cursor is in. Click any part to jump to what's beside it.",
    control: { kind: "bool" },
  },
  {
    path: ["stickyScroll"],
    section: "editor",
    group: "Layout",
    label: "Sticky scroll",
    description: "Keeps the class, function or block you're inside of at the top of the editor as you scroll. Click a line there to go to it.",
    control: { kind: "bool" },
  },
  {
    path: ["lineNumbers"],
    section: "editor",
    group: "Layout",
    label: "Line numbers",
    description: "Show line numbers in the gutter.",
    control: { kind: "bool" },
  },
  {
    path: ["wordWrap"],
    section: "editor",
    group: "Layout",
    label: "Word wrap",
    description: "Wrap long lines at the edge of the editor instead of scrolling sideways.",
    control: { kind: "bool" },
  },
  {
    path: ["rulers"],
    section: "editor",
    group: "Layout",
    label: "Rulers",
    description: "Vertical guide lines at these columns, separated by commas.",
    control: { kind: "numberList", placeholder: "e.g. 80, 100" },
  },
  {
    path: ["updateImports"],
    section: "editor",
    group: "Layout",
    label: "Update imports when a file moves",
    description: "Renaming or moving a file in the explorer changes the imports that name it. Works in JavaScript and TypeScript while one of the project's files is open.",
    control: { kind: "bool" },
  },
  {
    path: ["linkedTags"],
    section: "editor",
    group: "Layout",
    label: "Rename tags together",
    description: "Changing the name of an HTML or JSX tag changes its other half too.",
    control: { kind: "bool" },
  },
  {
    path: ["emmet"],
    section: "editor",
    group: "Layout",
    label: "Emmet abbreviations",
    description: "Tab turns ul>li*3 into a list in HTML and JSX, and m10 into margin: 10px in CSS.",
    control: { kind: "bool" },
  },
  {
    path: ["symbolHighlight"],
    section: "editor",
    group: "Colors and hints",
    label: "Highlight the symbol under the cursor",
    description: "Lights up the other places the file uses it.",
    control: { kind: "bool" },
  },
  {
    path: ["semanticColors"],
    section: "editor",
    group: "Colors and hints",
    label: "Richer colors",
    description: "Colors types, parameters and constants by what the language server says they are. Needs a server that knows (TypeScript, Go, Rust, C++, Swift and basedpyright do).",
    control: { kind: "bool" },
  },
  {
    path: ["bracketColors"],
    section: "editor",
    group: "Colors and hints",
    label: "Bracket colors",
    description: "Color (), [] and {} by how deeply they're nested, so matching pairs share a color. A closer with no opener shows in red.",
    control: { kind: "bool" },
  },
  {
    path: ["inlayHints"],
    section: "editor",
    group: "Colors and hints",
    label: "Inline hints",
    description: "Small text between the code with what the language server knows: the names of the parameters you're passing, and types you didn't write. It isn't part of the file.",
    control: {
      kind: "select",
      options: [
        ["all", "Names and types"],
        ["names", "Parameter names only"],
        ["off", "Off"],
      ],
    },
  },
  {
    path: ["lowMemory"],
    section: "editor",
    group: "Memory",
    label: "Low memory mode",
    description: "Does without what uses the most memory. Everything else works as before.",
    control: { kind: "lowMemory" },
  },
  {
    path: ["snoozeAfter"],
    section: "editor",
    group: "Memory",
    label: "Snooze language servers",
    description: "They use the most memory. They stop after this many minutes with the window in the background or none of their files open, and start again when you come back. 0 is never.",
    control: { kind: "number", min: 0, max: 240, step: 5 },
  },
  {
    path: ["autoSave"],
    section: "editor",
    group: "Saving",
    label: "Auto save",
    description: "Save changed files automatically.",
    control: {
      kind: "select",
      options: [
        ["off", "Off"],
        ["onFocusChange", "When you leave the file"],
      ],
    },
  },
  {
    path: ["formatOnSave"],
    section: "editor",
    group: "Saving",
    label: "Format on save",
    description: "Format the file each time you save, with Prettier or the language server. Per language in settings.json: \"[python]\": { \"formatOnSave\": true }.",
    control: { kind: "bool" },
  },
  {
    path: ["prettier"],
    section: "editor",
    group: "Saving",
    label: "Prettier formatting",
    description: "Format JavaScript, TypeScript, JSON, CSS, Markdown, YAML, HTML and Vue with the built-in Prettier, using the project's .prettierrc. Off: a language server formats them, if one can.",
    control: { kind: "bool" },
  },
  {
    path: ["trimTrailingWhitespace"],
    section: "editor",
    group: "Saving",
    label: "Trim trailing whitespace",
    description: "Remove spaces and tabs at the ends of lines when saving.",
    control: { kind: "bool" },
  },
  {
    path: ["terminal", "fontSize"],
    section: "terminal",
    label: "Font size",
    description: "Terminal text size, in pixels.",
    control: { kind: "number", min: 8, max: 40 },
  },
  {
    path: ["terminal", "shell"],
    section: "terminal",
    label: "Shell",
    description: "The program new terminals run. Empty means your login shell ($SHELL).",
    control: { kind: "path", pick: "file", placeholder: "/bin/zsh" },
  },
  {
    path: ["terminal", "marks"],
    section: "terminal",
    label: "Mark commands",
    description: "A mark beside each command says whether it worked, and the list of terminals shows which are busy. For zsh and bash, in new terminals.",
    control: { kind: "bool" },
  },
  {
    path: ["gitLineBlame"],
    section: "git",
    label: "Current line blame",
    description: `Show who last changed the cursor's line, and when, at the end of the line. The full blame gutter is ${displayBinding("Mod-Shift-p")} → Git: Toggle Blame.`,
    control: { kind: "bool" },
  },
  {
    path: ["repos", "root"],
    section: "git",
    label: "Repos folder",
    description: "The folder whose repos the Repos sidebar and dashboard list. Empty means ~/projects/GitHub.",
    control: { kind: "path", pick: "folder", placeholder: "~/projects/GitHub" },
  },
  {
    path: ["claude", "command"],
    section: "claude",
    label: "Claude command",
    description: "The Claude Code CLI Perihelion runs (with your subscription login, never an API key).",
    control: { kind: "path", pick: "file", placeholder: "claude" },
  },
  {
    path: ["claude", "quickModel"],
    section: "claude",
    label: "Quick explain model",
    description: `The model for Quick Explain popovers (${displayBinding("Mod-Alt-e")}). A small model keeps them fast and light on your usage.`,
    control: {
      kind: "select",
      options: [
        ["haiku", "Haiku (fastest)"],
        ["sonnet", "Sonnet"],
        ["opus", "Opus (most capable)"],
      ],
    },
  },
  {
    path: ["claude", "reviewModel"],
    section: "claude",
    label: "Review model",
    description: "The model for Review Changes in Source Control. A larger one finds more and uses more of your subscription.",
    control: {
      kind: "select",
      options: [
        ["haiku", "Haiku (fastest)"],
        ["sonnet", "Sonnet"],
        ["opus", "Opus (most capable)"],
      ],
    },
  },
  {
    path: ["claude", "editModel"],
    section: "claude",
    label: "Edit in place model",
    description: `The model that rewrites the lines you picked (${displayBinding("Mod-Alt-i")}).`,
    control: {
      kind: "select",
      options: [
        ["haiku", "Haiku (fastest)"],
        ["sonnet", "Sonnet"],
        ["opus", "Opus (most capable)"],
      ],
    },
  },
  {
    path: ["localAi", "host"],
    section: "localAi",
    group: "Ollama",
    label: "Server",
    description: "Where Ollama listens. Another computer works too, over Tailscale: through homebase (http://my-pc:8090/ollama) or straight to Ollama (http://my-pc:11434, with OLLAMA_HOST=0.0.0.0 set there).",
    control: { kind: "text", placeholder: "http://localhost:11434", mono: true },
  },
  {
    path: ["localAi", "model"],
    section: "localAi",
    group: "Ollama",
    label: "Model",
    description: "The Ollama model to chat with (ollama list shows what's pulled). For file access it must support tools: qwen3-coder, gpt-oss, qwen3.",
    control: { kind: "model", placeholder: "qwen3-coder:30b" },
  },
  {
    path: ["localAi", "contextLength"],
    section: "localAi",
    group: "Ollama",
    label: "Context length",
    description: "Tokens the model can see at once (Ollama's num_ctx). 0 uses Ollama's own setting. More context uses more memory.",
    control: { kind: "number", min: 0, max: 262144 },
  },
  {
    path: ["localAi", "approve"],
    section: "localAi",
    group: "Changes to your files",
    label: "Changes that wait for you",
    description: "Which of the local model's file changes are shown for you to Apply first. Reading and searching never ask. Changes in .github, .vscode, .perihelion and .idea, to AGENTS.md / QWEN.md, and to build files like package.json or Cargo.toml always wait; .git is never touched.",
    control: {
      kind: "select",
      options: [
        ["ask", "Every change waits for Apply"],
        ["edits", "Edits to existing files apply; new files wait"],
        ["all", "Everything applies without asking"],
      ],
    },
  },
  {
    path: ["localAi", "askFor"],
    section: "localAi",
    group: "Changes to your files",
    label: "Always ask for",
    description: "Files that always wait for Apply, whatever the setting above says. Separate patterns with commas: package.json, *.sh, src/auth/. A pattern without a / matches that file name in any folder.",
    control: { kind: "text", placeholder: "package.json, *.sh, src/auth/", mono: true },
  },
  {
    path: ["localAi", "skipFor"],
    section: "localAi",
    group: "Changes to your files",
    label: "Never ask for",
    description: "Files whose changes apply straight away (unless “always ask for” matches them too). For example *.md, docs/, tests/.",
    control: { kind: "text", placeholder: "*.md, docs/, tests/", mono: true },
  },
  {
    path: ["localAi", "checkCommand"],
    section: "localAi",
    group: "While it works",
    label: "Check after changes",
    description: "When the local model finishes a message in which it changed files, Perihelion runs this in the project and sends errors in those files back to it to fix. Leave empty to pick one per project (npx tsc --noEmit, cargo check, go vet, ruff for Python); \"off\" turns it off.",
    control: { kind: "text", placeholder: "automatic (or off)", mono: true },
  },
  {
    path: ["localAi", "testCommand"],
    section: "localAi",
    group: "While it works",
    label: "Test command",
    description: "The local model can ask to run the project's tests (you approve it first, once per conversation if you like). Leave empty to use the project's own (npm test, cargo test, go test, pytest); \"off\" never offers it.",
    control: { kind: "text", placeholder: "automatic (or off)", mono: true },
  },
  {
    path: ["localAi", "maxToolCalls"],
    section: "localAi",
    group: "While it works",
    label: "Tool calls per message",
    description: "How many steps (reading, searching, editing) the local model may take for one message before it pauses and waits for you to say continue. Higher lets it work longer on its own; lower keeps it on a shorter leash.",
    control: { kind: "number", min: 1, max: 500 },
  },
  {
    path: ["localAi", "inlineModel"],
    section: "localAi",
    group: "Around the editor",
    label: "Inline completions",
    description: "While you type, a small code model on the Local AI host suggests the rest of the line (gray text; Tab accepts, Esc dismisses). Needs a fill-in-the-middle model: qwen2.5-coder:1.5b is quick; :7b is smarter but slower. \"off\" turns it off.",
    control: { kind: "model", placeholder: "qwen2.5-coder:1.5b", off: true },
  },
  {
    path: ["localAi", "embedModel"],
    section: "localAi",
    group: "Around the editor",
    label: "Search by meaning",
    description: "The embedding model for Search → Meaning and the local model's search_code tool (it finds code by what it does). Runs in Ollama on the Local AI host; pull it once there (ollama pull nomic-embed-text). \"off\" turns it off.",
    control: { kind: "model", placeholder: "nomic-embed-text", off: true },
  },
  {
    path: ["updates", "check"],
    section: "updates",
    label: "Check for updates",
    description: "Look for a new version of Perihelion on GitHub a few times a day. Perihelion menu → Check for Updates… works either way.",
    control: { kind: "bool" },
  },
  {
    path: ["updates", "installOnQuit"],
    section: "updates",
    label: "Install updates on quit",
    description: "Download each new version while you work and put it in place the next time you quit.",
    control: { kind: "bool" },
    when: (s) => s.updates.check,
  },
];

export function getPath(obj: unknown, path: string[]): unknown {
  let v = obj;
  for (const k of path) {
    if (typeof v !== "object" || v === null) return undefined;
    v = (v as Record<string, unknown>)[k];
  }
  return v;
}

export function sameValue(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** Whether a setting's current value differs from Perihelion's default. */
export function isModified(s: Settings, path: string[]): boolean {
  return !sameValue(getPath(s, path), getPath(DEFAULT_SETTINGS, path));
}

/**
 * Search: every word of the query has to appear somewhere in the texts
 * (label, description, key, section…), in any order, ignoring case.
 */
export function matchesQuery(query: string, ...texts: (string | undefined)[]): boolean {
  const hay = texts.filter(Boolean).join(" ").toLowerCase();
  return query
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .every((w) => hay.includes(w));
}

export function settingMatches(def: SettingDef, query: string): boolean {
  const section = SECTIONS.find((x) => x.id === def.section)!.title;
  return matchesQuery(query, def.label, def.description, def.path.join("."), section, def.group);
}

/** Settings as the cards that show them: neighbours of the same group together. */
export function byGroup(defs: SettingDef[]): { title?: string; defs: SettingDef[] }[] {
  const out: { title?: string; defs: SettingDef[] }[] = [];
  for (const d of defs) {
    const last = out[out.length - 1] as (typeof out)[number] | undefined;
    if (last && last.title === d.group) last.defs.push(d);
    else out.push({ title: d.group, defs: [d] });
  }
  return out;
}

/** "80, 100" → [80, 100]; null if any part isn't a whole number. */
export function parseNumberList(text: string): number[] | null {
  const parts = text.split(/[\s,]+/).filter(Boolean);
  const nums = parts.map(Number);
  return nums.every((n) => Number.isInteger(n) && n > 0) ? nums : null;
}

/** Keybinding strings, chords included ("Mod-k Mod-t"), compared loosely. */
export function sameBinding(a: string, b: string, normalize: (k: string) => string): boolean {
  if (!a || !b) return false;
  try {
    const n = (k: string) => k.trim().split(/\s+/).map(normalize).join(" ");
    return n(a) === n(b);
  } catch {
    return a === b;
  }
}
