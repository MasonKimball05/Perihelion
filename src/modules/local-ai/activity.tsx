// The full activity of a Local AI conversation, in a large window over Perihelion:
// every step in order, with each tool call's exact inputs, exactly what the
// model got back, and every edit as a full diff (with Apply / Reject for the
// ones waiting on you). The sidebar panel shows the short version; this is
// for seeing what the model actually did.
//
// It's live: it follows the conversation as it happens, and stops following
// when you scroll up (like the panel). Open it with the panel's Expand button
// or ⌘⇧P → "Local AI: Show Full Activity". Esc or a click outside closes it.

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { basename } from "../../api";
import { getState, useStore } from "../../store";
import { openFile } from "../../workspace";
import { renderMarkdown } from "../claude/markdown";
import type { Item } from "./agent";
import { conversation, useConversation, useModel } from "./state";
import { UsageDetail } from "./usage";
import { ClaudeButtons, ReviewBox } from "./ReviewBox";
import { CheckRow } from "./CheckRow";

// Open or closed, for the whole window.
let isOpen = false;
const listeners = new Set<() => void>();
const subscribe = (l: () => void) => (listeners.add(l), () => listeners.delete(l));
export function showActivity(open = true) {
  isOpen = open;
  listeners.forEach((l) => l());
}
const useOpen = () => useSyncExternalStore(subscribe, () => isOpen);

type ToolItem = Extract<Item, { kind: "tool" }>;

const VERBS: Record<string, string> = {
  list_files: "Listed files",
  read_file: "Read a file",
  search: "Searched",
  write_file: "Wrote a file",
  edit_file: "Edited a file",
};
const STATUS: Record<string, string> = { running: "Running", reviewing: "Claude is checking", waiting: "Waiting for you", done: "Done", error: "Failed", rejected: "Rejected" };

/** Rendered all the time (a side pane); shows the window only while it's open. */
export function ActivityWindow() {
  const open = useOpen();
  const { items, busy, queued, usage } = useConversation();
  const model = useModel();
  const root = useStore((s) => s.root);
  const box = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const [behind, setBehind] = useState(false);

  const toBottom = () => {
    const el = box.current;
    if (el) el.scrollTop = el.scrollHeight;
  };
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && showActivity(false);
    window.addEventListener("keydown", onKey);
    stick.current = true;
    setBehind(false);
    requestAnimationFrame(toBottom);
    const el = box.current;
    const watch = el
      ? new MutationObserver(() => {
          if (stick.current) toBottom();
          else setBehind(true);
        })
      : null;
    if (el) watch!.observe(el, { childList: true, subtree: true, characterData: true });
    return () => {
      window.removeEventListener("keydown", onKey);
      watch?.disconnect();
    };
  }, [open]);

  if (!open) return null;
  const tools = items.filter((i): i is ToolItem => i.kind === "tool");
  const reads = tools.filter((t) => t.name === "read_file" && t.status === "done").length;
  const edits = tools.filter((t) => (t.name === "edit_file" || t.name === "write_file") && t.status === "done").length;
  const summary = [
    `${tools.length} tool call${tools.length === 1 ? "" : "s"}`,
    reads ? `${reads} file${reads === 1 ? "" : "s"} read` : "",
    edits ? `${edits} change${edits === 1 ? "" : "s"} applied` : "",
    queued.length ? `${queued.length} queued` : "",
  ]
    .filter(Boolean)
    .join(" · ");

  return createPortal(
    <div className="lai-act-backdrop" onMouseDown={(e) => e.target === e.currentTarget && showActivity(false)}>
      <div className="lai-act" role="dialog" aria-label="Local AI activity">
        <header className="lai-act-head">
          <div>
            <h2>Local AI activity{root ? ` · ${basename(root)}` : ""}</h2>
            <p className="muted">
              {model} · {busy ? "working…" : "idle"} · {summary}
            </p>
            <UsageDetail usage={usage} busy={busy} />
          </div>
          <button className="icon-btn lai-act-close" title="Close (Esc)" onClick={() => showActivity(false)}>
            ×
          </button>
        </header>
        <div
          className="lai-act-body"
          ref={box}
          onScroll={(e) => {
            const el = e.currentTarget;
            stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60;
            if (stick.current) setBehind(false);
          }}
        >
          {items.length === 0 ? (
            <p className="muted lai-act-empty">Nothing yet. Ask the local model something in the Local AI panel and every step shows up here.</p>
          ) : (
            items.map((it, i) => <Step key={it.id} item={it} n={i + 1} />)
          )}
          <p className="muted small lai-act-foot">
            The local model can list, read and search files in the open folder and propose edits. It can't run commands.
          </p>
        </div>
        {behind && (
          <button
            className="lai-jump"
            onClick={() => {
              stick.current = true;
              setBehind(false);
              toBottom();
            }}
          >
            Jump to latest ↓
          </button>
        )}
      </div>
    </div>,
    document.body,
  );
}

function Step({ item, n }: { item: Item; n: number }) {
  switch (item.kind) {
    case "user":
      return (
        <section className="act-step act-user">
          <span className="act-who">{item.midway ? "You, while it worked" : "You"}</span>
          <div className="act-text">{item.text}</div>
        </section>
      );
    case "assistant":
      return (
        <section className="act-step act-assistant">
          <span className="act-who">Model</span>
          {item.thinking && (
            <details className="act-thinking" open={item.streaming}>
              <summary>Its thinking</summary>
              <div>{item.thinking}</div>
            </details>
          )}
          {item.text ? <Markdown text={item.text} /> : item.streaming ? <p className="muted">Thinking…</p> : <p className="muted">(only tool calls)</p>}
          {item.stats && <p className="muted small">{item.stats}</p>}
        </section>
      );
    case "tool":
      return <ToolStep item={item} n={n} />;
    case "check":
      return (
        <section className="act-step act-check">
          <CheckRow item={item} />
        </section>
      );
    case "note":
      return <section className="act-step act-note">{item.text}</section>;
    case "error":
      return <section className="act-step act-error">{item.text}</section>;
  }
}

function ToolStep({ item, n }: { item: ToolItem; n: number }) {
  const args = item.args ?? {};
  const c = item.change;
  // Big arguments (whole files, edit snippets) get their own blocks below.
  const blocks = ["content", "old_text", "new_text"].filter((k) => typeof args[k] === "string");
  const simple = Object.entries(args).filter(([k]) => !blocks.includes(k));
  const lines = item.output ? item.output.split("\n").length : 0;
  return (
    <section className={`act-step act-tool act-${item.status}`} aria-label={`Step ${n}: ${item.label}`}>
      <div className="act-tool-head">
        <span className="act-tool-name">{VERBS[item.name] ?? item.name}</span>
        <code className="act-tool-call">{item.name}</code>
        <span className={`act-pill act-pill-${item.status}`}>{STATUS[item.status]}</span>
      </div>
      {simple.length > 0 && (
        <dl className="act-args">
          {simple.map(([k, v]) => (
            <div key={k}>
              <dt>{k}</dt>
              <dd>
                {k === "path" && typeof v === "string" && !c ? (
                  <button className="link" onClick={() => openFile(resolveRel(v))}>
                    {v}
                  </button>
                ) : (
                  <code>{typeof v === "string" ? v : JSON.stringify(v)}</code>
                )}
              </dd>
            </div>
          ))}
        </dl>
      )}
      {!c &&
        blocks.map((k) => (
          <details key={k} className="act-block">
            <summary>{k === "content" ? "The content it sent" : k === "old_text" ? "Text it wanted to replace" : "Replacement text"}</summary>
            <pre>{String(args[k])}</pre>
          </details>
        ))}
      {c && (
        <div className="act-change">
          <div className="act-change-head">
            <button className="link" onClick={() => openFile(c.path)} disabled={c.before === null && item.status !== "done"}>
              {c.rel}
            </button>
            <span className="muted">
              {c.before === null ? "new file · " : ""}
              <span className="add">+{c.added}</span> <span className="del">−{c.removed}</span>
            </span>
          </div>
          <pre className="act-diff">
            {c.diff.slice(0, 3000).map((d, i) => (
              <div key={i} className={d.kind}>
                {d.kind === "add" ? "+ " : d.kind === "del" ? "- " : "  "}
                {d.text}
              </div>
            ))}
            {c.diff.length > 3000 && <div className="same">… {c.diff.length - 3000} more lines</div>}
          </pre>
          {item.review && <ReviewBox review={item.review} />}
          {item.status === "waiting" && (
            <div className="lai-approve">
              <button className="primary" onClick={() => conversation.answer(item.id, true)}>
                Apply
              </button>
              <button onClick={() => conversation.answer(item.id, false)}>Reject</button>
              <ClaudeButtons item={item} />
            </div>
          )}
        </div>
      )}
      {item.status === "error" && item.result && <p className="act-error-text">{item.result}</p>}
      {item.output !== undefined && (
        <details className="act-block" open={lines > 0 && lines <= 12 && !c}>
          <summary>
            What the model got back <span className="muted">({lines} line{lines === 1 ? "" : "s"})</span>
          </summary>
          <pre>{item.output}</pre>
        </details>
      )}
      {item.status === "running" && <p className="muted small">Running…</p>}
    </section>
  );
}

function Markdown({ text }: { text: string }) {
  const el = useRef<HTMLDivElement>(null);
  useEffect(() => {
    el.current?.replaceChildren(renderMarkdown(text));
  }, [text]);
  return <div className="act-text" ref={el} />;
}

/** A model-relative path, as a file in the open folder (for the path links). */
function resolveRel(rel: string): string {
  const root = getState().root;
  return root ? `${root.replace(/\/+$/, "")}/${rel.replace(/^\.?\//, "")}` : rel;
}
