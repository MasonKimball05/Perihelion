// "Locate in code": from an element picked in the Preview to the template or
// component line that most likely produced it. Pure functions, unit-tested in
// preview.test.ts; index.tsx runs the search (Rust, templates only) between
// buildTerms() and rank().
//
// The idea: turn what the browser knows about the element (id, classes,
// attributes, text, the heading above it, its ancestors) into search terms,
// find every template line containing any of them in ONE regex search, then
// score each line by which terms it (and its neighbours) contain. Rare terms
// count more than common ones: "btn-primary" in twelve templates says less
// than "post-actions" in one.

export interface SourceHint {
  kind: "react" | "react-stack" | "svelte" | "vue" | "attr";
  file: string;
  line: number;
  column: number;
  /** True when the line is the element's own (not approximate). */
  exact: boolean;
}

/** What the injected inspector sends for a picked element (see preview_inspector.js). */
export interface PickedElement {
  tag: string;
  id: string;
  classes: string[];
  attrs: Record<string, string>;
  text: string;
  ownText: string;
  nearby: string[];
  ancestors: { tag: string; id: string; classes: string[] }[];
  sources: SourceHint[];
  startTag: string;
  selector: string;
  url: string;
}

export interface Term {
  /** Regex source, valid in both Rust's regex crate and JavaScript. */
  re: string;
  weight: number;
  /** Primary terms describe the element itself; the others are context around it. */
  primary: boolean;
  /** Scaled down when the term appears in many files. */
  rarity: boolean;
  label: string;
}

export interface Hit {
  path: string;
  line: number;
  text: string;
}

export interface Candidate {
  path: string;
  line: number;
  score: number;
  text: string;
  /** Which terms matched, for the matches list. */
  reasons: string[];
}

/** Escapes regex metacharacters (the same set means the same thing in Rust and JS). */
export const escapeRe = (s: string) => s.replace(/[\\^$.|?*+()[\]{}-]/g, "\\$&");

/** Text as a pattern: any run of whitespace may be any whitespace (templates wrap lines). */
const textRe = (s: string) => escapeRe(s.trim()).replace(/\s+/g, "\\s+");

/** attr="value", attr='value', attr={"value"} or attr={`value`}. */
const attrRe = (name: string, value: string) => `\\b${escapeRe(name)}\\s*=\\s*\\{?\\s*["'\`]${escapeRe(value)}["'\`]`;

/** A whole class token inside a class list (\b would split "btn-primary" at the dash). */
const classRe = (c: string) => `(?:^|[\\s"'\`])${escapeRe(c)}(?:$|[\\s"'\`])`;

/**
 * Class names a build tool generated (CSS modules, styled-components,
 * emotion): they never appear in source as written.
 */
export function looksGenerated(c: string): boolean {
  if (/^(css|sc|jsx|emotion)-[\w-]{4,}$/.test(c)) return true;
  // CSS modules: Button_btn__x7Ab2, _btn_1x2y3. A hash has a digit or mixed case; BEM's card__title doesn't.
  const hash = /_{1,3}([A-Za-z0-9-]{5,8})$/.exec(c)?.[1];
  return !!hash && (/\d/.test(hash) || (/[a-z]/.test(hash) && /[A-Z]/.test(hash)));
}

const ATTR_WEIGHT: Record<string, number> = {
  name: 7,
  placeholder: 8,
  "aria-label": 7,
  title: 6,
  alt: 6,
  action: 5,
  href: 5,
  src: 4,
  for: 5,
  value: 4,
  role: 3,
  type: 1.5,
  method: 1,
};

/** Pieces of text worth searching for when the full text has dynamic parts. */
function textChunks(text: string): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  const out: string[] = [];
  if (words.length > 5) out.push(words.slice(0, 4).join(" "));
  // The longest run without digits ("3 comments" → "comments"): numbers are usually {{ variables }}.
  const runs = text.split(/[^\p{L}\s'’-]+/u).map((r) => r.trim()).filter((r) => r.length >= 4 && r !== text);
  runs.sort((a, b) => b.length - a.length);
  if (runs[0] && !out.includes(runs[0])) out.push(runs[0]);
  return out;
}

export function buildTerms(el: PickedElement): Term[] {
  const terms: Term[] = [];
  const add = (t: Term) => {
    if (!terms.some((x) => x.re === t.re)) terms.push(t);
  };
  if (el.id) {
    add({ re: attrRe("id", el.id), weight: 14, primary: true, rarity: false, label: `id="${el.id}"` });
    // id="post-42" is usually id="post-{{ post.pk }}" in the template.
    const stem = /^(.*?[-_])\d+$/.exec(el.id)?.[1];
    if (stem && stem.length >= 3) {
      add({ re: `\\bid\\s*=\\s*\\{?\\s*["'\`]${escapeRe(stem)}`, weight: 7, primary: true, rarity: true, label: `id="${stem}…"` });
    }
  }
  for (const [name, value] of Object.entries(el.attrs)) {
    const v = value.trim();
    if (!v || v.length > 100 || name === "class" || name === "id" || name === "style") continue;
    const w = name.startsWith("data-") ? 7 : ATTR_WEIGHT[name];
    if (!w) continue;
    add({ re: attrRe(name, v), weight: w, primary: true, rarity: w < 5, label: `${name}="${v}"` });
  }
  const classes = el.classes.filter((c) => c.length > 1 && !looksGenerated(c));
  for (const c of classes.slice(0, 8)) add({ re: classRe(c), weight: 5, primary: true, rarity: true, label: `.${c}` });
  if (classes.length >= 2) {
    add({ re: escapeRe(el.classes.join(" ")), weight: 4, primary: true, rarity: true, label: `class="${el.classes.join(" ")}"` });
  }
  const text = (el.ownText.length >= 3 ? el.ownText : el.text).trim();
  if (text.length >= 2 && text.length <= 120) {
    add({ re: textRe(text), weight: text.length >= 12 ? 12 : 9, primary: true, rarity: true, label: `"${text}"` });
    for (const chunk of textChunks(text)) add({ re: textRe(chunk), weight: 4, primary: true, rarity: true, label: `"${chunk}…"` });
  }
  for (const n of el.nearby.slice(0, 4)) {
    if (n !== text && n.length <= 100) add({ re: textRe(n), weight: 3, primary: false, rarity: true, label: `near "${n}"` });
  }
  for (const a of el.ancestors.slice(0, 4)) {
    if (a.id) add({ re: attrRe("id", a.id), weight: 3, primary: false, rarity: false, label: `inside #${a.id}` });
    for (const c of a.classes.filter((c) => !looksGenerated(c)).slice(0, 2)) {
      add({ re: classRe(c), weight: 1.5, primary: false, rarity: true, label: `inside .${c}` });
    }
  }
  return terms.slice(0, 40);
}

/** One regex for the Rust search: a line containing any term is a hit. */
export const searchPattern = (terms: Term[]) => terms.map((t) => `(?:${t.re})`).join("|");

const CLUSTER = 4; // an element's attributes and text may span a few lines
const CONTEXT = 40; // how far a heading or ancestor may be from the element

export function rank(el: PickedElement, terms: Term[], hits: Hit[], limit = 20): Candidate[] {
  const res = terms.map((t) => new RegExp(t.re));
  const tagRe = new RegExp(`<${escapeRe(el.tag)}\\b`, "i");
  // file → line → [indexes of the terms on that line]
  const files = new Map<string, Map<number, number[]>>();
  const texts = new Map<string, string>();
  const filesWith = terms.map(() => new Set<string>());
  for (const h of hits) {
    const matched = res.flatMap((re, i) => (re.test(h.text) ? [i] : []));
    if (!matched.length) continue;
    if (!files.has(h.path)) files.set(h.path, new Map());
    files.get(h.path)!.set(h.line, matched);
    texts.set(`${h.path}:${h.line}`, h.text);
    for (const i of matched) filesWith[i].add(h.path);
  }
  const value = (i: number) => terms[i].weight * (terms[i].rarity ? 1 / Math.sqrt(Math.max(1, filesWith[i].size)) : 1);

  const out: Candidate[] = [];
  for (const [path, lines] of files) {
    for (const [line, here] of lines) {
      if (!here.some((i) => terms[i].primary)) continue;
      let score = 0;
      const reasons: string[] = [];
      const counted = new Set<number>();
      for (const i of here) {
        if (!terms[i].primary) continue;
        score += value(i);
        counted.add(i);
        reasons.push(terms[i].label);
      }
      // The rest of the element on nearby lines, then context further away.
      const best = new Map<number, number>();
      for (const [other, ids] of lines) {
        const d = Math.abs(other - line);
        if (other === line) continue;
        for (const i of ids) {
          if (counted.has(i)) continue;
          let v = 0;
          if (terms[i].primary) v = d <= CLUSTER ? value(i) * 0.5 : 0;
          else v = d <= CONTEXT ? value(i) * (1 - d / (CONTEXT + 10)) : value(i) * 0.2;
          if (v > (best.get(i) ?? 0)) best.set(i, v);
        }
      }
      for (const [i, v] of best) {
        score += v;
        if (v >= 0.5) reasons.push(terms[i].label);
      }
      const text = texts.get(`${path}:${line}`) ?? "";
      if (tagRe.test(text)) score += 1.5;
      out.push({ path, line, score: Math.round(score * 100) / 100, text, reasons });
    }
  }
  out.sort((a, b) => b.score - a.score || a.path.localeCompare(b.path) || a.line - b.line);
  // One entry per spot: lines of the same element (a few lines apart) collapse into the best one.
  const kept: Candidate[] = [];
  for (const c of out) {
    if (kept.some((k) => k.path === c.path && Math.abs(k.line - c.line) <= CLUSTER)) continue;
    kept.push(c);
    if (kept.length >= limit) break;
  }
  return kept;
}

/**
 * A source location from a dev build (React's _debugSource, Svelte's
 * __svelte_meta, a data-source attribute) → a workspace-relative path.
 * Handles absolute paths inside the workspace, dev-server URLs
 * (http://localhost:5173/src/App.tsx?t=123) and webpack-internal:///./src/x.tsx.
 * Returns null for files outside the workspace.
 */
export function resolveSourceFile(file: string, root: string): string | null {
  let f = file.trim();
  if (!f) return null;
  if (/^webpack-internal:\/\/\//.test(f)) f = f.replace(/^webpack-internal:\/\/\/(\([^)]*\)\/)?/, "");
  else if (/^https?:\/\//.test(f)) {
    try {
      f = decodeURIComponent(new URL(f).pathname);
    } catch {
      return null;
    }
    if (f.startsWith("/@fs/")) f = f.slice(4); // Vite serving a file outside its root
    else f = f.replace(/^\/+/, "");
  } else if (f.startsWith("file://")) f = decodeURIComponent(f.slice(7));
  f = f.replace(/[?#].*$/, "");
  if (f.startsWith("/")) return f.startsWith(root + "/") ? f.slice(root.length + 1) : null;
  f = f.replace(/^\.\//, "");
  if (!f || f.split("/").includes("..") || f.includes("node_modules/")) return null;
  return f;
}
