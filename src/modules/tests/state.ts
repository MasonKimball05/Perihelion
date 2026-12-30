// The Tests panel's state: the project's suites, the run in progress and the
// results so far. src-tauri/src/test_run.rs runs the command; parse.ts reads
// what it prints. One suite runs at a time.

import { useSyncExternalStore } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import * as api from "../../api";
import { findPython } from "../../lsp/manager";
import { isWindows } from "../../platform";
import { isRemote } from "../../remote";
import { getState, subscribe, toast } from "../../store";
import { openFile } from "../../workspace";
import { start as startDebugging } from "../../debug/session";
import { debugConfigFor } from "./debugTest";
import { afterPart, BROKEN, reader, type Reader, type TestResult } from "./parse";
import { argsForName, argsForTest, findSuites, join, testsIn, type Suite } from "./runners";

export interface SuiteState {
  suite: Suite;
  results: Map<string, TestResult>;
  /** The end of what the last run printed. */
  output: string[];
  /** The last run: null before the first. */
  last: { command: string; ms: number; code: number | null; stopped: boolean } | null;
}
export interface TestsState {
  root: string | null;
  loading: boolean;
  suites: SuiteState[];
  /** The suite running now, and since when. */
  running: { suite: string; since: number } | null;
}

const MOST_OUTPUT = 4000;
const EMPTY: TestsState = { root: null, loading: false, suites: [], running: null };
let state = EMPTY;
const listeners = new Set<() => void>();
const set = (patch: Partial<TestsState>) => {
  state = { ...state, ...patch };
  listeners.forEach((f) => f());
};
export const onTestsChange = (f: () => void) => (listeners.add(f), () => void listeners.delete(f));
export const useTests = () => useSyncExternalStore(onTestsChange, () => state);
export const getTests = () => state;

const base = (root: string) => root.replace(/\/+$/, "");
const suiteFolder = (s: Suite) => join(base(state.root ?? ""), s.dir);
/** A path a runner printed, as an absolute one. */
const absolute = (s: Suite, path: string) => (/^(\/|[A-Za-z]:\/)/.test(path) ? path : `${suiteFolder(s)}/${path.replace(/^\.\//, "")}`);

let loads = 0;
/** Looks for the project's tests again, keeping results of suites that are still there. */
export async function loadSuites() {
  const id = ++loads;
  const { root } = getState();
  if (root !== state.root) {
    stopTests();
    set({ ...EMPTY, root, loading: !!root });
  }
  if (!root || isRemote(root)) return set({ loading: false });
  const files = await api.listFiles(root).catch(() => [] as string[]);
  const found = await findSuites(files, (p) => api.readFile(`${base(root)}/${p}`).then((f) => f.text, () => null));
  if (id !== loads) return;
  set({ loading: false, suites: found.map((suite) => ({ ...(state.suites.find((s) => s.suite.id === suite.id) ?? { results: new Map(), output: [], last: null }), suite })) });
}

// ---------- running ----------

interface Active {
  suite: string;
  id: number | null;
  reader: Reader;
  results: Map<string, TestResult>;
  /** What there was, when only part of the suite runs. */
  before: Map<string, TestResult> | null;
  output: string[];
  stopped: boolean;
  done: (code: number | null) => void;
}
let active: Active | null = null;
/** Suites still to run after this one ("Run all"). */
let queue: Suite[] = [];
type Event = { id: number; stream?: "out" | "err"; lines?: string[]; code?: number | null };
/** What came before Rust's answer said which run it is. */
let early: Event[] = [];

function deliver(e: Event) {
  if (!active) return;
  if (active.id === null) return void early.push(e);
  if (e.id !== active.id) return;
  if (!e.lines) return active.done(e.code ?? null);
  for (const l of e.lines) active.reader.line(l, e.stream ?? "out");
  const { hides } = active.reader;
  active.output.push(...(hides ? e.lines.filter((l) => !hides(l)) : e.lines));
  if (active.output.length > MOST_OUTPUT) active.output.splice(0, active.output.length - MOST_OUTPUT);
  redraw();
}

let frame = 0;
/** A fast suite prints thousands of lines a second: draw once a frame. */
function redraw() {
  frame ||= requestAnimationFrame(() => {
    frame = 0;
    if (active) publish(active);
  });
}
const publish = (a: Active, more: Partial<SuiteState> = {}) =>
  set({ suites: state.suites.map((s) => (s.suite.id === a.suite ? { ...s, results: a.before ? afterPart(a.before, a.results) : new Map(a.results), output: [...a.output], ...more } : s)) });

let listening: Promise<unknown> | null = null;
const listenOnce = () => (listening ??= Promise.all([listen<Event>("test-output", (e) => deliver(e.payload)), listen<Event>("test-done", (e) => deliver(e.payload))]));

async function pythonFor(s: Suite): Promise<string> {
  const own = s.dir ? await findPython(suiteFolder(s)) : null;
  return own ?? (await findPython(base(state.root ?? ""))) ?? (isWindows ? "python" : "python3");
}

/** Runs a suite, or with `args` part of it (whose results join the ones there are). */
async function run(suite: Suite, args?: string[]) {
  const was = state.suites.find((s) => s.suite.id === suite.id);
  if (!was || active) return;
  const root = state.root;
  const results = new Map(args ? was.results : []);
  const since = Date.now();
  const command = [suite.program, ...(args ?? suite.args)].join(" ");
  const finished = new Promise<number | null>((done) => {
    active = { suite: suite.id, id: null, reader: reader(suite.kind, results, suite), results, before: args ? was.results : null, output: [], stopped: false, done };
  });
  const mine = active!;
  early = [];
  set({ running: { suite: suite.id, since } });
  publish(mine, { last: null });
  let code: number | null = null;
  try {
    await listenOnce();
    const program = suite.program === "python" ? await pythonFor(suite) : suite.program;
    if (!mine.stopped) {
      mine.id = await invoke<number>("tests_start", { dir: suiteFolder(suite), program, args: args ?? suite.args });
      if (mine.stopped) void invoke("tests_stop", { id: mine.id });
      early.splice(0).forEach(deliver);
      code = await finished;
    }
  } catch (e) {
    mine.output.push(String(e));
  }
  mine.reader.end();
  // Whatever was still going when it ended never finished.
  for (const [id, r] of results) if (r.status === "running") results.delete(id);
  active = null;
  if (state.root !== root) return;
  set({ running: null });
  publish(mine, { last: { command, ms: Date.now() - since, code, stopped: mine.stopped } });
  const next = queue.shift();
  if (next && !mine.stopped) void run(next);
}

const busy = () => (active ? (toast("Tests are already running. Stop them first."), true) : false);

export function runAll(only?: Suite) {
  if (busy()) return;
  queue = only ? [] : state.suites.slice(1).map((s) => s.suite);
  const first = only ?? state.suites[0]?.suite;
  if (first) void run(first);
}
export const runTest = (suite: Suite, r: TestResult) => {
  if (!busy()) void run(suite, r.name === BROKEN && suite.kind === "unittest" ? undefined : argsForTest(suite, r.id));
};
/** From the editor: `file` is relative to the suite's folder. */
export const runNamed = (suite: Suite, file: string, name: string) => {
  if (!busy()) void run(suite, argsForName(suite, file, name));
};

async function debug(suite: Suite, args: string[], name: string, file?: string) {
  const python = suite.program === "python" ? await pythonFor(suite) : undefined;
  const config = debugConfigFor(suite, args, { name: `test: ${name}`, dir: suiteFolder(suite), python, file: file && absolute(suite, file) });
  if (config) await startDebugging(config);
}
export const debugTest = (suite: Suite, r: TestResult) => void debug(suite, argsForTest(suite, r.id), r.name, r.at?.path ?? r.file ?? undefined);
/** From the editor: `file` is relative to the suite's folder. */
export const debugNamed = (suite: Suite, file: string, name: string) => void debug(suite, argsForName(suite, file, name), name, file);

export function stopTests() {
  queue = [];
  if (!active || active.stopped) return;
  active.stopped = true;
  if (active.id !== null) void invoke("tests_stop", { id: active.id });
}

// ---------- going to a test ----------

/** Opens a failure where it happened, any other test where it's written. */
export async function openTest(suite: Suite, r: TestResult) {
  if (r.at) return openFile(absolute(suite, r.at.path), { line: r.at.line }, { preview: true });
  const leaf = r.name.split(" > ").pop()!.replace(/\[.*\]$/, "").split("/")[0];
  let path = r.file && absolute(suite, r.file);
  if (!path) {
    // Cargo and Go don't say which file: look for it.
    const query = suite.kind === "go" ? `^func ${leaf}\\(` : `\\bfn ${leaf}\\b`;
    const folder = suite.kind === "go" ? join(suite.dir, r.id.split(" ")[0].replace(/^\.\/?/, "")) : suite.dir;
    const { hits } = await api.search(state.root!, query, true, true);
    const inside = hits.filter((h) => !folder || h.path.startsWith(folder + "/"));
    const modules = r.id.split("::");
    const hit = inside.find((h) => modules.includes(h.path.replace(/(\/(mod|lib|main))?\.rs$/, "").split("/").pop()!)) ?? inside[0];
    if (!hit) return toast(`Couldn't find ${leaf} in the project.`);
    return openFile(`${base(state.root!)}/${hit.path}`, { line: hit.line }, { preview: true });
  }
  const text = await api.readFile(path).then((f) => f.text, () => "");
  const all = testsIn(text, suite.kind);
  const at = all.find((d) => d.name === leaf) ?? all.find((d) => r.name.endsWith(` > ${d.name}`));
  return openFile(path, at ? { line: at.line } : undefined, { preview: true });
}

/** Keeps the suites in step with the open folder. */
export function followFolder() {
  let { root } = getState();
  subscribe(() => {
    if (getState().root === root) return;
    root = getState().root;
    void loadSuites();
  });
  void loadSuites();
}
