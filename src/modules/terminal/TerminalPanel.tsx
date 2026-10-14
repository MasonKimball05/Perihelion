// The integrated terminal: xterm.js draws it, Rust's pty.rs runs the shell.
// Several terminals can be open; each is a tab inside the panel.

import { useEffect, useRef, useState } from "react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
import * as api from "../../api";
import { getState, subscribe, toast, update, useStore, type TerminalRun } from "../../store";
import { openFile } from "../../workspace";
import { findFileLinks } from "./links";
import { resolveTheme } from "../../settings";
import { Icon, ICONS } from "../../ui/Icon";

interface Session {
  key: number;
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
const handlers = new Map<number, (data: string) => void>();
const exitHandlers = new Map<number, () => void>();
const early = new Map<number, string[]>();
let listening = false;
function listenOnce() {
  if (listening) return;
  listening = true;
  api.on.ptyData(({ id, data }) => {
    const h = handlers.get(id);
    if (h) h(data);
    else early.set(id, [...(early.get(id) ?? []), data]);
  });
  api.on.ptyExit((id) => exitHandlers.get(id)?.());
}
/** Each session's PTY id once its shell has started. */
const ptyOf = new Map<number, number>();
const ctrlC = "\x03";

export const terminalControl = {
  newTerminal: (_run?: TerminalRun) => {},
  focus: () => {},
  /** Sends Ctrl-C to a run's tab; false if no such tab is open. */
  stop: (_runKey: string): boolean => false,
  /** Run keys with an open tab. */
  openRuns: (): string[] => [],
};

export function TerminalPanel() {
  const home = useRef("");
  const [sessions, setSessions] = useState<Session[]>([]);
  const [current, setCurrent] = useState<number | null>(null);

  useEffect(() => {
    api.paths().then((p) => (home.current = p.home));
  }, []);

  const sessionsRef = useRef<Session[]>([]);
  sessionsRef.current = sessions;

  useEffect(() => {
    terminalControl.newTerminal = (run?: TerminalRun) => {
      const cwd = run?.cwd ?? getState().root ?? home.current ?? "/";
      const s: Session = {
        key: nextKey++,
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
        setSessions((list) => [...list.filter((x) => x !== old), s]);
        setCurrent(s.key);
      };
      const pid = old && ptyOf.get(old.key);
      if (pid !== undefined && pid !== null) {
        api.pty.write(pid, ctrlC).catch(() => {});
        setTimeout(start, 400);
      } else start();
    };
    terminalControl.stop = (runKey) => {
      const s = sessionsRef.current.find((x) => x.runKey === runKey);
      const pid = s && ptyOf.get(s.key);
      if (pid === undefined) return false;
      api.pty.write(pid, ctrlC).catch(() => {});
      return true;
    };
    terminalControl.openRuns = () => sessionsRef.current.flatMap((x) => (x.runKey ? [x.runKey] : []));
  }, []);

  // A command someone asked to run (runInTerminal) gets its own tab. When
  // the panel first opens, that tab replaces the usual plain terminal; both
  // decisions happen here, in one effect, so they can't race.
  const request = useStore((s) => s.terminalRequest);
  const started = useRef(false);
  useEffect(() => {
    if (request) {
      started.current = true;
      update({ terminalRequest: null });
      const { at: _at, ...run } = request;
      terminalControl.newTerminal(run);
    } else if (!started.current && sessionsRef.current.length === 0) {
      started.current = true;
      terminalControl.newTerminal();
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
    setSessions((old) => {
      const next = old.filter((s) => s.key !== key);
      if (current === key) setCurrent(next[next.length - 1]?.key ?? null);
      return next;
    });
  };

  return (
    <div className="terminals">
      <div className="terminal-stack">
        {sessions.map((s) => (
          <TerminalView key={s.key} session={s} visible={s.key === current} onExit={() => close(s.key)} />
        ))}
      </div>
      <div className="terminal-list">
        {sessions.map((s) => (
          <div key={s.key} className={`terminal-item ${s.key === current ? "active" : ""}`} onClick={() => setCurrent(s.key)}>
            <span className="terminal-title">
              {s.runKey && <Icon d={ICONS.play} size={11} />}
              {s.title}
            </span>
            <button className="icon-btn" title="Kill terminal" onClick={(e) => (e.stopPropagation(), close(s.key))}>
              <Icon d={ICONS.trash} size={13} />
            </button>
          </div>
        ))}
        <button className="icon-btn new-term" title="New terminal" onClick={() => terminalControl.newTerminal()}>
          <Icon d={ICONS.plus} size={14} />
        </button>
      </div>
    </div>
  );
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

function TerminalView({ session, visible, onExit }: { session: Session; visible: boolean; onExit: () => void }) {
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
      scrollback: 10_000,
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
                const abs = l.path.startsWith("/") ? l.path : `${session.cwd}/${l.path}`;
                api
                  .readFile(abs)
                  .then(() => openFile(abs, { line: l.line, col: l.col }))
                  .catch(() => toast(`Can't find ${l.path}`, "error"));
              },
            })),
        );
      },
    });

    api.pty
      .open(session.cwd, term.cols, term.rows, session.env)
      .then((pid) => {
        if (disposed) return void api.pty.close(pid);
        id = pid;
        ptyOf.set(session.key, pid);
        handlers.set(pid, (d) => term.write(d));
        exitHandlers.set(pid, onExit);
        for (const d of early.get(pid) ?? []) term.write(d);
        early.delete(pid);
        if (session.command) api.pty.write(pid, session.command + "\r");
      })
      .catch((e) => term.write(`\r\nCouldn't start a shell: ${e}\r\n`));

    const input = term.onData((d) => id !== null && api.pty.write(id, d));
    const resize = term.onResize(({ cols, rows }) => id !== null && api.pty.resize(id, cols, rows));
    // Let ⌘-shortcuts (palette, save...) reach Loom instead of the shell.
    term.attachCustomKeyEventHandler((e) => !(e.metaKey && e.type === "keydown"));

    const ro = new ResizeObserver(() => {
      if (host.current?.offsetParent) fit.fit();
    });
    ro.observe(host.current!);
    // Follow theme changes from settings.json.
    const unsub = subscribe(() => {
      term.options.theme = xtermTheme();
    });

    return () => {
      disposed = true;
      ro.disconnect();
      unsub();
      input.dispose();
      resize.dispose();
      links.dispose();
      ptyOf.delete(session.key);
      if (id !== null) {
        handlers.delete(id);
        exitHandlers.delete(id);
        api.pty.close(id);
      }
      term.dispose();
    };
    // One shell per session for its whole life.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session.key]);

  useEffect(() => {
    if (!visible) return;
    terminalControl.focus = () => termRef.current?.focus();
    requestAnimationFrame(() => {
      fitRef.current?.fit();
      termRef.current?.focus();
    });
  }, [visible]);

  return <div className="terminal-host" ref={host} style={{ display: visible ? "block" : "none" }} />;
}
