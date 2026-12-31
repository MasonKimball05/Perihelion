// Starts language servers on demand and keeps them in sync with open editors.
//
// The life of a Python file in Perihelion:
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
import { isRemote } from "../remote";
import { basename, on } from "../api";
import { getState, toast, update, type Diagnostic } from "../store";
import { deepMerge } from "../settings";
import { viewsForPath } from "../editor/registry";
import { onFsChange } from "../editor/diskSync";
import { openUrl } from "@tauri-apps/plugin-opener";
import { LspClient, RpcError } from "./client";
import { fromLsp, pathToUri, uriToPath } from "./positions";
import { mergeDiagnostics, pulledKey, type DiagnosticProvider, type DiagnosticReport, type LspDiagnostic } from "./pulled";
import { hasRootMarker, section, serversFor, swiftPackageOwns, type ServerConfig } from "./servers";
import { currentServers } from "./catalog";
import { fileOperation, wantsFile } from "./fileOperations";
import type { WorkspaceEdit } from "./edits";

interface Server {
  config: ServerConfig;
  /** The config it was started with, to notice when settings change it. */
  signature: string;
  id: number | null;
  /** It has said hello: before that it must hear nothing about documents. */
  up: boolean;
  client: LspClient;
  ready: Promise<boolean>;
  capabilities: Record<string, unknown>;
}

/** One server answering for one document; see handles(). */
export interface ServerHandle {
  name: string;
  label: string;
  capabilities: Record<string, unknown>;
  request<T>(method: string, params: Record<string, unknown>, timeoutMs?: number): Promise<T>;
  /** A request whose params aren't about this document (codeAction/resolve, workspace/executeCommand). */
  send<T>(method: string, params: unknown, timeoutMs?: number): Promise<T>;
}

interface Doc {
  languageId: string;
  version: number;
  text: () => string;
  /** Editors showing it (a file open in two editor groups has two). */
  refs: number;
  timer?: ReturnType<typeof setTimeout>;
  /** Names of the servers this document has been opened in. */
  servers: Set<string>;
}

/** What a server can ask to be asked about again. */
export type Refresh = "semanticTokens" | "inlayHint";

/** A server's status while it's stopped to save memory. */
export const SNOOZED = "snoozing to save memory";

const SEVERITY = { 1: "error", 2: "warning", 3: "info", 4: "hint" } as const;
const signature = (c: ServerConfig) => JSON.stringify([c.command, c.args, c.languages, c.initializationOptions, c.settings]);

class LspManager {
  private servers = new Map<string, Server>();
  private byProcess = new Map<number, Server>();
  private docs = new Map<string, Doc>();
  /** path → server name → that server's latest diagnostics. */
  private diags = new Map<string, Map<string, LspDiagnostic[]>>();
  private listening = false;
  private toldNoEslint = new Set<string>();

  /** Told when a server knows better what names are (it finished reading the project). */
  private refreshListeners = { semanticTokens: new Set<() => void>(), inlayHint: new Set<() => void>() };
  onRefresh(kind: Refresh, f: () => void): () => void {
    this.refreshListeners[kind].add(f);
    return () => void this.refreshListeners[kind].delete(f);
  }

  /** All stopped to save memory (snooze.ts), with what they said kept. */
  private asleep = false;
  /** Snoozed servers on their way back. */
  private waking = new Set<string>();
  private woken: Promise<unknown> = Promise.resolve();
  /** When each server was first seen with none of its files open. */
  private unusedSince = new Map<string, number>();

  /** Servers can't answer now but will soon, so what they said before is worth keeping. */
  get resting() {
    return this.asleep || this.waking.size > 0;
  }

  /** Stops every server until wake(). Their problems and colors stay on screen. */
  async snooze() {
    if (this.asleep || !this.servers.size) return;
    this.asleep = true;
    await Promise.all(
      [...this.servers].map(async ([name, s]) => {
        await s.ready;
        if (this.asleep && this.servers.get(name) === s) await this.stop(name, true);
      }),
    );
  }

  /** Starts what snooze() stopped. Resolves once the open files are back in their servers. */
  async wake() {
    if (!this.asleep) return this.woken;
    this.asleep = false;
    const slept = new Set(Object.keys(getState().lsp).filter((n) => getState().lsp[n] === SNOOZED));
    // A file that isn't open may have been put right since: its servers say so again if not.
    for (const [path, byServer] of this.diags)
      if (!this.docs.has(path) && [...slept].filter((n) => [n, pulledKey(n)].filter((k) => byServer.delete(k)).length).length) this.render(path);
    for (const d of this.docs.values()) for (const c of this.configsFor(d.languageId)) if (slept.has(c.name)) this.waking.add(c.name);
    update((s) => ({ lsp: Object.fromEntries(Object.entries(s.lsp).flatMap(([n, v]) => (v !== SNOOZED ? [[n, v]] : this.waking.has(n) ? [[n, "starting"]] : []))) }));
    const back = Promise.all([...this.docs.keys()].map((p) => this.attach(p))).finally(() => this.waking.clear());
    this.woken = Promise.race([back, new Promise((r) => setTimeout(r, 15_000))]);
    return this.woken;
  }

  /** Stops servers that have had none of their files open for `ms`. */
  async stopUnused(ms: number, now = Date.now()) {
    const used = new Set([...this.docs.values()].flatMap((d) => [...d.servers]));
    for (const [name, s] of [...this.servers]) {
      if (used.has(name) || s.id === null) this.unusedSince.delete(name);
      else if (!this.unusedSince.has(name)) this.unusedSince.set(name, now);
      else if (now - this.unusedSince.get(name)! >= ms) {
        this.unusedSince.delete(name);
        await this.stop(name);
      }
    }
  }

  private listen() {
    if (this.listening) return;
    this.listening = true;
    onFsChange((paths) => void this.filesChanged(paths));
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
    if (status !== "starting") this.waking.delete(name);
    update((s) => ({ lsp: { ...s.lsp, [name]: status } }));
  }

  /** The servers configured for a language right now (running or not). */
  configsFor(languageId: string): ServerConfig[] {
    return serversFor(currentServers(), languageId);
  }

  /** A running, initialised server, starting it if needed. */
  private async server(config: ServerConfig): Promise<Server | null> {
    const root = getState().root;
    // Language servers run here, on folders here: none for a remote folder.
    if (!root || isRemote(root)) return null;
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
    const server: Server = { config, signature: signature(config), id: null, up: false, client, capabilities: {}, ready: Promise.resolve(false) };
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
            clientInfo: { name: "Perihelion", version: "0.1" },
            rootUri: pathToUri(root),
            workspaceFolders: [{ uri: pathToUri(root), name: basename(root) }],
            capabilities: CLIENT_CAPABILITIES,
            initializationOptions: config.initializationOptions ?? undefined,
          },
          60_000,
        );
        server.capabilities = res.capabilities ?? {};
        await client.notify("initialized", {});
        server.up = true;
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
    client.onRequest("workspace/diagnostic/refresh", () => (this.pullAll(config.name), null));
    client.onRequest("workspace/semanticTokens/refresh", () => (this.refreshListeners.semanticTokens.forEach((f) => f()), null));
    client.onRequest("workspace/inlayHint/refresh", () => (this.refreshListeners.inlayHint.forEach((f) => f()), null));
    // ESLint's own: the project has a configuration for it, but not ESLint itself.
    client.onRequest("eslint/noLibrary", () => {
      if (!this.toldNoEslint.has(root)) toast("ESLint can't check this project: it isn't installed here. Run npm install, then reopen the file.");
      this.toldNoEslint.add(root);
      return {};
    });
    client.onRequest("eslint/noConfig", () => ({}));
    client.onRequest("eslint/probeFailed", () => ({}));
    client.onRequest("eslint/openDoc", (p) => (void openUrl((p as { url: string }).url).catch(console.error), {}));
    // A server running a command (a code action's "fix all", say) asks the
    // editor to make the edit; the code-actions module supplies the applier.
    client.onRequest("workspace/applyEdit", async (p) => (applyEditHandler ? applyEditHandler(p as { edit: unknown; label?: string }) : { applied: false, failureReason: "Perihelion can't apply edits yet" }));
  }

  private publishDiagnostics(config: ServerConfig, p: { uri: string; diagnostics: LspDiagnostic[] }) {
    this.keep(uriToPath(p.uri), config, config.name, p.diagnostics);
  }

  private keep(path: string, config: ServerConfig, key: string, list: LspDiagnostic[]) {
    if (!this.diags.has(path)) this.diags.set(path, new Map());
    // Label each one with its server unless the server already did.
    this.diags.get(path)!.set(
      key,
      list.map((d) => ({ ...d, source: d.source ?? config.label })),
    );
    this.render(path);
  }

  /** The newest question per server and file: an answer to an older one is about older text. */
  private pulls = new Map<string, number>();

  /** Asks a server that doesn't send problems by itself for a file's. */
  private async pull(path: string, s: Server, tries = 3): Promise<void> {
    const provider = s.capabilities.diagnosticProvider as DiagnosticProvider | undefined;
    if (!provider) return;
    const key = `${s.config.name}\n${path}`;
    const id = (this.pulls.get(key) ?? 0) + 1;
    this.pulls.set(key, id);
    let report: DiagnosticReport | null;
    try {
      report = await s.client.request("textDocument/diagnostic", { textDocument: { uri: pathToUri(path) }, ...(provider.identifier ? { identifier: provider.identifier } : {}) }, 60_000);
    } catch (e) {
      // -32802: busy with something newer, ask again. Anything else is the server's to log.
      if (e instanceof RpcError && e.code === -32802 && tries > 1) setTimeout(() => this.pulls.get(key) === id && void this.pull(path, s, tries - 1), 500);
      return;
    }
    const d = this.docs.get(path);
    if (this.pulls.get(key) !== id || !d?.servers.has(s.config.name) || this.servers.get(s.config.name) !== s) return;
    // Typed since: the next question is about to be asked.
    if (d.timer !== undefined || report?.kind !== "full") return;
    this.keep(path, s.config, pulledKey(s.config.name), report.items);
  }

  /** Asks again about every open file: one server, or all that need asking. */
  private pullAll(only?: string, except?: string) {
    for (const [path, d] of this.docs)
      for (const s of this.openIn(d)) if (path !== except && (!only || s.config.name === only)) void this.pull(path, s);
  }

  /**
   * Files changed on disk. Servers only know the open ones from us, so they
   * hear about the rest here (a branch switched, a file made in the terminal).
   */
  private async filesChanged(paths: string[]) {
    if (![...this.servers.values()].some((s) => s.up)) return;
    const kinds = await api.changeKinds(paths).catch(() => paths.map(() => 2));
    const changes = paths.map((p, i) => ({ uri: pathToUri(p), type: kinds[i], name: basename(p) }));
    for (const s of this.servers.values()) {
      if (!s.up) continue;
      const pulls = !!s.capabilities.diagnosticProvider;
      // ESLint starts over whatever changed, so it only hears of its own configuration (.eslintrc.json).
      const markers = pulls ? s.config.rootMarkers : undefined;
      const mine = changes.filter((c) => !markers || markers.includes(c.name)).map(({ uri, type }) => ({ uri, type }));
      if (!mine.length) continue;
      void s.client.notify("workspace/didChangeWatchedFiles", { changes: mine }).then(() => pulls && this.pullAll(s.config.name));
    }
  }

  /** Pushes the merged diagnostics for a file into the store and its editor. */
  private render(path: string) {
    const all = mergeDiagnostics(this.diags.get(path)?.values() ?? []);
    const list: Diagnostic[] = all.map((d) => ({
      path,
      line: d.range.start.line + 1,
      col: d.range.start.character + 1,
      severity: SEVERITY[d.severity ?? 1],
      message: d.message,
      source: d.source,
    }));
    update((s) => ({ diagnostics: { ...s.diagnostics, [path]: list } }));
    for (const view of viewsForPath(path)) {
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
  }

  async open(path: string, languageId: string, text: () => string) {
    const open = this.docs.get(path);
    if (open) {
      // A second view of the same document: share it, and show it the diagnostics once it's registered.
      open.refs++;
      setTimeout(() => this.render(path));
      return;
    }
    // Read from whichever view is still alive: the one that opened it may close first.
    const live = () => viewsForPath(path)[0]?.state.doc.toString() ?? text();
    this.docs.set(path, { languageId, version: 1, text: live, servers: new Set(), refs: 1 });
    await this.attach(path);
  }

  /** Opens the document in every configured server it isn't open in yet. */
  private async attach(path: string) {
    const d = this.docs.get(path);
    if (!d || this.asleep) return;
    for (const config of this.configsFor(d.languageId)) {
      if (d.servers.has(config.name)) continue;
      d.servers.add(config.name); // claim it now so a second attach doesn't double-open
      if (config.rootMarkers && !(await this.markerAbove(path, config.rootMarkers))) {
        d.servers.delete(config.name);
        continue;
      }
      const s = await this.server(config);
      if (!s || this.docs.get(path) !== d) {
        d.servers.delete(config.name);
        continue;
      }
      await s.client.notify("textDocument/didOpen", {
        textDocument: { uri: pathToUri(path), languageId: d.languageId, version: d.version, text: d.text() },
      });
      void this.pull(path, s);
    }
  }

  /** Folder listings for root-marker checks, so opening ten files in one folder lists it once. */
  private folderNames = new Map<string, Promise<string[]>>();
  private markerAbove(path: string, markers: string[]): Promise<boolean> {
    const root = getState().root;
    if (!root) return Promise.resolve(false);
    const names = (dir: string) => {
      let p = this.folderNames.get(dir);
      if (!p) {
        p = api.listDir(dir).then((es) => es.map((e) => e.name));
        this.folderNames.set(dir, p);
        setTimeout(() => this.folderNames.delete(dir), 30_000); // a Package.swift added later counts
      }
      return p;
    };
    const owns = async (marker: string, dir: string) =>
      marker !== "Package.swift" || swiftPackageOwns(path.slice(dir.length + 1), (await api.readFile(`${dir}/${marker}`)).text);
    return hasRootMarker(path, root, markers, names, owns);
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
    const heard = this.openIn(d).filter((s) => s.up); // one that's still starting gets the text as it is when it's ready
    await Promise.all(heard.map((s) => s.client.notify("textDocument/didChange", change)));
    for (const s of heard) {
      void this.pull(path, s);
      if ((s.capabilities.diagnosticProvider as DiagnosticProvider | undefined)?.interFileDependencies) this.pullAll(s.config.name, path);
    }
  }

  /** Sends every pending edit (before a request whose answer spans files, like rename). */
  async flushAll() {
    await Promise.all([...this.docs.keys()].map((p) => this.flush(p)));
  }

  private openIn(d: Doc): Server[] {
    return [...d.servers].map((n) => this.servers.get(n)).filter((s): s is Server => !!s && s.id !== null);
  }

  didSave(path: string, text: string) {
    const d = this.docs.get(path);
    if (!d) return;
    for (const s of this.openIn(d)) if (s.up) s.client.notify("textDocument/didSave", { textDocument: { uri: pathToUri(path) }, text });
  }

  close(path: string) {
    const d = this.docs.get(path);
    if (!d || --d.refs > 0) return;
    clearTimeout(d.timer);
    this.docs.delete(path);
    for (const s of this.openIn(d)) if (s.up) s.client.notify("textDocument/didClose", { textDocument: { uri: pathToUri(path) } });
    this.diags.delete(path);
    update((s) => {
      const { [path]: _gone, ...rest } = s.diagnostics;
      return { diagnostics: rest };
    });
  }

  /** The servers a document is open in that advertise `capability` (e.g. "hoverProvider"). */
  private async capable(path: string, capability: string): Promise<Server[]> {
    const d = this.docs.get(path);
    if (!d || this.asleep) return [];
    if (this.waking.size) await this.woken;
    await this.flush(path);
    const out: Server[] = [];
    for (const s of this.openIn(d)) if ((await s.ready) && s.capabilities[capability]) out.push(s);
    return out;
  }

  /** Whether any server the document is open in advertises `capability`. */
  async canAnswer(path: string, capability: string): Promise<boolean> {
    return (await this.capable(path, capability)).length > 0;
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
   * The capable servers as handles, for features that must stay on one
   * server from start to finish (rename asks one server to prepare, then the
   * same one to rename) or that pick a server by a capability detail
   * (formatting: Ruff formats Python, basedpyright doesn't).
   */
  async handles(path: string, capability: string): Promise<ServerHandle[]> {
    return (await this.capable(path, capability)).map((s) => ({
      name: s.config.name,
      label: s.config.label,
      capabilities: s.capabilities,
      request: <T>(method: string, params: Record<string, unknown>, timeoutMs?: number) =>
        s.client.request<T>(method, { textDocument: { uri: pathToUri(path) }, ...params }, timeoutMs),
      send: <T>(method: string, params: unknown, timeoutMs?: number) => s.client.request<T>(method, params, timeoutMs),
    }));
  }

  /** Asks every running server with `capability` something that isn't about one document (workspace/symbol). */
  async askAll<T>(method: string, capability: string, params: unknown): Promise<T[]> {
    const asked = [...this.servers.values()].filter((s) => s.id !== null && s.capabilities[capability]).map((s) => s.client.request<T>(method, params, 5000));
    return (await Promise.allSettled(asked)).flatMap((r) => (r.status === "fulfilled" && r.value != null ? [r.value] : []));
  }

  /**
   * One server's latest diagnostics for a file that touch lines
   * [fromLine, toLine] (0-based), exactly as it sent them (with `code` and
   * `data`): code-action requests must send these back for quick fixes.
   */
  diagnosticsFor(path: string, server: string, fromLine: number, toLine: number): unknown[] {
    const all = this.diags.get(path);
    const list = mergeDiagnostics([all?.get(server) ?? [], all?.get(pulledKey(server)) ?? []]);
    return list.filter((d) => d.range.start.line <= toLine && d.range.end.line >= fromLine);
  }

  /** The version servers last heard for an open document (null if it isn't open). */
  versionOf(path: string): number | null {
    return this.docs.get(path)?.version ?? null;
  }

  /** The edits servers want made because these files are about to move: the imports that name them. */
  async beforeMove(moves: { from: string; to: string; isDir: boolean }[]): Promise<WorkspaceEdit[]> {
    if (this.resting) await this.wake();
    await this.flushAll();
    const out: WorkspaceEdit[] = [];
    for (const s of this.servers.values()) {
      const filters = fileOperation(s.capabilities, "willRename");
      const files = s.up ? moves.filter((m) => wantsFile(filters, m.from, m.isDir)).map((m) => ({ oldUri: pathToUri(m.from), newUri: pathToUri(m.to) })) : [];
      if (!files.length) continue;
      const edit = await s.client.request<WorkspaceEdit | null>("workspace/willRenameFiles", { files }, 10_000);
      if (edit) out.push(edit);
    }
    return out;
  }

  /** They have moved. */
  async afterMove(moves: { from: string; to: string; isDir: boolean }[]) {
    for (const s of this.servers.values()) {
      const filters = fileOperation(s.capabilities, "didRename");
      const files = s.up ? moves.filter((m) => wantsFile(filters, m.from, m.isDir)).map((m) => ({ oldUri: pathToUri(m.from), newUri: pathToUri(m.to) })) : [];
      if (files.length) await s.client.notify("workspace/didRenameFiles", { files });
    }
  }

  /** Tells every running server something, e.g. that files changed on disk. */
  async notifyAll(method: string, params: unknown) {
    await Promise.all([...this.servers.values()].filter((s) => s.id !== null).map((s) => s.client.notify(method, params)));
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

  /** Stops one server and forgets which documents were open in it. Snoozing keeps what it said about them. */
  private async stop(name: string, snooze = false) {
    const s = this.servers.get(name);
    if (!s) return;
    if (snooze) {
      this.servers.delete(name);
      for (const d of this.docs.values()) d.servers.delete(name);
      this.setStatus(name, SNOOZED);
    } else {
      this.forget(name);
      update((st) => {
        const { [name]: _gone, ...rest } = st.lsp;
        return { lsp: rest };
      });
    }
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
    for (const [path, byServer] of this.diags) if ([name, pulledKey(name)].filter((k) => byServer.delete(k)).length) this.render(path);
  }

  /** Restarts every server, keeping the open documents. */
  async restart() {
    this.asleep = false;
    await Promise.all([...this.servers.keys()].map((n) => this.stop(n)));
    await Promise.all([...this.docs.keys()].map((p) => this.attach(p)));
  }

  /** Stops everything, for switching folders. */
  async stopAll() {
    const names = [...this.servers.keys()];
    this.asleep = false;
    this.waking.clear();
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

/**
 * What Perihelion tells servers it can do. Servers only send what the client
 * supports: without `prepareSupport` a server won't expect prepareRename,
 * without `documentChanges` it falls back to the simpler `changes` map, and
 * `resourceOperations` lets a rename also create, rename or delete files
 * (renaming a module renames its file). Applying edits is in apply.ts.
 */
let applyEditHandler: ((p: { edit: unknown; label?: string }) => Promise<{ applied: boolean; failureReason?: string }>) | null = null;
/** Lets the code-actions module apply edits a server asks for (avoids an import cycle with apply.ts). */
export function setApplyEditHandler(h: typeof applyEditHandler) {
  applyEditHandler = h;
}

const CLIENT_CAPABILITIES = {
  general: { positionEncodings: ["utf-16"] },
  workspace: {
    configuration: true,
    workspaceFolders: true,
    didChangeConfiguration: { dynamicRegistration: true },
    // Edits are applied file by file and stop at the first failure (no rollback).
    workspaceEdit: { documentChanges: true, resourceOperations: ["create", "rename", "delete"], failureHandling: "abort" },
    applyEdit: true,
    fileOperations: { dynamicRegistration: false, willRename: true, didRename: true },
    executeCommand: {},
    symbol: {},
    semanticTokens: { refreshSupport: true },
    inlayHint: { refreshSupport: true },
  },
  textDocument: {
    synchronization: { didSave: true, dynamicRegistration: false },
    completion: {
      completionItem: { snippetSupport: true, documentationFormat: ["markdown", "plaintext"], deprecatedSupport: true },
      contextSupport: true,
    },
    hover: { contentFormat: ["markdown", "plaintext"] },
    signatureHelp: {
      signatureInformation: { documentationFormat: ["markdown", "plaintext"], parameterInformation: { labelOffsetSupport: true }, activeParameterSupport: true },
      contextSupport: true,
    },
    documentSymbol: { hierarchicalDocumentSymbolSupport: true },
    definition: { linkSupport: true },
    typeDefinition: { linkSupport: true },
    implementation: { linkSupport: true },
    references: {},
    documentHighlight: {},
    inlayHint: { dynamicRegistration: false },
    semanticTokens: {
      requests: { full: true },
      formats: ["relative"],
      tokenTypes: [
        "namespace", "type", "class", "enum", "interface", "struct", "typeParameter", "parameter", "variable", "property", "enumMember",
        "event", "function", "method", "macro", "keyword", "modifier", "comment", "string", "number", "regexp", "operator", "decorator",
      ],
      tokenModifiers: ["declaration", "definition", "readonly", "static", "deprecated", "abstract", "async", "modification", "documentation", "defaultLibrary"],
      // They go on top of the syntax's colors, and leave strings and keywords to it.
      augmentsSyntaxTokens: true,
      overlappingTokenSupport: false,
      multilineTokenSupport: false,
    },
    // prepareSupportDefaultBehavior 1: a server may answer prepareRename with
    // { defaultBehavior: true }, meaning "rename the word at the cursor".
    rename: { prepareSupport: true, prepareSupportDefaultBehavior: 1 },
    formatting: {},
    rangeFormatting: {},
    codeAction: {
      codeActionLiteralSupport: {
        codeActionKind: { valueSet: ["", "quickfix", "refactor", "refactor.extract", "refactor.inline", "refactor.rewrite", "source", "source.organizeImports", "source.fixAll"] },
      },
      isPreferredSupport: true,
      disabledSupport: true,
      dataSupport: true,
      resolveSupport: { properties: ["edit"] },
    },
    publishDiagnostics: { relatedInformation: false, tagSupport: { valueSet: [1, 2] } },
  },
  window: { workDoneProgress: true },
};

export const lspManager = new LspManager();
