// The protocol half of the Debug Adapter Protocol (src-tauri/src/dap.rs only
// moves the bytes).
//
// DAP looks like LSP's JSON-RPC but isn't quite: every message has a `seq`
// number and a `type`:
//   request   { seq, type: "request",  command, arguments }
//   response  { seq, type: "response", request_seq, success, command, body | message }
//   event     { seq, type: "event",    event, body }
// Like LSP, the adapter can also send *requests* to us ("reverse requests"),
// e.g. runInTerminal: "please start the program in your terminal".

export class DapError extends Error {
  constructor(
    public command: string,
    message: string,
  ) {
    super(message);
  }
}

interface Message {
  seq: number;
  type: "request" | "response" | "event";
  command?: string;
  arguments?: unknown;
  request_seq?: number;
  success?: boolean;
  message?: string;
  body?: unknown;
  event?: string;
}

type Pending = { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout>; command: string };

export class DapClient {
  private seq = 1;
  private pending = new Map<number, Pending>();
  private events = new Map<string, Set<(body: never) => void>>();
  private reverse = new Map<string, (args: never) => unknown | Promise<unknown>>();

  constructor(private send: (json: string) => void | Promise<void>) {}

  request<T = unknown>(command: string, args?: unknown, timeoutMs = 30_000): Promise<T> {
    const seq = this.seq++;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(seq);
        reject(new DapError(command, `${command} timed out`));
      }, timeoutMs);
      this.pending.set(seq, { resolve: resolve as (v: unknown) => void, reject, timer, command });
      Promise.resolve(this.send(JSON.stringify({ seq, type: "request", command, arguments: args }))).catch((e) => {
        clearTimeout(timer);
        this.pending.delete(seq);
        reject(e instanceof Error ? e : new Error(String(e)));
      });
    });
  }

  /** Listens for an event ("stopped", "output", ...). Returns an unsubscribe function. */
  on<T>(event: string, handler: (body: T) => void): () => void {
    if (!this.events.has(event)) this.events.set(event, new Set());
    const set = this.events.get(event)!;
    set.add(handler as (body: never) => void);
    return () => set.delete(handler as (body: never) => void);
  }

  /** Answers a request the adapter sends us (runInTerminal, startDebugging...). */
  onRequest<A>(command: string, handler: (args: A) => unknown | Promise<unknown>) {
    this.reverse.set(command, handler as (args: never) => unknown);
  }

  async handle(raw: string) {
    let m: Message;
    try {
      m = JSON.parse(raw);
    } catch {
      return;
    }
    if (m.type === "response" && m.request_seq !== undefined) {
      const p = this.pending.get(m.request_seq);
      if (!p) return;
      this.pending.delete(m.request_seq);
      clearTimeout(p.timer);
      if (m.success) p.resolve(m.body ?? null);
      else p.reject(new DapError(p.command, m.message ?? `${p.command} failed`));
    } else if (m.type === "event" && m.event) {
      this.events.get(m.event)?.forEach((h) => h(m.body as never));
    } else if (m.type === "request" && m.command) {
      const h = this.reverse.get(m.command);
      const reply = (success: boolean, body?: unknown, message?: string) =>
        this.send(JSON.stringify({ seq: this.seq++, type: "response", request_seq: m.seq, command: m.command, success, body, message }));
      if (!h) return void (await reply(false, undefined, `Perihelion doesn't support ${m.command}`));
      try {
        await reply(true, (await h(m.arguments as never)) ?? {});
      } catch (e) {
        await reply(false, undefined, String(e));
      }
    }
  }

  dispose(reason = "debug adapter stopped") {
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      p.reject(new DapError(p.command, reason));
    }
    this.pending.clear();
  }
}
