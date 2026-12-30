// Markdown for Claude's answers and the Markdown preview: headings,
// paragraphs, bullet and numbered lists, fenced code, > quotes, --- rules,
// tables, inline `code`, **bold**, *italic*, [links](url) and ![images](src).
// src/lsp/markdown.ts covers hover docs; answers need lists and headings too.
//
// Two steps: parseMarkdown() turns text into plain data (tested in
// claude.test.ts), and renderMarkdown() builds DOM nodes from it with
// textContent only, never innerHTML, so nothing the model (or a file) writes
// becomes HTML.
// It's re-run on every streamed chunk, so it accepts half-finished input (an
// unclosed code fence renders as code so far).

export type Inline = { kind: "text" | "code" | "bold" | "italic"; text: string } | { kind: "link" | "image"; text: string; url: string };

export type Align = "left" | "center" | "right" | null;

export type Block =
  | { kind: "heading"; level: number; inlines: Inline[] }
  | { kind: "para"; inlines: Inline[] }
  | { kind: "list"; ordered: boolean; items: Inline[][] }
  | { kind: "code"; lang: string; text: string }
  | { kind: "quote"; blocks: Block[] }
  | { kind: "rule" }
  | { kind: "table"; align: Align[]; head: Inline[][]; rows: Inline[][][] };

// A link's text may itself be an image (a README badge: [![build](badge.svg)](ci-url)).
const IMAGE = String.raw`!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)`;
const LINK = String.raw`\[((?:!\[[^\]]*\]\([^)\s]*\)|[^\]])+)\]\(([^)\s]+)(?:\s+"[^"]*")?\)`;
const INLINE = new RegExp(String.raw`(\`+)([\s\S]*?)\1|\*\*([^*]+)\*\*|__([^_]+)__|\*([^*\s][^*]*)\*|${IMAGE}|${LINK}`, "g");
const IMAGES = new RegExp(IMAGE, "g");

export function parseInline(s: string): Inline[] {
  const out: Inline[] = [];
  let last = 0;
  for (const m of s.matchAll(INLINE)) {
    if (m.index! > last) out.push({ kind: "text", text: s.slice(last, m.index) });
    if (m[1]) out.push({ kind: "code", text: m[2].trim() });
    else if (m[3] ?? m[4]) out.push({ kind: "bold", text: m[3] ?? m[4] });
    else if (m[5]) out.push({ kind: "italic", text: m[5] });
    else if (m[7]) out.push({ kind: "image", text: m[6], url: m[7] });
    else out.push({ kind: "link", text: m[8].replace(IMAGES, "$1"), url: m[9] });
    last = m.index! + m[0].length;
  }
  if (last < s.length) out.push({ kind: "text", text: s.slice(last) });
  return out;
}

/** A table row's cells: outer pipes dropped, split on the rest, "\|" kept as a pipe. */
function cells(line: string): string[] {
  let t = line.trim();
  if (t.startsWith("|")) t = t.slice(1);
  if (t.endsWith("|") && !t.endsWith("\\|")) t = t.slice(0, -1);
  const out = [""];
  for (let i = 0; i < t.length; i++) {
    if (t[i] === "\\" && t[i + 1] === "|") out[out.length - 1] += t[++i];
    else if (t[i] === "|") out.push("");
    else out[out.length - 1] += t[i];
  }
  return out.map((c) => c.trim());
}

const TABLE_SEP = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;
const isTableStart = (line: string, next: string | undefined) => line.includes("|") && next !== undefined && next.includes("|") && TABLE_SEP.test(next);

export function parseMarkdown(md: string): Block[] {
  const blocks: Block[] = [];
  const lines = md.replace(/\r\n?/g, "\n").split("\n");
  let para: string[] = [];
  const flush = () => {
    if (para.length) blocks.push({ kind: "para", inlines: parseInline(para.join("\n")) });
    para = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const open = /^\s*(`{3,}|~{3,})\s*([\w+-]*)/.exec(line);
    if (open) {
      flush();
      const code: string[] = [];
      for (i++; i < lines.length && !lines[i].trim().startsWith(open[1]); i++) code.push(lines[i]);
      blocks.push({ kind: "code", lang: open[2], text: code.join("\n") });
      continue;
    }
    if (/^\s{0,3}>/.test(line)) {
      flush();
      const quoted: string[] = [];
      for (; i < lines.length && /^\s{0,3}>/.test(lines[i]); i++) quoted.push(lines[i].replace(/^\s*> ?/, ""));
      i--;
      blocks.push({ kind: "quote", blocks: parseMarkdown(quoted.join("\n")) });
      continue;
    }
    const h = /^(#{1,6})\s+(.*)$/.exec(line);
    if (h) {
      flush();
      blocks.push({ kind: "heading", level: h[1].length, inlines: parseInline(h[2].replace(/\s+#+\s*$/, "")) });
      continue;
    }
    if (isTableStart(line, lines[i + 1])) {
      flush();
      const head = cells(line);
      const align = cells(lines[i + 1]).map((c): Align => (c.endsWith(":") ? (c.startsWith(":") ? "center" : "right") : c.startsWith(":") ? "left" : null));
      const rows: Inline[][][] = [];
      for (i += 2; i < lines.length && lines[i].trim() && lines[i].includes("|"); i++) {
        const row = cells(lines[i]);
        rows.push(head.map((_, k) => parseInline(row[k] ?? "")));
      }
      i--;
      blocks.push({ kind: "table", align: head.map((_, k) => align[k] ?? null), head: head.map(parseInline), rows });
      continue;
    }
    const item = /^\s*([-*+]|\d+[.)])\s+(.*)$/.exec(line);
    if (item) {
      flush();
      const ordered = /\d/.test(item[1]);
      const prev = blocks[blocks.length - 1];
      const list = prev?.kind === "list" && prev.ordered === ordered && lines[i - 1]?.trim() !== "" ? prev : null;
      if (list) list.items.push(parseInline(item[2]));
      else blocks.push({ kind: "list", ordered, items: [parseInline(item[2])] });
      continue;
    }
    // An indented line right after a list item continues that item.
    const prev = blocks[blocks.length - 1];
    if (!para.length && prev?.kind === "list" && /^\s{2,}\S/.test(line)) {
      const items = prev.items;
      items[items.length - 1] = [...items[items.length - 1], { kind: "text", text: " " }, ...parseInline(line.trim())];
      continue;
    }
    if (/^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(line)) {
      flush();
      blocks.push({ kind: "rule" });
    } else if (!line.trim()) flush();
    else para.push(line);
  }
  flush();
  return blocks;
}

export interface RenderOptions {
  /**
   * For documents: real h1–h6, each with this as its data-anchor (what a
   * "#anchor" link scrolls to; not an id, which could clash with Perihelion's own).
   * Without it every heading is a small h4, which suits a chat answer.
   */
  headingAnchor?: (text: string) => string;
  /**
   * Links and images become <a data-href> elements (never an href, so the
   * webview can't follow one by itself); the caller handles their clicks.
   * Without it they're text with the URL as a tooltip.
   */
  clickableLinks?: boolean;
}

const plainText = (inlines: Inline[]) => inlines.map((n) => n.text).join("");

function inlineNodes(parent: HTMLElement, inlines: Inline[], opts: RenderOptions) {
  for (const n of inlines) {
    if (n.kind === "text") parent.appendChild(document.createTextNode(n.text));
    else if (n.kind === "link" || n.kind === "image") {
      // Shown as text plus its URL unless the caller handles clicks; nothing in a
      // model answer navigates the IDE window. Images show their alt text: the
      // page's security policy doesn't load remote or local images.
      const el = document.createElement(opts.clickableLinks ? "a" : "span");
      el.className = n.kind === "link" ? "md-link" : "md-image";
      el.textContent = n.text || n.url;
      el.title = n.url;
      if (opts.clickableLinks) el.dataset.href = n.url;
      parent.appendChild(el);
    } else {
      const el = document.createElement(n.kind === "code" ? "code" : n.kind === "bold" ? "strong" : "em");
      el.textContent = n.text;
      parent.appendChild(el);
    }
  }
}

function renderBlocks(parent: HTMLElement, blocks: Block[], opts: RenderOptions) {
  for (const b of blocks) {
    if (b.kind === "code") {
      const pre = document.createElement("pre");
      pre.textContent = b.text;
      parent.appendChild(pre);
    } else if (b.kind === "list") {
      const list = document.createElement(b.ordered ? "ol" : "ul");
      for (const item of b.items) {
        const li = document.createElement("li");
        inlineNodes(li, item, opts);
        list.appendChild(li);
      }
      parent.appendChild(list);
    } else if (b.kind === "quote") {
      const quote = document.createElement("blockquote");
      renderBlocks(quote, b.blocks, opts);
      parent.appendChild(quote);
    } else if (b.kind === "rule") {
      parent.appendChild(document.createElement("hr"));
    } else if (b.kind === "table") {
      // Wrapped so a wide table scrolls sideways instead of widening the page.
      const wrap = document.createElement("div");
      wrap.className = "md-table";
      const table = document.createElement("table");
      const row = (cellsOf: Inline[][], tag: "th" | "td") => {
        const tr = document.createElement("tr");
        cellsOf.forEach((c, k) => {
          const cell = document.createElement(tag);
          if (b.align[k]) cell.style.textAlign = b.align[k];
          inlineNodes(cell, c, opts);
          tr.appendChild(cell);
        });
        return tr;
      };
      table.createTHead().appendChild(row(b.head, "th"));
      const body = table.createTBody();
      for (const r of b.rows) body.appendChild(row(r, "td"));
      wrap.appendChild(table);
      parent.appendChild(wrap);
    } else if (b.kind === "heading" && opts.headingAnchor) {
      const el = document.createElement(`h${b.level}`);
      el.dataset.anchor = opts.headingAnchor(plainText(b.inlines));
      inlineNodes(el, b.inlines, opts);
      parent.appendChild(el);
    } else {
      const el = document.createElement(b.kind === "heading" ? "h4" : "p");
      inlineNodes(el, b.inlines, opts);
      parent.appendChild(el);
    }
  }
}

export function renderMarkdown(md: string, className = "claude-md", opts: RenderOptions = {}): HTMLElement {
  const root = document.createElement("div");
  root.className = className;
  renderBlocks(root, parseMarkdown(md), opts);
  return root;
}
