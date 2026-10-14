// File name → syntax highlighting (a CodeMirror language) and the LSP
// language id that picks a language server from settings.languageServers.

import type { Extension } from "@codemirror/state";
import { StreamLanguage } from "@codemirror/language";
import { python } from "@codemirror/lang-python";
import { javascript } from "@codemirror/lang-javascript";
import { rust } from "@codemirror/lang-rust";
import { go } from "@codemirror/lang-go";
import { json } from "@codemirror/lang-json";
import { markdown } from "@codemirror/lang-markdown";
import { html } from "@codemirror/lang-html";
import { css } from "@codemirror/lang-css";
import { java } from "@codemirror/lang-java";
import { cpp } from "@codemirror/lang-cpp";
import { sql } from "@codemirror/lang-sql";
import { yaml } from "@codemirror/lang-yaml";

export interface Language {
  /** Shown in the status bar. */
  name: string;
  /** Key into settings.languageServers, and the LSP `languageId`. */
  id: string;
  support: () => Extension;
}

const L = (name: string, id: string, support: () => Extension): Language => ({ name, id, support });

const PY = L("Python", "python", () => python());
const TS = L("TypeScript", "typescript", () => javascript({ typescript: true }));
const TSX = L("TypeScript React", "typescriptreact", () => javascript({ typescript: true, jsx: true }));
const JS = L("JavaScript", "javascript", () => javascript());
const JSX = L("JavaScript React", "javascriptreact", () => javascript({ jsx: true }));
const HTML = L("HTML", "html", () => html());
const DJANGO = L("Django template", "html", () => html()); // .html in a templates/ folder
const C = L("C", "c", () => cpp());
const CPP = L("C++", "cpp", () => cpp());
const SHELL: Language = L("Shell", "shellscript", () => StreamLanguage.define(shellMode));

const BY_EXT: Record<string, Language> = {
  py: PY,
  pyi: PY,
  ts: TS,
  mts: TS,
  tsx: TSX,
  js: JS,
  mjs: JS,
  cjs: JS,
  jsx: JSX,
  rs: L("Rust", "rust", () => rust()),
  go: L("Go", "go", () => go()),
  json: L("JSON", "json", () => json()),
  jsonc: L("JSON with comments", "jsonc", () => json()),
  md: L("Markdown", "markdown", () => markdown()),
  html: HTML,
  svelte: L("Svelte", "svelte", () => html()),
  htm: HTML,
  css: L("CSS", "css", () => css()),
  scss: L("SCSS", "scss", () => css()),
  java: L("Java", "java", () => java()),
  c: C,
  h: C,
  cpp: CPP,
  cc: CPP,
  hpp: CPP,
  sql: L("SQL", "sql", () => sql()),
  yml: L("YAML", "yaml", () => yaml()),
  yaml: L("YAML", "yaml", () => yaml()),
  toml: L("TOML", "toml", () => []),
  sh: SHELL,
  zsh: SHELL,
  bash: SHELL,
};

const BY_NAME: Record<string, Language> = {
  Makefile: L("Makefile", "makefile", () => []),
  Dockerfile: L("Dockerfile", "dockerfile", () => []),
  ".zshrc": SHELL,
  ".bashrc": SHELL,
  ".zprofile": SHELL,
  "settings.json": L("JSON with comments", "jsonc", () => json()),
};

export const PLAIN: Language = L("Plain text", "plaintext", () => []);

export function languageFor(path: string): Language {
  const name = path.slice(path.lastIndexOf("/") + 1);
  if (BY_NAME[name]) return BY_NAME[name];
  const ext = name.includes(".") ? name.slice(name.lastIndexOf(".") + 1).toLowerCase() : "";
  if (ext === "html" && /\/templates\//.test(path)) return DJANGO;
  return BY_EXT[ext] ?? PLAIN;
}

// A tiny hand-written stream mode for shell scripts: comments, strings,
// variables and keywords. Enough to read a script comfortably; it shows how
// a StreamLanguage works if you want to add a language CodeMirror lacks.
const SH_KEYWORDS = new Set(
  "if then else elif fi for while until do done case esac in function return local export echo exit set source".split(" "),
);
const shellMode = {
  name: "shell",
  token(stream: import("@codemirror/language").StringStream): string | null {
    if (stream.eatSpace()) return null;
    if (stream.match("#")) {
      stream.skipToEnd();
      return "comment";
    }
    const ch = stream.peek();
    if (ch === '"' || ch === "'") {
      stream.next();
      let esc = false;
      let c: string | void;
      while ((c = stream.next()) != null) {
        if (c === ch && !esc) break;
        esc = !esc && c === "\\";
      }
      return "string";
    }
    if (stream.match(/^\$\{?[\w@#?*!-]+\}?/)) return "variableName";
    if (stream.match(/^\d+\b/)) return "number";
    if (stream.match(/^[\w-]+/)) return SH_KEYWORDS.has(stream.current()) ? "keyword" : null;
    stream.next();
    return null;
  },
};
