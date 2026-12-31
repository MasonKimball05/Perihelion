// The integrated terminal: xterm.js draws it, Rust's pty.rs runs the shell.
// Several terminals can be open; each is a row in the list beside them, and
// split ones share the width (panes.ts).

import { scrollback } from "../../lowMemory";
import { useEffect, useRef, useState } from "react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
import * as api from "../../api";
import { getState, subscribe, toast, update, useStore, type TerminalRun } from "../../store";
import { openFile } from "../../workspace";
import { isRemote } from "../../remote";
import { openInUmbra } from "../../umbra";
import { usePerihelionKeys } from "./terminalKeys";
import { findFileLinks } from "./links";
import { FindBar } from "./FindBar";
import { showMarks, type CommandState } from "./showMarks";
import { addBeside, afterClosing, besides, groupsFrom, type Pane } from "./panes";
import { pressable } from "../../ui/pressable";
import { withKey } from "../../commands";
import type { SavedTerminal } from "../../sessionData";
import { resolveTheme } from "../../settings";
import { Icon, ICONS } from "../../ui/Icon";

interface Session extends Pane {
  title: string;
  cwd: string;
  /** Typed into the shell once it starts (from runInTerminal). */
  command?: string;
  env?: Record<string, string>;
  /** Set for run-configuration tabs (see TerminalRun.key). */
  runKey?: string;
}

let nextKey = 1;

// One global listener routes output to the right terminal. The shell can print
// its first prompt before pty_open has even returned the id to us, so output
// for an id nobody has claimed yet is held until its terminal claims it.
/** Shows some output, and calls `done` once it's drawn: a program that prints a lot waits for that. */
type Show = (data: string, done: () => void) => void;
const handlers = new Map<number, Show>();
const exitHandlers = new Map<number, () => void>();
const early = new Map<number, string[]>();
let listening = false;
/** Drawn since the program last heard of it. Saying so for every line would be most of the work. */
const drawn = new Map<number, number>();
const DRAWN = 50_000;
function show(id: number, onData: Show, data: string) {
  onData(data, () => {
    const n = (drawn.get(id) ?? 0) + data.length;
    drawn.set(id, n < DRAWN ? n : 0);
    if (n >= DRAWN) api.pty.drawn(id, n).catch(() => {});
  });
}
/** Starts routing PTY output; call before pty.open so early output is kept. */
export function listenOnce() {
  if (listening) return;
  listening = true;
  api.on.ptyData(({ id, data }) => {
    const h = handlers.get(id);
    if (h) show(id, h, data);
    else early.set(id, [...(early.get(id) ?? []), data]);
  });
  api.on.ptyExit((id) => exitHandlers.get(id)?.());
}
/**
 * Routes one PTY's output to `onData` and its exit to `onExit`, including
 * anything it printed before this was called. `onData` must call `done` once it
 * has dealt with the data, or the program ends up waiting for good. For modules that host their
 * own terminal outside this panel (the Claude view). Returns a detach function.
 */
export function attachPty(id: number, onData: Show, onExit: () => void): () => void {
  listenOnce();
  handlers.set(id, onData);
  exitHandlers.set(id, onExit);
  for (const d of early.get(id) ?? []) show(id, onData, d);
  early.delete(id);
  return () => {
    handlers.delete(id);
    exitHandlers.delete(id);
    drawn.delete(id);
  };
}
/** What the panel can ask of each terminal on screen. */
const views = new Map<number, { focus(): void; find(): void; jump(step: 1 | -1): void }>();
/** Each session's PTY id once its shell has started. */
const ptyOf = new Map<number, number>();
const ctrlC = "\x03";

export const terminalControl = {
  newTerminal: (_run?: TerminalRun) => {},
  /** Another shell beside the current one, in the folder it's in. */
  split: async () => {},
  /** Opens find in the current terminal. */
  find: () => {},
  /** Scrolls the current terminal to the command before or after what's shown. */
  jump: (_step: 1 | -1) => {},
  /** Moves to the next terminal beside this one. */
  focusNext: () => {},
  /** Sends Ctrl-C to a run's tab; false if no such tab is open. */
  stop: (_runKey: string): boolean => false,
  /** Run keys with an open tab. */
  openRuns: (): string[] => [],
  /** Each tab's folder right now (after any `cd`), for session restore. */
  snapshot: async (): Promise<{ list: SavedTerminal[]; current: number }> => ({ list: [], current: 0 }),
  /** Replaces every tab with fresh shells in these folders. */
  replaceAll: (_list: SavedTerminal[], _current: number) => {},
};

/** Terminals a restored session wants, waiting for the panel to mount. */
let pendingRestore: { list: SavedTerminal[]; current: number } | null = null;

/** Session restore: reopen shells in these folders (nothing is re-run). */
export function restoreTerminals(list: SavedTerminal[], current: number) {
  if (mounted) terminalControl.replaceAll(list, current);
  else pendingRestore = { list, current };
}
let mounted = false;

export function TerminalPanel() {
  const home = useRef("");
  const [sessions, setSessions] = useState<Session[]>([]);
  const [current, setCurrent] = useState<number | null>(null);
  const umbra = useStore((s) => s.umbra);
  /** What each terminal's last command is doing, for the ones that say (marks.ts). */
  const [states, setStates] = useState<Record<number, CommandState>>({});

  useEffect(() => {
    api.paths().then((p) => (home.current = p.home));
  }, []);

  const started = useRef(false);
  const sessionsRef = useRef<Session[]>([]);
  sessionsRef.current = sessions;
  const currentRef = useRef<number | null>(null);
  currentRef.current = current;
  /** Changes the list and what's shown. The refs change at once, so two changes in a row both count. */
  const put = (list: Session[], show: number | null) => {
    sessionsRef.current = list;
    currentRef.current = show;
    setSessions(list);
    setCurrent(show);
  };
  const show = (key: number) => {
    put(sessionsRef.current, key);
    views.get(key)?.focus(); // one that's hidden takes it once it's on screen
  };

  useEffect(() => {
    terminalControl.newTerminal = (run?: TerminalRun) => {
      const cwd = run?.cwd ?? getState().root ?? home.current ?? "/";
      const key = nextKey++;
      const s: Session = {
        key,
        group: key,
        title: run?.title ?? (run?.command ? run.command.split(" ")[0] : api.basename(cwd) || "~"),
        cwd,
        command: run?.command,
        env: run?.env,
        runKey: run?.key,
      };
      // Running a configuration again replaces its tab. Ctrl-C first, so a
      // server shuts down cleanly and frees its port before the new one starts.
      const old = run?.key ? sessionsRef.current.find((x) => x.runKey === run.key) : undefined;
      const start = () => {
        const list = sessionsRef.current;
        const again = old && list.find((x) => x.key === old.key);
        put(again ? list.map((x) => (x === again ? { ...s, group: again.group } : x)) : [...list, s], s.key);
      };
      const pid = old && ptyOf.get(old.key);
      if (pid !== undefined && pid !== null) {
        api.pty.write(pid, ctrlC).catch(() => {});
        setTimeout(start, 400);
      } else start();
    };
    terminalControl.split = async () => {
      const beside = sessionsRef.current.find((x) => x.key === currentRef.current);
      if (!beside) return terminalControl.newTerminal();
      const cwd = await folderOf(beside);
      const key = nextKey++;
      put(addBeside(sessionsRef.current, { key, group: key, title: api.basename(cwd) || "~", cwd }, beside.key), key);
    };
    terminalControl.find = () => void (currentRef.current !== null && views.get(currentRef.current)?.find());
    terminalControl.jump = (step) => void (currentRef.current !== null && views.get(currentRef.current)?.jump(step));
    terminalControl.focusNext = () => {
      const now = sessionsRef.current.find((x) => x.key === currentRef.current);
      const group = sessionsRef.current.filter((x) => x.group === now?.group);
      if (now) show(group[(group.indexOf(now) + 1) % group.length].key);
    };
    terminalControl.stop = (runKey) => {
      const s = sessionsRef.current.find((x) => x.runKey === runKey);
      const pid = s && ptyOf.get(s.key);
      if (pid === undefined) return false;
      api.pty.write(pid, ctrlC).catch(() => {});
      return true;
    };
    terminalControl.openRuns = () => sessionsRef.current.flatMap((x) => (x.runKey ? [x.runKey] : []));
    terminalControl.snapshot = async () => {
      // Run and debug tabs belong to their run, not the session: only shells come back.
      const shells = sessionsRef.current.filter((x) => !x.runKey);
      const beside = besides(shells);
      const list = await Promise.all(
        shells.map(async (x, i) => {
          const cwd = await folderOf(x);
          return { cwd, title: api.basename(cwd) || "~", ...(beside[i] ? { beside: true } : {}) };
        }),
      );
      return { list, current: Math.max(0, shells.findIndex((x) => x.key === currentRef.current)) };
    };
    terminalControl.replaceAll = (list, at) => {
      const groups = groupsFrom(list, () => nextKey++);
      const fresh: Session[] = list.map((t, i) => ({ key: nextKey++, group: groups[i], title: t.title, cwd: t.cwd }));
      if (!fresh.length) return;
      started.current = true;
      put(fresh, fresh[Math.min(at, fresh.length - 1)].key);
    };
    mounted = true;
    return () => {
      // Hiding the panel ends its shells: there's nothing left to snapshot.
      mounted = false;
      terminalControl.snapshot = async () => ({ list: [], current: 0 });
    };
  }, []);

  // A command someone asked to run (runInTerminal) gets its own tab. When
  // the panel first opens, that tab replaces the usual plain terminal; both
  // decisions happen here, in one effect, so they can't race.
  const request = useStore((s) => s.terminalRequest);
  useEffect(() => {
    if (request) {
      started.current = true;
      update({ terminalRequest: null });
      const { at: _at, ...run } = request;
      terminalControl.newTerminal(run);
    } else if (!started.current && sessionsRef.current.length === 0) {
      started.current = true;
      if (pendingRestore) {
        terminalControl.replaceAll(pendingRestore.list, pendingRestore.current);
        pendingRestore = null;
      } else terminalControl.newTerminal();
    }
  }, [request]);

  // Closing the last tab (going from some tabs to none) starts a fresh shell.
  const hadTabs = useRef(false);
  useEffect(() => {
    if (sessions.length > 0) hadTabs.current = true;
    else if (hadTabs.current && !getState().terminalRequest) {
      hadTabs.current = false;
      terminalControl.newTerminal();
    }
  }, [sessions.length]);

  const close = (key: number) => {
    const list = sessionsRef.current;
    if (list.some((s) => s.key === key)) put(list.filter((s) => s.key !== key), afterClosing(list, key, currentRef.current));
  };

  const shown = sessions.find((s) => s.key === current);
  const inGroup = (group: number) => sessions.filter((s) => s.group === group).length;

  return (
    <div className="terminals">
      <div className="terminal-stack">
        {sessions.map((s, i) => (
          <TerminalView
            key={s.key}
            session={s}
            visible={s.group === shown?.group}
            active={s.key === current}
            beside={i > 0 && sessions[i - 1].group === s.group}
            onFocus={() => currentRef.current !== s.key && put(sessionsRef.current, s.key)}
            onExit={() => close(s.key)}
            onState={(state) => setStates((old) => ({ ...old, [s.key]: state }))}
          />
        ))}
      </div>
      <div className="terminal-list">
        {sessions.map((s) => (
          <div
            key={s.key}
            className={`terminal-item ${s.key === current ? "active" : ""} ${inGroup(s.group) > 1 ? "beside" : ""}`}
            {...pressable(() => show(s.key), { selected: s.key === current })}
          >
            <span className="terminal-title">
              {s.runKey && <Icon d={ICONS.play} size={11} />}
              {s.title}
            </span>
            {(states[s.key] === "running" || states[s.key] === "failed") && (
              <span className={`terminal-dot ${states[s.key]}`} title={states[s.key] === "running" ? "Running" : "The last command failed"} />
            )}
            <button className="icon-btn" title="Kill terminal" onClick={(e) => (e.stopPropagation(), close(s.key))}>
              <Icon d={ICONS.trash} size={13} />
            </button>
          </div>
        ))}
        <button className="icon-btn new-term" title="New terminal" onClick={() => terminalControl.newTerminal()}>
          <Icon d={ICONS.plus} size={14} />
        </button>
        <button className="icon-btn new-term" title={withKey("Split terminal", "terminal.split")} onClick={() => void terminalControl.split()}>
          <Icon d={ICONS.split} size={14} />
        </button>
        <button className="icon-btn new-term" title={withKey("Find in terminal", "terminal.find")} onClick={() => terminalControl.find()}>
          <Icon d={ICONS.search} size={14} />
        </button>
        {umbra && shown && !isRemote(shown.cwd) && !isRemote(getState().root ?? "") && (
          <button className="icon-btn new-term" title="Open this terminal's folder in Umbra" onClick={() => void folderOf(shown).then(openInUmbra)}>
            <Icon d={ICONS.openOut} size={14} />
          </button>
        )}
      </div>
    </div>
  );
}

/** Where a terminal's shell is now (after any `cd`), or else where it started. */
async function folderOf(s: Session): Promise<string> {
  const id = ptyOf.get(s.key);
  return (id !== undefined && (await api.pty.cwd(id).catch(() => null))) || s.cwd;
}

function xtermTheme() {
  const c = resolveTheme(getState().settings, getState().themePreview);
  return {
    background: c.panel,
    foreground: c.text,
    cursor: c.cursor,
    selectionBackground: c.selection,
    red: c.error,
    green: c.added,
    yellow: c.warning,
    blue: c.fn,
    magenta: c.kw,
    cyan: c.op,
  };
}

interface ViewProps {
  session: Session;
  visible: boolean;
  /** The one of the visible ones that you're typing in. */
  active: boolean;
  /** There's another to its left. */
  beside: boolean;
  onFocus: () => void;
  onExit: () => void;
  onState: (s: CommandState) => void;
}

function TerminalView({ session, visible, active, beside, onFocus, onExit, onState }: ViewProps) {
  const pane = useRef<HTMLDivElement>(null);
  const [finding, setFinding] = useState<{ term: Terminal; asked: number } | null>(null);
  const host = useRef<HTMLDivElement>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const termRef = useRef<Terminal | null>(null);

  useEffect(() => {
    const s = getState().settings;
    const term = new Terminal({
      fontFamily: s.fontFamily,
      fontSize: s.terminal.fontSize,
      cursorBlink: true,
      allowProposedApi: true,
      macOptionIsMeta: true,
      scrollback: scrollback(s),
      theme: xtermTheme(),
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(host.current!);
    fitRef.current = fit;
    termRef.current = term;
    fit.fit();

    let id: number | null = null;
    let disposed = false;
    let detach = () => {};
    listenOnce();
    // Make file:line references in the output clickable (errors, tracebacks).
    // Long paths wrap onto several rows, so search the whole logical line
    // (rows joined) and map each match back to row/column ranges.
    const links = term.registerLinkProvider({
      provideLinks(y, callback) {
        const buf = term.buffer.active;
        let first = y - 1;
        while (first > 0 && buf.getLine(first)?.isWrapped) first--;
        let last = y - 1;
        while (buf.getLine(last + 1)?.isWrapped) last++;
        const cols = term.cols;
        let text = "";
        for (let r = first; r <= last; r++) text += buf.getLine(r)?.translateToString(r === last) ?? "";
        const at = (i: number) => ({ x: (i % cols) + 1, y: first + Math.floor(i / cols) + 1 });
        callback(
          findFileLinks(text)
            .map((l) => ({ l, start: at(l.start), end: at(l.end - 1) }))
            .filter(({ start, end }) => start.y <= y && end.y >= y)
            .map(({ l, start, end }) => ({
              text: l.text,
              range: { start, end },
              decorations: { underline: true, pointerCursor: true },
              activate: () => {
                const abs = api.isLocalPath(l.path) ? l.path : `${session.cwd}/${l.path}`;
                api
                  .readFile(abs)
                  .then(() => openFile(abs, { line: l.line, col: l.col }))
                  .catch(() => toast(`Can't find ${l.path}`, "error"));
              },
            })),
        );
      },
    });

    const marks = showMarks(term, onState);
    api.pty
      .open(session.cwd, term.cols, term.rows, session.env, s.terminal.shell, s.terminal.marks !== false)
      .then((pid) => {
        if (disposed) return void api.pty.close(pid);
        id = pid;
        ptyOf.set(session.key, pid);
        detach = attachPty(pid, (d, done) => term.write(d, done), onExit);
        if (session.command) api.pty.write(pid, session.command + "\r");
      })
      .catch((e) => term.write(`\r\nCouldn't start a shell: ${e}\r\n`));

    const input = term.onData((d) => id !== null && api.pty.write(id, d));
    const resize = term.onResize(({ cols, rows }) => id !== null && api.pty.resize(id, cols, rows));
    // Let ⌘-shortcuts (palette, save...) reach Perihelion instead of the shell.
    const find = () => setFinding((f) => ({ term, asked: (f?.asked ?? 0) + 1 }));
    usePerihelionKeys(term, { "Mod-f": find, "Mod-ArrowUp": () => marks.seen() && marks.jump(-1), "Mod-ArrowDown": () => marks.seen() && marks.jump(1) });
    views.set(session.key, { focus: () => term.focus(), find, jump: marks.jump });

    const ro = new ResizeObserver(() => {
      if (host.current?.offsetParent) fit.fit();
    });
    ro.observe(host.current!);
    // Follow theme and font changes from settings.json (or the Settings screen).
    const unsub = subscribe(() => {
      term.options.theme = xtermTheme();
      const { fontFamily, terminal } = getState().settings;
      const lines = scrollback(getState().settings);
      if (term.options.scrollback !== lines) term.options.scrollback = lines;
      if (term.options.fontSize !== terminal.fontSize || term.options.fontFamily !== fontFamily) {
        term.options.fontSize = terminal.fontSize;
        term.options.fontFamily = fontFamily;
        if (host.current?.offsetParent) fit.fit();
      }
    });

    return () => {
      disposed = true;
      ro.disconnect();
      unsub();
      input.dispose();
      resize.dispose();
      links.dispose();
      marks.dispose();
      ptyOf.delete(session.key);
      views.delete(session.key);
      if (id !== null) {
        detach();
        api.pty.close(id);
      }
      term.dispose();
    };
    // One shell per session for its whole life.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session.key]);

  useEffect(() => {
    if (!visible) return;
    const frame = requestAnimationFrame(() => {
      fitRef.current?.fit();
      // Its find box may be what was just clicked.
      if (active && !pane.current?.contains(document.activeElement)) termRef.current?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [visible, active]);

  return (
    <div className={`terminal-pane ${beside ? "beside" : ""}`} ref={pane} style={visible ? undefined : { display: "none" }} onFocusCapture={onFocus}>
      <div className="terminal-host" ref={host} />
      {finding && (
        <FindBar
          term={finding.term}
          asked={finding.asked}
          onClose={() => {
            setFinding(null);
            finding.term.focus();
          }}
        />
      )}
    </div>
  );
}
