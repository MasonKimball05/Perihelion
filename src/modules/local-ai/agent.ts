// A conversation with a local model, including its tool loop.
//
// Each turn: send the messages (plus the tool list) to Ollama, stream the
// answer into the transcript, and if the model asked for tools, run them and
// send the results back, until it answers without asking for any. This is
// the same loop Claude Code or Cline runs; here it's small enough to read.
//
// Nothing here touches Tauri or the DOM. The chat transport and the file
// operations are passed in (ChatFn, ToolHost), so local-ai.test.ts drives it
// with fakes. state.ts wires it to the real ones.

import { applyEdit, clip, diffStat, fileFilter, insideRoot, lineDiff, numberLines, parseArgs, resolvePath, TOOLS, WRITE_TOOLS, writeRule, type DiffLine } from "./tools";

export interface ToolCall {
  function: { name: string; arguments: unknown };
}

/** A message in Ollama's /api/chat format. */
export interface ChatMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string;
  thinking?: string;
  tool_calls?: ToolCall[];
  tool_name?: string;
}

/** One line of Ollama's streamed answer. */
export interface ChatChunk {
  message?: { role?: string; content?: string; thinking?: string; tool_calls?: ToolCall[] };
  done?: boolean;
  done_reason?: string;
  eval_count?: number;
  /** Nanoseconds. */
  eval_duration?: number;
  prompt_eval_count?: number;
}

export interface ChatRequest {
  model: string;
  messages: ChatMessage[];
  tools?: unknown[];
  options?: Record<string, unknown>;
}

export interface ChatRun {
  /** Resolves when the answer is complete; rejects with Ollama's error. */
  done: Promise<void>;
  cancel: () => void;
}
export type ChatFn = (req: ChatRequest, onChunk: (c: ChatChunk) => void) => ChatRun;

/** The project as the tools see it. Paths here are absolute (from resolvePath). */
export interface ToolHost {
  root: string;
  listFiles(): Promise<string[]>;
  /** The file's text, or null if it doesn't exist. Throws for other errors. */
  readText(path: string): Promise<string | null>;
  /** Where `path` really points, with symlinks resolved (also for a new file). */
  realPath(path: string): Promise<string>;
  search(query: string, regex: boolean): Promise<{ path: string; line: number; text: string }[]>;
  writeText(path: string, text: string): Promise<void>;
  /** The file is open in the editor with unsaved edits (writing would lose them). */
  hasUnsavedEdits(path: string): boolean;
  /** Called after a write is applied (to reload tabs and the explorer). */
  afterWrite(path: string): void;
}

export interface Settings {
  model: string;
  /** Ollama's num_ctx; 0 leaves the server's own setting. */
  contextLength: number;
  autoApproveEdits: boolean;
}

export interface ProposedChange {
  rel: string;
  path: string;
  /** null for a new file. */
  before: string | null;
  after: string;
  diff: DiffLine[];
  added: number;
  removed: number;
}

export type Item =
  | { id: number; kind: "user"; text: string }
  | { id: number; kind: "assistant"; text: string; thinking: string; streaming: boolean; stats?: string }
  | {
      id: number;
      kind: "tool";
      name: string;
      /** "Read src/a.py", "Edit main.lisp". */
      label: string;
      status: "running" | "waiting" | "done" | "error" | "rejected";
      /** A short summary for the panel: "120 lines", "+3 −1". */
      result?: string;
      change?: ProposedChange;
      /** What the model asked for (path, lines, query…), for the full activity view. */
      args?: Record<string, unknown>;
      /** Exactly what went back to the model, as it saw it. */
      output?: string;
    }
  | { id: number; kind: "note" | "error"; text: string };

/** Tool calls per message you send, so a model stuck in a loop stops on its own. */
export const MAX_STEPS = 30;

export function systemPrompt(folderName: string, tools: boolean): string {
  const base =
    `You are a coding assistant inside Loom, an IDE, working in the project folder "${folderName}". ` +
    `Be concise and practical. Use Markdown, with fenced code blocks for code.`;
  if (!tools) return base + ` You can't open files yourself; ask the user to paste what you need.`;
  return (
    base +
    `\n\nYou can look at and change the project with tools:\n` +
    `- list_files, read_file and search to look around. Paths are relative to the project folder.\n` +
    `- edit_file to change part of a file (old_text must match exactly and appear once), write_file to create a file or replace one.\n` +
    `Read a file before editing it. Make the change the user asked for rather than describing it, then say briefly what you changed. ` +
    `The user approves every write; if one is rejected, don't retry it unchanged, ask what they'd like instead. ` +
    `You can't run programs: when something needs running, tell the user the command.`
  );
}

function label(name: string, args: Record<string, unknown>): string {
  const p = typeof args.path === "string" ? args.path : "";
  switch (name) {
    case "list_files":
      return args.filter ? `List files matching ${args.filter}` : "List files";
    case "read_file":
      return `Read ${p}${args.start_line ? ` from line ${args.start_line}` : ""}`;
    case "search":
      return `Search for "${args.query ?? ""}"`;
    case "write_file":
      return `Write ${p}`;
    case "edit_file":
      return `Edit ${p}`;
    default:
      return name;
  }
}

/** Time and tokens, so you can see what a conversation costs the PC. */
export interface Usage {
  /** Prompt tokens Ollama read, summed over every request (a tool loop re-sends the conversation each step). */
  input: number;
  /** Tokens the model wrote, thinking included. While it streams this counts pieces as they arrive. */
  output: number;
  /** Requests to the model. */
  requests: number;
  /** Time spent on finished messages, in ms. */
  workMs: number;
  /** When the current message started (Date.now()), or 0 while idle. */
  since: number;
  /** The current (or last) message alone. */
  turn: { input: number; output: number; ms: number };
}

const noUsage = (): Usage => ({ input: 0, output: 0, requests: 0, workMs: 0, since: 0, turn: { input: 0, output: 0, ms: 0 } });

export class Conversation {
  items: Item[] = [];
  messages: ChatMessage[] = [];
  busy = false;
  /** Set when the model said it can't use tools: from then on it's plain chat. */
  toolsOff = false;
  /** "Allow edits for this conversation". */
  allowEdits = false;
  /** Messages typed while the model was busy, sent in order as each answer finishes. */
  queued: string[] = [];
  /** Replaced (not mutated) on every change. */
  usage: Usage = noUsage();

  private nextId = 1;
  private run: ChatRun | null = null;
  private stopped = false;
  /** Bumped by every message and every Stop: a run that wakes up after it was abandoned sees it's stale and quietly ends. */
  private gen = 0;
  /** The last answer failed: the queue waits rather than sending into the same error. */
  private failed = false;
  /** The tool row runTool just made, so its output can be recorded. */
  private lastTool = 0;
  private waiting = new Map<number, (yes: boolean) => void>();
  private listeners = new Set<() => void>();

  constructor(
    private chat: ChatFn,
    private host: () => ToolHost | null,
    private settings: () => Settings,
    private now: () => number = Date.now,
  ) {}

  subscribe(l: () => void): () => void {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  }
  private changed() {
    // New array identity so React notices.
    this.items = [...this.items];
    this.listeners.forEach((l) => l());
  }

  private add<T extends Item = Item>(item: T extends Item ? Omit<T, "id"> : never): T {
    const full = { ...item, id: this.nextId++ } as unknown as T;
    this.items.push(full);
    this.changed();
    return full;
  }
  private patch(id: number, p: Partial<Item>) {
    const i = this.items.findIndex((x) => x.id === id);
    if (i >= 0) this.items[i] = { ...this.items[i], ...p } as Item;
    this.changed();
  }

  /** Starts over (the model keeps nothing between conversations). */
  reset() {
    this.stop();
    this.items = [];
    this.messages = [];
    this.queued = [];
    this.allowEdits = false;
    this.usage = noUsage();
    this.changed();
  }

  /** Sends now, or (while the model is busy) queues it for when it's done. */
  enqueue(text: string) {
    if (!text.trim()) return;
    if (!this.busy) return void this.send(text.trim());
    this.queued = [...this.queued, text.trim()];
    this.changed();
  }

  /** Drops one queued message. */
  unqueue(index: number) {
    this.queued = this.queued.filter((_, i) => i !== index);
    this.changed();
  }

  /** Empties the queue and returns what was in it (Stop puts it back in the input box). */
  takeQueued(): string[] {
    const q = this.queued;
    this.queued = [];
    this.changed();
    return q;
  }

  stop() {
    this.stopped = true;
    this.run?.cancel();
    for (const resolve of this.waiting.values()) resolve(false);
    this.waiting.clear();
    // Idle right away, even if whatever it was waiting on never answers.
    if (this.busy) {
      this.gen++;
      this.finishTurn();
    }
  }

  private finishTurn() {
    this.busy = false;
    this.run = null;
    const ms = Math.max(0, this.now() - this.usage.since);
    this.usage = { ...this.usage, since: 0, workMs: this.usage.workMs + ms, turn: { ...this.usage.turn, ms } };
    for (const it of this.items) if (it.kind === "assistant" && it.streaming) this.patch(it.id, { streaming: false });
    this.changed();
  }

  /** Stopped, or overtaken by a newer message. */
  private halted(gen: number) {
    return this.stopped || gen !== this.gen;
  }

  /** The user's answer to a proposed write. */
  answer(itemId: number, yes: boolean, allowRest = false) {
    if (yes && allowRest) this.allowEdits = true;
    this.waiting.get(itemId)?.(yes);
    this.waiting.delete(itemId);
  }

  async send(text: string): Promise<void> {
    if (this.busy || !text.trim()) return;
    const host = this.host();
    if (!this.messages.length) this.messages.push({ role: "system", content: systemPrompt(host ? basename(host.root) : "(no folder open)", !!host && !this.toolsOff) });
    this.add({ kind: "user", text });
    this.messages.push({ role: "user", content: text });
    this.busy = true;
    this.stopped = false;
    this.failed = false;
    const gen = ++this.gen;
    this.usage = { ...this.usage, since: this.now(), turn: { input: 0, output: 0, ms: 0 } };
    this.changed();
    try {
      await this.loop(gen);
    } finally {
      if (gen === this.gen) this.finishTurn();
    }
    if (gen !== this.gen) return; // Stop already ended this turn
    // Next in line, unless you pressed Stop or the answer failed (then the queue waits for you).
    if (this.failed && this.queued.length) {
      this.add({ kind: "note", text: `That failed, so ${this.queued.length === 1 ? "the queued message is" : `the ${this.queued.length} queued messages are`} waiting. Send another message to carry on.` });
    }
    if (!this.stopped && !this.failed && this.queued.length) {
      const [next, ...rest] = this.queued;
      this.queued = rest;
      await this.send(next);
    }
  }

  private async loop(gen: number) {
    // Counts tool calls, not replies: one reply can ask for several.
    let calls = 0;
    for (;;) {
      if (this.halted(gen)) return;
      const reply = await this.ask(gen);
      if (!reply) return;
      if (!reply.tool_calls?.length) return;
      for (const call of reply.tool_calls) {
        if (this.halted(gen)) return;
        if (calls >= MAX_STEPS) {
          this.add({ kind: "note", text: `Stopped after ${MAX_STEPS} tool calls. Send a message to let it continue.` });
          return;
        }
        calls++;
        const content = await this.runTool(call);
        if (gen !== this.gen && this.busy) return; // a newer message has taken over
        this.patch(this.lastTool, { output: content });
        this.messages.push({ role: "tool", tool_name: call.function?.name ?? "", content });
      }
    }
  }

  /** One request to the model. Returns its message, or null if it failed or was stopped. */
  private async ask(gen: number): Promise<ChatMessage | null> {
    const s = this.settings();
    const host = this.host();
    const useTools = !!host && !this.toolsOff;
    const item = this.add<Extract<Item, { kind: "assistant" }>>({ kind: "assistant", text: "", thinking: "", streaming: true });
    let text = "";
    let thinking = "";
    const calls: ToolCall[] = [];
    let stats: string | undefined;
    let frame = 0;
    // Output pieces seen so far (about one token each); Ollama's exact counts replace them at the end.
    let pieces = 0;
    let exact: { input: number; output: number } | null = null;
    const base = this.usage;
    const count = (input: number, output: number) => {
      this.usage = {
        ...this.usage,
        input: base.input + input,
        output: base.output + output,
        turn: { ...this.usage.turn, input: base.turn.input + input, output: base.turn.output + output },
      };
    };
    this.usage = { ...this.usage, requests: this.usage.requests + 1 };
    const flush = () => {
      frame = 0;
      this.patch(item.id, { text, thinking });
    };
    this.run = this.chat(
      {
        model: s.model,
        messages: this.messages,
        ...(useTools ? { tools: TOOLS } : {}),
        ...(s.contextLength > 0 ? { options: { num_ctx: s.contextLength } } : {}),
      },
      (c) => {
        if (c.message?.content) text += c.message.content;
        if (c.message?.thinking) thinking += c.message.thinking;
        if (c.message?.tool_calls) calls.push(...c.message.tool_calls);
        if (c.message?.content || c.message?.thinking) pieces++;
        if (c.done) exact = { input: c.prompt_eval_count ?? 0, output: c.eval_count ?? pieces };
        if (exact) count(exact.input, exact.output);
        else count(0, pieces);
        if (c.done && c.eval_count && c.eval_duration) stats = `${c.eval_count} tokens · ${(c.eval_count / (c.eval_duration / 1e9)).toFixed(1)} tok/s`;
        // Batch redraws: tokens can arrive faster than frames.
        if (!frame) frame = (typeof requestAnimationFrame === "function" ? requestAnimationFrame : (f: () => void) => setTimeout(f, 16) as unknown as number)(flush);
      },
    );
    try {
      await this.run.done;
    } catch (e) {
      if (gen !== this.gen) return null; // abandoned by Stop: its failure is old news
      const msg = e instanceof Error ? e.message : String(e);
      this.patch(item.id, { text, thinking, streaming: false });
      if (useTools && /does not support tools/i.test(msg)) {
        // Some models (or templates) have no tool calling: carry on as plain chat.
        this.toolsOff = true;
        this.items = this.items.filter((x) => x.id !== item.id);
        this.add({ kind: "note", text: `${s.model} can't use tools, so it can't open or edit files. Continuing as a plain chat; try qwen3-coder or gpt-oss for file access.` });
        if (this.messages[0]?.role === "system") this.messages[0] = { role: "system", content: systemPrompt(host ? basename(host.root) : "", false) };
        return this.ask(gen);
      }
      if (!text && !calls.length) this.items = this.items.filter((x) => x.id !== item.id);
      this.add({ kind: "error", text: msg });
      this.failed = true;
      return null;
    }
    this.patch(item.id, { text, thinking, streaming: false, stats });
    if (!text.trim() && !thinking.trim()) {
      // Only tool calls: the tool rows say it all.
      this.items = this.items.filter((x) => x.id !== item.id);
      this.changed();
    }
    if (this.halted(gen)) {
      if (text && !this.busy) this.messages.push({ role: "assistant", content: text });
      return null;
    }
    const msg: ChatMessage = { role: "assistant", content: text, ...(calls.length ? { tool_calls: calls } : {}) };
    this.messages.push(msg);
    return msg;
  }

  private async runTool(call: ToolCall): Promise<string> {
    const name = call.function?.name ?? "";
    const args = parseArgs(call.function?.arguments);
    const item = this.add<Extract<Item, { kind: "tool" }>>({ kind: "tool", name, label: label(name, args), status: "running", args });
    this.lastTool = item.id;
    const host = this.host();
    const fail = (error: string) => {
      this.patch(item.id, { status: "error", result: error });
      return `Error: ${error}`;
    };
    if (!host) return fail("no folder is open");
    try {
      if (!TOOLS.some((t) => t.function.name === name)) return fail(`unknown tool ${name}`);
      if (name === "list_files") {
        const keep = fileFilter(args.filter);
        const files = (await host.listFiles()).map((f) => f.replace(/\\/g, "/")).filter(keep);
        const shown = files.slice(0, 400);
        const result = shown.length ? shown.join("\n") + (files.length > shown.length ? `\n… and ${files.length - shown.length} more` : "") : "(no matching files)";
        this.patch(item.id, { status: "done", result: `${files.length} file${files.length === 1 ? "" : "s"}` });
        return result;
      }
      if (name === "search") {
        const q = typeof args.query === "string" ? args.query : "";
        if (!q) return fail("query is required");
        const hits = await host.search(q, args.regex === true);
        const lines = hits.slice(0, 80).map((h) => `${h.path.replace(/\\/g, "/")}:${h.line}: ${h.text.trim()}`);
        this.patch(item.id, { status: "done", result: `${hits.length} match${hits.length === 1 ? "" : "es"}` });
        return lines.length ? clip(lines.join("\n") + (hits.length > 80 ? `\n… and ${hits.length - 80} more` : "")) : "No matches.";
      }
      const where = resolvePath(host.root, args.path);
      if (!where.ok) return fail(where.error);
      // The path's text is inside the folder; make sure where it leads is too.
      const [rootReal, real] = await Promise.all([host.realPath(host.root), host.realPath(where.path)]);
      if (!insideRoot(rootReal, real)) return fail(`${where.rel} leads outside the project (through a symlink); it can't be read or written`);
      if (name === "read_file") {
        const text = await host.readText(real);
        if (text === null) return fail(`${where.rel} doesn't exist`);
        const start = Number(args.start_line) || 1;
        const end = Number(args.end_line) || undefined;
        this.patch(item.id, { status: "done", result: `${text.split("\n").length} lines` });
        return clip(numberLines(text, start, end));
      }
      // write_file / edit_file
      const rule = writeRule(where.rel);
      if (rule === "blocked") return fail(`${where.rel} is inside .git, which the assistant may not change`);
      if (host.hasUnsavedEdits(where.path)) return fail(`${where.rel} has unsaved changes in the editor. Ask the user to save or discard them first.`);
      const before = await host.readText(real);
      let after: string;
      if (name === "edit_file") {
        if (before === null) return fail(`${where.rel} doesn't exist (use write_file to create it)`);
        const r = applyEdit(before, args.old_text, args.new_text);
        if (!r.ok) return fail(r.error);
        after = r.text;
      } else {
        if (typeof args.content !== "string") return fail("content is required");
        after = args.content;
      }
      if (before === after) {
        this.patch(item.id, { status: "done", result: "No change" });
        return "The file already has that content; nothing was changed.";
      }
      const diff = lineDiff(before ?? "", after);
      const change: ProposedChange = { rel: where.rel, path: where.path, before, after, diff, ...(({ added, removed }) => ({ added, removed }))(diffStat(diff)) };
      // Files that can run commands are always shown first, whatever the settings say.
      const preApproved = rule === "ok" && (this.allowEdits || this.settings().autoApproveEdits);
      const yes = preApproved || (await this.askApproval(item.id, change));
      if (!yes) {
        this.patch(item.id, { status: "rejected", change });
        return this.stopped ? "The user stopped the conversation." : "The user rejected this change. Nothing was written.";
      }
      // While the change waited for approval, the file may have changed: never write over that.
      if (host.hasUnsavedEdits(where.path) || (await host.readText(real)) !== before) {
        this.patch(item.id, { status: "error", change, result: "Changed meanwhile" });
        return `${where.rel} changed while the change waited for approval, so nothing was written. Read it again and redo the change.`;
      }
      await host.writeText(real, after);
      host.afterWrite(where.path);
      this.patch(item.id, { status: "done", change, result: before === null ? "Created" : `+${change.added} −${change.removed}` });
      return before === null ? `Created ${where.rel}.` : `Edited ${where.rel}.`;
    } catch (e) {
      return fail(e instanceof Error ? e.message : String(e));
    }
  }

  private askApproval(itemId: number, change: ProposedChange): Promise<boolean> {
    if (this.stopped) return Promise.resolve(false);
    this.patch(itemId, { status: "waiting", change });
    return new Promise((resolve) => this.waiting.set(itemId, resolve));
  }
}

/** Write tools need approval; exported for the panel's wording. */
export const needsApproval = (name: string) => WRITE_TOOLS.has(name);

function basename(p: string) {
  const t = p.replace(/[\\/]+$/, "");
  return t.slice(Math.max(t.lastIndexOf("/"), t.lastIndexOf("\\")) + 1) || t;
}
