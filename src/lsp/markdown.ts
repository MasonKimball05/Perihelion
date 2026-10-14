// Just enough Markdown for hover docs and completion info: fenced code
// blocks, inline `code`, paragraphs. Built with DOM nodes and textContent
// (never innerHTML), so text from a language server can't inject HTML.

export function renderMarkdown(md: string): HTMLElement {
  const root = document.createElement("div");
  root.className = "lsp-doc";
  const parts = md.split(/```(\w*)\n?([\s\S]*?)```/g);
  // split with two capture groups yields [text, lang, code, text, lang, code, ...]
  for (let i = 0; i < parts.length; i += 3) {
    for (const para of parts[i].split(/\n{2,}/)) {
      const text = para.trim();
      if (!text || /^-{3,}$/.test(text)) continue;
      const p = document.createElement("p");
      text.split(/(`[^`]+`)/g).forEach((chunk) => {
        if (chunk.startsWith("`") && chunk.endsWith("`") && chunk.length > 1) {
          const c = document.createElement("code");
          c.textContent = chunk.slice(1, -1);
          p.appendChild(c);
        } else {
          p.appendChild(document.createTextNode(chunk.replace(/\\([_*\\`])/g, "$1")));
        }
      });
      root.appendChild(p);
    }
    if (i + 2 < parts.length) {
      const pre = document.createElement("pre");
      pre.textContent = parts[i + 2].replace(/\n$/, "");
      root.appendChild(pre);
    }
  }
  return root;
}
