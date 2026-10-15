// Markdown for Claude's answers: headings, paragraphs, bullet and numbered
// lists, fenced code, inline `code`, **bold**, *italic* and [links](url).
// src/lsp/markdown.ts covers hover docs; answers need lists and headings too.
//
// Two steps: parseMarkdown() turns text into plain data (tested in
// claude.test.ts), and renderMarkdown() builds DOM nodes from it with
// textContent only, never innerHTML, so nothing the model writes becomes HTML.
// It's re-run on every streamed chunk, so it accepts half-finished input (an
// unclosed code fence renders as code so far).

export type Inline = { kind: "text" | "code" | "bold" | "italic"; text: string } | { kind: "link"; text: string; url: string };

export type Block =
  | { kind: "heading"; level: number; inlines: Inline[] }
  | { kind: "para"; inlines: Inline[] }
  | { kind: "list"; ordered: boolean; items: Inline[][] }
  | { kind: "code"; lang: string; text: string };

export function parseInline(s: string): Inline[] {
  const out: Inline[] = [];
  const re = /(`+)([\s\S]*?)\1|\*\*([^*]+)\*\*|__([^_]+)__|\*([^*\s][^*]*)\*|\[([^\]]+)\]\(([^)\s]+)\)/g;
  let last = 0;
  for (const m of s.matchAll(re)) {
    if (m.index! > last) out.push({ kind: "text", text: s.slice(last, m.index) });
    if (m[1]) out.push({ kind: "code", text: m[2].trim() });
    else if (m[3] ?? m[4]) out.push({ kind: "bold", text: m[3] ?? m[4] });
    else if (m[5]) out.push({ kind: "italic", text: m[5] });
    else out.push({ kind: "link", text: m[6], url: m[7] });
    last = m.index! + m[0].length;
  }
  if (last < s.length) out.push({ kind: "text", text: s.slice(last) });
  return out;
}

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
    const h = /^(#{1,6})\s+(.*)$/.exec(line);
    if (h) {
      flush();
      blocks.push({ kind: "heading", level: h[1].length, inlines: parseInline(h[2].replace(/\s+#+\s*$/, "")) });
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
    if (!line.trim() || /^\s*(-{3,}|\*{3,})\s*$/.test(line)) flush();
    else para.push(line);
  }
  flush();
  return blocks;
}

function inlineNodes(parent: HTMLElement, inlines: Inline[]) {
  for (const n of inlines) {
    if (n.kind === "text") parent.appendChild(document.createTextNode(n.text));
    else if (n.kind === "link") {
      // Shown as text plus its URL; nothing in a model answer navigates the IDE window.
      const span = document.createElement("span");
      span.className = "md-link";
      span.textContent = n.text;
      span.title = n.url;
      parent.appendChild(span);
    } else {
      const el = document.createElement(n.kind === "code" ? "code" : n.kind === "bold" ? "strong" : "em");
      el.textContent = n.text;
      parent.appendChild(el);
    }
  }
}

export function renderMarkdown(md: string, className = "claude-md"): HTMLElement {
  const root = document.createElement("div");
  root.className = className;
  for (const b of parseMarkdown(md)) {
    if (b.kind === "code") {
      const pre = document.createElement("pre");
      pre.textContent = b.text;
      root.appendChild(pre);
    } else if (b.kind === "list") {
      const list = document.createElement(b.ordered ? "ol" : "ul");
      for (const item of b.items) {
        const li = document.createElement("li");
        inlineNodes(li, item);
        list.appendChild(li);
      }
      root.appendChild(list);
    } else {
      const el = document.createElement(b.kind === "heading" ? "h4" : "p");
      inlineNodes(el, b.inlines);
      root.appendChild(el);
    }
  }
  return root;
}
