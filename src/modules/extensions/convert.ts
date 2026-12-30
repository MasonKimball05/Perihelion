// VS Code colour theme JSON → a Perihelion theme. Pure functions, no I/O, so it's
// all covered by src/logic.test.ts.
//
// A VS Code theme has two halves:
//   colors       – UI colours by "workbench key" ("editor.background", ...)
//   tokenColors  – TextMate rules: { scope: "keyword.control", settings: { foreground } }
// Perihelion's ThemeColors is much smaller, so each Perihelion colour takes the first
// VS Code key the theme actually sets, and anything still missing is left to
// theme() in src/themes.ts, which derives it just as for the built-ins.

import { stripJsonc } from "../../settings";
import { contrast, DARK_PLUS, LIGHT_PLUS, mix, theme, type Core, type Feedback, type Syntax, type Theme } from "../../themes";

export interface TokenRule {
  name?: string;
  scope?: string | string[];
  settings?: { foreground?: string; background?: string; fontStyle?: string };
}

export interface VsTheme {
  name?: string;
  type?: string;
  include?: string;
  colors?: Record<string, string>;
  /** Usually the rules; sometimes the path of a file holding them. */
  tokenColors?: TokenRule[] | string;
}

// ---- loading ----

const dirOf = (p: string) => (p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "");

/** `rel` relative to the folder `dir`, as a clean path ("a/./b/../c" → "a/c"). */
export function joinRelative(dir: string, rel: string): string {
  const parts = dir.split("/").filter((p) => p && p !== ".");
  for (const p of rel.split("/")) {
    if (p === "..") parts.pop();
    else if (p && p !== ".") parts.push(p);
  }
  return parts.join("/");
}

/**
 * Reads the theme at `path` and everything it `include`s, base first, the way
 * VS Code does: the including file's colours win, and its token rules come
 * after (so win over) the base's. `read` returns a file's text by path, or
 * undefined if there's no such file.
 */
export function loadVsTheme(path: string, read: (path: string) => string | undefined, depth = 0): VsTheme {
  const text = read(path);
  if (text === undefined) throw new Error(`missing theme file ${path}`);
  if (depth > 8) throw new Error(`${path}: includes nest too deeply`);
  const own = JSON.parse(stripJsonc(text)) as VsTheme;
  let rules: TokenRule[] = [];
  if (typeof own.tokenColors === "string") {
    const sub = read(joinRelative(dirOf(path), own.tokenColors));
    if (sub !== undefined) {
      const parsed = JSON.parse(stripJsonc(sub));
      rules = Array.isArray(parsed) ? parsed : (parsed.tokenColors ?? []);
    }
  } else if (Array.isArray(own.tokenColors)) rules = own.tokenColors;

  const base: VsTheme = own.include ? loadVsTheme(joinRelative(dirOf(path), own.include), read, depth + 1) : {};
  return {
    name: own.name ?? base.name,
    type: own.type ?? base.type,
    colors: { ...base.colors, ...own.colors },
    tokenColors: [...((base.tokenColors as TokenRule[] | undefined) ?? []), ...rules],
  };
}

// ---- colours ----

/**
 * "#rgb", "#rgba", "#rrggbb" or "#rrggbbaa" as an opaque "#rrggbb", blending
 * any transparency over `over` (what it would be drawn on). Anything else
 * (a named colour, "transparent", garbage) is undefined.
 */
export function solid(value: string | undefined, over: string): string | undefined {
  if (typeof value !== "string") return undefined;
  const m = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(value.trim());
  if (!m) return undefined;
  let h = m[1].toLowerCase();
  if (h.length <= 4) h = [...h].map((c) => c + c).join("");
  const alpha = h.length === 8 ? parseInt(h.slice(6), 16) / 255 : 1;
  const rgb = `#${h.slice(0, 6)}`;
  return alpha >= 1 ? rgb : mix(over, rgb, alpha);
}

function saturation(hex: string): number {
  const n = parseInt(hex.slice(1), 16);
  const c = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((x) => x / 255);
  const max = Math.max(...c);
  const min = Math.min(...c);
  const l = (max + min) / 2;
  return max === min ? 0 : (max - min) / (1 - Math.abs(2 * l - 1));
}

// ---- token colours ----

/**
 * How well a TextMate selector matches a scope: "keyword" matches
 * "keyword.control.flow" with 1 segment, "keyword.control" with 2. 0 = no match.
 * Selectors with spaces ("source.python keyword", "a -b") only apply inside
 * a particular language or context; Perihelion's colours are language-wide, so
 * those are skipped.
 */
export function scopeScore(selector: string, scope: string): number {
  const s = selector.trim();
  if (!s || /\s/.test(s)) return 0;
  return scope === s || scope.startsWith(s + ".") ? s.split(".").length : 0;
}

function selectors(rule: TokenRule): string[] {
  const s = rule.scope;
  if (!s) return [];
  return (Array.isArray(s) ? s : [s]).flatMap((x) => String(x).split(","));
}

/** The foreground the theme gives `scope`: the most specific rule wins, and later rules win ties. */
export function tokenColor(rules: TokenRule[], scope: string): string | undefined {
  let best = 0;
  let color: string | undefined;
  for (const r of rules) {
    const fg = r.settings?.foreground;
    if (!fg) continue;
    for (const sel of selectors(r)) {
      const score = scopeScore(sel, scope);
      if (score > 0 && score >= best) {
        best = score;
        color = fg;
      }
    }
  }
  return color;
}

/** Each Perihelion syntax colour, and the TextMate scopes that stand for it (tried in order). */
const SCOPES = {
  kw: ["keyword.control", "storage.type", "keyword"],
  str: ["string.quoted.double", "string"],
  num: ["constant.numeric"],
  comment: ["comment.line", "comment"],
  fn: ["entity.name.function", "support.function", "meta.function-call"],
  type: ["entity.name.type", "support.type", "entity.name.class", "support.class"],
  variable: ["variable.other.readwrite", "variable"],
  prop: ["variable.other.property", "variable.other.object.property", "support.variable.property", "meta.object-literal.key"],
  op: ["keyword.operator"],
  constant: ["constant.language"],
} satisfies Record<string, string[]>;

// ---- the conversion ----

export interface ConvertOptions {
  name: string;
  /** Shown next to the name in the picker: the extension's display name. */
  family: string;
  /** From package.json's uiTheme: "vs-dark" / "hc-black" are dark. */
  uiTheme?: string;
}

export function isDarkUiTheme(uiTheme: string | undefined, vs?: VsTheme): boolean {
  if (uiTheme) return uiTheme === "vs-dark" || uiTheme === "hc-black";
  return vs?.type !== "light" && vs?.type !== "hcLight";
}

export function convertVsTheme(vs: VsTheme, opts: ConvertOptions): Theme {
  const dark = isDarkUiTheme(opts.uiTheme, vs);
  const c = vs.colors ?? {};
  const rules = Array.isArray(vs.tokenColors) ? vs.tokenColors : [];
  // Old tmTheme-style themes put the editor defaults in a rule with no scope.
  const global = rules.find((r) => !r.scope && r.settings)?.settings ?? {};

  const bg = solid(c["editor.background"], dark ? "#000000" : "#ffffff") ?? solid(global.background, "#000000") ?? (dark ? "#1e1e1e" : "#ffffff");
  /** The first of `keys` the theme sets (blended over `over`) that passes `ok`. */
  const first = (keys: string[], over = bg, ok: (hex: string) => boolean = () => true) => {
    for (const k of keys) {
      const v = solid(c[k], over);
      if (v && ok(v)) return v;
    }
    return undefined;
  };

  const text = first(["editor.foreground", "foreground"]) ?? solid(global.foreground, bg) ?? (dark ? "#d4d4d4" : "#333333");
  const chrome = first(["sideBar.background", "activityBar.background", "titleBar.activeBackground"]) ?? bg;
  // Some themes set focusBorder to a near-invisible shade, so the accent must
  // be colourful and stand out from the editor.
  const accent =
    first(
      ["focusBorder", "button.background", "activityBarBadge.background", "tab.activeBorderTop", "textLink.foreground", "progressBar.background"],
      bg,
      (v) => contrast(v, bg) >= 2 && saturation(v) >= 0.35,
    ) ?? first(["button.background", "focusBorder"]) ?? (dark ? "#0078d4" : "#005fb8");
  const syntaxFallback = dark ? DARK_PLUS : LIGHT_PLUS;
  const tok = (key: keyof typeof SCOPES) => {
    for (const scope of SCOPES[key]) {
      const v = solid(tokenColor(rules, scope), bg);
      if (v) return v;
    }
    return undefined;
  };
  const comment = tok("comment") ?? syntaxFallback.comment;

  const core: Core = {
    bg,
    chrome,
    text,
    accent,
    border:
      first(["sideBar.border", "panel.border", "editorGroup.border", "tab.border", "contrastBorder"], chrome, (v) => contrast(v, chrome) > 1.08) ??
      mix(chrome, text, 0.12),
    muted:
      first(
        ["descriptionForeground", "editorLineNumber.foreground", "tab.inactiveForeground"],
        bg,
        (v) => contrast(v, text) > 1.3 && contrast(v, bg) >= 2,
      ) ??
      mix(text, bg, 0.4),
    // High-contrast themes may select in solid white and recolour the text;
    // Perihelion keeps the text colour, so the selection has to leave it readable.
    selection: first(["editor.selectionBackground"], bg, (v) => contrast(v, text) >= 2) ?? mix(bg, accent, 0.3),
  };
  const set = <T extends object>(o: T, key: string, v: string | undefined) => {
    if (v) (o as Record<string, string>)[key] = v;
  };
  set(core, "panel", first(["panel.background", "terminal.background"]));
  set(core, "raised", first(["editorWidget.background", "quickInput.background", "dropdown.background", "menu.background"]));
  set(core, "lineHighlight", first(["editor.lineHighlightBackground"]));
  set(core, "cursor", first(["editorCursor.foreground"]));

  const syntax: Syntax = {
    kw: tok("kw") ?? syntaxFallback.kw,
    str: tok("str") ?? syntaxFallback.str,
    num: tok("num") ?? syntaxFallback.num,
    comment,
    fn: tok("fn") ?? syntaxFallback.fn,
    type: tok("type") ?? syntaxFallback.type,
    prop: tok("prop") ?? tok("variable") ?? text,
    op: tok("op") ?? text,
  };
  set(syntax, "variable", tok("variable"));
  set(syntax, "constant", tok("constant"));

  const feedback: Feedback = {
    error: first(["editorError.foreground", "errorForeground"]) ?? (dark ? "#f14c4c" : "#e51400"),
    warning: first(["editorWarning.foreground", "list.warningForeground"]) ?? (dark ? "#cca700" : "#bf8803"),
    added:
      first(["gitDecoration.addedResourceForeground", "gitDecoration.untrackedResourceForeground", "editorGutter.addedBackground"]) ??
      (dark ? "#81b88b" : "#587c0c"),
  };
  set(feedback, "info", first(["editorInfo.foreground"]));
  set(feedback, "modified", first(["gitDecoration.modifiedResourceForeground", "editorGutter.modifiedBackground"]));

  const t = theme(opts.name, opts.family, dark, core, syntax, feedback);
  // theme() picks white or a dark tint of the chrome for text on the accent;
  // with a light chrome and a mid-tone accent neither may be enough.
  const on = t.colors.onAccent;
  if (contrast(on, accent) < 3) t.colors.onAccent = contrast("#000000", accent) > contrast("#ffffff", accent) ? "#000000" : "#ffffff";
  return t;
}

/** `name`, or "name (family)" (then "name (family) 2", ...) if another theme already has it. */
export function uniqueName(name: string, family: string, taken: Set<string>): string {
  if (!taken.has(name)) return name;
  const base = `${name} (${family})`;
  let n = base;
  for (let i = 2; taken.has(n); i++) n = `${base} ${i}`;
  return n;
}
