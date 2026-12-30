// Snippets in VS Code's format, the pure parts (unit-tested in snippets.test.ts).
//
// A snippet file is JSON (comments allowed) mapping a name to a snippet:
//
//   "Main guard": {
//     "prefix": "main",                       // or ["main", "ifmain"]
//     "body": ["if __name__ == \"__main__\":", "\t${1:main()}$0"],
//     "description": "Run only when executed directly",
//     "scope": "python"                       // only in .code-snippets files
//   }
//
// Bodies use VS Code's snippet syntax: $1 / ${1:default} tab stops, $0 the
// final cursor, ${1|one,two|} choices, $TM_FILENAME-style variables, \$ for
// a literal dollar. CodeMirror's snippet() understands numbered fields
// (${1:name}, ${0}) but not choices or variables, so toTemplate() resolves
// those first and escapes literal braces.

import { stripJsonc } from "../settings";

export interface Snippet {
  name: string;
  prefix: string;
  /** VS Code syntax, lines joined with "\n". */
  body: string;
  description?: string;
  /** Language ids it applies to; null = every language. */
  languages: string[] | null;
  /** Where it came from: "Python Snippets" (an extension) or "python.json" (yours). */
  source: string;
}

/** VS Code language ids that Perihelion shows under another id. */
const ALIASES: Record<string, string> = { "django-html": "html", "jinja-html": "html", "jinja": "html", "shellscript": "shellscript", "sh": "shellscript" };
export const normalizeLanguage = (id: string) => ALIASES[id.trim()] ?? id.trim();

/**
 * Reads one snippet file. `language` comes from where it's declared
 * (contributes.snippets, or the file name for yours); without one each
 * snippet's own "scope" decides, and no scope means every language.
 */
export function parseSnippetFile(text: string, opts: { language?: string | null; source: string }): Snippet[] {
  const data = JSON.parse(stripJsonc(text));
  if (typeof data !== "object" || data === null || Array.isArray(data)) throw new Error("a snippet file is a JSON object of snippets");
  const out: Snippet[] = [];
  for (const [name, raw] of Object.entries(data as Record<string, unknown>)) {
    if (typeof raw !== "object" || raw === null) continue;
    const s = raw as { prefix?: unknown; body?: unknown; description?: unknown; scope?: unknown };
    const prefixes = (Array.isArray(s.prefix) ? s.prefix : [s.prefix]).filter((p): p is string => typeof p === "string" && p.trim() !== "");
    const body = Array.isArray(s.body) ? s.body.filter((l) => typeof l === "string").join("\n") : typeof s.body === "string" ? s.body : null;
    if (!prefixes.length || body === null) continue;
    const languages = opts.language
      ? [normalizeLanguage(opts.language)]
      : typeof s.scope === "string" && s.scope.trim()
        ? s.scope.split(",").map(normalizeLanguage).filter(Boolean)
        : null;
    const description = typeof s.description === "string" ? s.description : Array.isArray(s.description) ? s.description.join(" ") : undefined;
    for (const prefix of prefixes) out.push({ name, prefix: prefix.trim(), body, description, languages, source: opts.source });
  }
  return out;
}

export const appliesTo = (s: Snippet, languageId: string) => !s.languages || s.languages.includes(languageId);

/** Values for $TM_FILENAME and friends. Anything else unknown becomes a field named after it, like VS Code. */
export type SnippetVars = Record<string, string>;

export function snippetVars(o: { path: string | null; root: string | null; selection: string; line: string; now?: Date; lineComment?: string }): SnippetVars {
  const now = o.now ?? new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  const file = o.path?.slice(o.path.lastIndexOf("/") + 1) ?? "untitled";
  const dir = o.path ? o.path.slice(0, o.path.lastIndexOf("/")) : "";
  const months = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
  const days = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
  return {
    TM_FILENAME: file,
    TM_FILENAME_BASE: file.includes(".") ? file.slice(0, file.lastIndexOf(".")) : file,
    TM_DIRECTORY: dir,
    TM_FILEPATH: o.path ?? "",
    RELATIVE_FILEPATH: o.path && o.root && o.path.startsWith(o.root + "/") ? o.path.slice(o.root.length + 1) : file,
    WORKSPACE_NAME: o.root?.slice(o.root.lastIndexOf("/") + 1) ?? "",
    WORKSPACE_FOLDER: o.root ?? "",
    TM_SELECTED_TEXT: o.selection,
    TM_CURRENT_LINE: o.line,
    TM_LINE_NUMBER: "",
    CURRENT_YEAR: String(now.getFullYear()),
    CURRENT_YEAR_SHORT: String(now.getFullYear()).slice(-2),
    CURRENT_MONTH: pad(now.getMonth() + 1),
    CURRENT_MONTH_NAME: months[now.getMonth()],
    CURRENT_MONTH_NAME_SHORT: months[now.getMonth()].slice(0, 3),
    CURRENT_DATE: pad(now.getDate()),
    CURRENT_DAY_NAME: days[now.getDay()],
    CURRENT_DAY_NAME_SHORT: days[now.getDay()].slice(0, 3),
    CURRENT_HOUR: pad(now.getHours()),
    CURRENT_MINUTE: pad(now.getMinutes()),
    CURRENT_SECOND: pad(now.getSeconds()),
    CURRENT_SECONDS_UNIX: String(Math.floor(now.getTime() / 1000)),
    UUID: typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : "",
    LINE_COMMENT: o.lineComment ?? "//",
    BLOCK_COMMENT_START: "/*",
    BLOCK_COMMENT_END: "*/",
  };
}

/** Field names can't hold braces in CodeMirror's syntax. */
const fieldText = (s: string) => s.replace(/[{}]/g, "");
/** Literal text: braces are escaped so CodeMirror doesn't read #{…} or ${…} as a field. */
const literal = (s: string) => s.replace(/[{}]/g, (b) => `\\${b}`);

/** Converts a VS Code snippet body into a CodeMirror snippet() template. */
export function toTemplate(body: string, vars: SnippetVars): string {
  let i = 0;
  const isDigit = (c: string | undefined) => !!c && c >= "0" && c <= "9";
  const isIdent = (c: string | undefined, first: boolean) => !!c && (/[A-Za-z_]/.test(c) || (!first && isDigit(c)));
  const readWhile = (f: (c: string) => boolean) => {
    const start = i;
    while (i < body.length && f(body[i])) i++;
    return body.slice(start, i);
  };

  // Parses until the end, or (inside a placeholder) the closing brace.
  // `plain` gives the text only (defaults of nested fields, used inside another field).
  function parse(inField: boolean): { tpl: string; plain: string } {
    let tpl = "";
    let plain = "";
    const text = (t: string) => {
      tpl += literal(t);
      plain += t;
    };
    while (i < body.length) {
      const c = body[i];
      if (c === "\\" && i + 1 < body.length && "$}\\,|".includes(body[i + 1])) {
        text(body[i + 1]);
        i += 2;
      } else if (c === "}" && inField) {
        return { tpl, plain };
      } else if (c === "$" && isDigit(body[i + 1])) {
        i++;
        tpl += `\${${readWhile(isDigit)}}`;
      } else if (c === "$" && isIdent(body[i + 1], true)) {
        i++;
        const name = readWhile((ch) => isIdent(ch, false));
        if (name in vars) text(vars[name]);
        else tpl += `\${${fieldText(name)}}`;
      } else if (c === "$" && body[i + 1] === "{") {
        const r = placeholder();
        tpl += r.tpl;
        plain += r.plain;
      } else {
        text(c);
        i++;
      }
    }
    return { tpl, plain };
  }

  // At "${": a tab stop, a choice, or a variable.
  function placeholder(): { tpl: string; plain: string } {
    const start = i;
    i += 2;
    if (isDigit(body[i])) {
      const n = readWhile(isDigit);
      if (body[i] === "}") {
        i++;
        return { tpl: `\${${n}}`, plain: "" };
      }
      if (body[i] === ":") {
        i++;
        const inner = parse(true);
        i++; // the closing brace
        return { tpl: `\${${n}:${fieldText(inner.plain)}}`, plain: inner.plain };
      }
      if (body[i] === "|") {
        // ${1|one,two|}: CodeMirror has no choice lists; start with the first.
        i++;
        const choices = readWhile((ch) => ch !== "|");
        i += 2; // "|}"
        const first = choices.split(/(?<!\\),/)[0].replace(/\\(.)/g, "$1");
        return { tpl: `\${${n}:${fieldText(first)}}`, plain: first };
      }
    } else if (isIdent(body[i], true)) {
      const name = readWhile((ch) => isIdent(ch, false));
      if (body[i] === "}") {
        i++;
        return name in vars ? { tpl: literal(vars[name]), plain: vars[name] } : { tpl: `\${${fieldText(name)}}`, plain: name };
      }
      if (body[i] === ":") {
        i++;
        const inner = parse(true);
        i++;
        const v = vars[name] || inner.plain;
        return { tpl: literal(v), plain: v };
      }
      if (body[i] === "/") {
        // ${TM_FILENAME/(.*)/${1:/upcase}/}: transforms aren't supported; use the value.
        let depth = 1;
        while (i < body.length && depth > 0) {
          if (body[i] === "\\") i++;
          else if (body[i] === "{") depth++;
          else if (body[i] === "}") depth--;
          i++;
        }
        const v = vars[name] ?? "";
        return { tpl: literal(v), plain: v };
      }
    }
    // Not something we understand: keep it as text.
    i = start + 1;
    return { tpl: literal("$"), plain: "$" };
  }

  return parse(false).tpl;
}

/** What's in the completion list: VS Code shows the prefix and the snippet's name. */
export function snippetDetail(s: Snippet): string {
  return s.description && s.description !== s.name ? `${s.name}: ${s.description}` : s.name;
}

/** The template for a brand-new user snippet file. */
export function userSnippetTemplate(language: string): string {
  return `// Your ${language} snippets. Each one appears in completion when you type its prefix.
// Tab moves through $1, $2, … and ends at $0. Same format as VS Code's snippets.
{
  // "Print a value": {
  //   "prefix": "pv",
  //   "body": ["print(f\\"{\${1:value}=}\\")$0"],
  //   "description": "Print a value with its name"
  // }
}
`;
}
