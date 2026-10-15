// The quick Explain popover: a card next to the selection that streams a
// short answer from `claude -p` (read-only tools, the quick model). It
// doesn't need the Claude panel, and it doesn't touch that conversation.

import type { EditorView } from "@codemirror/view";
import { ask, type QuickRun } from "./cli";
import { renderMarkdown } from "./markdown";
import { buildPrompt, lineLabel, quickExplainPrompt, type CodeContext } from "./prompts";
import { StreamParser } from "./stream";
import { send } from "./session";
import { showClaude } from "./panel";

let current: { el: HTMLElement; run: QuickRun | null; off: () => void } | null = null;

export function closeExplain() {
  if (!current) return;
  current.run?.cancel();
  current.off();
  current.el.remove();
  current = null;
}

export async function quickExplain(view: EditorView, ctx: CodeContext) {
  closeExplain();
  const el = document.createElement("div");
  el.className = "claude-popover";
  el.setAttribute("role", "dialog");
  el.setAttribute("aria-label", "Claude explanation");

  const head = document.createElement("div");
  head.className = "claude-popover-head";
  const title = document.createElement("span");
  title.className = "claude-popover-title";
  title.textContent = `Explain · ${ctx.path.slice(ctx.path.lastIndexOf("/") + 1)} ${lineLabel(ctx.fromLine, ctx.toLine)}`;
  const closeBtn = document.createElement("button");
  closeBtn.className = "icon-btn";
  closeBtn.title = "Close (Esc)";
  closeBtn.textContent = "×";
  closeBtn.onclick = closeExplain;
  head.append(title, closeBtn);

  const body = document.createElement("div");
  body.className = "claude-popover-body";
  const status = document.createElement("div");
  status.className = "claude-popover-status";
  status.textContent = "Asking Claude…";
  body.appendChild(status);

  const foot = document.createElement("div");
  foot.className = "claude-popover-foot";
  const meta = document.createElement("span");
  meta.className = "claude-popover-meta";
  const more = document.createElement("button");
  more.className = "link";
  more.textContent = "Continue in Claude panel";
  more.onclick = () => {
    closeExplain();
    showClaude();
    send(buildPrompt("explain", ctx), true).catch(() => {});
  };
  foot.append(meta, more);
  el.append(head, body, foot);
  document.body.appendChild(el);

  // Below the selection's last line (above it if there's no room).
  const sel = view.state.selection.main;
  const anchor = view.coordsAtPos(sel.empty ? sel.head : sel.to) ?? view.coordsAtPos(sel.from);
  const place = () => {
    const r = el.getBoundingClientRect();
    const a = anchor ?? { left: 100, bottom: 100, top: 100 };
    const below = a.bottom + 6;
    const top = below + r.height > innerHeight - 8 ? Math.max(8, a.top - r.height - 6) : below;
    el.style.left = `${Math.max(8, Math.min(a.left, innerWidth - r.width - 8))}px`;
    el.style.top = `${top}px`;
  };
  place();

  const onKey = (e: KeyboardEvent) => e.key === "Escape" && closeExplain();
  const onDown = (e: MouseEvent) => !el.contains(e.target as Node) && closeExplain();
  window.addEventListener("keydown", onKey, true);
  window.addEventListener("mousedown", onDown, true);
  view.scrollDOM.addEventListener("scroll", closeExplain, { once: true });
  const entry: { el: HTMLElement; run: QuickRun | null; off: () => void } = {
    el,
    run: null,
    off: () => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("mousedown", onDown, true);
      view.scrollDOM.removeEventListener("scroll", closeExplain);
    },
  };
  current = entry;

  const parser = new StreamParser();
  let frame = 0;
  const draw = () => {
    frame = 0;
    if (current !== entry) return;
    const s = parser.state;
    body.replaceChildren();
    if (s.text) body.appendChild(renderMarkdown(s.text));
    if (s.error) {
      const err = document.createElement("div");
      err.className = "claude-popover-error";
      err.textContent = s.error;
      body.appendChild(err);
    } else if (!s.done) {
      status.textContent = s.status ?? (s.text ? "" : "Asking Claude…");
      if (status.textContent) body.appendChild(status);
    }
    meta.textContent = s.model ? s.model.replace(/^claude-/, "").replace(/-\d{8}$/, "") : "";
    place();
  };
  const redraw = () => (frame ||= requestAnimationFrame(draw));

  try {
    entry.run = await ask(
      quickExplainPrompt(ctx),
      (line) => parser.push(line) && redraw(),
      (code, stderr) => {
        parser.finish(code, stderr);
        redraw();
      },
    );
    if (current !== entry) entry.run.cancel(); // closed while it was starting
  } catch (e) {
    parser.finish(null, String(e));
    redraw();
  }
}
