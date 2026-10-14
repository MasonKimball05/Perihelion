// Starts language servers on demand and keeps them in sync with open editors.
//
// The life of a Python file in Loom:
//   open tab  → start every server for Python that isn't running (say
//               basedpyright and Ruff) → "initialize" handshake → "didOpen"
//   type      → "textDocument/didChange" to each (debounced, whole text)
//   Cmd+S     → "textDocument/didSave"
//   close tab → "textDocument/didClose"
// Each server answers with "textDocument/publishDiagnostics" whenever it has
// re-checked something; the manager merges every server's list into the
// squiggles and the Problems panel.
//
// Which servers exist comes from servers.ts (settings + the extension
// catalog). Installing or removing one calls refresh(), which starts or
// stops servers for files that are already open.

import { setDiagnostics, type Diagnostic as CmDiagnostic } from "@codemirror/lint";
import * as api from "../api";
import { basename, on } from "../api";
import { getState, update, type Diagnostic } from "../store";
import { deepMerge } from "../settings";
import { viewForPath } from "../editor/registry";
import { LspClient } from "./client";
import { fromLsp, pathToUri, uriToPath, type LspPosition } from "./positions";
import { section, serversFor, type ServerConfig } from "./servers";
import { currentServers } from "./catalog";

interface Server {
  config: ServerConfig;
  /** The config it was started with, to notice when settings change it. */
  signature: string;
  id: number | null;
  client: LspClient;
  ready: Promise<boolean>;
  capabilities: Record<string, unknown>;
}

interface Doc {
  languageId: string;
  version: number;
  text: () => string;
  timer?: ReturnType<typeof setTimeout>;
  /** Names of the servers this document has been opened in. */
  servers: Set<string>;
}

interface LspDiagnostic {
  range: { start: LspPosition; end: LspPosition };
  severity?: 1 | 2 | 3 | 4;
  message: string;
  source?: string;
}

const SEVERITY = { 1: "error", 2: "warning", 3: "info", 4: "hint" } as const;
const signature = (c: ServerConfig) => JSON.stringify([c.command, c.args, c.languages, c.initializationOptions, c.settings]);

class LspManager {
  private servers = new Map<string, Server>();
  private byProcess = new Map<number, Server>();
  private docs = new Map<string, Doc>();
  /** path → server name → that server's latest diagnostics. */
  private diags = new Map<string, Map<string, LspDiagnostic[]>>();
  private listening = false;

  private listen() {
    if (this.listening) return;
    this.listening = true;
    on.lspMessage(({ id, message }) => this.byProcess.get(id)?.client.handle(message));
    on.lspLog(({ message }) => console.debug("[lsp]", message));
    on.lspExit((id) => {
      const s = this.byProcess.get(id);
      this.byProcess.delete(id);
      if (!s || this.servers.get(s.config.name) !== s) return;
      s.client.dispose();
      this.forget(s.config.name);
      this.setStatus(s.config.name, "stopped (crashed?)");
    });
  }

  private setStatus(name: string, status: string) {
    update((s) => ({ lsp: { ...s.lsp, [name]: status } }));
  }

  /** The servers configured for a language right now (running or not). */
  configsFor(languageId: string): ServerConfig[] {
    return serversFor(currentServers(), languageId);
  }

  /** A running, initialised server, starting it if needed. */
  private async server(config: ServerConfig): Promise<Server | null> {
    const root = getState().root;
    if (!root) return null;
    let s = this.servers.get(config.name);
    if (!s) {
      s = this.start(config, root);
      this.servers.set(config.name, s);
    }
    return (await s.ready) ? s : null;
  }

  private start(config: ServerConfig, root: string): Server {
    this.listen();
    const queue: string[] = [];
    let id: number | null = null;
    // Messages sent before the process is up wait in a queue.
    const client = new LspClient((json) => (id === null ? void queue.push(json) : api.lsp.send(id, json)));
    const server: Server = { config, signature: signature(config), id: null, client, capabilities: {}, ready: Promise.resolve(false) };
    this.answerServerRequests(client, config, root);
    client.onNotification("textDocument/publishDiagnostics", (p) => this.publishDiagnostics(config, p as never));
    client.onNotification("window/logMessage", (p) => console.debug(`[${config.name}]`, (p as { message: string }).message));

    this.setStatus(config.name, "starting");
    server.ready = (async () => {
      try {
        id = await api.lsp.start(config.command, config.args, root);
      } catch (e) {
        this.setStatus(config.name, String(e));
        return false;
      }
      server.id = id;
      this.byProcess.set(id, server);
      for (const m of queue.splice(0)) await api.lsp.send(id, m);
      try {
        const res = await client.request<{ capabilities: Record<string, unknown> }>(
          "initialize",
          {
            processId: null,
            clientInfo: { name: "Loom", version: "0.1" },
            rootUri: pathToUri(root),
            workspaceFolders: [{ uri: pathToUri(root), name: basename(root) }],
            capabilities: CLIENT_CAPABILITIES,
            initializationOptions: config.initializationOptions ?? undefined,
          },
          60_000,
        );
        server.capabilities = res.capabilities ?? {};
        await client.notify("initialized", {});
        await client.notify("workspace/didChangeConfiguration", { settings: {} });
        this.setStatus(config.name, "ready");
        return true;
      } catch (e) {
        this.setStatus(config.name, `initialize failed: ${e}`);
        return false;
      }
    })();
    return server;
  }

  private answerServerRequests(client: LspClient, config: ServerConfig, root: string) {
    // Python servers (pyright, basedpyright) get the project's virtualenv and
    // pyright's usual defaults; anything in the server's own settings wins.
    const isPython = config.languages.includes("python");
    const base = isPython ? findPython(root) : Promise.resolve(null);
    client.onRequest("workspace/configuration", async (p) => {
      const pythonPath = await base;
      const answers = deepMerge(
        isPython
          ? {
              python: {
                ...(pythonPath ? { pythonPath } : {}),
                analysis: { typeCheckingMode: "standard", diagnosticMode: "openFilesOnly", autoSearchPaths: true, useLibraryCodeForTypes: true },
              },
            }
          : {},
        config.settings ?? {},
      );
      const items = (p as { items: { section?: string }[] }).items ?? [];
      return items.map((i) => section(answers, i.section));
    });
    client.onRequest("workspace/workspaceFolders", () => [{ uri: pathToUri(root), name: basename(root) }]);
    client.onRequest("client/registerCapability", () => null);
    client.onRequest("client/unregisterCapability", () => null);
    client.onRequest("window/workDoneProgress/create", () => null);
    client.onRequest("window/showMessageRequest", () => null);
    client.onRequest("workspace/diagnostic/refresh", () => null);
  }

  private publishDiagnostics(config: ServerConfig, p: { uri: string; diagnostics: LspDiagnostic[] }) {
    const path = uriToPath(p.uri);
    if (!this.diags.has(path)) this.diags.set(path, new Map());
    // Label each one with its server unless the server already did.
    this.diags.get(path)!.set(
      config.name,
      p.diagnostics.map((d) => ({ ...d, source: d.source ?? config.label })),
    );
    this.render(path);
  }

  /** Pushes the merged diagnostics for a file into the store and its editor. */
  private render(path: string) {
    const all = [...(this.diags.get(path)?.values() ?? [])].flat();
    const list: Diagnostic[] = all.map((d) => ({
      path,
      line: d.range.start.line + 1,
      col: d.range.start.character + 1,
      severity: SEVERITY[d.severity ?? 1],
      message: d.message,
      source: d.source,
    }));
    update((s) => ({ diagnostics: { ...s.diagnostics, [path]: list } }));
    const view = viewForPath(path);
    if (!view) return;
    const doc = view.state.doc;
    const cm: CmDiagnostic[] = all.map((d) => {
      const from = fromLsp(doc, d.range.start);
      return {
        from,
        to: Math.max(from, fromLsp(doc, d.range.end)),
        severity: d.severity === 2 ? "warning" : d.severity === 1 || !d.severity ? "error" : "info",
        message: d.message,
        source: d.source,
      };
    });
    view.dispatch(setDiagnostics(view.state, cm));
  }

  async open(path: string, languageId: string, text: () => string) {
    if (this.docs.has(path)) return;
    this.docs.set(path, { languageId, version: 1, text, servers: new Set() });
    await this.attach(path);
  }

  /** Opens the document in every configured server it isn't open in yet. */
  private async attach(path: string) {
    const d = this.docs.get(path);
    if (!d) return;
    for (const config of this.configsFor(d.languageId)) {
      if (d.servers.has(config.name)) continue;
      d.servers.add(config.name); // claim it now so a second attach doesn't double-open
      const s = await this.server(config);
      if (!s || this.docs.get(path) !== d) {
        d.servers.delete(config.name);
        continue;
      }
      await s.client.notify("textDocument/didOpen", {
        textDocument: { uri: pathToUri(path), languageId: d.languageId, version: d.version, text: d.text() },
      });
    }
  }

  /** Called on every keystroke; servers hear about it once typing pauses. */
  change(path: string) {
    const d = this.docs.get(path);
    if (!d) return;
    clearTimeout(d.timer);
    d.timer = setTimeout(() => this.flush(path), 250);
  }

  /** Sends any pending edit now (before a completion or hover request). */
  async flush(path: string) {
    const d = this.docs.get(path);
    if (!d || d.timer === undefined) return;
    clearTimeout(d.timer);
    d.timer = undefined;
    d.version++;
    // Sending the whole text (no `range`) is the simplest valid change event.
    const change = { textDocument: { uri: pathToUri(path), version: d.version }, contentChanges: [{ text: d.text() }] };
    await Promise.all(this.openIn(d).map((s) => s.client.notify("textDocument/didChange", change)));
  }

  private openIn(d: Doc): Server[] {
    return [...d.servers].map((n) => this.servers.get(n)).filter((s): s is Server => !!s && s.id !== null);
  }

  didSave(path: string, text: string) {
    const d = this.docs.get(path);
    if (!d) return;
    for (const s of this.openIn(d)) s.client.notify("textDocument/didSave", { textDocument: { uri: pathToUri(path) }, text });
  }

  close(path: string) {
    const d = this.docs.get(path);
    if (!d) return;
    clearTimeout(d.timer);
    this.docs.delete(path);
    for (const s of this.openIn(d)) s.client.notify("textDocument/didClose", { textDocument: { uri: pathToUri(path) } });
    this.diags.delete(path);
    update((s) => {
      const { [path]: _gone, ...rest } = s.diagnostics;
      return { diagnostics: rest };
    });
  }

  /** The servers a document is open in that advertise `capability` (e.g. "hoverProvider"). */
  private async capable(path: string, capability: string): Promise<Server[]> {
    const d = this.docs.get(path);
    if (!d) return [];
    await this.flush(path);
    const out: Server[] = [];
    for (const s of this.openIn(d)) if ((await s.ready) && s.capabilities[capability]) out.push(s);
    return out;
  }

  /** Asks every capable server; returns the answers that aren't empty (completion). */
  async requestAll<T>(path: string, method: string, capability: string, params: Record<string, unknown>): Promise<T[]> {
    const servers = await this.capable(path, capability);
    const results = await Promise.allSettled(
      servers.map((s) => s.client.request<T>(method, { textDocument: { uri: pathToUri(path) }, ...params })),
    );
    return results.flatMap((r) => (r.status === "fulfilled" && r.value != null ? [r.value] : []));
  }

  /** The first capable server's non-empty answer, in configuration order (hover, definition). */
  async requestFirst<T>(path: string, method: string, capability: string, params: Record<string, unknown>): Promise<T | null> {
    for (const r of await this.requestAll<T>(path, method, capability, params)) {
      if (!(Array.isArray(r) && r.length === 0)) return r;
    }
    return null;
  }

  /**
   * Re-wires servers after the catalog or settings changed: stops servers that
   * are gone or whose command changed, then opens every file in the servers it
   * should have.
   */
  async refresh() {
    const wanted = new Map(currentServers().map((c) => [c.name, c]));
    for (const [name, s] of [...this.servers]) {
      const now = wanted.get(name);
      if (!now || signature(now) !== s.signature) await this.stop(name);
    }
    await Promise.all([...this.docs.keys()].map((p) => this.attach(p)));
  }

  /** Stops one server and forgets which documents were open in it. */
  private async stop(name: string) {
    const s = this.servers.get(name);
    if (!s) return;
    this.forget(name);
    update((st) => {
      const { [name]: _gone, ...rest } = st.lsp;
      return { lsp: rest };
    });
    if (s.id === null) return;
    try {
      await s.client.request("shutdown", null, 1500);
      await s.client.notify("exit", null);
    } catch {
      /* it's being killed anyway */
    }
    s.client.dispose();
    this.byProcess.delete(s.id);
    await api.lsp.stop(s.id);
  }

  /** Drops a server from the books: its documents and its diagnostics. */
  private forget(name: string) {
    this.servers.delete(name);
    for (const d of this.docs.values()) d.servers.delete(name);
    for (const [path, byServer] of this.diags) if (byServer.delete(name)) this.render(path);
  }

  /** Restarts every server, keeping the open documents. */
  async restart() {
    await Promise.all([...this.servers.keys()].map((n) => this.stop(n)));
    await Promise.all([...this.docs.keys()].map((p) => this.attach(p)));
  }

  /** Stops everything, for switching folders. */
  async stopAll() {
    const names = [...this.servers.keys()];
    this.docs.clear();
    this.diags.clear();
    await Promise.all(names.map((n) => this.stop(n)));
    update({ lsp: {} });
  }
}

/** A project virtualenv, so pyright resolves Django and your other packages. */
export async function findPython(root: string): Promise<string | null> {
  try {
    const names = new Set((await api.listDir(root)).map((e) => e.name));
    for (const venv of [".venv", "venv", "env", ".env"]) {
      if (names.has(venv)) {
        const bin = await api.listDir(`${root}/${venv}/bin`).catch(() => []);
        if (bin.some((e) => e.name === "python")) return `${root}/${venv}/bin/python`;
      }
    }
  } catch {
    /* fall through */
  }
  return null;
}

/** What Loom tells servers it can do. Servers only send what the client supports. */
const CLIENT_CAPABILITIES = {
  general: { positionEncodings: ["utf-16"] },
  workspace: { configuration: true, workspaceFolders: true, didChangeConfiguration: { dynamicRegistration: true } },
  textDocument: {
    synchronization: { didSave: true, dynamicRegistration: false },
    completion: {
      completionItem: { snippetSupport: true, documentationFormat: ["markdown", "plaintext"], deprecatedSupport: true },
      contextSupport: true,
    },
    hover: { contentFormat: ["markdown", "plaintext"] },
    definition: { linkSupport: true },
    publishDiagnostics: { relatedInformation: false, tagSupport: { valueSet: [1, 2] } },
  },
  window: { workDoneProgress: true },
};

export const lspManager = new LspManager();
