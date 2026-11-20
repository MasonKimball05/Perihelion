// File name → syntax highlighting (a CodeMirror language) and the LSP
// language id that picks a language server from settings.languageServers.
// Ids follow VS Code's ("swift", "csharp", "shellscript"), so a server
// configured for VS Code's id works here too.

import type { Extension } from "@codemirror/state";
import { StreamLanguage, type StreamParser } from "@codemirror/language";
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
import { php } from "@codemirror/lang-php";
import { xml } from "@codemirror/lang-xml";
import { sass } from "@codemirror/lang-sass";
import { less } from "@codemirror/lang-less";
// Languages without a full CodeMirror package use a "legacy mode": a
// line-by-line tokenizer ported from CodeMirror 5 (a StreamParser). It knows
// keywords, strings, comments and numbers, which is all highlighting needs.
import { swift } from "@codemirror/legacy-modes/mode/swift";
import { ruby } from "@codemirror/legacy-modes/mode/ruby";
import { kotlin, csharp, scala, dart, objectiveC, objectiveCpp, shader } from "@codemirror/legacy-modes/mode/clike";
import { shell } from "@codemirror/legacy-modes/mode/shell";
import { toml } from "@codemirror/legacy-modes/mode/toml";
import { dockerFile } from "@codemirror/legacy-modes/mode/dockerfile";
import { lua } from "@codemirror/legacy-modes/mode/lua";
import { perl } from "@codemirror/legacy-modes/mode/perl";
import { r } from "@codemirror/legacy-modes/mode/r";
import { haskell } from "@codemirror/legacy-modes/mode/haskell";
import { powerShell } from "@codemirror/legacy-modes/mode/powershell";
import { protobuf } from "@codemirror/legacy-modes/mode/protobuf";
import { nginx } from "@codemirror/legacy-modes/mode/nginx";
import { diff } from "@codemirror/legacy-modes/mode/diff";
import { properties } from "@codemirror/legacy-modes/mode/properties";
import { cmake } from "@codemirror/legacy-modes/mode/cmake";
import { groovy } from "@codemirror/legacy-modes/mode/groovy";
import { julia } from "@codemirror/legacy-modes/mode/julia";
import { erlang } from "@codemirror/legacy-modes/mode/erlang";
import { clojure } from "@codemirror/legacy-modes/mode/clojure";
import { elm } from "@codemirror/legacy-modes/mode/elm";
import { oCaml, fSharp } from "@codemirror/legacy-modes/mode/mllike";
import { gasArm } from "@codemirror/legacy-modes/mode/gas";
import { stex } from "@codemirror/legacy-modes/mode/stex";
import { commonLisp } from "@codemirror/legacy-modes/mode/commonlisp";
import { scheme } from "@codemirror/legacy-modes/mode/scheme";
import { crystal } from "@codemirror/legacy-modes/mode/crystal";
import { d } from "@codemirror/legacy-modes/mode/d";
import { pascal } from "@codemirror/legacy-modes/mode/pascal";
import { verilog } from "@codemirror/legacy-modes/mode/verilog";
import { vhdl } from "@codemirror/legacy-modes/mode/vhdl";
import { fortran } from "@codemirror/legacy-modes/mode/fortran";
import { octave } from "@codemirror/legacy-modes/mode/octave";

export interface Language {
  /** Shown in the status bar. */
  name: string;
  /** Key into settings.languageServers, and the LSP `languageId`. */
  id: string;
  support: () => Extension;
}

const L = (name: string, id: string, support: () => Extension): Language => ({ name, id, support });

/** A legacy mode as a Language, built once and shared by every editor that uses it. */
function legacy(name: string, id: string, mode: StreamParser<unknown>): Language {
  let built: Extension | undefined;
  return L(name, id, () => (built ??= StreamLanguage.define(mode)));
}

const PY = L("Python", "python", () => python());
const TS = L("TypeScript", "typescript", () => javascript({ typescript: true }));
const TSX = L("TypeScript React", "typescriptreact", () => javascript({ typescript: true, jsx: true }));
const JS = L("JavaScript", "javascript", () => javascript());
const JSX = L("JavaScript React", "javascriptreact", () => javascript({ jsx: true }));
const HTML = L("HTML", "html", () => html());
const DJANGO = L("Django template", "html", () => html()); // .html in a templates/ folder
const XML = L("XML", "xml", () => xml());
const C = L("C", "c", () => cpp());
const CPP = L("C++", "cpp", () => cpp());
const YAML = L("YAML", "yaml", () => yaml());
const SHELL = legacy("Shell", "shellscript", shell);
const RUBY = legacy("Ruby", "ruby", ruby);
const KOTLIN = legacy("Kotlin", "kotlin", kotlin);
const OBJC = legacy("Objective-C", "objective-c", objectiveC);
const TOML = legacy("TOML", "toml", toml);
const DOCKER = legacy("Dockerfile", "dockerfile", dockerFile);
const PROPS = legacy("Properties", "properties", properties);
const LISP = legacy("Common Lisp", "commonlisp", commonLisp);
const ASM = legacy("Assembly (ARM)", "asm", gasArm);
const GLSL = legacy("GLSL", "glsl", shader);

const BY_EXT: Record<string, Language> = {
  py: PY,
  pyi: PY,
  gd: L("GDScript", "gdscript", () => python()), // close enough to Python to colour well
  ts: TS,
  mts: TS,
  cts: TS,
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
  markdown: L("Markdown", "markdown", () => markdown()),
  html: HTML,
  htm: HTML,
  svelte: L("Svelte", "svelte", () => html()),
  vue: L("Vue", "vue", () => html()),
  erb: L("ERB", "erb", () => html()),
  xml: XML,
  svg: XML,
  plist: XML,
  storyboard: XML,
  xib: XML,
  csproj: XML,
  css: L("CSS", "css", () => css()),
  scss: L("SCSS", "scss", () => sass()),
  sass: L("Sass", "sass", () => sass({ indented: true })),
  less: L("Less", "less", () => less()),
  php: L("PHP", "php", () => php()),
  java: L("Java", "java", () => java()),
  c: C,
  h: C,
  cpp: CPP,
  cc: CPP,
  cxx: CPP,
  hpp: CPP,
  hh: CPP,
  ino: CPP,
  m: OBJC,
  mm: legacy("Objective-C++", "objective-cpp", objectiveCpp),
  swift: legacy("Swift", "swift", swift),
  kt: KOTLIN,
  kts: KOTLIN,
  cs: legacy("C#", "csharp", csharp),
  scala: legacy("Scala", "scala", scala),
  dart: legacy("Dart", "dart", dart),
  rb: RUBY,
  rake: RUBY,
  gemspec: RUBY,
  cr: legacy("Crystal", "crystal", crystal),
  lua: legacy("Lua", "lua", lua),
  pl: legacy("Perl", "perl", perl),
  pm: legacy("Perl", "perl", perl),
  r: legacy("R", "r", r),
  jl: legacy("Julia", "julia", julia),
  hs: legacy("Haskell", "haskell", haskell),
  elm: legacy("Elm", "elm", elm),
  erl: legacy("Erlang", "erlang", erlang),
  clj: legacy("Clojure", "clojure", clojure),
  cljs: legacy("ClojureScript", "clojure", clojure),
  ml: legacy("OCaml", "ocaml", oCaml),
  fs: legacy("F#", "fsharp", fSharp),
  lisp: LISP,
  el: LISP,
  scm: legacy("Scheme", "scheme", scheme),
  rkt: legacy("Racket", "racket", scheme),
  d: legacy("D", "d", d),
  pas: legacy("Pascal", "pascal", pascal),
  f90: legacy("Fortran", "fortran", fortran),
  v: legacy("Verilog", "verilog", verilog),
  sv: legacy("SystemVerilog", "systemverilog", verilog),
  vhd: legacy("VHDL", "vhdl", vhdl),
  s: ASM,
  asm: ASM,
  glsl: GLSL,
  frag: GLSL,
  vert: GLSL,
  gdshader: GLSL,
  matlab: legacy("MATLAB", "matlab", octave),
  groovy: legacy("Groovy", "groovy", groovy),
  gradle: legacy("Gradle", "groovy", groovy),
  ps1: legacy("PowerShell", "powershell", powerShell),
  psm1: legacy("PowerShell", "powershell", powerShell),
  proto: legacy("Protocol Buffers", "proto3", protobuf),
  tex: legacy("LaTeX", "latex", stex),
  cmake: legacy("CMake", "cmake", cmake),
  diff: legacy("Diff", "diff", diff),
  patch: legacy("Diff", "diff", diff),
  sql: L("SQL", "sql", () => sql()),
  yml: YAML,
  yaml: YAML,
  toml: TOML,
  ini: PROPS,
  cfg: PROPS,
  properties: PROPS,
  conf: PROPS,
  env: PROPS,
  tscn: PROPS, // Godot scenes and resources are INI-like
  tres: PROPS,
  sh: SHELL,
  zsh: SHELL,
  bash: SHELL,
};

const BY_NAME: Record<string, Language> = {
  Makefile: L("Makefile", "makefile", () => []),
  Dockerfile: DOCKER,
  Containerfile: DOCKER,
  Gemfile: RUBY,
  Rakefile: RUBY,
  Podfile: RUBY,
  Fastfile: RUBY,
  "CMakeLists.txt": legacy("CMake", "cmake", cmake),
  "nginx.conf": legacy("Nginx", "nginx", nginx),
  "Cargo.lock": TOML,
  "project.godot": PROPS,
  ".env": PROPS,
  ".gitconfig": PROPS,
  ".editorconfig": PROPS,
  ".zshrc": SHELL,
  ".bashrc": SHELL,
  ".zprofile": SHELL,
  ".bash_profile": SHELL,
  "settings.json": L("JSON with comments", "jsonc", () => json()),
};

export const PLAIN: Language = L("Plain text", "plaintext", () => []);

export function languageFor(path: string): Language {
  const name = path.slice(path.lastIndexOf("/") + 1);
  if (BY_NAME[name]) return BY_NAME[name];
  if (/^\.env\./.test(name)) return PROPS; // .env.local, .env.production
  if (/^(Docker|Container)file\./.test(name)) return DOCKER; // Dockerfile.dev
  const ext = name.includes(".") ? name.slice(name.lastIndexOf(".") + 1).toLowerCase() : "";
  if (ext === "html" && /\/templates\//.test(path)) return DJANGO;
  return BY_EXT[ext] ?? PLAIN;
}
