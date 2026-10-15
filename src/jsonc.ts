// Surgical edits to JSON-with-comments text (settings.json).
//
// JSON.stringify would throw away the user's comments and layout, so instead
// this parses the text into a tree that remembers where every value starts and
// ends, then splices in just the one value that changed. Used by
// setSettingInText (settings.ts) for everything the Settings screen writes:
// "fontSize", "keybindings" → "palette.files", "languageServers" → "ruff", …

type Node =
  | { kind: "object"; start: number; end: number; members: Member[] }
  | { kind: "array"; start: number; end: number }
  | { kind: "scalar"; start: number; end: number };

interface Member {
  key: string;
  keyStart: number;
  value: Node;
}

/** Parses JSONC into position-annotated nodes. Throws on anything malformed. */
function parse(text: string): Node {
  let i = 0;
  const fail = (what: string): never => {
    const line = text.slice(0, i).split("\n").length;
    throw new Error(`settings.json line ${line}: ${what}`);
  };
  const skip = () => {
    for (;;) {
      while (i < text.length && /\s/.test(text[i])) i++;
      if (text.startsWith("//", i)) {
        while (i < text.length && text[i] !== "\n") i++;
      } else if (text.startsWith("/*", i)) {
        const end = text.indexOf("*/", i + 2);
        i = end === -1 ? text.length : end + 2;
      } else return;
    }
  };
  const string = (): string => {
    const start = i++;
    while (i < text.length && text[i] !== '"') i += text[i] === "\\" ? 2 : 1;
    if (i >= text.length) fail("unterminated string");
    i++;
    return JSON.parse(text.slice(start, i));
  };
  const value = (): Node => {
    skip();
    const start = i;
    const c = text[i];
    if (c === "{") {
      i++;
      const members: Member[] = [];
      for (;;) {
        skip();
        if (text[i] === "}") break;
        if (text[i] !== '"') fail("expected a quoted key");
        const keyStart = i;
        const key = string();
        skip();
        if (text[i] !== ":") fail(`expected ":" after "${key}"`);
        i++;
        members.push({ key, keyStart, value: value() });
        skip();
        if (text[i] === ",") i++;
        else if (text[i] !== "}") fail('expected "," or "}"');
      }
      i++;
      return { kind: "object", start, end: i, members };
    }
    if (c === "[") {
      i++;
      for (;;) {
        skip();
        if (text[i] === "]") break;
        value();
        skip();
        if (text[i] === ",") i++;
        else if (text[i] !== "]") fail('expected "," or "]"');
      }
      i++;
      return { kind: "array", start, end: i };
    }
    if (c === '"') {
      string();
      return { kind: "scalar", start, end: i };
    }
    const m = /^(?:true|false|null|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/.exec(text.slice(i, i + 64));
    if (!m) fail(i >= text.length ? "unexpected end of file" : `unexpected "${text[i]}"`);
    i += m![0].length;
    return { kind: "scalar", start, end: i };
  };
  const root = value();
  skip();
  if (i < text.length) fail("unexpected text after the closing brace");
  return root;
}

/** One-line JSON with a space after commas and colons: `[80, 100]`, `{ "a": 1 }`. */
export function formatJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(formatJson).join(", ")}]`;
  if (typeof v === "object" && v !== null) {
    const entries = Object.entries(v).filter(([, x]) => x !== undefined);
    if (!entries.length) return "{}";
    return `{ ${entries.map(([k, x]) => `${JSON.stringify(k)}: ${formatJson(x)}`).join(", ")} }`;
  }
  return JSON.stringify(v ?? null);
}

const lineStart = (t: string, i: number) => t.lastIndexOf("\n", i - 1) + 1;
function lineEnd(t: string, i: number) {
  const n = t.indexOf("\n", i);
  return n === -1 ? t.length : n;
}
const indentOf = (t: string, i: number) => /^[ \t]*/.exec(t.slice(lineStart(t, i)))![0];
/** The position after `i` once whitespace and comments are skipped. */
function nextToken(t: string, i: number) {
  for (;;) {
    while (i < t.length && /\s/.test(t[i])) i++;
    if (t.startsWith("//", i)) i = lineEnd(t, i);
    else if (t.startsWith("/*", i)) {
      const end = t.indexOf("*/", i + 2);
      i = end === -1 ? t.length : end + 2;
    }
    else return i;
  }
}
/** Same, backwards: the position just after the previous token before `i`. */
function prevToken(t: string, i: number) {
  for (;;) {
    while (i > 0 && /\s/.test(t[i - 1])) i--;
    // Step over a // comment that ends at this line's end.
    const ls = lineStart(t, i);
    const line = t.slice(ls, i);
    const c = commentStart(line);
    if (c !== -1 && line.slice(c).trim() !== "" && ls + c < i) {
      i = ls + c;
      continue;
    }
    return i;
  }
}
/** Where a // comment starts on one line of text, ignoring "//" inside strings. */
function commentStart(line: string) {
  let inStr = false;
  for (let i = 0; i < line.length; i++) {
    if (inStr) {
      if (line[i] === "\\") i++;
      else if (line[i] === '"') inStr = false;
    } else if (line[i] === '"') inStr = true;
    else if (line.startsWith("//", i)) return i;
  }
  return -1;
}

const splice = (t: string, from: number, to: number, insert: string) => t.slice(0, from) + insert + t.slice(to);

/** `"a": { "b": value }` for the rest of a path. */
function build(path: string[], value: unknown): string {
  const [first, ...rest] = path;
  return `${JSON.stringify(first)}: ${rest.length ? `{ ${build(rest, value)} }` : formatJson(value)}`;
}

function insertMember(t: string, obj: Extract<Node, { kind: "object" }>, path: string[], value: unknown): string {
  const member = build(path, value);
  const multiline = t.slice(obj.start, obj.end).includes("\n");
  const last = obj.members[obj.members.length - 1];
  if (!multiline) {
    if (!last) return splice(t, obj.start, obj.end, `{ ${member} }`);
    const after = nextToken(t, last.value.end);
    const hasComma = t[after] === ",";
    return splice(t, last.value.end, hasComma ? after + 1 : last.value.end, `, ${member}`);
  }
  if (!last) {
    // Nothing but comments (the new-file template): add a line under the "{".
    const firstLine = lineEnd(t, obj.start);
    const inner = t.slice(firstLine + 1, obj.end - 1);
    const sample = /^([ \t]*)\S/m.exec(inner);
    const indent = sample ? sample[1] : indentOf(t, obj.start) + "  ";
    return splice(t, firstLine, firstLine, `\n${indent}${member}`);
  }
  // After the last member's line (keeping any comment on it), with a comma after its value.
  const indent = indentOf(t, last.keyStart);
  const after = nextToken(t, last.value.end);
  const hasComma = t[after] === ",";
  const eol = lineEnd(t, hasComma ? after : last.value.end);
  if (eol >= obj.end - 1 && lineStart(t, obj.end - 1) <= last.value.end) {
    // The closing brace shares the last member's line: `"a": 1 }`.
    return splice(t, last.value.end, hasComma ? after + 1 : last.value.end, `,\n${indent}${member}`);
  }
  t = splice(t, eol, eol, `\n${indent}${member}`);
  return hasComma ? t : splice(t, last.value.end, last.value.end, ",");
}

function removeMember(t: string, obj: Extract<Node, { kind: "object" }>, idx: number): string {
  const m = obj.members[idx];
  let from = m.keyStart;
  let to = m.value.end;
  const after = nextToken(t, to);
  let commaBefore = -1;
  if (t[after] === ",") {
    to = after + 1;
    while (t[to] === " " || t[to] === "\t") to++;
  } else if (idx > 0) commaBefore = prevToken(t, from) - 1; // the previous member's comma
  const ls = lineStart(t, from);
  const restOfLine = t.slice(to, lineEnd(t, to));
  if (t.slice(ls, from).trim() === "" && (restOfLine.trim() === "" || restOfLine.trim().startsWith("//"))) {
    // The member had its line to itself (plus maybe a comment): drop the whole line.
    from = ls;
    to = Math.min(lineEnd(t, to) + 1, t.length);
  } else if (commaBefore >= 0 && !t.slice(commaBefore, from).includes("\n")) {
    // Inline: `{ "a": 1, "b": 2 }` → take ", "b": 2" with it.
    from = commaBefore;
    commaBefore = -1;
  }
  t = splice(t, from, to, "");
  if (commaBefore >= 0 && t[commaBefore] === ",") t = splice(t, commaBefore, commaBefore + 1, "");
  if (obj.members.length === 1 && !t.slice(obj.start, obj.end - (to - from)).includes("\n")) {
    // `{  }` → `{}`
    const end = obj.end - (to - from);
    if (t.slice(obj.start + 1, end - 1).trim() === "") t = splice(t, obj.start, end, "{}");
  }
  return t;
}

/**
 * Returns `text` with the value at `path` replaced, added or (for `undefined`)
 * removed, changing nothing else: comments, order and layout are kept. Missing
 * parent objects are created; a parent that isn't an object (e.g. `"ruff": null`
 * when setting "ruff" → "command") is replaced. Throws if the text isn't valid JSONC.
 */
export function setJsoncValue(text: string, path: string[], value: unknown): string {
  if (!path.length) throw new Error("empty settings path");
  let node = parse(text);
  for (let depth = 0; ; depth++) {
    if (node.kind !== "object") {
      if (value === undefined) return text;
      return splice(text, node.start, node.end, `{ ${build(path.slice(depth), value)} }`);
    }
    const key = path[depth];
    // JSON.parse keeps the last of duplicate keys, so that's the one that counts.
    let idx = -1;
    node.members.forEach((m, i) => m.key === key && (idx = i));
    if (idx === -1) return value === undefined ? text : insertMember(text, node, path.slice(depth), value);
    const member = node.members[idx];
    if (depth === path.length - 1) {
      if (value !== undefined) return splice(text, member.value.start, member.value.end, formatJson(value));
      // Remove it, then any earlier duplicate (re-parsing, since positions moved).
      text = setJsoncValue(removeMember(text, node, idx), path, undefined);
      // A parent left empty goes too ("terminal": {} means the same as no "terminal").
      const parent = path.slice(0, -1);
      if (parent.length && isEmptyObject(text, parent)) text = setJsoncValue(text, parent, undefined);
      return text;
    }
    node = member.value;
  }
}

function find(text: string, path: string[]): Node | undefined {
  let node: Node | undefined = parse(text);
  for (const key of path) {
    if (node.kind !== "object") return undefined;
    node = [...node.members].reverse().find((x) => x.key === key)?.value;
    if (!node) return undefined;
  }
  return node;
}

/** `{}` with nothing inside, not even a comment. */
function isEmptyObject(text: string, path: string[]) {
  const n = find(text, path);
  return n?.kind === "object" && !n.members.length && text.slice(n.start + 1, n.end - 1).trim() === "";
}

/** Whether `path` is set in JSONC text (the Settings screen's "modified" check). */
export function hasJsoncValue(text: string, path: string[]): boolean {
  return find(text, path) !== undefined;
}
