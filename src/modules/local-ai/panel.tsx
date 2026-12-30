// The Local AI sidebar view: a chat with a model running in Ollama, which can
// read your project and (after you approve each change) edit it.

import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { basename } from "../../api";
import { runInTerminal, update, useStore } from "../../store";
import { runCommand } from "../../commands";
import { openFile } from "../../workspace";
import { Icon, ICONS } from "../../ui/Icon";
import { renderMarkdown } from "../claude/markdown";
import type { Item, Queued } from "./agent";
import { formatSize, localAiSettings, ollamaMachine } from "./client";
import { machineView, type MachineView } from "./machine";
import { showActivity } from "./activity";
import { ClaudeButtons, ReviewBox } from "./ReviewBox";
import { CheckRow } from "./CheckRow";
import { askClaude } from "./askClaude";
import { undoTurn } from "./undoTurn";
import { UsageLine } from "./usage";
import { showHistory } from "./history";
import { checkServer, conversation, currentEditorContext, newConversation, onDraft, setModel, takeDraft, useConversation, useModel, useServer } from "./state";
import { pressable } from "../../ui/pressable";

/** A chip, for the activity bar. */
/** A clock: earlier conversations. */
const HISTORY_ICON = "M3 12a9 9 0 1 0 3-6.7L3 8M3 3v5h5M12 7v5l3 2";

/** Two overlapping speech marks: the local model and Claude working together. */
const PAIR_ICON = "M4 5h10a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2H9l-4 3v-3H4a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2zM18 9h2a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-1v3l-4-3h-3";

export const LOCAL_AI_ICON = "M8 7h8a1 1 0 0 1 1 1v8a1 1 0 0 1-1 1H8a1 1 0 0 1-1-1V8a1 1 0 0 1 1-1zM10 4v3M14 4v3M10 17v3M14 17v3M4 10h3M4 14h3M17 10h3M17 14h3";

let focusInput: () => void = () => {};

/** Ollama runs on this computer (so a terminal here can pull models for it). */
const isLocalHost = () => /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(localAiSettings().host.replace(/\/+$/, ""));

export function showLocalAi() {
  update({ sidebar: "local-ai", sidebarVisible: true });
  setTimeout(() => focusInput(), 0);
}

export function LocalAiView() {
  const server = useServer();
  const model = useModel();
  const { items, busy, queued, usage, pair } = useConversation();
  const root = useStore((s) => s.root);
  const visible = useStore((s) => s.sidebarVisible && s.sidebar === "local-ai");

  useEffect(() => {
    if (visible && server.phase !== "ok") checkServer();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible]);

  const pulled = server.models.some((m) => m.name === model || m.name === `${model}:latest`);

  return (
    <div className="lai-view">
      <div className="sidebar-toolbar">
        <span className="root-name" title={localAiSettings().host}>
          Local AI{root ? ` · ${basename(root)}` : ""}
        </span>
        <button
          className={`icon-btn lai-pair${pair ? " on" : ""}`}
          aria-pressed={pair}
          title={
            pair
              ? "Pair with Claude is on: Claude checks each change first and sends flawed ones back to the local model. Click to turn off."
              : "Pair with Claude: Claude checks each change before you see it, and sends flawed ones back to the local model (uses your Claude subscription)."
          }
          onClick={() => conversation.setPair(!pair)}
        >
          <Icon d={PAIR_ICON} size={14} />
        </button>
        <button className="icon-btn" title="Show everything it did: every step, input and edit" onClick={() => showActivity()}>
          <Icon d={ICONS.expand} size={14} />
        </button>
        <button className="icon-btn" title="Earlier conversations in this folder" onClick={() => showHistory()}>
          <Icon d={HISTORY_ICON} size={14} />
        </button>
        <button className="icon-btn" title="New conversation (this one stays in the history)" onClick={() => newConversation()} disabled={!items.length}>
          <Icon d={ICONS.plus} size={15} />
        </button>
        <button className="icon-btn" title="Check Ollama again" onClick={() => checkServer()}>
          <Icon d={ICONS.refresh} size={14} />
        </button>
        {busy && (
          <button className="icon-btn" title="Stop" onClick={() => conversation.stop()}>
            <Icon d={ICONS.stop} size={14} />
          </button>
        )}
      </div>
      {server.phase === "down" ? (
        <Setup error={server.error} />
      ) : (
        <>
          <ModelBar model={model} pulled={pulled} />
          <MachineBox visible={visible} />
          <Transcript items={items} />
          <WaitingBar items={items} />
          <UsageLine usage={usage} busy={busy} />
          <Composer busy={busy} queued={queued} disabled={server.phase !== "ok" || !pulled} />
        </>
      )}
    </div>
  );
}

function ModelBar({ model, pulled }: { model: string; pulled: boolean }) {
  const server = useServer();
  if (server.phase === "checking" && !server.models.length) return <div className="lai-modelbar muted">Looking for Ollama…</div>;
  return (
    <div className="lai-modelbar">
      <select value={pulled ? server.models.find((m) => m.name === model || m.name === `${model}:latest`)?.name : ""} onChange={(e) => setModel(e.target.value || null)} title="Model (for this window; the default is in Settings)">
        {!pulled && <option value="">{model} (not pulled)</option>}
        {server.models.map((m) => (
          <option key={m.name} value={m.name}>
            {m.name}
            {m.parameterSize ? ` · ${m.parameterSize}` : ""}
            {m.size ? ` · ${formatSize(m.size)}` : ""}
          </option>
        ))}
      </select>
      {!pulled && (
        <div className="lai-hint">
          <code>{model}</code> isn't on this Ollama server yet.{" "}
          {!isLocalHost() ? (
            <>Run <code>ollama pull {model}</code> on the machine Ollama runs on, then press ↻.</>
          ) : /^[\w.:/@-]+$/.test(model) && (
            <>
              <button className="link" onClick={() => runInTerminal({ command: `ollama pull ${model}`, title: "ollama pull" })}>
                Pull it in a terminal
              </button>
              , then press ↻.
            </>
          )}
        </div>
      )}
    </div>
  );
}

function Setup({ error }: { error?: string }) {
  const { host } = localAiSettings();
  return (
    <div className="lai-intro">
      <h3>Ollama isn't answering</h3>
      <p>
        Perihelion looked for it at <code>{host}</code>.
      </p>
      {error && <p className="muted small">{error}</p>}
      <p>On this computer: install Ollama from ollama.com, start it (the app, or this), then pull a model:</p>
      <pre>ollama serve{"\n"}ollama pull qwen3-coder:30b</pre>
      <p className="muted">
        On another computer over Tailscale: put its address in Settings → "Local model server", either through homebase (
        <code>http://my-pc:8090/ollama</code>) or straight to Ollama (<code>http://my-pc:11434</code>, after setting{" "}
        <code>OLLAMA_HOST=0.0.0.0</code> there).
      </p>
      <div className="lai-actions">
        <button className="primary" onClick={() => checkServer()}>
          Check again
        </button>
        <button onClick={() => runInTerminal({ command: "ollama serve", title: "ollama serve" })}>Start ollama serve in a terminal</button>
      </div>
    </div>
  );
}

/**
 * The conversation. It follows new text while you're at the bottom; scroll
 * up and it stays where you are, with a "Jump to latest" button once more
 * arrives. Following works off the content itself (a MutationObserver), not
 * React renders: replies are drawn as Markdown after the render, so a scroll
 * done at render time lands short of the newest line.
 */
function Transcript({ items }: { items: Item[] }) {
  const box = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const [behind, setBehind] = useState(false);
  const toBottom = () => {
    const el = box.current;
    if (el) el.scrollTop = el.scrollHeight;
  };
  const any = items.length > 0;
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    toBottom();
    const watch = new MutationObserver(() => {
      if (stick.current) toBottom();
      else setBehind(true);
    });
    watch.observe(el, { childList: true, subtree: true, characterData: true });
    // The panel getting shorter (the stats box arriving, the queue growing) shouldn't lose the bottom either.
    const resize = new ResizeObserver(() => stick.current && toBottom());
    resize.observe(el);
    return () => {
      watch.disconnect();
      resize.disconnect();
    };
  }, [any]);
  // Sending a message always brings you back down.
  const sent = items.filter((i) => i.kind === "user").length;
  useEffect(() => {
    stick.current = true;
    setBehind(false);
    toBottom();
  }, [sent]);
  if (!any) {
    return (
      <div className="lai-transcript lai-empty muted">
        <p>Ask about your code, or ask for a change. The model can read and search the open folder; every edit is shown to you first.</p>
        <p className="small">Right-click in the editor for Ask / Explain / Fix with the local model.</p>
        <p className="small">
          It follows your instructions for every project (
          <button className="link" onClick={() => void runCommand("localAi.editInstructions")}>
            ~/.perihelion/QWEN.md
          </button>
          ) and this project's AGENTS.md and{" "}
          <button className="link" onClick={() => void runCommand("localAi.editProjectInstructions")}>
            QWEN.md
          </button>
          .
        </p>
      </div>
    );
  }
  return (
    <div className="lai-transcript-wrap">
      <div
        className="lai-transcript"
        ref={box}
        onScroll={(e) => {
          const el = e.currentTarget;
          stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
          if (stick.current) setBehind(false);
        }}
      >
        {items.map((it) => (
          <Row key={it.id} item={it} items={items} />
        ))}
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
  );
}

/** The PC's load, while the panel is open (see machine.ts). */
function MachineBox({ visible }: { visible: boolean }) {
  const [view, setView] = useState<MachineView | null>(null);
  useEffect(() => {
    if (!visible) return;
    let alive = true;
    const tick = () => {
      if (document.hidden) return; // nobody's looking
      ollamaMachine()
        .then((s) => alive && setView(machineView(s)))
        .catch(() => alive && setView(null));
    };
    tick();
    const t = setInterval(tick, 3000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, [visible]);
  if (!view) return null;
  return (
    <div className="lai-machine" aria-label="The PC's load">
      {view.meters.map((m) => (
        <div key={m.label} className={`lai-meter lai-${m.level}`} title={m.title}>
          <span className="lai-meter-label">{m.label}</span>
          <span className="lai-bar">
            <span style={{ width: `${Math.max(0, Math.min(100, m.percent))}%` }} />
          </span>
          <span className="lai-meter-value">{m.value}</span>
        </div>
      ))}
      {(view.notes.length > 0 || view.models.length > 0) && (
        <div className="lai-machine-notes">
          {view.notes.map((n) => (
            <span key={n.text} className={`lai-${n.level}`}>
              {n.text}
            </span>
          ))}
          {view.models.map((m) => (
            <span key={m.text} className={`lai-${m.level}`} title={m.title}>
              {m.text}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

/** The changes the local model applied for the message starting at user item `id` (until the next message). */
function appliedFor(items: Item[], id: number): number {
  const start = items.findIndex((i) => i.id === id);
  let n = 0;
  for (let i = start + 1; i < items.length; i++) {
    const it = items[i];
    if (it.kind === "user" && !it.midway) break;
    if (it.kind === "tool" && it.status === "done" && it.change) n++;
  }
  return n;
}

function Row({ item, items }: { item: Item; items: Item[] }) {
  switch (item.kind) {
    case "user":
      return (
        <div className="lai-user">
          {item.text}
          {(item.midway || item.context) && (
            <div className="lai-midway">{[item.context ? `with ${item.context}` : "", item.midway ? "sent while it was working" : ""].filter(Boolean).join(" · ")}</div>
          )}
          {item.turn !== undefined && appliedFor(items, item.id) > 0 && !(conversation.busy && item.turn === conversation.turnNo) && (
            <button
              className="link lai-undo-turn"
              title="Put back every file the local model changed for this message (Local History)"
              onClick={() => void undoTurn(item.turn!, item.text)}
            >
              Undo its {appliedFor(items, item.id) === 1 ? "change" : `${appliedFor(items, item.id)} changes`}
            </button>
          )}
        </div>
      );
    case "assistant":
      return (
        <div className="lai-assistant">
          {item.thinking && (
            <details className="lai-thinking">
              <summary>Thinking</summary>
              <div>{item.thinking}</div>
            </details>
          )}
          {item.text ? <Markdown text={item.text} /> : item.streaming && <div className="lai-pending">Thinking…</div>}
          {!item.streaming && item.text.trim() && (
            <div className="lai-stats">
              {item.stats && <span>{item.stats}</span>}
              <button className="link lai-handoff" title="Hand this answer and the files it touched to Claude, to check it or take over" onClick={() => void askClaude(item.id)}>
                Ask Claude about this
              </button>
            </div>
          )}
          {item.streaming && item.stats && <div className="lai-stats">{item.stats}</div>}
        </div>
      );
    case "tool":
      return <ToolRow item={item} />;
    case "check":
      return <CheckRow item={item} />;
    case "note":
      return <div className="lai-note">{item.text}</div>;
    case "error":
      return <div className="lai-error">{item.text}</div>;
  }
}

function Markdown({ text }: { text: string }) {
  const el = useRef<HTMLDivElement>(null);
  useEffect(() => {
    el.current?.replaceChildren(renderMarkdown(text));
  }, [text]);
  return <div ref={el} />;
}

const STATUS: Record<string, string> = { running: "…", reviewing: "Claude is checking", waiting: "Waiting for you", done: "", error: "Failed", rejected: "Rejected" };

/** Pinned above the input while a change waits for you, so it can't get lost in the transcript. */
function WaitingBar({ items }: { items: Item[] }) {
  const waiting = items.filter((i): i is Extract<Item, { kind: "tool" }> => i.kind === "tool" && i.status === "waiting");
  const checking = items.find((i): i is Extract<Item, { kind: "tool" }> => i.kind === "tool" && i.status === "reviewing");
  if (!waiting.length && checking) {
    return (
      <div className="lai-waiting lai-checking" role="status">
        <div className="lai-waiting-head">
          <span className="lai-waiting-dot" />
          <span className="lai-waiting-text">
            <b>Claude is checking</b> the change to <code>{checking.change?.rel ?? checking.label}</code> before it comes to you
          </span>
        </div>
        {checking.review && <ReviewBox review={checking.review} />}
        <div className="lai-approve">
          <button className="link" title="Decide yourself now; Claude's review keeps going beside it" onClick={() => conversation.answer(checking.id, true)}>
            Don't wait for Claude
          </button>
        </div>
      </div>
    );
  }
  if (!waiting.length) return null;
  const w = waiting[0];
  if (w.name === "run_tests") {
    const command = String(w.args?.command ?? "the tests");
    return (
      <div className="lai-waiting" role="alert">
        <div className="lai-waiting-head">
          <span className="lai-waiting-dot" />
          <span className="lai-waiting-text">
            <b>Waiting for you:</b> run <code>{command}</code> in the project?
          </span>
        </div>
        <div className="lai-approve">
          <button className="primary" onClick={() => conversation.answer(w.id, true)}>
            Run
          </button>
          <button onClick={() => conversation.answer(w.id, false)}>Don't run</button>
          <button className="link" title="Let it run the tests again in this conversation without asking" onClick={() => conversation.answer(w.id, true, true)}>
            Allow for this conversation
          </button>
        </div>
      </div>
    );
  }
  const c = w.change;
  return (
    <div className="lai-waiting" role="alert">
      <div className="lai-waiting-head">
        <span className="lai-waiting-dot" />
        <span className="lai-waiting-text">
          <b>Waiting for you:</b> {c?.before === null ? "create" : "change"} <code>{c?.rel ?? w.label}</code>
          {c && (
            <span className="muted">
              {" "}
              <span className="add">+{c.added}</span> <span className="del">−{c.removed}</span>
            </span>
          )}
        </span>
      </div>
      {w.review && <ReviewBox review={w.review} />}
      <div className="lai-approve">
        <button className="primary" onClick={() => conversation.answer(w.id, true)}>
          Apply
        </button>
        <button onClick={() => conversation.answer(w.id, false)}>Reject</button>
        <ClaudeButtons item={w} />
        <button
          className="link"
          title="Scroll to the change in the chat"
          onClick={() => document.querySelector(`[data-lai-item="${w.id}"]`)?.scrollIntoView({ block: "center", behavior: "smooth" })}
        >
          Show
        </button>
        <span className="lai-waiting-spacer" />
        <button className="link muted" title="Choose which changes skip this step" onClick={() => void runCommand("preferences.localAi")}>
          Approval settings
        </button>
      </div>
    </div>
  );
}

/** On the Local AI icon in the activity bar: something waits for you. */
export function WaitingBadge() {
  const { items } = useConversation();
  const n = items.filter((i) => i.kind === "tool" && i.status === "waiting").length;
  return n ? (
    <span className="activity-badge" title="A change is waiting for you to Apply or Reject">
      {n}
    </span>
  ) : null;
}

function ToolRow({ item }: { item: Extract<Item, { kind: "tool" }> }) {
  const [open, setOpen] = useState(false);
  // Show the diff while it's being checked or waits for you.
  const waiting = item.status === "waiting" || item.status === "reviewing";
  const c = item.change;
  return (
    <div className={`lai-tool ${item.status}`} data-lai-item={item.id}>
      <div className="lai-tool-head" {...(c || item.name === "run_tests" ? pressable(() => setOpen(!open), { expanded: open }) : {})}>
        <span className="lai-tool-dot" />
        <span className="lai-tool-label">{item.label}</span>
        <span className="lai-tool-status">{item.result && item.status !== "error" ? item.result : STATUS[item.status]}</span>
      </div>
      {item.status === "error" && item.result && <div className="lai-tool-error">{item.result}</div>}
      {item.name === "run_tests" && item.args?.command !== undefined && (item.status === "waiting" || open) && (
        <div className="lai-change">
          <div className="lai-change-head">
            <code>{String(item.args.command)}</code>
          </div>
          {item.status === "waiting" && (
            <div className="lai-approve">
              <button className="primary" onClick={() => conversation.answer(item.id, true)}>
                Run
              </button>
              <button onClick={() => conversation.answer(item.id, false)}>Don't run</button>
              <button className="link" onClick={() => conversation.answer(item.id, true, true)}>
                Allow for this conversation
              </button>
            </div>
          )}
          {item.output && open && <pre className="lai-diff">{item.output}</pre>}
        </div>
      )}
      {c && (waiting || open) && (
        <div className="lai-change">
          <div className="lai-change-head">
            <button className="link" onClick={() => openFile(c.path)} disabled={c.before === null && item.status !== "done"}>
              {c.rel}
            </button>
            <span className="muted">
              {c.before === null ? "new file" : ""} <span className="add">+{c.added}</span> <span className="del">−{c.removed}</span>
            </span>
          </div>
          <pre className="lai-diff">
            {c.diff.slice(0, 400).map((d, i) => (
              <div key={i} className={d.kind}>
                {d.kind === "add" ? "+ " : d.kind === "del" ? "- " : "  "}
                {d.text}
              </div>
            ))}
            {c.diff.length > 400 && <div className="same">… {c.diff.length - 400} more lines</div>}
          </pre>
          {item.review && <ReviewBox review={item.review} />}
          {item.status === "waiting" && (
            <div className="lai-approve">
              <button className="primary" onClick={() => conversation.answer(item.id, true)}>
                Apply
              </button>
              <button onClick={() => conversation.answer(item.id, false)}>Reject</button>
              <ClaudeButtons item={item} />
              <button className="link" onClick={() => conversation.answer(item.id, true, true)} title="Apply this and every later edit in this conversation without asking">
                Apply all in this chat
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function Composer({ busy, queued, disabled }: { busy: boolean; queued: Queued[]; disabled: boolean }) {
  const [text, setText] = useState("");
  const [skipContext, setSkipContext] = useState(false);
  const ref = useRef<HTMLTextAreaElement>(null);
  // Re-read the editor when the tab, cursor or problems change.
  useStore((s) => s.active);
  useStore((s) => s.cursor);
  useStore((s) => s.diagnostics);
  const context = currentEditorContext();

  useEffect(() => {
    focusInput = () => ref.current?.focus();
    const take = () => {
      const d = takeDraft();
      if (!d) return;
      setText((t) => (t.trim() ? `${t}\n\n${d}` : d));
      setTimeout(() => {
        const el = ref.current;
        if (el) (el.focus(), el.setSelectionRange(el.value.length, el.value.length));
      }, 0);
    };
    take();
    return onDraft(take);
  }, []);

  // While the model is answering, Enter hands the message over at its next step, so you can steer it.
  const send = () => {
    if (disabled || !text.trim()) return;
    conversation.enqueue(text.trim(), { atNextStep: true, ...(context && !skipContext ? { context: currentEditorContext() ?? context } : {}) });
    setText("");
    setSkipContext(false);
  };
  // Stop halts the answer and hands queued messages back, so nothing is sent you didn't mean to.
  const stop = () => {
    conversation.stop();
    const back = conversation.takeQueued();
    if (back.length) setText((t) => [t.trim(), ...back].filter(Boolean).join("\n\n"));
  };
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      send();
    }
  };
  return (
    <div className="lai-composer">
      {queued.length > 0 && (
        <ul className="lai-queue" aria-label="Queued messages">
          {queued.map((q, i) => (
            <li key={`${i}:${q.text}`}>
              <span className="lai-queue-n">{i + 1}</span>
              <span className="lai-queue-text" title={q.text}>
                {q.text}
              </span>
              <span className="lai-queue-when muted" title={q.atNextStep ? "Goes in between two of its steps, so it can change course" : "Goes as a new message once this answer is finished"}>
                {q.atNextStep ? "next step" : "after"}
              </span>
              <button className="icon-btn" title="Don't send this one" onClick={() => conversation.unqueue(i)}>
                ×
              </button>
            </li>
          ))}
        </ul>
      )}
      {context && (
        <div className={`lai-context${skipContext ? " off" : ""}`}>
          <span className="lai-context-label" title={skipContext ? "Not sent with this message" : "Sent with your message: the open file, the cursor or selection, and its problems"}>
            {skipContext ? "Not including " : "Including "}
            <code>{context.label}</code>
          </span>
          <button className="icon-btn" title={skipContext ? "Include it again" : "Leave it out of this message"} onClick={() => setSkipContext(!skipContext)}>
            {skipContext ? "+" : "×"}
          </button>
        </div>
      )}
      <textarea
        ref={ref}
        value={text}
        rows={3}
        placeholder={
          disabled ? "Waiting for Ollama…" : busy ? "Steer it while it works: Enter hands this over at its next step" : "Ask the local model… (Enter sends, Shift+Enter for a new line)"
        }
        onChange={(e) => setText(e.target.value)}
        onKeyDown={onKey}
      />
      <div className="lai-composer-foot">
        <span className="muted small">{busy ? (queued.length ? `Working… ${queued.length} waiting` : "Working…") : ""}</span>
        <span className="lai-composer-buttons">
          {busy && <button onClick={stop}>Stop</button>}
          <button className="primary" onClick={send} disabled={disabled || !text.trim()}>
            {busy ? "Send at next step" : "Send"}
          </button>
        </span>
      </div>
    </div>
  );
}
