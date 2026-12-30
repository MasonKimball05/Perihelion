// The Debug module: the Run and Debug sidebar, the Debug Console panel, the
// floating toolbar and the debugging keys. The engine is src/debug/.

import { readProjectFile } from "../../oldName";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import * as api from "../../api";
import { registerCommand, withKey } from "../../commands";
import { registerPanel, registerSidebarView, registerStatusItem, type PerihelionModule } from "../../moduleApi";
import { getState, subscribe, toast, update, useStore } from "../../store";
import { activeEditorReady } from "../../editor/registry";
import { openFile } from "../../workspace";
import { pick } from "../../ui/Palette";
import { Icon, ICONS } from "../../ui/Icon";
import { ADAPTERS, debugFromRun, detectDebugConfigs, parseDebugConfigs, sameDebugTarget, type DebugConfig } from "../../debug/config";
import { parseRunFile } from "../run/config";
import { allBreakpoints, loadBreakpoints, removeAll, setBreakpoints, snapshotBreakpoints, useBreakpointsVersion } from "../../debug/breakpoints";
import { registerSessionPart } from "../../sessionParts";
import { toggleAtCursor } from "../../debug/editorBreakpoints";
import { registerEditorMenuItems } from "../../editor/contextMenu";
import * as dbg from "../../debug/session";
import "./debug.css";
import { pressable } from "../../ui/pressable";
import { pathOnDisk } from "../../editor/untitled";

// ---------------- configurations ----------------

async function loadConfigs(): Promise<DebugConfig[]> {
  const root = getState().root;
  if (!root) return [];
  let fromFile: DebugConfig[] = [];
  const file = await readProjectFile(root, "run.json", api.readFile);
  const text = file?.text ?? null; // no run.json: only the detected ones
  let fromRuns: DebugConfig[] = [];
  if (text !== null) {
    try {
      fromFile = parseDebugConfigs(text);
      // Your run configurations, debuggable as they are ("Debug: Server").
      // A broken run entry is the Run module's to report, not a reason to drop these.
      fromRuns = (() => {
        try {
          return parseRunFile(text).flatMap((r) => debugFromRun(r) ?? []);
        } catch {
          return [];
        }
      })();
    } catch (e) {
      // Say so: quietly debugging something else would be worse.
      toast(`${file?.label} couldn't be read, so only detected configurations are offered: ${e instanceof Error ? e.message : e}`, "error");
    }
  }
  const names = new Set((await api.listDir(root).catch(() => [])).map((e) => e.name));
  const t = getState().tabs.find((x) => x.id === getState().active);
  const detected = detectDebugConfigs(names, pathOnDisk(t));
  // Your own configurations first, then ones made from your run configurations,
  // then detected ones; later entries that debug the same thing (or reuse a
  // name) are dropped.
  const out: DebugConfig[] = [];
  for (const c of [...fromFile, ...fromRuns, ...detected]) {
    if (!out.some((o) => o.name === c.name || sameDebugTarget(o, c))) out.push(c);
  }
  return out;
}

const selectedKey = () => `perihelion.debug.selected:${getState().root ?? ""}`;
function selectedName() {
  try {
    return localStorage.getItem(selectedKey());
  } catch {
    return null;
  }
}
function remember(name: string) {
  try {
    localStorage.setItem(selectedKey(), name);
  } catch {
    /* fine */
  }
}

async function startSelected() {
  const all = await loadConfigs();
  if (!all.length) return toast("Nothing to debug here: open a Python or Go file, or add a debug entry to .perihelion/run.json.");
  const c = all.find((x) => x.name === selectedName()) ?? all[0];
  await dbg.start(c);
}

async function chooseAndStart() {
  const all = await loadConfigs();
  if (!all.length) return toast("Nothing to debug here: open a Python or Go file, or add a debug entry to .perihelion/run.json.");
  pick(
    "Start debugging",
    all.map((c) => ({
      label: c.name,
      detail: `${ADAPTERS[c.type].label}${c.source === "detected" ? ", detected" : ""}`,
      run: () => {
        remember(c.name);
        dbg.start(c);
      },
    })),
  );
}

/** F5: continue if paused, else start. */
function f5() {
  const s = dbg.getDebug().status;
  if (s === "paused") return dbg.cont();
  if (s === "idle") return startSelected();
}

// ---------------- the sidebar ----------------

function VariableNode({ v, depth }: { v: dbg.Variable; depth: number }) {
  const [open, setOpen] = useState(false);
  const [kids, setKids] = useState<dbg.Variable[] | null>(null);
  const expandable = v.variablesReference > 0;
  const toggle = async () => {
    if (!expandable) return;
    if (!open && !kids) setKids(await dbg.variables(v.variablesReference));
    setOpen(!open);
  };
  return (
    <>
      <div className="dbg-var" style={{ paddingLeft: 10 + depth * 12 }} {...pressable(toggle, expandable ? { expanded: open } : {})} title={v.type ? `${v.name}: ${v.type}` : v.name}>
        <span className={`twisty ${expandable ? "" : "hidden"} ${open ? "open" : ""}`}>
          <Icon d={ICONS.chevron} size={11} />
        </span>
        <span className="dbg-var-name">{v.name}</span>
        <span className="dbg-var-value">{v.value}</span>
      </div>
      {open && kids?.map((k) => <VariableNode key={k.name} v={k} depth={depth + 1} />)}
    </>
  );
}

function Scope({ scope }: { scope: dbg.Scope }) {
  const [vars, setVars] = useState<dbg.Variable[] | null>(null);
  const [open, setOpen] = useState(!scope.expensive);
  useEffect(() => {
    setVars(null);
    if (open) dbg.variables(scope.variablesReference).then(setVars);
  }, [scope.variablesReference, open]);
  return (
    <>
      <div className="dbg-scope" {...pressable(() => setOpen(!open), { expanded: open })}>
        <span className={`twisty ${open ? "open" : ""}`}>
          <Icon d={ICONS.chevron} size={11} />
        </span>
        {scope.name}
      </div>
      {open && vars?.map((v) => <VariableNode key={v.name} v={v} depth={1} />)}
      {open && vars?.length === 0 && <div className="dbg-empty">No variables.</div>}
    </>
  );
}

function Watches() {
  const d = dbg.useDebug();
  const [values, setValues] = useState<Record<string, string>>({});
  const [draft, setDraft] = useState("");
  useEffect(() => {
    if (d.status !== "paused") return setValues({});
    Promise.all(d.watches.map(async (w) => [w, await dbg.evaluate(w, "watch").then((r) => r.result, (e) => `⚠ ${String(e).replace(/^Error: /, "")}`)] as const)).then(
      (pairs) => setValues(Object.fromEntries(pairs)),
    );
  }, [d.status, d.frameId, d.watches]);
  return (
    <>
      {d.watches.map((w) => (
        <div key={w} className="dbg-var" style={{ paddingLeft: 22 }}>
          <span className="dbg-var-name">{w}</span>
          <span className="dbg-var-value">{d.status === "paused" ? values[w] ?? "…" : "not paused"}</span>
          <button className="icon-btn dbg-remove" title="Remove" onClick={() => dbg.setWatches(d.watches.filter((x) => x !== w))}>
            <Icon d={ICONS.minus} size={12} />
          </button>
        </div>
      ))}
      <form
        className="dbg-watch-add"
        onSubmit={(e) => {
          e.preventDefault();
          if (draft.trim()) dbg.setWatches([...d.watches, draft.trim()]);
          setDraft("");
        }}
      >
        <input value={draft} placeholder="Add an expression to watch" spellCheck={false} onChange={(e) => setDraft(e.target.value)} />
      </form>
    </>
  );
}

function Section({ title, children, open: initial = true }: { title: string; children: React.ReactNode; open?: boolean }) {
  const [open, setOpen] = useState(initial);
  return (
    <section className="dbg-section">
      <div className="scm-group-head" {...pressable(() => setOpen(!open), { expanded: open })}>
        <span className={`twisty ${open ? "open" : ""}`}>
          <Icon d={ICONS.chevron} size={12} />
        </span>
        <span className="scm-group-title">{title}</span>
      </div>
      {open && children}
    </section>
  );
}

function DebugView() {
  const d = dbg.useDebug();
  const root = useStore((s) => s.root);
  useBreakpointsVersion();
  const [configs, setConfigs] = useState<DebugConfig[]>([]);
  const [sel, setSel] = useState<string | null>(selectedName());
  useEffect(() => {
    loadConfigs().then(setConfigs);
    setSel(selectedName());
  }, [root, d.status]);
  if (!root) return <div className="sidebar-empty">Open a folder to debug it.</div>;
  const current = configs.find((c) => c.name === sel) ?? configs[0];
  const bps = allBreakpoints();
  return (
    <div className="dbg">
      <div className="dbg-start">
        {d.status === "idle" ? (
          <>
            <button className="primary dbg-go" disabled={!current} onClick={() => current && dbg.start(current)} title="Start debugging (F5)">
              <Icon d={ICONS.play} size={12} /> Debug
            </button>
            <select
              value={current?.name ?? ""}
              onChange={(e) => {
                setSel(e.target.value);
                remember(e.target.value);
              }}
            >
              {configs.map((c) => (
                <option key={c.name} value={c.name}>
                  {c.name}
                </option>
              ))}
              {!configs.length && <option value="">Open a Python or Go file</option>}
            </select>
          </>
        ) : (
          <div className="dbg-status">
            <span className={`dbg-dot ${d.status}`} />
            {d.status === "paused" ? d.stopReason : d.status === "running" ? `Running ${d.config?.name}` : d.status === "starting" ? "Starting…" : "Stopping…"}
          </div>
        )}
      </div>

      <div className="dbg-lists">
        {d.status === "paused" && (
          <Section title="Variables">
            {d.scopes.map((s) => (
              <Scope key={`${d.frameId}:${s.variablesReference}`} scope={s} />
            ))}
          </Section>
        )}
        <Section title="Watch">
          <Watches />
        </Section>
        {d.frames.length > 0 && (
          <Section title="Call stack">
            {d.frames.map((f) => (
              <div key={f.id} className={`dbg-frame ${f.id === d.frameId ? "selected" : ""} ${f.path ? "" : "nosource"}`} {...pressable(() => dbg.selectFrame(f.id), { selected: f.id === d.frameId })} title={f.path ?? "No source"}>
                <span className="dbg-frame-name">{f.name}</span>
                <span className="dbg-frame-where">{f.path ? `${api.basename(f.path)}:${f.line}` : ""}</span>
              </div>
            ))}
          </Section>
        )}
        <Section title="Breakpoints">
          {d.exceptionFilters.map((f) => (
            <label key={f.filter} className="dbg-check">
              <input type="checkbox" checked={d.enabledFilters.includes(f.filter)} onChange={() => dbg.toggleExceptionFilter(f.filter)} /> {f.label}
            </label>
          ))}
          {bps.flatMap(([path, list]) =>
            list.map((b) => (
              <div key={`${path}:${b.line}`} className={`dbg-bp ${b.verified === false ? "unverified" : ""}`} {...pressable(() => openFile(path, { line: b.line }))}>
                <input
                  type="checkbox"
                  checked={b.enabled}
                  onClick={(e) => e.stopPropagation()}
                  onChange={(e) => setBreakpoints(path, list.map((x) => (x === b ? { ...x, enabled: e.target.checked } : x)))}
                />
                <span className="dbg-bp-file">{api.basename(path)}</span>
                <span className="muted">
                  {b.line}
                  {b.condition ? ` if ${b.condition}` : ""}
                  {b.logMessage ? ` log "${b.logMessage}"` : ""}
                </span>
              </div>
            )),
          )}
          {!bps.length && <div className="dbg-empty">Click left of a line number to add a breakpoint (or F9).</div>}
          {bps.length > 0 && (
            <button className="link dbg-clear" onClick={removeAll}>
              Remove all breakpoints
            </button>
          )}
        </Section>
      </div>
    </div>
  );
}

// ---------------- the console ----------------

function DebugConsole() {
  const d = dbg.useDebug();
  const [input, setInput] = useState("");
  const [history, setHistory] = useState<string[]>([]);
  const [hi, setHi] = useState(-1);
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => end.current?.scrollIntoView({ block: "end" }), [d.console.length]);
  return (
    <div className="dbg-console">
      <div className="dbg-console-lines">
        {d.console.map((l, i) => (
          <div key={i} className={`dbg-line ${l.kind}`}>
            {l.kind === "input" ? `› ${l.text}` : l.text}
          </div>
        ))}
        {!d.console.length && <div className="muted">Program output and debugger messages appear here. While paused, type an expression below to evaluate it.</div>}
        <div ref={end} />
      </div>
      <form
        className="dbg-console-input"
        onSubmit={(e) => {
          e.preventDefault();
          dbg.consoleInput(input);
          if (input.trim()) setHistory((h) => [input, ...h].slice(0, 50));
          setInput("");
          setHi(-1);
        }}
      >
        <span>›</span>
        <input
          value={input}
          disabled={d.status !== "paused"}
          placeholder={d.status === "paused" ? "Evaluate in the selected frame" : "Pause the program to evaluate expressions"}
          spellCheck={false}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "ArrowUp" && history[hi + 1] !== undefined) (e.preventDefault(), setHi(hi + 1), setInput(history[hi + 1]));
            if (e.key === "ArrowDown") (e.preventDefault(), setHi(Math.max(-1, hi - 1)), setInput(hi - 1 >= 0 ? history[hi - 1] : ""));
          }}
        />
        <button type="button" className="link" onClick={dbg.clearConsole}>
          Clear
        </button>
      </form>
    </div>
  );
}

// ---------------- the floating toolbar ----------------

function Toolbar() {
  const d = dbg.useDebug();
  if (d.status === "idle") return null;
  const paused = d.status === "paused";
  const b = (title: string, icon: string, run: () => unknown, enabled = true, cls = "") => (
    <button className={`dbg-tool ${cls}`} title={title} disabled={!enabled} onClick={() => run()}>
      <Icon d={icon} size={15} />
    </button>
  );
  return createPortal(
    <div className="dbg-toolbar" role="toolbar" aria-label="Debug">
      {paused ? b(withKey("Continue", "debug.start"), ICONS.play, dbg.cont, true, "go") : b(withKey("Pause", "debug.pause"), ICONS.pause, dbg.pause, d.status === "running")}
      {b(withKey("Step over", "debug.stepOver"), ICONS.stepOver, dbg.stepOver, paused)}
      {b(withKey("Step into", "debug.stepIn"), ICONS.stepIn, dbg.stepIn, paused)}
      {b(withKey("Step out", "debug.stepOut"), ICONS.stepOut, dbg.stepOut, paused)}
      {b(withKey("Restart", "debug.restart"), ICONS.refresh, dbg.restart)}
      {b(withKey("Stop", "debug.stop"), ICONS.stop, dbg.stop, true, "stop")}
    </div>,
    document.body,
  );
}

function DebugStatus() {
  const d = dbg.useDebug();
  if (d.status === "idle") return null;
  return (
    <button className="status-item dbg-statusbar" onClick={() => update({ sidebar: "debug", sidebarVisible: true })}>
      ● {d.config?.name}: {d.status}
    </button>
  );
}

export const debugModule: PerihelionModule = {
  id: "debug",
  name: "Run and Debug",
  description: "A debugger for Python (debugpy) and Go (Delve), over the Debug Adapter Protocol.",
  activate() {
    registerSidebarView({ id: "debug", title: "Run and Debug", icon: ICONS.bug, order: 18, component: DebugView });
    registerPanel({ id: "debugConsole", title: "Debug Console", order: 20, component: DebugConsole });
    registerStatusItem({ id: "debug", align: "left", order: 6, component: DebugStatus });
    registerStatusItem({ id: "debugToolbar", align: "right", order: 99, component: Toolbar });

    const cmds: [string, string, string | undefined, () => unknown][] = [
      ["debug.show", "Show Run and Debug", "Mod-Shift-d", () => update({ sidebar: "debug", sidebarVisible: true })],
      ["debug.start", "Start / Continue", "F5", f5],
      ["debug.choose", "Start Debugging…", undefined, chooseAndStart],
      ["debug.stop", "Stop", "Shift-F5", dbg.stop],
      ["debug.restart", "Restart", "Mod-Shift-F5", dbg.restart],
      ["debug.pause", "Pause", "F6", dbg.pause],
      ["debug.stepOver", "Step Over", "F10", dbg.stepOver],
      ["debug.stepIn", "Step Into", "F11", dbg.stepIn],
      ["debug.stepOut", "Step Out", "Shift-F11", dbg.stepOut],
      ["debug.console", "Show Debug Console", undefined, () => update({ panel: "debugConsole", panelVisible: true })],
      [
        "debug.runToCursor",
        "Run to Cursor",
        "Mod-F10",
        async () => {
          const v = await activeEditorReady();
          const t = getState().tabs.find((x) => x.id === getState().active);
          if (v && t?.kind === "file") await dbg.runToCursor(t.path, v.state.doc.lineAt(v.state.selection.main.head).number);
        },
      ],
      ["debug.removeAllBreakpoints", "Remove All Breakpoints", undefined, removeAll],
      [
        "debug.toggleBreakpoint",
        "Toggle Breakpoint",
        "F9",
        async () => {
          const v = await activeEditorReady();
          const t = getState().tabs.find((x) => x.id === getState().active);
          if (v && t?.kind === "file") toggleAtCursor(v, t.path);
        },
      ],
    ];
    for (const [id, title, key, run] of cmds) registerCommand({ id, category: "Debug", title, key, run: async () => void (await run()) });

    registerEditorMenuItems("debug", 20, () => [
      ...(dbg.getDebug().status === "idle" ? [] : [{ label: "Run to Cursor", command: "debug.runToCursor" }]),
      { label: "Toggle Breakpoint", command: "debug.toggleBreakpoint" },
    ]);

    // Breakpoints and watches belong to a folder: they're saved in its session.
    registerSessionPart("debug.breakpoints", { save: snapshotBreakpoints, restore: loadBreakpoints });
    registerSessionPart("debug.watches", { save: () => dbg.getDebug().watches, restore: dbg.loadWatches });
    let root = getState().root;
    subscribe(() => {
      if (getState().root !== root) {
        root = getState().root;
        dbg.stop();
      }
    });
  },
};
