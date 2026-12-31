// .editorconfig files (https://editorconfig.org): what a project says about its
// indentation, line endings and the ends of lines. Pure (editorconfig.test.ts);
// fileIndent.ts reads the files and puts the answers to use.

export interface EditorConfigFile {
  /** The folder it's in, without a "/" at the end. */
  dir: string;
  root: boolean;
  sections: { glob: string; props: Record<string, string> }[];
}

/** What applies to one file; anything not said is left out. */
export interface FileStyle {
  insertSpaces?: boolean;
  tabSize?: number;
  trimTrailingWhitespace?: boolean;
  insertFinalNewline?: boolean;
  lineEnding?: "\n" | "\r\n";
}

export function parseEditorConfig(text: string, dir: string): EditorConfigFile {
  const file: EditorConfigFile = { dir, root: false, sections: [] };
  let props: Record<string, string> | null = null;
  for (const raw of text.replace(/^\uFEFF/, "").split(/\r\n?|\n/)) {
    const line = raw.trim();
    if (!line || line[0] === "#" || line[0] === ";") continue;
    const head = /^\[(.+)\]$/.exec(line);
    if (head) {
      props = {};
      file.sections.push({ glob: head[1], props });
      continue;
    }
    const eq = line.indexOf("=");
    if (eq < 1) continue;
    const key = line.slice(0, eq).trim().toLowerCase();
    const value = line.slice(eq + 1).replace(/\s[#;].*$/, "").trim().toLowerCase();
    if (props) props[key] = value;
    else if (key === "root") file.root = value === "true";
  }
  return file;
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The end of the {…} or […] opened at `i`, or -1 when it never closes. */
function closing(glob: string, i: number): number {
  const [open, close] = glob[i] === "{" ? ["{", "}"] : ["[", "]"];
  let depth = 0;
  for (let j = i; j < glob.length; j++) {
    if (glob[j] === "\\") j++;
    else if (glob[j] === open) depth++;
    else if (glob[j] === close && --depth === 0) return j;
  }
  return -1;
}

/** "a,{b,c},d" → ["a", "{b,c}", "d"]. */
function alternatives(inside: string): string[] {
  const out = [""];
  let depth = 0;
  for (let i = 0; i < inside.length; i++) {
    const c = inside[i];
    if (c === "\\") out[out.length - 1] += c + (inside[++i] ?? "");
    else if (c === "," && depth === 0) out.push("");
    else {
      if (c === "{") depth++;
      if (c === "}") depth--;
      out[out.length - 1] += c;
    }
  }
  return out;
}

function pattern(glob: string, numbers: [number, number][]): string {
  let out = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === "\\") out += escape(glob[++i] ?? "\\");
    else if (c === "*") {
      if (glob[i + 1] !== "*") out += "[^/]*";
      else {
        i++;
        out += ".*";
      }
    } else if (c === "?") out += "[^/]";
    else if (c === "[") {
      const end = closing(glob, i);
      const inside = end > 0 ? glob.slice(i + 1, end) : "";
      if (!inside || inside.includes("/")) out += "\\[";
      else {
        const not = inside[0] === "!" || inside[0] === "^";
        out += `[${not ? "^" : ""}${inside.slice(not ? 1 : 0).replace(/[\\[\]^]/g, "\\$&")}]`;
        i = end;
      }
    } else if (c === "{") {
      const end = closing(glob, i);
      const inside = end > 0 ? glob.slice(i + 1, end) : "";
      const range = /^([+-]?\d+)\.\.([+-]?\d+)$/.exec(inside);
      const parts = alternatives(inside);
      if (range) {
        numbers.push([Number(range[1]), Number(range[2])]);
        out += "([+-]?\\d+)";
      } else if (end > 0 && parts.length > 1) out += `(?:${parts.map((p) => pattern(p, numbers)).join("|")})`;
      else if (end > 0) out += `\\{${pattern(inside, numbers)}\\}`; // {one} means itself
      else out += "\\{";
      if (end > 0) i = end;
    } else out += escape(c);
  }
  return out;
}

/** Whether a section's name covers a file, given by its path from the .editorconfig's folder. */
export function globMatches(glob: string, path: string): boolean {
  const numbers: [number, number][] = [];
  // Without a "/" it's about the name, in any folder below.
  const anywhere = !glob.includes("/");
  try {
    const m = new RegExp(`^${anywhere ? "(?:.*/)?" : ""}${pattern(glob.replace(/^\//, ""), numbers).replace(/^\.\*\//, "(?:.*/)?")}$`).exec(path);
    return !!m && numbers.every(([a, b], i) => m[i + 1] === undefined || (Number(m[i + 1]) >= Math.min(a, b) && Number(m[i + 1]) <= Math.max(a, b)));
  } catch {
    return false;
  }
}

/** What the .editorconfig files above `path` say about it. `files` is nearest first, up to the first with root = true. */
export function styleFor(files: EditorConfigFile[], path: string): FileStyle {
  const p: Record<string, string> = {};
  // The nearest file wins, and within a file the last section that fits.
  for (const f of [...files].reverse())
    for (const s of f.sections) if (path.startsWith(f.dir + "/") && globMatches(s.glob, path.slice(f.dir.length + 1))) Object.assign(p, s.props);
  const out: FileStyle = {};
  const size = (v: string | undefined) => (v && /^\d+$/.test(v) && Number(v) >= 1 && Number(v) <= 16 ? Number(v) : undefined);
  const yes = (v: string | undefined) => (v === "true" ? true : v === "false" ? false : undefined);
  if (p.indent_style === "tab") out.insertSpaces = false;
  if (p.indent_style === "space") out.insertSpaces = true;
  const width = (out.insertSpaces === false ? size(p.tab_width) : undefined) ?? size(p.indent_size) ?? size(p.tab_width);
  if (width) out.tabSize = width;
  const trim = yes(p.trim_trailing_whitespace);
  if (trim !== undefined) out.trimTrailingWhitespace = trim;
  const final = yes(p.insert_final_newline);
  if (final !== undefined) out.insertFinalNewline = final;
  if (p.end_of_line === "lf") out.lineEnding = "\n";
  if (p.end_of_line === "crlf") out.lineEnding = "\r\n";
  return out;
}

/** The text as it should be saved: line ends trimmed (`trim` is your own setting) and a last line that ends. */
export function asProjectWants(text: string, style: FileStyle, trim: boolean): string {
  let out = text;
  if (style.trimTrailingWhitespace ?? trim) out = out.replace(/[ \t]+$/gm, "");
  if (style.insertFinalNewline && out && !out.endsWith("\n")) out += "\n";
  return out;
}
