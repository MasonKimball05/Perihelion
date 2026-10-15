// Parses `claude -p --output-format stream-json --verbose --include-partial-messages`.
//
// Claude Code prints one JSON object per line. The ones that matter here:
//
//   {"type":"system","subtype":"init","model":"claude-haiku-…",…}
//   {"type":"stream_event","event":{"type":"message_start","message":{"id":"msg_1",…}}}
//   {"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"It"}}}
//   {"type":"assistant","message":{"id":"msg_1","content":[{"type":"text","text":"It's…"}]}}
//   {"type":"result","subtype":"success","is_error":false,"result":"It's…","total_cost_usd":0.002}
//
// Text arrives twice: as deltas while it streams, then whole in the
// "assistant" message. We show the deltas and use the whole message only
// for a message that never streamed (older versions, or partials turned off).
// Anything unrecognised is ignored, so new event types don't break it.

export interface StreamState {
  /** The answer so far, as Markdown. */
  text: string;
  /** What Claude is doing when it isn't writing ("Reading src/a.ts…"). */
  status: string | null;
  done: boolean;
  error: string | null;
  model: string | null;
  costUsd: number | null;
}

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (v && typeof v === "object" && !Array.isArray(v) ? (v as Json) : {});
const str = (v: unknown): string | null => (typeof v === "string" ? v : null);

/** A short description of a tool call: "Reading a.ts", "Searching for foo". */
export function describeTool(name: string, input: Json): string {
  const file = str(input.file_path) ?? str(input.path);
  const short = file ? file.slice(file.lastIndexOf("/") + 1) : null;
  switch (name) {
    case "Read":
      return short ? `Reading ${short}…` : "Reading…";
    case "Grep":
      return str(input.pattern) ? `Searching for ${str(input.pattern)}…` : "Searching…";
    case "Glob":
      return str(input.pattern) ? `Finding ${str(input.pattern)}…` : "Finding files…";
    default:
      return `Using ${name}…`;
  }
}

export class StreamParser {
  state: StreamState = { text: "", status: null, done: false, error: null, model: null, costUsd: null };
  /** Messages whose text we've already shown from deltas. */
  private streamed = new Set<string>();
  private current: string | null = null;
  /** A new message started after some text: separate it with a blank line. */
  private gap = false;

  private append(t: string) {
    if (!t) return;
    if (this.gap && this.state.text && !this.state.text.endsWith("\n\n")) {
      this.state.text = this.state.text.replace(/\n?$/, "\n\n");
    }
    this.gap = false;
    this.state.text += t;
    this.state.status = null;
  }

  /** Feeds one line of output. Returns true if the state changed. */
  push(line: string): boolean {
    let o: Json;
    try {
      o = obj(JSON.parse(line));
    } catch {
      return false; // not JSON (a warning printed to stdout): ignore
    }
    const before = JSON.stringify(this.state);
    switch (o.type) {
      case "system":
        if (o.subtype === "init") this.state.model = str(o.model);
        break;
      case "stream_event": {
        const ev = obj(o.event);
        if (ev.type === "message_start") {
          this.current = str(obj(ev.message).id);
          this.gap = true;
        } else if (ev.type === "content_block_start") {
          const block = obj(ev.content_block);
          if (block.type === "tool_use") this.state.status = describeTool(str(block.name) ?? "a tool", {});
          else if (block.type === "thinking") this.state.status = this.state.status ?? "Thinking…";
        } else if (ev.type === "content_block_delta") {
          const d = obj(ev.delta);
          if (d.type === "text_delta" && str(d.text)) {
            if (this.current) this.streamed.add(this.current);
            this.append(str(d.text)!);
          }
        }
        break;
      }
      case "assistant": {
        const msg = obj(o.message);
        const id = str(msg.id);
        const content = Array.isArray(msg.content) ? msg.content.map(obj) : [];
        for (const block of content) {
          if (block.type === "text" && !(id && this.streamed.has(id))) {
            if (id !== this.current) this.gap = true;
            this.append(str(block.text) ?? "");
          } else if (block.type === "tool_use") {
            this.state.status = describeTool(str(block.name) ?? "a tool", obj(block.input));
          }
        }
        break;
      }
      case "result": {
        this.state.done = true;
        this.state.status = null;
        this.state.costUsd = typeof o.total_cost_usd === "number" ? o.total_cost_usd : null;
        const result = str(o.result);
        if (o.is_error === true || (o.subtype && o.subtype !== "success")) {
          this.state.error = result || `Claude stopped (${String(o.subtype ?? "error")})`;
        } else if (!this.state.text.trim() && result) {
          this.state.text = result;
        }
        break;
      }
    }
    return JSON.stringify(this.state) !== before;
  }

  /** The process exited. Fills in an error if it ended without a result. */
  finish(code: number | null, stderr: string) {
    if (this.state.done) return;
    this.state.done = true;
    this.state.status = null;
    if (code !== 0 || !this.state.text) this.state.error = explainFailure(stderr, code);
  }
}

/** Turns a failed run's stderr into something to tell the user. */
export function explainFailure(stderr: string, code: number | null): string {
  const s = stderr.trim();
  if (/not (logged|signed) in|log ?in|authenticat|\/login/i.test(s)) {
    return "Claude Code isn't logged in. Run `claude` once in a terminal and sign in, then try again.";
  }
  if (/command not found|No such file|ENOENT/i.test(s)) {
    return "Couldn't run Claude Code. Check `claude.command` in settings.json.";
  }
  const last = s.split("\n").filter(Boolean).slice(-3).join("\n");
  return last || (code === null ? "Claude stopped." : `Claude exited with code ${code}.`);
}
