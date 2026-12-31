// What to bring over from VS Code: its settings, shortcuts and snippets beside
// yours, and what has no place here. Pure (vscode.test.ts); load.ts reads the
// files and carries the plan out.

import { setJsoncValue } from "../../jsonc";
import { normalize } from "../../keys";
import { languageSetting, parseSettings, stripJsonc, type LanguageOverridable, type Settings } from "../../settings";
import { parseSnippetFile } from "../../snippets/snippets";
import { getPath, sameValue, SETTINGS } from "../settings-ui/schema";
import { COMMANDS, everywhere, toBinding } from "./keys";

export type Write = [path: string[], value: unknown];

export interface Item {
  id: string;
  label: string;
  /** What you'd get, and what you have now, in words. A shortcut's are bindings. */
  value: string;
  was?: string;
  /** What's different from VS Code. */
  note?: string;
  writes: Write[];
  key?: { command: string; binding: string };
  /** A theme that comes from this extension, which has to be installed first. */
  install?: { namespace: string; name: string; theme: string };
  file?: { name: string; text: string };
}
export interface Left {
  name: string;
  why: string;
}
export interface Plan {
  settings: Item[];
  keys: Item[];
  snippets: Item[];
  /** How many things are already as they are in VS Code. */
  same: number;
  left: Left[];
}

/** What load.ts read. A file that isn't there is undefined. */
export interface Files {
  settings?: string;
  keybindings?: string;
  snippets: { name: string; text: string }[];
}
export interface Here {
  /** Your settings.json, and its snippets files, by name. */
  settingsText: string;
  snippets: Map<string, string>;
  themes: string[];
  /** The themes VS Code's own extensions add, by the name its settings use. */
  extensionThemes: Map<string, { namespace: string; name: string; label: string }>;
  commands: { id: string; title: string; key: string }[];
  mac: boolean;
  os: "osx" | "windows" | "linux";
}

/** A table's entry, never one of Object's own ("constructor" is a name too). */
const own = <T,>(table: Record<string, T>, key: string): T | undefined => (Object.prototype.hasOwnProperty.call(table, key) ? table[key] : undefined);

// ---- settings ----

/** What a setting becomes; null when its value has no match here. */
type Taken = { path: string[]; value: unknown; note?: string } | null;
type Rule = (value: unknown, all: Record<string, unknown>, here: Here) => Taken;

const bool = (...path: string[]): Rule => (v) => (typeof v === "boolean" ? { path, value: v } : null);
const number = (min: number, max: number, ...path: string[]): Rule => (v) => (typeof v === "number" && v >= min && v <= max ? { path, value: v } : null);
/** By VS Code's value, true and false included. */
const oneOf = (path: string, values: Record<string, unknown>, notes: Record<string, string> = {}): Rule => (v) =>
  String(v) in values ? { path: [path], value: values[String(v)], note: notes[String(v)] } : null;

const RULES: Record<string, Rule> = {
  "window.autoDetectColorScheme": bool("autoTheme"),
  "editor.fontFamily": (v) => (typeof v === "string" && v.trim() ? { path: ["fontFamily"], value: v.trim() } : null),
  "editor.fontSize": number(6, 60, "fontSize"),
  "editor.lineHeight": (v, all, here) => {
    if (typeof v !== "number" || v <= 0) return null;
    // Under 8 it's a multiple of the font's size, from there on pixels.
    const size = typeof all["editor.fontSize"] === "number" ? all["editor.fontSize"] : here.mac ? 12 : 14;
    const lines = Math.round((v < 8 ? v : v / size) * 100) / 100;
    return lines >= 1 && lines <= 3 ? { path: ["lineHeight"], value: lines } : null;
  },
  "editor.tabSize": number(1, 16, "tabSize"),
  "editor.insertSpaces": bool("insertSpaces"),
  "editor.detectIndentation": bool("detectIndentation"),
  "editor.renderWhitespace": oneOf("showWhitespace", { none: "off", all: "all", selection: "selection", boundary: "selection", trailing: "selection" }),
  "editor.wordWrap": oneOf("wordWrap", { off: false, on: true, wordWrapColumn: true, bounded: true }, { wordWrapColumn: "Wraps at the edge of the editor, not at a column.", bounded: "Wraps at the edge of the editor, not at a column." }),
  "editor.lineNumbers": oneOf("lineNumbers", { off: false, on: true, relative: true, interval: true }, { relative: "Counted from the top of the file, not from the cursor.", interval: "On every line, not every tenth." }),
  "editor.rulers": (v) => {
    const at = Array.isArray(v) ? v.map((r) => (typeof r === "object" && r ? (r as { column?: unknown }).column : r)) : [null];
    return at.every((n) => typeof n === "number" && n > 0) ? { path: ["rulers"], value: at } : null;
  },
  "editor.guides.indentation": bool("indentGuides"),
  "editor.stickyScroll.enabled": bool("stickyScroll"),
  "breadcrumbs.enabled": bool("breadcrumbs"),
  "editor.occurrencesHighlight": oneOf("symbolHighlight", { off: false, false: false, true: true, singleFile: true, multiFile: true }),
  "editor.semanticHighlighting.enabled": oneOf("semanticColors", { true: true, false: false, configuredByTheme: true }),
  "editor.inlayHints.enabled": oneOf("inlayHints", { on: "all", onUnlessPressed: "all", off: "off", offUnlessPressed: "off" }),
  "editor.bracketPairColorization.enabled": bool("bracketColors"),
  "editor.linkedEditing": bool("linkedTags"),
  "emmet.triggerExpansionOnTab": bool("emmet"),
  "workbench.editor.enablePreview": bool("previewTabs"),
  "workbench.iconTheme": (v) => (v === null ? { path: ["fileIcons"], value: false } : null),
  "files.autoSave": oneOf(
    "autoSave",
    { off: "off", onFocusChange: "onFocusChange", onWindowChange: "onFocusChange", afterDelay: "onFocusChange" },
    { afterDelay: "Saves when you leave the file, not a moment after you type.", onWindowChange: "Saves when you leave the file too, not only the window." },
  ),
  "files.trimTrailingWhitespace": bool("trimTrailingWhitespace"),
  "editor.formatOnSave": bool("formatOnSave"),
  "editor.codeActionsOnSave": (v) => {
    if (typeof v !== "object" || !v) return null;
    const on = Array.isArray(v) ? v : Object.entries(v).filter(([, when]) => when === true || when === "explicit" || when === "always").map(([kind]) => kind);
    return on.every((k) => typeof k === "string") ? { path: ["codeActionsOnSave"], value: on } : null;
  },
  "terminal.integrated.fontSize": number(6, 60, "terminal", "fontSize"),
  "gitlens.currentLine.enabled": bool("gitLineBlame"),
  "git.blame.editorDecoration.enabled": bool("gitLineBlame"),
};

/** Settings a "[language]" block can have here. */
const PER_LANGUAGE: Record<string, LanguageOverridable> = { "editor.formatOnSave": "formatOnSave", "editor.tabSize": "tabSize", "editor.insertSpaces": "insertSpaces" };

/** VS Code's own themes that have another name here. */
const THEMES: Record<string, string> = {
  "Default Dark Modern": "Dark Modern",
  "Default Light Modern": "Light Modern",
  "Default Dark+": "Dark+",
  "Default Light+": "Light+",
  "Default High Contrast": "High Contrast Dark",
  "Dracula Theme": "Dracula",
  "One Dark Pro": "One Dark",
  "GitHub Dark Default": "GitHub Dark",
  "GitHub Light Default": "GitHub Light",
  "Gruvbox Dark Medium": "Gruvbox",
};
const THEME_SETTINGS: Record<string, string> = {
  "workbench.colorTheme": "theme",
  "workbench.preferredDarkColorTheme": "darkTheme",
  "workbench.preferredLightColorTheme": "lightTheme",
};

/** The start of a setting's name, for VS Code's own. Any other is an extension's. */
const OWN = new Set(
  "accessibility application audioCues breadcrumbs chat comments css debug diffEditor editor emmet explorer extensions files git grunt gulp html http inlineChat interactiveSession jake javascript json keyboard launch less markdown mcp merge-conflict multiDiffEditor npm notebook outline output problems remote scm scss search security settingsSync task telemetry terminal testing timeline typescript update window workbench zenMode".split(" "),
);
const NOTHING_LIKE_IT = "Perihelion has no setting like it";

const read = (text: string | undefined, what: string, empty: unknown): unknown => {
  if (!text?.trim()) return empty;
  try {
    return JSON.parse(stripJsonc(text.replace(/^\uFEFF/, ""))) as unknown;
  } catch {
    throw new Error(`VS Code's ${what} has a mistake in it, so it can't be read. VS Code marks the place when you open it there.`);
  }
};
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** A setting's value as the Settings screen would say it. */
export function inWords(path: string[], value: unknown): string {
  const control = SETTINGS.find((d) => d.path.join(".") === path.join("."))?.control;
  if (control?.kind === "select") return control.options.find(([v]) => v === value)?.[1] ?? String(value);
  if (typeof value === "boolean") return value ? "On" : "Off";
  if (Array.isArray(value)) return value.length ? value.join(", ") : "None";
  return String(value);
}

function planSettings(all: Record<string, unknown>, mine: Settings, here: Here, plan: Plan) {
  const taken = new Map<string, Item>();
  const offer = (path: string[], value: unknown, now: unknown, label: string, more: Partial<Item> = {}) => {
    const id = path.join(".");
    if (sameValue(value, now)) return void plan.same++;
    taken.set(id, { id, label, value: inWords(path.slice(-1), value), was: inWords(path.slice(-1), now), writes: [[path, value]], ...more });
  };
  const labelOf = (path: string[]) => SETTINGS.find((d) => d.path.join(".") === path.join("."))?.label ?? path.join(".");
  const others = new Map<string, number>();

  for (const [name, value] of Object.entries(all)) {
    const themeKey = own(THEME_SETTINGS, name);
    if (themeKey) {
      const wanted = own(THEMES, String(value)) ?? String(value);
      const from = here.extensionThemes.get(String(value));
      const called = (name: string | undefined) => here.themes.find((t) => t.toLowerCase() === name?.toLowerCase());
      const theme = called(wanted) ?? called(from?.label); // its extension may be installed already
      const now = getPath(mine, [themeKey]);
      if (theme) offer([themeKey], theme, now, labelOf([themeKey]), theme === value ? {} : { note: `Called “${value}” in VS Code.` });
      else if (from)
        offer([themeKey], from.label, now, labelOf([themeKey]), {
          note: `Installs ${from.namespace}.${from.name} from Open VSX.`,
          install: { namespace: from.namespace, name: from.name, theme: from.label },
        });
      else plan.left.push({ name: `Theme “${value}”`, why: "Not one of Perihelion's. Extensions → Themes may have it" });
      continue;
    }
    if (name.startsWith("[")) {
      if (!isObject(value)) continue;
      const languages = [...name.matchAll(/\[([^\]]+)\]/g)].map((m) => m[1]);
      for (const [inner, v] of Object.entries(value)) {
        const key = own(PER_LANGUAGE, inner);
        const got = key && RULES[inner](v, all, here);
        if (!got) plan.left.push({ name: `${inner}, for ${languages.join(" and ")}`, why: key ? `It can't be ${JSON.stringify(v)} here` : "Perihelion can't set it for one language" });
        else for (const l of languages) offer([`[${l}]`, key], got.value, languageSetting(mine, l, key), `${labelOf([key])}, for ${l}`);
      }
      continue;
    }
    const rule = own(RULES, name);
    if (rule) {
      const got = rule(value, all, here);
      if (got) offer(got.path, got.value, getPath(mine, got.path), labelOf(got.path), { note: got.note, value: inWords(got.path, got.value), was: inWords(got.path, getPath(mine, got.path)) });
      // 0 is VS Code's way of saying "you choose".
      else if (!(name === "editor.lineHeight" && value === 0)) plan.left.push({ name, why: "Perihelion doesn't have that choice" });
      continue;
    }
    if (name === "editor.defaultFormatter" && value === "esbenp.prettier-vscode") {
      offer(["prettier"], true, mine.prettier, labelOf(["prettier"]));
      continue;
    }
    if (name.startsWith("terminal.integrated.defaultProfile.")) {
      if (!name.endsWith(`.${here.os}`)) continue; // for another system
      const profiles = all[`terminal.integrated.profiles.${here.os}`];
      const shell = isObject(profiles) && isObject(profiles[String(value)]) ? (profiles[String(value)] as { path?: unknown }).path : null;
      if (typeof shell === "string" && !shell.includes("${")) offer(["terminal", "shell"], shell, mine.terminal.shell, labelOf(["terminal", "shell"]), { was: mine.terminal.shell || "Your usual shell" });
      else plan.left.push({ name, why: "Choose the shell in Settings → Terminal" });
      continue;
    }
    if (name.startsWith("terminal.integrated.profiles.")) continue;
    const group = name.split(".")[0];
    if (OWN.has(group)) plan.left.push({ name, why: NOTHING_LIKE_IT });
    else others.set(group, (others.get(group) ?? 0) + 1);
  }
  plan.settings = [...taken.values()];
  for (const [group, n] of others) plan.left.push({ name: group, why: `${n} setting${n === 1 ? "" : "s"} of a VS Code extension` });
}

// ---- shortcuts ----

/** Commands that lose their key to the shortcuts in `items`. */
export function losers(items: Item[], commands: Here["commands"]): { id: string; title: string; to: string }[] {
  const keys = new Map(items.filter((i) => i.key).map((i) => [i.key!.command, i.key!.binding]));
  const by = new Map([...keys].filter(([, b]) => b).map(([command, b]) => [b, command]));
  return commands.flatMap((c) => {
    const to = c.key && !keys.has(c.id) ? by.get(same(c.key)) : undefined;
    return to ? [{ id: c.id, title: c.title, to }] : [];
  });
}
const same = (binding: string) => {
  try {
    return binding && normalize(binding);
  } catch {
    return binding;
  }
};

function planKeys(list: unknown[], here: Here, plan: Plan) {
  const byId = new Map(here.commands.map((c) => [c.id, c]));
  const wanted = new Map<string, string>();
  for (const raw of list) {
    if (!isObject(raw) || typeof raw.key !== "string" || typeof raw.command !== "string") continue;
    const removes = raw.command.startsWith("-");
    const name = removes ? raw.command.slice(1) : raw.command;
    const command = byId.get(own(COMMANDS, name) ?? "");
    const parsed = toBinding(raw.key, here.mac);
    const binding = parsed && same(parsed);
    if (removes) {
      // It took VS Code's key away. That only means something here if the key is the same.
      if (command && binding && !wanted.has(command.id) && same(command.key) === binding) wanted.set(command.id, "");
      continue;
    }
    const left = (why: string) => plan.left.push({ name: `${raw.key as string}: ${name}`, why });
    if (!command) left("Perihelion has no such command");
    else if (raw.args !== undefined) left("It passes the command something, which Perihelion's can't take");
    else if (!binding) left("Perihelion can't use that key");
    else if (!everywhere(raw.when)) left(`Only when ${String(raw.when)}. Shortcuts here work everywhere`);
    else {
      // The later of two wins, as in VS Code.
      for (const [id, b] of wanted) if (b === binding) wanted.delete(id);
      wanted.set(command.id, binding);
    }
  }
  for (const [id, binding] of wanted) {
    const c = byId.get(id)!;
    if (same(c.key) === binding) plan.same++;
    else plan.keys.push({ id: `key ${id}`, label: c.title, value: binding, was: c.key, writes: [[["keybindings", id], binding]], key: { command: id, binding } });
  }
}

// ---- snippets ----

function planSnippets(files: Files["snippets"], here: Here, plan: Plan) {
  for (const f of files) {
    const shared = f.name.endsWith(".code-snippets");
    const language = shared ? null : f.name.replace(/\.json$/, "");
    let names: string[];
    let theirs: Record<string, unknown>;
    try {
      theirs = JSON.parse(stripJsonc(f.text.replace(/^\uFEFF/, ""))) as Record<string, unknown>;
      names = [...new Set(parseSnippetFile(f.text.replace(/^\uFEFF/, ""), { language, source: f.name }).map((s) => s.name))];
    } catch {
      plan.left.push({ name: `Snippets in ${f.name}`, why: "The file has a mistake in it" });
      continue;
    }
    if (!names.length) continue; // VS Code makes an empty one when you look
    const mine = here.snippets.get(f.name);
    let text = f.text;
    let fresh = names;
    if (mine !== undefined) {
      try {
        const have = JSON.parse(stripJsonc(mine)) as Record<string, unknown>;
        fresh = names.filter((n) => own(have, n) === undefined);
        text = fresh.reduce((t, n) => setJsoncValue(t, [n], theirs[n]), mine);
      } catch {
        plan.left.push({ name: `Snippets in ${f.name}`, why: "Your own file of that name has a mistake in it" });
        continue;
      }
    }
    if (fresh.length < names.length) plan.same += names.length - fresh.length;
    if (!fresh.length) continue;
    plan.snippets.push({
      id: `snippets ${f.name}`,
      label: shared ? f.name.replace(/\.code-snippets$/, "") : `For ${language}`,
      value: `${fresh.length} snippet${fresh.length === 1 ? "" : "s"}`,
      note: mine === undefined ? undefined : "Added to the ones you have.",
      writes: [],
      file: { name: f.name, text },
    });
  }
}

/** Everything that would come over, and what wouldn't. Throws if a file can't be read. */
export function makePlan(files: Files, here: Here): Plan {
  const plan: Plan = { settings: [], keys: [], snippets: [], same: 0, left: [] };
  const all = read(files.settings, "settings.json", {});
  const keys = read(files.keybindings, "keybindings.json", []);
  if (isObject(all)) planSettings(all, parseSettings(here.settingsText), here, plan);
  if (Array.isArray(keys)) planKeys(keys, here, plan);
  planSnippets(files.snippets, here, plan);
  return plan;
}

/** The settings.json changes for the chosen items, keys taken from other commands included. */
export function writesFor(items: Item[], commands: Here["commands"]): Write[] {
  return [...items.flatMap((i) => i.writes), ...losers(items, commands).map((l): Write => [["keybindings", l.id], ""])];
}
