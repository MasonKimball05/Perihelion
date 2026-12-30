// A debug session: starts the adapter, walks the DAP handshake, and turns
// the adapter's events into state the UI renders.
//
// The handshake, which trips up everyone writing their first DAP client:
//   1. initialize  → the adapter's capabilities
//   2. launch      (sent now, but its response may only arrive after step 4)
//   3. the adapter sends the "initialized" event
//   4. setBreakpoints per file, setExceptionBreakpoints, configurationDone
//   5. the program runs; "stopped" events arrive at breakpoints
// When stopped: threads → stackTrace → scopes → variables (lazily, per node).

import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useSyncExternalStore } from "react";
import * as api from "../api";
import { getState, runInTerminal, toast, update } from "../store";
import { openFile } from "../workspace";
import { pick } from "../ui/Palette";
import { findPython } from "../lsp/manager";
import { pickCargoTest, type CargoTests } from "../modules/tests/debugTest";
import { shellQuote } from "../modules/run/config";
import { DapClient } from "./client";
import { ADAPTERS, pickCargoBinary, type DebugConfig, type Tools } from "./config";
import { sessionPartChanged } from "../sessionParts";
import { allBreakpoints, breakpointsFor, clearVerification, markVerified, onBreakpointsChange } from "./breakpoints";
import { pathOnDisk } from "../editor/untitled";

export interface StackFrame {
  id: number;
  name: string;
  path: string | null;
  line: number;
  column: number;
}
export interface Variable {
  name: string;
  value: string;
  type?: string;
  /** > 0: it has children; ask for them with this reference. */
  variablesReference: number;
}
export interface Scope {
  name: string;
  variablesReference: number;
  expensive: boolean;
}
export interface ConsoleLine {
  kind: "out" | "err" | "info" | "input" | "result" | "error";
  text: string;
}
export interface ExceptionFilter {
  filter: string;
  label: string;
  default?: boolean;
}

export interface DebugState {
  status: "idle" | "starting" | "running" | "paused" | "stopping";
  config: DebugConfig | null;
  threads: { id: number; name: string }[];
  /** The thread we're looking at (the one that stopped). */
  threadId: number | null;
  frames: StackFrame[];
  frameId: number | null;
  scopes: Scope[];
  /** Why it stopped: "breakpoint", "step", "exception"... plus a description. */
  stopReason: string | null;
  console: ConsoleLine[];
  exceptionFilters: ExceptionFilter[];
  enabledFilters: string[];
  watches: string[];
}

const initial: DebugState = {
  status: "idle",
  config: null,
  threads: [],
  threadId: null,
  frames: [],
  frameId: null,
  scopes: [],
  stopReason: null,
  console: [],
  exceptionFilters: [],
  enabledFilters: [],
  watches: [],
};

let state: DebugState = initial;
const listeners = new Set<() => void>();
function set(patch: Partial<DebugState> | ((s: DebugState) => Partial<DebugState>)) {
  state = { ...state, ...(typeof patch === "function" ? patch(state) : patch) };
  listeners.forEach((f) => f());
}
export const useDebug = () => useSyncExternalStore((f) => (listeners.add(f), () => listeners.delete(f)), () => state);
export const getDebug = () => state;
export function onDebugChange(f: () => void) {
  listeners.add(f);
  return () => listeners.delete(f);
}

const MAX_CONSOLE = 2000;
function log(kind: ConsoleLine["kind"], text: string) {
  set((s) => ({ console: [...s.console, { kind, text }].slice(-MAX_CONSOLE) }));
}

// ---------------- the adapter connection ----------------

/** The session the UI drives (stepping, variables, breakpoints). */
let client: DapClient | null = null;
let adapterId: number | null = null;
/**
 * Every open adapter connection by id. Usually just `client`; js-debug adds
 * one "child" session per program it debugs (see startChild), and the first
 * connection stays open as their parent.
 */
const connections = new Map<number, DapClient>();
let adapterLog = "";
let capabilities: Record<string, unknown> = {};
let listening = false;

function listenOnce() {
  if (listening) return;
  listening = true;
  listen<{ id: number; message: string }>("dap-message", (e) => {
    connections.get(e.payload.id)?.handle(e.payload.message);
  });
  listen<{ id: number; message: string }>("dap-log", (e) => {
    if (!connections.has(e.payload.id)) return;
    adapterLog += e.payload.message + "\n";
    console.debug("[dap]", e.payload.message);
  });
  listen<number>("dap-exit", (e) => {
    if (connections.has(e.payload)) ended();
  });
}

async function tools(root: string): Promise<Tools> {
  return { python: (await findPython(root)) ?? "python3", jsDebug: await invoke<string | null>("dap_js_debug").catch(() => null) };
}

const initializeArgs = (adapterID: string) => ({
  clientID: "perihelion",
  clientName: "Perihelion",
  adapterID,
  locale: "en",
  linesStartAt1: true,
  columnsStartAt1: true,
  pathFormat: "path",
  supportsVariableType: true,
  supportsRunInTerminalRequest: true,
  supportsStartDebuggingRequest: true,
  supportsProgressReporting: false,
});

/**
 * js-debug's way of debugging a program: the first session asks us (a
 * startDebugging request) to open another connection to the same server and
 * launch or attach there with the configuration it gives. That child session
 * is the one that pauses and has threads, so it becomes `client`.
 */
async function startChild(root: string, request: "launch" | "attach", configuration: Record<string, unknown>) {
  const from = adapterId;
  if (from === null) return;
  const address = await invoke<string | null>("dap_address", { id: from });
  if (!address) throw new Error("this debugger can't start child sessions");
  const id = await invoke<number>("dap_connect", { address });
  const child = new DapClient((json) => invoke("dap_send", { id, message: json }));
  connections.set(id, child);
  client = child;
  adapterId = id;
  wire(child, root);
  capabilities = (await child.request<Record<string, unknown>>("initialize", initializeArgs(String(configuration.type ?? "pwa-node")))) ?? {};
  child.request(request, configuration, 120_000).catch((e) => log("error", `${request} failed: ${String(e).replace(/^Error: /, "")}`));
}

/** Sends one file's breakpoints (all of them: DAP replaces the list per file). */
async function sendBreakpoints(path: string) {
  if (!client || !state.config) return;
  const spec = ADAPTERS[state.config.type];
  if (!spec.extensions.some((x) => path.toLowerCase().endsWith(`.${x}`))) return;
  const list = breakpointsFor(path).filter((b) => b.enabled);
  // "Run to cursor" rides along as one more plain breakpoint, last, so the
  // adapter's answers for the real ones keep their order.
  const sent = list.map((b) => ({ line: b.line, condition: b.condition || undefined, logMessage: b.logMessage || undefined }));
  if (runTarget?.path === path && !list.some((b) => b.line === runTarget!.line)) sent.push({ line: runTarget.line, condition: undefined, logMessage: undefined });
  try {
    const res = await client.request<{ breakpoints: { verified: boolean; line?: number; message?: string }[] }>("setBreakpoints", {
      source: { path },
      breakpoints: sent,
      lines: sent.map((b) => b.line),
    });
    markVerified(path, (res?.breakpoints ?? []).slice(0, list.length));
  } catch (e) {
    log("error", `Couldn't set breakpoints in ${api.basename(path)}: ${e}`);
  }
}

/** Where "Run to cursor" is heading; cleared the next time the program stops. */
let runTarget: { path: string; line: number } | null = null;

/** Continues until the program reaches `line` of `path` (or any other breakpoint first). */
export async function runToCursor(path: string, line: number) {
  if (!client || state.status === "idle") return toast("Start debugging first (F5).");
  const spec = state.config ? ADAPTERS[state.config.type] : null;
  if (spec && !spec.extensions.some((x) => path.toLowerCase().endsWith(`.${x}`))) return toast(`The ${spec.label} debugger can't stop in this file.`);
  const old = runTarget;
  runTarget = { path, line };
  // Still starting: the handshake sends it with the other breakpoints.
  if (state.status === "starting") return;
  if (old && old.path !== path) await sendBreakpoints(old.path);
  await sendBreakpoints(path);
  if (state.status === "paused") await cont();
}

async function clearRunTarget() {
  const t = runTarget;
  runTarget = null;
  if (t) await sendBreakpoints(t.path);
}

async function sendExceptionFilters() {
  if (!client || !state.exceptionFilters.length) return;
  await client.request("setExceptionBreakpoints", { filters: state.enabledFilters }).catch(() => {});
}

// Editing breakpoints during a session sends them right away.
onBreakpointsChange((path) => {
  if (state.status === "idle" || !client) return;
  if (path) sendBreakpoints(path);
  else allBreakpoints().forEach(([p]) => sendBreakpoints(p));
});

/** "Attach to a Go process…" without a processId: choose one of your running programs. */
async function pickProcess(config: DebugConfig) {
  const list = await invoke<{ pid: number; name: string; command: string }[]>("dap_processes").catch((e) => {
    toast(String(e), "error");
    return null;
  });
  if (!list) return;
  pick(
    "Attach to which process? (type to filter)",
    list.map((p) => ({ label: `${p.name}  ${p.pid}`, detail: p.command, run: () => void start({ ...config, processId: p.pid }) })),
  );
}

export async function start(config: DebugConfig) {
  if (state.status !== "idle") await stop();
  const root = getState().root;
  if (!root) return toast("Open a folder first.");
  if (config.request === "attach" && config.type !== "python" && !config.processId) return pickProcess(config);
  const t = getState().tabs.find((x) => x.id === getState().active);
  const file = pathOnDisk(t);
  const spec = ADAPTERS[config.type];
  const found = await tools(root);
  const tl = config.python ? { ...found, python: config.python } : found;
  listenOnce();
  adapterLog = "";
  set({ ...initial, watches: state.watches, status: "starting", config, console: [{ kind: "info", text: `Starting ${config.name} (${spec.label})…` }] });
  update({ panel: "debugConsole", panelVisible: true });

  // Go on macOS: the debugger needs Developer Tools access, or macOS asks for
  // an admin password on every launch. Say so up front instead of looking stuck.
  if (config.type === "go" && !(await invoke<boolean>("dap_developer_tools").catch(() => true))) {
    log("info", "macOS will ask for your password to let the debugger control the program (Developer Tools access). To stop it asking every time, run once in a terminal: sudo DevToolsSecurity -enable");
    toast("macOS may ask for your password to allow debugging (Developer Tools access).", "info", {
      label: "Show me how",
      // Prints the command; running it (with sudo) stays the user's decision.
      run: () =>
        runInTerminal({
          command: "echo 'Go debugging needs Developer Tools access. To allow it without a password prompt every time, run:' && echo '  sudo DevToolsSecurity -enable'",
          title: "Developer Tools",
        }),
    });
  }

  // Node: js-debug is a one-time download (pinned version, checksum-checked).
  if (config.type === "node" && !tl.jsDebug) {
    set({ status: "idle" });
    const cfg = config;
    return toast("Debugging Node uses Microsoft's js-debug (about 1 MB), which isn't installed yet.", "info", {
      label: "Install and start",
      run: async () => {
        toast("Installing js-debug…");
        try {
          await invoke<string>("dap_install_js_debug");
          await start(cfg);
        } catch (e) {
          toast(`Couldn't install js-debug: ${String(e).replace(/^Error: /, "")}`, "error");
        }
      },
    });
  }

  // Rust: build first, then debug the binary cargo produced.
  if (config.type === "lldb" && config.cargo && config.request !== "attach") {
    log("info", "Building with cargo…");
    const cwd = config.cwd ? (api.isLocalPath(config.cwd) ? config.cwd : `${root}/${config.cwd}`) : root;
    try {
      const bins = await invoke<{ name: string; kind: string; path: string }[]>("dap_cargo_build", {
        cwd,
        bin: typeof config.cargo === "string" ? config.cargo : null,
      });
      const bin = pickCargoBinary(bins, config.cargo);
      if (!bin) throw new Error(typeof config.cargo === "string" ? `cargo built no binary named ${config.cargo}` : "cargo built no binary to debug");
      log("info", `Debugging ${bin.path}`);
      config = { ...config, program: bin.path, cwd };
    } catch (e) {
      log("error", String(e).replace(/^Error: /, ""));
      toast("The build failed: see the Debug Console.", "error", { label: "Show", run: () => update({ panel: "debugConsole", panelVisible: true }) });
      set({ status: "idle" });
      return;
    }
    if (state.status !== "starting") return; // stopped while building
  }

  // A Rust test: build the tests, then debug the program this one is in, running only it.
  if (config.cargoTest) {
    log("info", "Building the tests with cargo…");
    try {
      const built = await invoke<CargoTests[]>("dap_cargo_tests", { cwd: config.cwd ?? root, name: config.cargoTest.name });
      const it = pickCargoTest(built, config.cargoTest);
      if (!it) throw new Error(`cargo built no test called ${config.cargoTest.name}`);
      log("info", `Debugging ${it.test} in ${it.path}`);
      config = { ...config, program: it.path, cwd: it.cwd, args: [it.test, "--exact", "--include-ignored", "--nocapture", "--test-threads=1"], env: { ...config.env, CARGO_MANIFEST_DIR: it.cwd } };
    } catch (e) {
      log("error", String(e).replace(/^Error: /, ""));
      toast("The tests couldn't be built: see the Debug Console.", "error");
      set({ status: "idle" });
      return;
    }
    if (state.status !== "starting") return; // stopped while building
  }

  const { command, args, tcp } = spec.command(tl);
  const address = config.request === "attach" ? spec.connectTo?.(config) : undefined;
  try {
    adapterId = address
      ? await invoke<number>("dap_connect", { address })
      : await invoke<number>("dap_start", { command, args, cwd: root, tcp });
  } catch (e) {
    if (address) {
      ended();
      log("error", String(e));
      log("info", `Start the program with debugpy listening first, e.g.: python -m debugpy --listen ${config.port ?? 5678} manage.py runserver --noreload`);
      return toast(`Nothing to attach to at ${address}.`, "error");
    }
    return failedToStart(String(e), config, tl);
  }
  const id = adapterId;
  client = new DapClient((json) => invoke("dap_send", { id, message: json }));
  connections.set(id, client);
  wire(client, root);

  try {
    capabilities = (await client.request<Record<string, unknown>>("initialize", initializeArgs(config.type))) ?? {};
  } catch (e) {
    return failedToStart(`${e}\n${adapterLog}`, config, tl);
  }
  const filters = (capabilities.exceptionBreakpointFilters as ExceptionFilter[] | undefined) ?? [];
  set({ exceptionFilters: filters, enabledFilters: filters.filter((f) => f.default).map((f) => f.filter) });

  // If the adapter never says "initialized", explain the likely reasons.
  const watchdog = setTimeout(() => {
    if (state.status === "starting" && adapterId === id) {
      log(
        "info",
        config.type === "go"
          ? "Still waiting for Delve. If macOS showed a password prompt (Developer Tools access), answer it; the first build of a Go program with debug flags can also take a minute."
          : "Still waiting for the debug adapter. Check the Debug Console and Terminal for errors.",
      );
    }
  }, 20_000);
  client.on("initialized", () => clearTimeout(watchdog));

  // Launch (or attach) now; its response can legitimately wait until configurationDone.
  const attach = config.request === "attach";
  const body = attach ? spec.attach(config, root) : spec.launch(config, root, file, tl);
  if (attach) log("info", config.type === "python" ? `Connecting to debugpy at ${config.host ?? "127.0.0.1"}:${config.port ?? 5678}…` : `Attaching to process ${config.processId}…`);
  client.request(attach ? "attach" : "launch", body, 120_000).catch((e) => {
    const msg = String(e).replace(/^Error: /, "");
    log("error", `${attach ? "Attach" : "Launch"} failed: ${msg}`);
    if (attach && config.type === "python" && /refused|connect|timed out/i.test(msg)) {
      log("info", `Nothing is listening on port ${config.port ?? 5678}. Start the program with debugpy listening, e.g.: python -m debugpy --listen ${config.port ?? 5678} manage.py runserver --noreload`);
    }
    stop();
  });
}

function failedToStart(error: string, config: DebugConfig, tl: Tools) {
  const spec = ADAPTERS[config.type];
  ended();
  if (spec.missing(error + adapterLog)) {
    const cmd = spec.installHint(tl);
    toast(`${spec.label} isn't installed for this project.`, "error", { label: "Install in terminal", run: () => runInTerminal(cmd) });
  } else toast(`Couldn't start the debugger: ${error.split("\n")[0]}`, "error");
  log("error", error.trim());
}

/** "Paused on breakpoint", "Paused on exception: ValueError"… from a DAP stopped event. */
export function stopLabel(reason: string, description?: string, text?: string): string {
  if (reason === "exception") return `Paused on exception${text ? `: ${text}` : ""}`;
  const known: Record<string, string> = {
    breakpoint: "Paused on breakpoint",
    "function breakpoint": "Paused on function breakpoint",
    "data breakpoint": "Paused on data breakpoint",
    step: "Paused after step",
    pause: "Paused",
    entry: "Paused at entry",
    goto: "Paused",
  };
  return known[reason] ?? (description ? `Paused (${description})` : `Paused (${reason})`);
}

function wire(c: DapClient, root: string) {
  c.on("initialized", async () => {
    const paths = new Set(allBreakpoints().map(([p]) => p));
    if (runTarget) paths.add(runTarget.path);
    await Promise.all([...paths].map(sendBreakpoints));
    await sendExceptionFilters();
    if (capabilities.supportsConfigurationDoneRequest) await c.request("configurationDone").catch(() => {});
    set({ status: "running" });
  });
  c.on<{ reason: string; description?: string; text?: string; threadId?: number; allThreadsStopped?: boolean }>("stopped", (b) => {
    const why = stopLabel(b.reason, b.description, b.text);
    set({ status: "paused", stopReason: why });
    clearRunTarget();
    loadStopped(b.threadId ?? state.threadId ?? null);
  });
  c.on<{ threadId?: number }>("continued", () => set({ status: "running", frames: [], frameId: null, scopes: [], stopReason: null }));
  c.on<{ category?: string; output: string }>("output", (b) => {
    if (b.category === "telemetry") return;
    const kind = b.category === "stderr" ? "err" : b.category === "console" || b.category === "important" ? "info" : "out";
    log(kind, b.output.replace(/\n$/, ""));
  });
  c.on<{ exitCode: number }>("exited", (b) => log("info", `Program exited with code ${b.exitCode}.`));
  c.on("terminated", () => stop());
  c.on<{ reason: string; breakpoint: { verified: boolean; line?: number; source?: { path?: string } } }>("breakpoint", (b) => {
    const p = b.breakpoint.source?.path;
    if (p) sendBreakpoints(p);
  });
  // js-debug: "debug this program in a new session" (see startChild).
  c.onRequest<{ request: "launch" | "attach"; configuration: Record<string, unknown> }>("startDebugging", async (a) => {
    await startChild(root, a.request, a.configuration);
    return {};
  });
  // Run the program in a Perihelion terminal tab, so it can read input.
  c.onRequest<{ kind?: string; title?: string; cwd: string; args: string[]; env?: Record<string, string | null> }>("runInTerminal", (a) => {
    const env = Object.fromEntries(Object.entries(a.env ?? {}).filter((e): e is [string, string] => e[1] !== null));
    runInTerminal({ command: a.args.map(shellQuote).join(" "), cwd: a.cwd || root, env, title: a.title ?? "Debug", key: "debug:program" });
    return {};
  });
}

async function loadStopped(threadId: number | null) {
  if (!client) return;
  try {
    const t = await client.request<{ threads: { id: number; name: string }[] }>("threads");
    const threads = t?.threads ?? [];
    const tid = threadId ?? threads[0]?.id ?? null;
    set({ threads, threadId: tid });
    if (tid === null) return;
    const st = await client.request<{ stackFrames: { id: number; name: string; line: number; column: number; source?: { path?: string } }[] }>(
      "stackTrace",
      { threadId: tid, startFrame: 0, levels: 50 },
    );
    const frames: StackFrame[] = (st?.stackFrames ?? []).map((f) => ({ id: f.id, name: f.name, path: f.source?.path ?? null, line: f.line, column: f.column }));
    set({ frames });
    // Stop on the first frame that's a real file (skip library frames without source).
    const top = frames.find((f) => f.path) ?? frames[0];
    if (top) await selectFrame(top.id);
  } catch (e) {
    log("error", `Couldn't read the call stack: ${e}`);
  }
}

export async function selectFrame(frameId: number) {
  if (!client) return;
  const f = state.frames.find((x) => x.id === frameId);
  set({ frameId });
  if (f?.path) await openFile(f.path, { line: f.line, col: f.column });
  const sc = await client.request<{ scopes: Scope[] }>("scopes", { frameId }).catch(() => null);
  set({ scopes: sc?.scopes ?? [] });
}

export async function variables(ref: number): Promise<Variable[]> {
  if (!client || !ref) return [];
  const r = await client.request<{ variables: Variable[] }>("variables", { variablesReference: ref }).catch(() => null);
  return r?.variables ?? [];
}

export async function evaluate(expression: string, context: "repl" | "watch" | "hover" = "repl"): Promise<{ result: string; variablesReference: number }> {
  if (!client) throw new Error("Not debugging.");
  return client.request("evaluate", { expression, frameId: state.frameId ?? undefined, context });
}

/** The Debug Console's input line. */
export async function consoleInput(expression: string) {
  if (!expression.trim()) return;
  log("input", expression);
  try {
    const r = await evaluate(expression, "repl");
    log("result", r.result);
  } catch (e) {
    log("error", String(e).replace(/^Error: /, ""));
  }
}

// ---------------- controls ----------------

const thread = () => state.threadId ?? state.threads[0]?.id;
const step = (cmd: string) => async () => {
  if (!client || state.status !== "paused") return;
  await client.request(cmd, { threadId: thread() }).catch((e) => log("error", String(e)));
};
export const stepOver = step("next");
export const stepIn = step("stepIn");
export const stepOut = step("stepOut");
export async function cont() {
  if (!client || state.status !== "paused") return;
  set({ status: "running" });
  await client.request("continue", { threadId: thread() }).catch((e) => log("error", String(e)));
}
export async function pause() {
  if (!client || state.status !== "running") return;
  await client.request("pause", { threadId: thread() }).catch((e) => log("error", String(e)));
}

export async function stop() {
  if (!client || state.status === "idle" || state.status === "stopping") return ended();
  set({ status: "stopping" });
  // An attached program was running before us: leave it running. Child
  // sessions first (they own the program), then the parent.
  const terminateDebuggee = state.config?.request !== "attach";
  for (const c of [...connections.values()].reverse()) await c.request("disconnect", { terminateDebuggee }, 3000).catch(() => {});
  ended();
}

export async function restart() {
  const config = state.config;
  if (!config) return;
  await stop();
  await start(config);
}

function ended() {
  runTarget = null;
  for (const [id, c] of connections) {
    c.dispose();
    invoke("dap_stop", { id }).catch(() => {});
  }
  connections.clear();
  client = null;
  adapterId = null;
  clearVerification();
  if (state.status !== "idle") log("info", "Debugging stopped.");
  set({ status: "idle", threads: [], threadId: null, frames: [], frameId: null, scopes: [], stopReason: null });
}

export function toggleExceptionFilter(filter: string) {
  set((s) => ({ enabledFilters: s.enabledFilters.includes(filter) ? s.enabledFilters.filter((f) => f !== filter) : [...s.enabledFilters, filter] }));
  sendExceptionFilters();
}

export function setWatches(watches: string[]) {
  set({ watches });
  sessionPartChanged();
}

/**
 * Watch expressions are saved per folder, in its session file. Before that
 * they were one list in localStorage; a folder with nothing saved starts
 * from that list.
 */
export function loadWatches(saved: unknown) {
  let list = saved;
  if (list === undefined) {
    try {
      list = JSON.parse(localStorage.getItem("perihelion.debug.watches") ?? "[]");
    } catch {
      list = [];
    }
  }
  set({ watches: Array.isArray(list) ? list.filter((w): w is string => typeof w === "string") : [] });
}

export function clearConsole() {
  set({ console: [] });
}
