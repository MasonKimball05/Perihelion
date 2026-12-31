// Per-project settings: a .perihelion/settings.json at the top of the open folder
// overrides your ~/.perihelion/settings.json while that folder is open.
//
// A project's file usually arrives with a clone, so it's someone else's text,
// and it doesn't get to set everything. Some settings make Perihelion run programs
// by itself (localAi.checkCommand and testCommand after the local model's
// changes, claude.command, language servers, terminal.shell) or send your code
// somewhere (localAi.host). From a project those are held back until you trust
// the folder, like VS Code's workspace trust: Perihelion shows you the exact values
// once and remembers the answer for that folder, until the values change.
// Editor and appearance options, and approval rules that only make the local
// model ask you more, apply straight away.
//
// Pure (no DOM, no Tauri), so it's tested in projectSettings.test.ts;
// workspace.ts reads the files and asks the question.

import { deepMerge, stripJsonc, type LanguageOverridable, type Settings } from "./settings";

/** Top-level settings a project may set without being trusted: how the editor looks and behaves. */
const SAFE_KEYS: (keyof Settings)[] = [
  "theme",
  "autoTheme",
  "lightTheme",
  "darkTheme",
  "fontFamily",
  "fontSize",
  "uiFontSize",
  "lineHeight",
  "tabSize",
  "insertSpaces",
  "detectIndentation",
  "showWhitespace",
  "linkedTags",
  "updateImports",
  "emmet",
  "lowMemory",
  "snoozeAfter",
  "wordWrap",
  "lineNumbers",
  "rulers",
  "indentGuides",
  "stickyScroll",
  "breadcrumbs",
  "symbolHighlight",
  "semanticColors",
  "inlayHints",
  "previewTabs",
  "bracketColors",
  "fileIcons",
  "autoSave",
  "trimTrailingWhitespace",
  "formatOnSave",
  "prettier",
  "codeActionsOnSave",
];

/** What a "[python]" block may set from an untrusted project (all of LanguageOverridable). */
const SAFE_LANGUAGE_KEYS: LanguageOverridable[] = ["formatOnSave", "tabSize", "insertSpaces"];

/** localAi.approve, from most to least careful. */
const APPROVE_ORDER = ["ask", "edits", "all"];

type Obj = Record<string, unknown>;

function isObject(v: unknown): v is Obj {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** The project's file, or an error message. Comments and trailing commas are fine, as in settings.json. */
export function parseProjectSettings(text: string): Obj {
  const parsed: unknown = JSON.parse(stripJsonc(text));
  if (!isObject(parsed)) throw new Error("the file must be an object");
  return parsed;
}

export interface ProjectSplit {
  /** Applies whether or not the folder is trusted. */
  safe: Obj;
  /** Applies only once you've trusted the folder with exactly these values. */
  gated: Obj;
}

function put(target: Obj, path: string[], value: unknown) {
  // JSON.parse makes "__proto__" an ordinary key; assigning it would swap an object's prototype instead.
  if (path.some((k) => k === "__proto__" || k === "constructor" || k === "prototype")) return;
  let o = target;
  for (const k of path.slice(0, -1)) o = (o[k] = isObject(o[k]) ? o[k] : {}) as Obj;
  o[path[path.length - 1]] = value;
}

/**
 * Sorts a project's settings into what applies now and what waits for trust.
 * `user` is your own settings (defaults plus ~/.perihelion/settings.json): approval
 * rules from the project are safe only when they're at least as careful as yours.
 * Anything not known to be harmless waits, so a new setting is held back until
 * someone decides otherwise here.
 */
export function splitProjectSettings(project: Obj, user: Settings): ProjectSplit {
  const safe: Obj = {};
  const gated: Obj = {};
  for (const [key, value] of Object.entries(project)) {
    if ((SAFE_KEYS as string[]).includes(key)) put(safe, [key], value);
    else if (/^\[.+\]$/.test(key) && isObject(value)) {
      // "[python]": { "tabSize": 2 }: the editor options are safe, anything else in it waits.
      for (const [k, v] of Object.entries(value)) put((SAFE_LANGUAGE_KEYS as string[]).includes(k) ? safe : gated, [key, k], v);
    } else if (key === "terminal" && isObject(value)) {
      for (const [k, v] of Object.entries(value)) put(k === "fontSize" ? safe : gated, [key, k], v);
    } else if (key === "languageServers" && isObject(value)) {
      // Turning a server off ("ruff": null) runs nothing; defining one runs its command.
      for (const [k, v] of Object.entries(value)) put(v === null ? safe : gated, [key, k], v);
    } else if (key === "localAi" && isObject(value)) {
      for (const [k, v] of Object.entries(value)) {
        const path = [key, k];
        if (k === "approve" && typeof v === "string" && APPROVE_ORDER.includes(v) && APPROVE_ORDER.indexOf(v) <= APPROVE_ORDER.indexOf(user.localAi.approve)) {
          put(safe, path, v);
        } else if (k === "askFor" && typeof v === "string") {
          // Added to yours rather than replacing them: replacing could drop a pattern you rely on.
          put(safe, path, [user.localAi.askFor, v].filter((p) => p.trim()).join(", "));
        } else if (k === "maxToolCalls" && typeof v === "number" && v >= 1 && v <= user.localAi.maxToolCalls) {
          put(safe, path, v);
        } else put(gated, path, v);
      }
    } else put(gated, [key], value);
  }
  return { safe, gated };
}

/** JSON with object keys sorted, so the same values always give the same text. */
function stableJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stableJson).join(",")}]`;
  if (isObject(v)) {
    const keys = Object.keys(v).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${stableJson(v[k])}`).join(",")}}`;
  }
  return JSON.stringify(v) ?? "null";
}

/**
 * What trusting a folder is remembered against: the held-back values
 * themselves, so changing any of them (a new checkCommand after a pull) asks
 * again. "" when nothing is held back.
 */
export function fingerprint(gated: Obj): string {
  return Object.keys(gated).length ? stableJson(gated) : "";
}

/** One held-back setting, for showing: "localAi.checkCommand" = "npm run lint". */
export interface HeldValue {
  key: string;
  value: unknown;
}

/** The held-back settings, two levels deep (the depth the Settings screen's rows use). */
export function heldValues(gated: Obj): HeldValue[] {
  return settingPaths(gated).map((path) => ({ key: path.join("."), value: path.reduce<unknown>((o, k) => (o as Obj)[k], gated) }));
}

/** ["tabSize"], ["localAi", "askFor"], ["[python]", "tabSize"]…: the settings an object sets. */
export function settingPaths(o: Obj): string[][] {
  return Object.entries(o).flatMap(([k, v]) => (isObject(v) && Object.keys(v).length ? Object.keys(v).map((sub) => [k, sub]) : [[k]]));
}

/** The question shown before trusting a folder: every held-back value, exactly. */
export function describeHeld(held: HeldValue[]): string {
  return held.map((h) => `${h.key}: ${typeof h.value === "string" ? h.value : JSON.stringify(h.value)}`).join("\n");
}

// ---------- remembering trust ----------

/** Per folder: the fingerprint you trusted, or the one you said no to (so Perihelion doesn't keep asking). */
export interface TrustEntry {
  trusted?: string;
  declined?: string;
}
export type TrustStore = Record<string, TrustEntry>;

/** ~/.perihelion/trusted-folders.json; anything unreadable counts as trusting nothing. */
export function parseTrustStore(text: string): TrustStore {
  try {
    const parsed: unknown = JSON.parse(text);
    if (!isObject(parsed)) return {};
    const out: TrustStore = {};
    for (const [folder, e] of Object.entries(parsed)) {
      if (!isObject(e)) continue;
      const entry: TrustEntry = {};
      if (typeof e.trusted === "string") entry.trusted = e.trusted;
      if (typeof e.declined === "string") entry.declined = e.declined;
      out[folderKey(folder)] = entry;
    }
    return out;
  } catch {
    return {};
  }
}

/** The same folder written with or without a trailing slash, or "\" on Windows, is one entry. */
export function folderKey(folder: string): string {
  return folder.replace(/\\/g, "/").replace(/(.)\/+$/, "$1");
}

/**
 *   "none"      nothing held back: there's nothing to trust
 *   "trusted"   you trusted exactly these values
 *   "declined"  you said no to exactly these values (Settings can ask again)
 *   "ask"       new or changed values: ask
 */
export type TrustState = "none" | "trusted" | "declined" | "ask";

export function trustState(store: TrustStore, folder: string, fp: string): TrustState {
  if (!fp) return "none";
  const e = store[folderKey(folder)];
  if (e?.trusted === fp) return "trusted";
  if (e?.declined === fp) return "declined";
  return "ask";
}

/** Your answer for a folder's current values (Settings → Stop trusting records a no). */
export function recordTrust(store: TrustStore, folder: string, fp: string, trusted: boolean): TrustStore {
  return { ...store, [folderKey(folder)]: trusted ? { trusted: fp } : { declined: fp } };
}

// ---------- putting it together ----------

/** What the Settings screen shows about the open folder's .perihelion/settings.json. */
export interface ProjectSettingsInfo {
  path: string;
  /** Settings whose value comes from the project, e.g. ["localAi", "askFor"]. */
  fromProject: string[][];
  /** Settings waiting for trust (applied too, once trusted). */
  held: HeldValue[];
  fingerprint: string;
  trust: TrustState;
  /** The file couldn't be read as JSON: nothing from it applies. */
  error: string | null;
}

/** Your settings with the project's on top: the safe part always, the rest only if trusted. */
export function applyProjectSettings(user: Settings, project: Obj, store: TrustStore, folder: string): { settings: Settings; info: Omit<ProjectSettingsInfo, "path" | "error"> } {
  const { safe, gated } = splitProjectSettings(project, user);
  const fp = fingerprint(gated);
  const trust = trustState(store, folder, fp);
  const applied = trust === "trusted" ? deepMerge(safe, gated) : safe;
  return {
    settings: deepMerge(user, applied),
    info: { fromProject: settingPaths(applied), held: heldValues(gated), fingerprint: fp, trust },
  };
}

/** Whether a setting (a Settings screen row's path) has its value from the project. */
export function isFromProject(info: Pick<ProjectSettingsInfo, "fromProject"> | null, path: string[]): boolean {
  if (!info) return false;
  const key = path.join(".");
  return info.fromProject.some((p) => {
    const k = p.join(".");
    return k === key || key.startsWith(k + ".") || k.startsWith(key + ".");
  });
}
