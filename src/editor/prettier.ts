// Prettier, built in: Format Document and format on save for JavaScript,
// TypeScript, JSON, CSS, Markdown, YAML, HTML and Vue, using the project's
// own Prettier settings. It's Prettier's browser build running in the
// webview, so it needs no Node.js and no install; the code (~3 MB) is only
// loaded the first time you format something it handles.
//
// Settings come from the nearest .prettierrc / .prettierrc.json /
// .prettierrc.yaml or a "prettier" key in package.json, searching from the
// file's folder up to the workspace root. JavaScript configs
// (prettier.config.js) would mean running the project's code, which Perihelion
// never does, so they're skipped with a note. With no config, Prettier's
// defaults apply, the same as running `npx prettier` there.

import type { FileStyle } from "./editorconfig";
import { styleOf } from "./fileIndent";
import type { EditorView } from "@codemirror/view";
import type { Options, Plugin } from "prettier";
import * as api from "../api";

/** Language id (languages.ts) → Prettier parser. */
const PARSERS: Record<string, string> = {
  javascript: "babel",
  javascriptreact: "babel",
  typescript: "typescript",
  typescriptreact: "typescript",
  json: "json",
  jsonc: "jsonc",
  css: "css",
  scss: "scss",
  less: "less",
  markdown: "markdown",
  yaml: "yaml",
  html: "html",
  vue: "vue",
};

export function prettierParser(languageId: string, path: string): string | null {
  const name = path.slice(path.lastIndexOf("/") + 1);
  if (name === "package.json" || name === "package-lock.json") return "json-stringify"; // what npm writes
  return PARSERS[languageId] ?? null;
}

/** The plugins each parser needs (Prettier's standalone build has none built in). */
async function pluginsFor(parser: string): Promise<Plugin[]> {
  const estree = () => import("prettier/plugins/estree").then((m) => m.default as Plugin);
  switch (parser) {
    case "babel":
    case "json":
    case "jsonc":
    case "json-stringify":
      return Promise.all([import("prettier/plugins/babel").then((m) => m.default as Plugin), estree()]);
    case "typescript":
      return Promise.all([import("prettier/plugins/typescript").then((m) => m.default as Plugin), estree()]);
    case "css":
    case "scss":
    case "less":
      return [await import("prettier/plugins/postcss").then((m) => m.default as Plugin)];
    case "markdown":
      // Code blocks inside Markdown are formatted too when their language's plugin is loaded.
      return Promise.all([import("prettier/plugins/markdown").then((m) => m.default as Plugin), import("prettier/plugins/babel").then((m) => m.default as Plugin), estree()]);
    case "yaml":
      return [await import("prettier/plugins/yaml").then((m) => m.default as Plugin)];
    default: // html, vue: their <script> and <style> need the JS and CSS plugins
      return Promise.all([
        import("prettier/plugins/html").then((m) => m.default as Plugin),
        import("prettier/plugins/babel").then((m) => m.default as Plugin),
        import("prettier/plugins/typescript").then((m) => m.default as Plugin),
        import("prettier/plugins/postcss").then((m) => m.default as Plugin),
        estree(),
      ]);
  }
}

const CONFIG_FILES = [".prettierrc", ".prettierrc.json", ".prettierrc.json5", ".prettierrc.yaml", ".prettierrc.yml", "package.json"];
const JS_CONFIGS = ["prettier.config.js", "prettier.config.mjs", "prettier.config.cjs", ".prettierrc.js", ".prettierrc.mjs", ".prettierrc.cjs", "prettier.config.ts"];

export interface PrettierConfig {
  options: Options;
  /** Where the settings came from, for messages ("" = Prettier's defaults). */
  source: string;
  /** A JavaScript config Perihelion found but won't run. */
  skipped?: string;
}

/**
 * A YAML .prettierrc: flat "key: value" lines (true/false, numbers, strings).
 * Nested sections like "overrides" are skipped. Prettier configs rarely need more.
 */
export function parseFlatYaml(text: string): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const raw of text.split("\n")) {
    const line = raw.replace(/\s+#.*$/, "");
    const m = /^([A-Za-z][\w-]*)\s*:\s*(.+?)\s*$/.exec(line);
    if (!m) continue;
    const v = m[2];
    out[m[1]] = v === "true" ? true : v === "false" ? false : /^-?\d+(\.\d+)?$/.test(v) ? Number(v) : v.replace(/^(["'])(.*)\1$/, "$2");
  }
  return out;
}

/**
 * Reads one config file's text into Prettier options, or null if it isn't one
 * (a package.json without a "prettier" key). Throws on a broken file. Pure.
 */
export function parseConfig(name: string, text: string): Options | null {
  if (name === "package.json") {
    const p = JSON.parse(text).prettier;
    return p && typeof p === "object" ? (p as Options) : null; // a string points at a shared config package: not supported
  }
  const trimmed = text.trim();
  if (!trimmed) return {};
  // .prettierrc is JSON or YAML; try JSON first.
  if (name.endsWith(".yaml") || name.endsWith(".yml") || (name === ".prettierrc" && !/^[{[]/.test(trimmed))) return parseFlatYaml(trimmed) as Options;
  return JSON.parse(name.endsWith(".json5") ? trimmed.replace(/\/\/.*$/gm, "").replace(/,(\s*[}\]])/g, "$1") : trimmed) as Options;
}

/** The nearest Prettier config for `file`, searching up to `root`. */
export async function findConfig(file: string, root: string | null, names: (dir: string) => Promise<string[]>, read: (path: string) => Promise<string>): Promise<PrettierConfig> {
  const top = (root ?? "").replace(/\/+$/, "");
  let skipped: string | undefined;
  for (let dir = file.slice(0, file.lastIndexOf("/")); dir.length > 0 && (!top || dir.startsWith(top)); dir = dir.slice(0, dir.lastIndexOf("/"))) {
    const here = await names(dir).catch(() => [] as string[]);
    for (const name of CONFIG_FILES) {
      if (!here.includes(name)) continue;
      const options = parseConfig(name, await read(`${dir}/${name}`));
      if (options) return { options, source: `${dir}/${name}`, skipped };
    }
    skipped ??= JS_CONFIGS.map((n) => (here.includes(n) ? `${dir}/${n}` : "")).find(Boolean);
    if (dir === top) break;
  }
  return { options: {}, source: "", skipped };
}

/** The smallest single change that turns `a` into `b`, so the cursor and undo stay sensible. */
export function minimalChange(a: string, b: string): { from: number; to: number; insert: string } | null {
  if (a === b) return null;
  let start = 0;
  const max = Math.min(a.length, b.length);
  while (start < max && a.charCodeAt(start) === b.charCodeAt(start)) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a.charCodeAt(endA - 1) === b.charCodeAt(endB - 1)) endA--, endB--;
  return { from: start, to: endA, insert: b.slice(start, endB) };
}

let prettier: Promise<typeof import("prettier/standalone")> | null = null;

/** What an .editorconfig says, as Prettier options. A Prettier config comes before it, as with Prettier itself. */
export function fromEditorConfig(style: FileStyle): Options {
  return {
    ...(style.insertSpaces === undefined ? {} : { useTabs: !style.insertSpaces }),
    ...(style.tabSize === undefined ? {} : { tabWidth: style.tabSize }),
  };
}

/** Runs Prettier on `text`. The project's options apply, but Perihelion picks the parser. */
export async function formatText(text: string, path: string, parser: string, options: Options, cursor: number, range?: { from: number; to: number }) {
  prettier ??= import("prettier/standalone");
  const [{ formatWithCursor }, plugins] = await Promise.all([prettier, pluginsFor(parser)]);
  return formatWithCursor(text, {
    ...options,
    parser,
    plugins,
    filepath: path,
    cursorOffset: cursor,
    ...(range ? { rangeStart: range.from, rangeEnd: range.to } : {}),
  });
}

/**
 * Formats the editor's text with Prettier. Resolves true if anything changed.
 * Throws with Prettier's message for a syntax error.
 */
export async function formatWithPrettier(view: EditorView, path: string, languageId: string, root: string | null, range?: { from: number; to: number }): Promise<{ changed: boolean; config: PrettierConfig }> {
  const parser = prettierParser(languageId, path)!;
  const config = await findConfig(
    path,
    root,
    (dir) => api.listDir(dir).then((es) => es.map((e) => e.name)),
    (p) => api.readFile(p).then((f) => f.text),
  );
  const before = view.state.doc;
  const text = before.toString();
  const res = await formatText(text, path, parser, { ...fromEditorConfig(await styleOf(path)), ...config.options }, view.state.selection.main.head, range);
  // Typing while it worked makes the result stale; drop it.
  if (view.state.doc !== before) return { changed: false, config };
  const change = minimalChange(text, res.formatted);
  if (!change) return { changed: false, config };
  const cursor = res.cursorOffset >= 0 ? Math.min(res.cursorOffset, res.formatted.length) : undefined;
  view.dispatch({ changes: change, ...(cursor !== undefined ? { selection: { anchor: cursor } } : {}), userEvent: "format", scrollIntoView: true });
  return { changed: true, config };
}
