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

import { rejectionNotes, type Review } from "./review";
import type { EditorContext } from "./editorContext";
import { checkFeedback, MAX_CHECK_ROUNDS, testReport, type CheckOutcome } from "./check";
import { applyEdit, clip, diffStat, fileFilter, insideRoot, lineDiff, numberLines, parseArgs, resolvePath, RUN_TESTS_TOOL, runAttempt, testTarget, tidyWhitespace, SEARCH_CODE_TOOL, skipsApproval, TOOLS, WRITE_TOOLS, writeRule, type ApprovalRules, type DiffLine, type ToolSpec } from "./tools";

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
  /** Ollama's think: false turns a thinking model's thinking off. */
  think?: boolean;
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
  /** Your instructions for every project (~/.perihelion/QWEN.md), or null. Outside the project, so not through readText. */
  globalRules?(): Promise<string | null>;
}

export interface Settings {
  model: string;
  /** Ollama's num_ctx; 0 leaves the server's own setting. */
  contextLength: number;
  /** When changes skip the Apply step (tools.ts, skipsApproval). */
  approval: ApprovalRules;
  /** Tool calls allowed per message before it pauses for you (MAX_STEPS when unset). */
  maxToolCalls?: number;
  /** Before finishing a message that changed files, check the work against the request once (SELF_CHECK). Default on. */
  selfCheck?: boolean;
  /** false: ask a thinking model (qwen3) not to think first. Unset leaves the model's default. */
  think?: boolean;
}

/**
 * What the model is asked once it says it's done, when it changed files. Its
 * misses on real tasks were nearly all "not exactly what was asked": a listed
 * case left out, the same test written twice, tests for something nobody
 * asked about. Reviewers caught them; this catches them first, on the local
 * model's own time.
 */
export const SELF_CHECK =
  "Before you finish, check your work against the request. List each thing it asked for, one line each, " +
  "with where your change does it (the file, and the test or function name). Then look for three things: " +
  "something it asked for that's missing; two tests or functions that do the same thing; anything you added " +
  "that it didn't ask for. If you find any, fix it now. If everything is covered once and nothing is extra, " +
  "reply with the list and stop.";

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
  | {
      id: number;
      kind: "user";
      text: string;
      /** Typed while it worked, and handed over between two steps. */
      midway?: boolean;
      /** The editor context that went with it ("shop.py:12"), when there was one. */
      context?: string;
      /** Which message of the conversation this is (Local History tags its edits with it). */
      turn?: number;
    }
  | { id: number; kind: "assistant"; text: string; thinking: string; streaming: boolean; stats?: string }
  | {
      id: number;
      kind: "tool";
      name: string;
      /** "Read src/a.py", "Edit main.lisp". */
      label: string;
      /** "reviewing": pair mode, Claude is checking the change before you see it. */
      status: "running" | "reviewing" | "waiting" | "done" | "error" | "rejected";
      /** A short summary for the panel: "120 lines", "+3 −1". */
      result?: string;
      change?: ProposedChange;
      /** What the model asked for (path, lines, query…), for the full activity view. */
      args?: Record<string, unknown>;
      /** Exactly what went back to the model, as it saw it. */
      output?: string;
      /** Claude's second opinion on the change, when you asked for one (review.ts). */
      review?: Review;
    }
  | { id: number; kind: "note" | "error"; text: string }
  /** Perihelion ran the project's check after the model's changes (check.ts). */
  | { id: number; kind: "check"; command: string; status: "running" | "passed" | "failed" | "error"; output?: string; relevant?: string[]; ms?: number; note?: string; sentBack?: boolean };

/** Tool calls per message you send, so a model stuck in a loop stops on its own. */
export const MAX_STEPS = 30;
/** Writes to one file within one message before it's taken as going in circles. */
export const MAX_WRITES_PER_FILE = 3;

/** Two replies that say essentially the same thing (most of the same words, similar length). */
export function similarText(a: string, b: string): boolean {
  const words = (t: string) => new Set(t.toLowerCase().match(/[a-z0-9_]+/g) ?? []);
  const x = words(a);
  const y = words(b);
  if (x.size < 25 || y.size < 25) return false; // short replies ("Reading a.ts.") repeat naturally
  let both = 0;
  for (const w of x) if (y.has(w)) both++;
  return both / (x.size + y.size - both) >= 0.8;
}

const ordinal = (n: number) => (n === 1 ? "1st" : n === 2 ? "2nd" : n === 3 ? "3rd" : `${n}th`);

/** The setting, kept to something sane: 1 to 500, MAX_STEPS when unset or not a number. */
export function toolCallLimit(setting: number | undefined): number {
  return typeof setting === "number" && Number.isFinite(setting) ? Math.min(500, Math.max(1, Math.round(setting))) : MAX_STEPS;
}

/**
 * The instructions for the model, read at the start of each conversation:
 * yours for every project (~/.perihelion/QWEN.md), then the project's own,
 * AGENTS.md (for any coding agent) and QWEN.md (for the local model only),
 * at the top of the folder. All optional; the project's come last, so where
 * they're more specific they win.
 */
export const RULE_FILES = ["AGENTS.md", "QWEN.md"];
export const GLOBAL_RULES_NAME = "~/.perihelion/QWEN.md (yours, for every project)";
const MAX_RULES_CHARS = 16_000;

const capRules = (text: string) => (text.length > MAX_RULES_CHARS ? text.slice(0, MAX_RULES_CHARS) + "\n… (cut off)" : text);

export async function projectRules(host: ToolHost): Promise<{ name: string; text: string }[]> {
  const out: { name: string; text: string }[] = [];
  try {
    const mine = (await host.globalRules?.())?.trim();
    if (mine) out.push({ name: GLOBAL_RULES_NAME, text: capRules(mine) });
  } catch {
    // Unreadable: carry on without it.
  }
  const root = host.root.replace(/[\\/]+$/, "");
  for (const name of RULE_FILES) {
    try {
      const path = `${root}/${name}`;
      const [rootReal, real] = await Promise.all([host.realPath(root), host.realPath(path)]);
      if (!insideRoot(rootReal, real)) continue;
      const text = (await host.readText(real))?.trim();
      if (text) out.push({ name, text: capRules(text) });
    } catch {
      // Unreadable: carry on without it.
    }
  }
  return out;
}

/** Your message, then (separately) what's open in the editor. */
function withContext(text: string, context?: EditorContext): string {
  return context ? `${text}\n\n---\n${context.text}` : text;
}

export function systemPrompt(folderName: string, tools: boolean, rules: { name: string; text: string }[] = [], canTest = false, canFind = false): string {
  const base =
    `You are a coding assistant inside Perihelion, an IDE, working in the project folder "${folderName}". ` +
    `Be concise and practical. Use Markdown, with fenced code blocks for code.`;
  const project = rules.length
    ? `\n\nInstructions follow: the user's own for every project, then this project's. Follow them; the project's are more specific where they differ. Where they conflict with the user's latest message, ask before going ahead.\n` +
      rules.map((r) => `\n----- ${r.name} -----\n${r.text}`).join("\n")
    : "";
  if (!tools) return base + ` You can't open files yourself; ask the user to paste what you need.` + project;
  return withTools(base, canTest, canFind) + project;
}

function withTools(base: string, canTest = false, canFind = false): string {
  return (
    base +
    `\n\nYou can look at and change the project with tools:\n` +
    `- list_files, read_file and search to look around. Paths are relative to the project folder.\n` +
    (canFind ? `- search_code finds code by what it does ("where is the tax added") when you don't know the names; then read_file the places it finds.\n` : "") +
    `- edit_file to change part of a file (old_text must match exactly and appear once), write_file to create a file or replace one.\n` +
    `Writing a file never runs it. Don't create scratch, test or temporary files to try things; you can't delete files either.\n` +
    `Read a file before editing it. Make the change the user asked for rather than describing it, then say briefly what you changed. ` +
    `The user may need to approve a write before it happens; if one is rejected, don't retry it unchanged, ask what they'd like instead. ` +
    (canTest
      ? `- run_tests runs the project's tests (the user approves it first). Use it after changing behaviour; don't run it after every small edit. Give it a target (the test file or module for what you changed) unless the project is small.\n` +
        `Apart from the tests you can't run programs: when something else needs running, tell the user the command.`
      : `You can't run programs: when something needs running, tell the user the command.`)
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
    case "run_tests":
      return typeof args.target === "string" && args.target.trim() ? `Run the tests: ${args.target.trim()}` : "Run the tests";
    case "search_code":
      return `Find code: ${String(args.query ?? "")}`;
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
  turn: { input: number; output: number; ms: number; reviews?: number };
  /** Claude reviews in pair mode, over the whole conversation. */
  reviews?: number;
}

/** A place search_code found: lines `start`–`end` of `path`. */
export interface FoundCode {
  path: string;
  start: number;
  end: number;
  text: string;
}

/** The project's tests: the command (null if there isn't one) and a way to run it (check.ts, check.rs). */
/** A tool call the model wrote as text instead of making it. */
export const TEXT_TOOL_CALL = /<function=[\w-]+>|<\/?tool_call>/;

export interface Tester {
  command(): Promise<string | null>;
  run(command: string): Promise<{ code: number | null; output: string; timedOut: boolean; ms: number }>;
}

/** Runs the project's check over the files changed this message; null when there's no check to run. */
export type Checker = (changed: string[]) => Promise<CheckOutcome | null>;

/** Pair mode's reviewer: Claude's verdict on a change (claudeReview.ts), or null if it couldn't give one. */
export type Reviewer = (itemId: number, change: ProposedChange) => Promise<Review | null>;

/** How many times in one message Claude sends a change to the same file back before you decide. */
export const MAX_PAIR_ROUNDS = 2;
/** Claude reviews per message in pair mode; after that changes come straight to you. */
export const MAX_PAIR_REVIEWS = 8;

/** A message typed while the model was busy. */
export interface Queued {
  text: string;
  /** The editor as it was when you wrote it (editorContext.ts). */
  context?: EditorContext;
  /** Hand it over between two steps of the current answer (true), or after the answer (false). */
  atNextStep: boolean;
}

/** A conversation as saved on disk (~/.perihelion/local-ai/, one file per folder; see state.ts). */
export interface SavedConversation {
  version: 1;
  savedAt: number;
  /** The model picked in the panel, if not the default. */
  model?: string;
  items: Item[];
  messages: ChatMessage[];
  queued: Queued[];
  toolsOff: boolean;
  usage: Usage;
  /** Pair mode was on. */
  pair?: boolean;
}

/** Diff lines kept per change on disk (the views show 3000 at most). */
const SAVED_DIFF_LINES = 3000;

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
  queued: Queued[] = [];
  /** Replaced (not mutated) on every change. */
  usage: Usage = noUsage();

  private nextId = 1;
  private run: ChatRun | null = null;
  private stopped = false;
  /** AGENTS.md / QWEN.md as read when this conversation started. */
  private rules: { name: string; text: string }[] = [];
  /** Bumped by every message and every Stop: a run that wakes up after it was abandoned sees it's stale and quietly ends. */
  private gen = 0;
  /** The last answer failed: the queue waits rather than sending into the same error. */
  private failed = false;
  /** The tool row runTool just made, so its output can be recorded. */
  private lastTool = 0;
  private waiting = new Map<number, (yes: boolean) => void>();
  /** Why you rejected a change (Claude's notes), passed on to the model. */
  private reasons = new Map<number, string>();
  private listeners = new Set<() => void>();

  constructor(
    private chat: ChatFn,
    private host: () => ToolHost | null,
    private settings: () => Settings,
    private now: () => number = Date.now,
  ) {}

  /**
   * Pair mode: every change goes to Claude before you see it. If Claude finds
   * problems, the change goes back to the local model with Claude's notes
   * (up to MAX_PAIR_ROUNDS times per file per message); otherwise it comes to
   * you as usual, with Claude's review beside it. Claude never applies
   * anything, and your approval settings still decide what applies unasked.
   */
  pair = false;
  /** Who reviews in pair mode (state.ts wires in Claude). */
  reviewer: Reviewer | null = null;
  /** Runs the project's check after a message that changed files (state.ts wires in check.ts). */
  checker: Checker | null = null;
  /** The search_code tool (search by meaning); offered only when this is set. */
  finder: ((query: string) => Promise<FoundCode[]>) | null = null;
  /** The run_tests tool; offered to the model only when this is set. */
  tester: Tester | null = null;
  /** "Allow for this conversation" on running the tests. */
  testsAllowed = false;
  /** Writes that went through, ever (a run_tests result is stale once this moves). */
  private writeCount = 0;
  /** The last run_tests that passed: its command, and writeCount when it ran. */
  private lastPass: { command: string; writes: number } | null = null;
  /** When it was last told its tests had already passed (runTests): the target, and writeCount then. */
  private toldPassed: { target: string; writes: number } | null = null;
  /** The current (or last) message's number, for tagging its edits (Local History). */
  turnNo = 0;
  /** Files changed during the current message, and whether that's been checked since the last change. */
  private changedThisTurn = new Set<string>();
  /** The self-check (SELF_CHECK) has been asked for in this message. */
  private selfChecked = false;
  private unchecked = false;
  private checkRounds = 0;
  private pairRounds = new Map<string, number>();

  setPair(on: boolean) {
    this.pair = on;
    this.changed();
  }
  private pairCapNoted = false;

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
    this.testsAllowed = false;
    this.lastPass = null;
    this.toldPassed = null;
    this.usage = noUsage();
    this.rules = [];
    this.changed();
  }

  /** Everything needed to carry on later. Whole file contents of edits are left out (the diff stays). */
  snapshot(): Omit<SavedConversation, "savedAt" | "model"> {
    return {
      version: 1,
      items: this.items.map((it) =>
        it.kind === "tool" && it.change
          ? { ...it, change: { ...it.change, before: it.change.before === null ? null : "", after: "", diff: it.change.diff.slice(0, SAVED_DIFF_LINES) } }
          : it,
      ),
      messages: this.messages,
      queued: this.queued,
      toolsOff: this.toolsOff,
      pair: this.pair,
      usage: this.usage.since ? this.usageSoFar() : this.usage,
    };
  }

  /** The usage as if the current message ended now. */
  private usageSoFar(): Usage {
    const ms = Math.max(0, this.now() - this.usage.since);
    return { ...this.usage, since: 0, workMs: this.usage.workMs + ms, turn: { ...this.usage.turn, ms } };
  }

  /**
   * Picks a saved conversation back up. Anything that was mid-way when it was
   * saved (a reply streaming, a tool running, an edit waiting for you) is marked
   * interrupted, and the model is told so; edits are never re-proposed or applied.
   * Returns false (and changes nothing) if it's busy or the data isn't usable.
   */
  restore(saved: unknown): boolean {
    if (this.busy) return false;
    const s = saved as Partial<SavedConversation> | null;
    if (!s || s.version !== 1 || !Array.isArray(s.items) || !Array.isArray(s.messages)) return false;
    let interrupted = 0;
    const items = s.items.map((it): Item => {
      if (it.kind === "assistant" && it.streaming) return { ...it, streaming: false };
      if (it.kind === "check" && it.status === "running") return { ...it, status: "error", note: "Interrupted: Perihelion closed first" };
      if (it.kind === "tool" && (it.status === "running" || it.status === "reviewing" || it.status === "waiting")) {
        interrupted++;
        return { ...it, status: "error", result: "Interrupted: Perihelion closed first", ...(it.review?.status === "running" ? { review: { ...it.review, status: "error" as const, error: "Interrupted" } } : {}) };
      }
      return it;
    });
    // Every tool call the model made needs an answer in its history, or it gets confused.
    const messages = [...s.messages];
    const lastCall = messages.map((m) => m.role === "assistant" && !!m.tool_calls?.length).lastIndexOf(true);
    if (lastCall >= 0) {
      const calls = messages[lastCall].tool_calls ?? [];
      const answered = messages.slice(lastCall + 1).filter((m) => m.role === "tool").length;
      for (const call of calls.slice(answered)) {
        messages.push({ role: "tool", tool_name: call.function?.name ?? "", content: "Not run: Perihelion was closed before this finished. Nothing was changed; ask again if it's still needed." });
      }
    }
    this.items = items;
    this.messages = messages;
    // Older saves kept plain strings.
    this.queued = Array.isArray(s.queued)
      ? s.queued.flatMap((q: unknown): Queued[] =>
          typeof q === "string" ? [{ text: q, atNextStep: false }] : q && typeof (q as Queued).text === "string" ? [{ text: (q as Queued).text, atNextStep: !!(q as Queued).atNextStep }] : [],
        )
      : [];
    this.toolsOff = !!s.toolsOff;
    if (typeof s.pair === "boolean") this.pair = s.pair;
    this.allowEdits = false; // "allow edits" is never carried over
    this.usage = { ...noUsage(), ...(s.usage ?? {}), since: 0 };
    this.nextId = items.reduce((m, it) => Math.max(m, it.id), 0) + 1;
    this.turnNo = items.reduce((m, it) => (it.kind === "user" && it.turn ? Math.max(m, it.turn) : m), 0);
    if (interrupted) this.add({ kind: "note", text: `Perihelion closed while ${interrupted === 1 ? "a step was" : `${interrupted} steps were`} in progress, so ${interrupted === 1 ? "it was" : "they were"} stopped. Send a message to carry on.` });
    this.changed();
    return true;
  }

  /**
   * Sends now, or (while the model is busy) queues it. With `atNextStep` (what
   * you type in the panel) it's handed to the model between two steps of the
   * current answer, so you can steer it while it works; otherwise (editor
   * actions, hand-offs) it waits until the answer is finished and goes as a
   * new message.
   */
  enqueue(text: string, opts: { atNextStep?: boolean; context?: EditorContext } = {}) {
    if (!text.trim()) return;
    if (!this.busy) return void this.send(text.trim(), opts.context);
    this.queued = [...this.queued, { text: text.trim(), atNextStep: !!opts.atNextStep, ...(opts.context ? { context: opts.context } : {}) }];
    this.changed();
  }

  /** Drops one queued message. */
  unqueue(index: number) {
    this.queued = this.queued.filter((_, i) => i !== index);
    this.changed();
  }

  /** Empties the queue and returns what was in it (Stop puts it back in the input box). */
  takeQueued(): string[] {
    const q = this.queued.map((m) => m.text);
    this.queued = [];
    this.changed();
    return q;
  }

  /** Hands the "at the next step" messages to the model now, between two steps. */
  private deliverMidway() {
    const now = this.queued.filter((q) => q.atNextStep);
    if (!now.length) return;
    this.queued = this.queued.filter((q) => !q.atNextStep);
    for (const q of now) {
      this.add({ kind: "user", text: q.text, midway: true, ...(q.context ? { context: q.context.label } : {}) });
      this.messages.push({ role: "user", content: withContext(q.text, q.context) });
    }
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
    this.usage = this.usageSoFar();
    for (const it of this.items) if (it.kind === "assistant" && it.streaming) this.patch(it.id, { streaming: false });
    this.changed();
  }

  /** Stopped, or overtaken by a newer message. */
  private halted(gen: number) {
    return this.stopped || gen !== this.gen;
  }

  /** Records Claude's review of a change (claudeReview.ts streams into this). */
  setReview(itemId: number, review: Review) {
    if (this.items.some((i) => i.id === itemId && i.kind === "tool")) this.patch(itemId, { review });
  }

  /** The user's answer to a proposed write. */
  answer(itemId: number, yes: boolean, allowRest = false, reason?: string) {
    if (yes && allowRest) {
      // "For this conversation": running the tests, or edits, whichever this was.
      const it = this.items.find((i) => i.id === itemId);
      if (it?.kind === "tool" && it.name === "run_tests") this.testsAllowed = true;
      else this.allowEdits = true;
    }
    if (!yes && reason && this.waiting.has(itemId)) this.reasons.set(itemId, reason);
    this.waiting.get(itemId)?.(yes);
    this.waiting.delete(itemId);
  }

  /** Sends a message; `context` is what's open in the editor (editorContext.ts), added after your text. */
  async send(text: string, context?: EditorContext): Promise<void> {
    if (this.busy || !text.trim()) return;
    const host = this.host();
    this.turnNo++;
    this.add({ kind: "user", text, turn: this.turnNo, ...(context ? { context: context.label } : {}) });
    this.busy = true;
    this.stopped = false;
    this.failed = false;
    const gen = ++this.gen;
    this.usage = { ...this.usage, since: this.now(), turn: { input: 0, output: 0, ms: 0, reviews: 0 } };
    this.pairRounds = new Map();
    this.pairCapNoted = false;
    this.changedThisTurn = new Set();
    this.selfChecked = false;
    this.toldPassed = null;
    this.unchecked = false;
    this.checkRounds = 0;
    this.changed();
    try {
      if (!this.messages.length) {
        // A new conversation: the project's own instructions go in with Perihelion's.
        const rules = host ? await projectRules(host) : [];
        if (gen !== this.gen) return;
        this.rules = rules;
        this.messages.push({ role: "system", content: systemPrompt(host ? basename(host.root) : "(no folder open)", !!host && !this.toolsOff, rules, !!this.tester, !!this.finder) });
        if (rules.length) this.add({ kind: "note", text: `Following ${rules.map((r) => (r.name === GLOBAL_RULES_NAME ? "your instructions (~/.perihelion/QWEN.md)" : r.name)).join(", ")}.` });
      }
      this.messages.push({ role: "user", content: withContext(text, context) });
      await this.loop(gen);
      // Paused (loop guard, step limit) with changes made: still show whether they pass.
      if (gen === this.gen && !this.stopped && this.unchecked) await this.checkChanges(gen, false);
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
      await this.send(next.text, next.context);
    }
  }

  private async loop(gen: number) {
    // Counts tool calls, not replies: one reply can ask for several.
    let calls = 0;
    // Going in circles: the same reply again, or the same file written over and over.
    let lastText = "";
    const writes = new Map<string, number>();
    const pause = (why: string) => this.add({ kind: "note", text: `Paused: ${why} Send a message to steer it, or "continue" if it was on track.` });
    for (;;) {
      if (this.halted(gen)) return;
      const reply = await this.ask(gen);
      if (!reply) return;
      if (!reply.tool_calls?.length) {
        // It thinks it's done: if it changed files, check them first.
        if (await this.checkChanges(gen)) {
          // Fixing the check's errors is new work: the going-in-circles counts start over.
          writes.clear();
          lastText = "";
          continue;
        }
        if (this.askSelfCheck(gen)) {
          writes.clear();
          lastText = "";
          continue;
        }
        return;
      }
      // Told its tests had already passed, it asks to run them again with
      // nothing changed: it's finished, whatever it says. 10-23 to 10-26:
      // after "Not run: these tests already passed", qwen3-coder wrote its
      // summary and asked again, two or three times a round.
      const told = this.toldPassed;
      if (told && told.writes === this.writeCount && reply.tool_calls.every((c) => c.function?.name === "run_tests" && testTarget(parseArgs(c.function.arguments).target) === told.target)) {
        this.answerUnrun(reply, "Not run: you were told these tests already passed, and nothing has changed since. You're finished.");
        this.add({ kind: "note", text: "It asked to run the tests again after being told they'd passed; taken as finished." });
        if (this.askSelfCheck(gen)) {
          writes.clear();
          lastText = "";
          continue;
        }
        return;
      }
      if (lastText && similarText(lastText, reply.content ?? "")) {
        this.answerUnrun(reply, "Not run: you were repeating your previous reply. Stop and wait for the user.");
        return pause("it repeated its previous reply almost word for word.");
      }
      lastText = reply.content ?? "";
      for (const call of reply.tool_calls) {
        if (this.halted(gen)) return;
        const name = call.function?.name ?? "";
        // Only writes that went through count: a failed edit (text not found) is a normal retry.
        const writePath = WRITE_TOOLS.has(name) ? String(parseArgs(call.function?.arguments).path ?? "") : null;
        if (writePath !== null) {
          const path = writePath;
          const n = (writes.get(path) ?? 0) + 1;
          if (n > MAX_WRITES_PER_FILE) {
            this.answerUnrun(reply, `Not run: you've already written ${path} ${MAX_WRITES_PER_FILE} times for this message. Stop and wait for the user.`);
            return pause(`it tried to write ${path} a ${ordinal(n)} time for the same message.`);
          }
        }
        const limit = toolCallLimit(this.settings().maxToolCalls);
        if (calls >= limit) {
          this.add({ kind: "note", text: `Paused after ${limit} tool calls (the limit per message, in Settings → Local AI). Send "continue" to let it carry on.` });
          return;
        }
        calls++;
        const content = await this.runTool(call);
        if (gen !== this.gen && this.busy) return; // a newer message has taken over
        if (writePath !== null) {
          const row = this.items.find((i) => i.id === this.lastTool);
          if (row?.kind === "tool" && row.status !== "error") writes.set(writePath, (writes.get(writePath) ?? 0) + 1);
        }
        this.patch(this.lastTool, { output: content });
        this.messages.push({ role: "tool", tool_name: call.function?.name ?? "", content });
      }
      // Between this step and the next: anything you typed meanwhile goes in now.
      if (!this.halted(gen)) this.deliverMidway();
    }
  }

  /**
   * After a reply that ends the model's work, if files changed since the last
   * check: run the project's check. Errors in those files go back to the
   * model (up to MAX_CHECK_ROUNDS times) and it carries on; returns true then.
   */
  private async checkChanges(gen: number, sendBack = true): Promise<boolean> {
    if (!this.unchecked || !this.checker || this.halted(gen)) return false;
    this.unchecked = false;
    const changed = [...this.changedThisTurn];
    const item = this.add<Extract<Item, { kind: "check" }>>({ kind: "check", command: "", status: "running" });
    const checker = this.checker;
    // Stop doesn't wait for a slow check.
    const result = await new Promise<CheckOutcome | null>((resolve) => {
      this.waiting.set(item.id, () => resolve(null));
      checker(changed).then(resolve, (e) => resolve({ command: "", status: "error", output: "", relevant: [], ms: 0, note: String(e) }));
    });
    this.waiting.delete(item.id);
    if (!result || this.halted(gen)) {
      this.items = this.items.filter((i) => i.id !== item.id);
      this.changed();
      return false;
    }
    const back = sendBack && result.status === "failed" && result.relevant.length > 0 && this.checkRounds < MAX_CHECK_ROUNDS;
    const overToYou = result.status === "failed" && result.relevant.length > 0 && !back;
    this.patch(item.id, { ...result, sentBack: back, ...(overToYou ? { note: sendBack ? `Still failing after ${MAX_CHECK_ROUNDS} tries; over to you.` : "It was paused, so these weren't sent back; over to you." } : {}) });
    if (!back) return false;
    this.checkRounds++;
    this.messages.push({ role: "user", content: checkFeedback(result) });
    return true;
  }

  /** run_tests: the project's test command, after you've said yes (once per conversation if you like). */
  private async runTests(itemId: number, tester: Tester, fail: (e: string) => string, args: Record<string, unknown>): Promise<string> {
    const base = await tester.command();
    if (!base) return fail("this project has no test command (set one in Settings → Local AI)");
    const target = testTarget(args.target);
    if (target === null) return fail("target must be test files or module names (letters, digits, . / _ : -), space-separated");
    const command = target ? `${base} ${target}` : base;
    // The same tests again with nothing changed since they passed: nothing to
    // learn. qwen3-coder re-ran a passing file five times in a row, thinking
    // for minutes between, instead of finishing.
    if (this.lastPass && this.lastPass.command === command && this.lastPass.writes === this.writeCount) {
      this.toldPassed = { target, writes: this.writeCount };
      this.patch(itemId, { args: { command }, status: "done", result: "Already passed" });
      return `Not run: these tests already passed, and no file has changed since. You're done with them: finish by telling the user what you changed and that the tests pass.`;
    }
    this.patch(itemId, { args: { command } });
    if (!this.testsAllowed) {
      if (this.stopped) return fail("stopped");
      this.patch(itemId, { status: "waiting" });
      const yes = await new Promise<boolean>((resolve) => this.waiting.set(itemId, resolve));
      this.waiting.delete(itemId);
      if (!yes) {
        this.patch(itemId, { status: "rejected" });
        return this.stopped ? "The user stopped the conversation." : "The user didn't want the tests run now. Carry on without them, or ask.";
      }
      this.patch(itemId, { status: "running" });
    }
    const run = await tester.run(command);
    this.lastPass = run.code === 0 && !run.timedOut ? { command, writes: this.writeCount } : null;
    const report = testReport(command, run);
    this.patch(itemId, { status: run.code === 0 ? "done" : "error", result: run.timedOut ? "Timed out" : run.code === 0 ? "Passed" : `Failed (exit ${run.code})` });
    return report;
  }

  /** The tools a request offers the model when it can use tools (tools/qwen saves them with the transcript). */
  offeredTools(): ToolSpec[] {
    return [...TOOLS, ...(this.finder ? [SEARCH_CODE_TOOL] : []), ...(this.tester ? [RUN_TESTS_TOOL] : [])];
  }

  /** Once per message, when it's finishing with files changed: asks it to check its work against the request. True if it asked. */
  private askSelfCheck(gen: number): boolean {
    if (this.selfChecked || this.changedThisTurn.size === 0 || this.settings().selfCheck === false || this.halted(gen)) return false;
    this.selfChecked = true;
    this.add({ kind: "note", text: "Asked it to check its work against the request before finishing." });
    this.messages.push({ role: "user", content: SELF_CHECK });
    return true;
  }

  /** Answers a reply's tool calls without running them, so the model's history stays well-formed. */
  private answerUnrun(reply: ChatMessage, why: string) {
    const answered = this.messages.slice(this.messages.lastIndexOf(reply) + 1).filter((m) => m.role === "tool").length;
    for (const call of (reply.tool_calls ?? []).slice(answered)) this.messages.push({ role: "tool", tool_name: call.function?.name ?? "", content: why });
  }

  /** One request to the model. Returns its message, or null if it failed or was stopped. */
  private async ask(gen: number, retries = 0): Promise<ChatMessage | null> {
    // (retries: asks again after an unreadable or text-only tool call, at most twice)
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
        ...(useTools ? { tools: this.offeredTools() } : {}),
        ...(s.contextLength > 0 ? { options: { num_ctx: s.contextLength } } : {}),
        ...(s.think === false ? { think: false } : {}),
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
        if (this.messages[0]?.role === "system") this.messages[0] = { role: "system", content: systemPrompt(host ? basename(host.root) : "", false, this.rules) };
        return this.ask(gen);
      }
      // Ollama couldn't read the model's tool call (malformed XML): the next try is usually fine.
      if (useTools && retries < 2 && /XML syntax error|error parsing tool call|failed to parse .*tool/i.test(msg)) {
        this.items = this.items.filter((x) => x.id !== item.id);
        this.add({ kind: "note", text: "Ollama couldn't read the model's last tool call; asking it again." });
        return this.ask(gen, retries + 1);
      }
      if (!text && !calls.length) this.items = this.items.filter((x) => x.id !== item.id);
      this.add({ kind: "error", text: msg });
      this.failed = true;
      return null;
    }
    this.patch(item.id, { text, thinking, streaming: false, stats });
    // A tool call written out as text (qwen3-coder's <function=…> format that
    // Ollama didn't turn into a call): taken as the answer, it would end the
    // task mid-sentence ("Let me look at the file… <function=read_file>"). Ask again.
    if (useTools && !calls.length && retries < 2 && TEXT_TOOL_CALL.test(text) && !this.halted(gen)) {
      this.items = this.items.filter((x) => x.id !== item.id);
      this.add({ kind: "note", text: "The model wrote its tool call as text instead of making it; asking it again." });
      return this.ask(gen, retries + 1);
    }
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
      if (name === "run_tests" && this.tester) return await this.runTests(item.id, this.tester, fail, args);
      if (name === "search_code" && this.finder) {
        const q = typeof args.query === "string" ? args.query.trim() : "";
        if (!q) return fail("query is required");
        let hits: FoundCode[];
        try {
          hits = await this.finder(q);
        } catch (e) {
          return fail(e instanceof Error ? e.message : String(e));
        }
        this.patch(item.id, { status: "done", result: `${hits.length} place${hits.length === 1 ? "" : "s"}` });
        if (!hits.length) return "Nothing close. Try other words, or search for a name.";
        // Numbered like read_file, with the file's own line numbers.
        const numbered = (h: FoundCode) => h.text.split("\n").map((l, i) => `${h.start + i}| ${l}`).join("\n");
        return clip(hits.map((h) => `${h.path}, lines ${h.start}-${h.end}:\n${numbered(h)}`).join("\n\n"));
      }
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
        const r = applyEdit(before, args.old_text, typeof args.new_text === "string" ? tidyWhitespace(where.rel, args.new_text, false) : args.new_text);
        if (!r.ok) return fail(r.error);
        after = r.text;
      } else {
        if (typeof args.content !== "string") return fail("content is required");
        const refused = runAttempt(where.rel, args.content, before !== null);
        if (refused) return fail(refused);
        after = tidyWhitespace(where.rel, args.content, true);
      }
      if (before === after) {
        this.patch(item.id, { status: "done", result: "No change" });
        return "The file already has that content; nothing was changed.";
      }
      const diff = lineDiff(before ?? "", after);
      const change: ProposedChange = { rel: where.rel, path: where.path, before, after, diff, ...(({ added, removed }) => ({ added, removed }))(diffStat(diff)) };
      // Files that can run commands are always shown first, whatever the settings say.
      // Pair mode: Claude looks first.
      let forceAsk = false;
      let review: Review | null = null;
      if (this.pair && this.reviewer && !this.stopped) {
        const turnReviews = this.usage.turn.reviews ?? 0;
        if (turnReviews >= MAX_PAIR_REVIEWS) {
          if (!this.pairCapNoted) {
            this.pairCapNoted = true;
            this.add({ kind: "note", text: `Claude has reviewed ${MAX_PAIR_REVIEWS} changes for this message; the rest come straight to you.` });
          }
        } else {
          this.patch(item.id, { status: "reviewing", change });
          this.usage = { ...this.usage, reviews: (this.usage.reviews ?? 0) + 1, turn: { ...this.usage.turn, reviews: turnReviews + 1 } };
          const reviewer = this.reviewer;
          // "Skip review" (answer) or Stop stop waiting for Claude.
          review = await new Promise<Review | null>((resolve) => {
            this.waiting.set(item.id, () => resolve(null));
            reviewer(item.id, change).then(resolve, () => resolve(null));
          });
          this.waiting.delete(item.id);
          this.reasons.delete(item.id);
          if (this.stopped) {
            this.patch(item.id, { status: "rejected", change });
            return "The user stopped the conversation.";
          }
          if (review?.status === "done" && review.verdict === "problems") {
            const rounds = (this.pairRounds.get(where.rel) ?? 0) + 1;
            this.pairRounds.set(where.rel, rounds);
            if (rounds <= MAX_PAIR_ROUNDS) {
              this.patch(item.id, { status: "rejected", change, review, result: "Claude sent it back" });
              return `Nothing was written: a reviewer (Claude) checks each change before the user sees it, and found problems.\n\n${rejectionNotes(review)}`;
            }
            forceAsk = true; // it's had its tries: you decide, with Claude's notes beside it
          }
          if (review) this.patch(item.id, { review });
        }
      }
      const preApproved = !forceAsk && skipsApproval(where.rel, before === null, this.settings().approval, this.allowEdits);
      const yes = preApproved || (await this.askApproval(item.id, change));
      if (!yes) {
        this.patch(item.id, { status: "rejected", change });
        const reason = this.reasons.get(item.id);
        this.reasons.delete(item.id);
        if (this.stopped) return "The user stopped the conversation.";
        return reason ? `The user rejected this change. Nothing was written.\n\n${reason}` : "The user rejected this change. Nothing was written.";
      }
      // While the change waited for approval, the file may have changed: never write over that.
      if (host.hasUnsavedEdits(where.path) || (await host.readText(real)) !== before) {
        this.patch(item.id, { status: "error", change, result: "Changed meanwhile" });
        return `${where.rel} changed while the change waited for approval, so nothing was written. Read it again and redo the change.`;
      }
      await host.writeText(real, after);
      host.afterWrite(where.path);
      this.writeCount++;
      this.patch(item.id, { status: "done", change, result: before === null ? "Created" : `+${change.added} −${change.removed}` });
      this.changedThisTurn.add(where.rel);
      this.unchecked = true;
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
