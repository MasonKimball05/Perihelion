// A minimal JSON-RPC 2.0 client: the protocol half of the Language Server
// Protocol (Rust's lsp.rs only moves the bytes).
//
// Three kinds of message travel in each direction:
//   request       { id, method, params }   – expects exactly one response
//   response      { id, result | error }   – answers a request by id
//   notification  { method, params }       – fire-and-forget, no id
//
// The server sends requests too (e.g. "workspace/configuration": "what are
// your Python settings?"), so the client must answer those as well.

export class RpcError extends Error {
  constructor(
    public code: number,
    message: string,
  ) {
    super(message);
  }
}

type Pending = { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> };
type RequestHandler = (params: unknown) => unknown | Promise<unknown>;
type NotificationHandler = (params: unknown) => void;

export class LspClient {
  private nextId = 1;
  private pending = new Map<number | string, Pending>();
  private requestHandlers = new Map<string, RequestHandler>();
  private notificationHandlers = new Map<string, NotificationHandler>();

  constructor(private send: (json: string) => void | Promise<void>) {}

  request<T = unknown>(method: string, params: unknown, timeoutMs = 15_000): Promise<T> {
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`${method} timed out`));
      }, timeoutMs);
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject, timer });
      Promise.resolve(this.send(JSON.stringify({ jsonrpc: "2.0", id, method, params }))).catch((e) => {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(e instanceof Error ? e : new Error(String(e)));
      });
    });
  }

  /** Notifications have no reply, so a failed send is only worth a warning. */
  notify(method: string, params: unknown): Promise<void> {
    return Promise.resolve(this.send(JSON.stringify({ jsonrpc: "2.0", method, params }))).catch((e) =>
      console.warn(`LSP ${method} not sent:`, e),
    );
  }

  onRequest(method: string, handler: RequestHandler) {
    this.requestHandlers.set(method, handler);
  }

  onNotification(method: string, handler: NotificationHandler) {
    this.notificationHandlers.set(method, handler);
  }

  /** Feed every message body the server sends in here. */
  async handle(raw: string) {
    let msg: { id?: number | string; method?: string; params?: unknown; result?: unknown; error?: { code: number; message: string } };
    try {
      msg = JSON.parse(raw);
    } catch {
      return; // not JSON: ignore rather than crash the client
    }
    if (msg.id !== undefined && msg.method === undefined) {
      // A response to one of our requests.
      const p = this.pending.get(msg.id);
      if (!p) return;
      this.pending.delete(msg.id);
      clearTimeout(p.timer);
      if (msg.error) p.reject(new RpcError(msg.error.code, msg.error.message));
      else p.resolve(msg.result ?? null);
    } else if (msg.id !== undefined && msg.method) {
      // A request from the server: we must reply, even if it's "not supported".
      const h = this.requestHandlers.get(msg.method);
      if (!h) {
        await this.send(JSON.stringify({ jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: `Unhandled method ${msg.method}` } }));
        return;
      }
      try {
        const result = await h(msg.params);
        await this.send(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: result ?? null }));
      } catch (e) {
        await this.send(JSON.stringify({ jsonrpc: "2.0", id: msg.id, error: { code: -32603, message: String(e) } }));
      }
    } else if (msg.method) {
      this.notificationHandlers.get(msg.method)?.(msg.params);
    }
  }

  /** Fails every in-flight request, e.g. when the server process dies. */
  dispose(reason = "language server stopped") {
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      p.reject(new Error(reason));
    }
    this.pending.clear();
  }
}
