// The window's Claude Code session: `claude` running in a terminal, in the
// workspace folder. It's an ordinary PTY (pty.rs) and an xterm.js screen, so
// Claude Code's own UI (permission prompts, diffs, /commands) works as it
// does in any terminal. Perihelion only ever *types* into it.
//
// The session lives here, not in a React component, so it survives the
// sidebar switching views: the panel just lends it a DOM node to draw in.

import { scrollback } from "../../lowMemory";
import { stayAwakeWhile } from "../../lsp/snooze";
import { useSyncExternalStore } from "react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
import * as api from "../../api";
import { getState, subscribe as subscribeStore } from "../../store";
import { resolveTheme } from "../../settings";
import { attachPty, listenOnce } from "../terminal/TerminalPanel";
import { claudeCommand } from "./cli";
import { bracketedPaste, launchCommand } from "./prompts";
import { ensureIdeServer } from "./ide";
import { isWindows } from "../../platform";
import { refreshAfterClaude } from "./refresh";
import { usePerihelionKeys } from "../terminal/terminalKeys";

export type Phase = "idle" | "starting" | "running" | "exited";

interface SessionState {
  phase: Phase;
  /** The folder it runs in; a different workspace means a new session. */
  root: string | null;
  resumed: boolean;
}

let state: SessionState = { phase: "idle", root: null, resumed: false };
const listeners = new Set<() => void>();
function set(patch: Partial<SessionState>) {
  state = { ...state, ...patch };
  listeners.forEach((l) => l());
}
export const getSession = () => state;
export const useSession = () =>
  useSyncExternalStore(
    (l) => (listeners.add(l), () => listeners.delete(l)),
    () => state,
  );

let term: Terminal | null = null;
let fit: FitAddon | null = null;
/** The element xterm draws into; moved into whichever host the panel provides. */
let screen: HTMLDivElement | null = null;
let ptyId: number | null = null;
let detach: (() => void) | null = null;
let startedAt = 0;
let lastOutput = 0;
/** Output since the user (or Perihelion) last typed: Claude is working. */
let busy = false;
let idleTimer: ReturnType<typeof setTimeout> | undefined;

function theme() {
  const c = resolveTheme(getState().settings, getState().themePreview);
  return { background: c.panel, foreground: c.text, cursor: c.cursor, selectionBackground: c.selection, red: c.error, green: c.added, yellow: c.warning, blue: c.fn, magenta: c.kw, cyan: c.op };
}

function ensureTerminal(): Terminal {
  if (term) return term;
  const s = getState().settings;
  term = new Terminal({
    fontFamily: s.fontFamily,
    fontSize: s.terminal.fontSize,
    cursorBlink: true,
    allowProposedApi: true,
    macOptionIsMeta: true,
    scrollback: scrollback(s),
    theme: theme(),
  });
  fit = new FitAddon();
  term.loadAddon(fit);
  screen = document.createElement("div");
  screen.className = "claude-screen";
  term.onData((d) => {
    if (ptyId === null) return;
    busy = true;
    api.pty.write(ptyId, d);
  });
  term.onResize(({ cols, rows }) => ptyId !== null && api.pty.resize(ptyId, cols, rows));
  // ⌘-shortcuts go to Perihelion (palette, ⌘L...), everything else to Claude.
  usePerihelionKeys(term);
  // Leaving the Claude view is a good moment to pick up files it changed.
  term.textarea?.addEventListener("blur", () => refreshAfterClaude());
  subscribeStore(() => {
    if (!term) return;
    term.options.theme = theme();
    const lines = scrollback(getState().settings);
    if (term.options.scrollback !== lines) term.options.scrollback = lines;
  });
  return term;
}

/** Lends the screen to a host element (the sidebar view). Call again when the host resizes. */
export function mountScreen(host: HTMLElement) {
  ensureTerminal();
  if (!screen) return;
  if (screen.parentElement !== host) host.appendChild(screen);
  fitScreen();
}

/**
 * Sizes the terminal to its host. xterm can't measure its font inside a
 * hidden element, so it's only opened once the host is actually shown.
 */
export function fitScreen() {
  if (!term || !screen?.offsetParent) return;
  if (!term.element) term.open(screen);
  fit?.fit();
}

export function focusScreen() {
  requestAnimationFrame(() => {
    fitScreen();
    term?.focus();
  });
}

/** Starts Claude Code in the workspace, or continues its last conversation there. */
export async function start(resume: boolean) {
  stop();
  const root = getState().root;
  const cwd = root ?? (await api.paths()).home;
  const t = ensureTerminal();
  t.reset();
  set({ phase: "starting", root, resumed: resume });
  startedAt = Date.now();
  lastOutput = 0;
  listenOnce();
  try {
    // Perihelion as Claude's IDE: diffs in the editor, your selection, diagnostics (ide.ts).
    const port = await ensureIdeServer().catch(() => null);
    const id = await api.pty.open(cwd, t.cols || 80, t.rows || 24, port ? { CLAUDE_CODE_SSE_PORT: String(port) } : undefined);
    ptyId = id;
    detach = attachPty(id, onOutput, onExit);
    // A login shell first (so PATH and your shell setup apply), which then
    // becomes Claude Code: `exec` means quitting Claude ends this terminal.
    await api.pty.write(id, launchCommand(claudeCommand(), resume, isWindows, port !== null) + "\r");
    set({ phase: "running" });
  } catch (e) {
    t.write(`\r\nCouldn't start a terminal: ${e}\r\n`);
    set({ phase: "exited" });
  }
}

export function stop() {
  detach?.();
  detach = null;
  if (ptyId !== null) api.pty.close(ptyId);
  ptyId = null;
  if (state.phase !== "idle") set({ phase: "idle" });
}

function onOutput(data: string, done: () => void) {
  if (term) term.write(data, done);
  else done();
  lastOutput = Date.now();
  // When Claude goes quiet after working, it may have edited files.
  clearTimeout(idleTimer);
  if (busy) {
    idleTimer = setTimeout(() => {
      busy = false;
      refreshAfterClaude();
    }, 2000);
  }
}

stayAwakeWhile(() => busy);

function onExit() {
  detach?.();
  detach = null;
  ptyId = null;
  set({ phase: "exited" });
  refreshAfterClaude();
}

/** The text on Claude's screen right now (to spot a dialog that needs an answer first). */
function screenText(): string {
  if (!term) return "";
  const buf = term.buffer.active;
  let out = "";
  for (let i = 0; i < term.rows; i++) out += (buf.getLine(buf.viewportY + i)?.translateToString(true) ?? "") + "\n";
  return out;
}

/** Claude Code is waiting for something other than a prompt (trust this folder? log in?). */
function inDialog(): boolean {
  return /trust (the files|this folder)|Yes, proceed|Select login method|Choose the text style|Press Enter to continue/i.test(screenText());
}

/**
 * Resolves once Claude Code looks ready for input: it has drawn something
 * and gone quiet, and isn't showing a first-run question. Rejects after
 * `timeout` (the question is left for you to answer).
 */
function whenReady(timeout = 60_000): Promise<void> {
  return new Promise((resolve, reject) => {
    const t0 = Date.now();
    const check = () => {
      const now = Date.now();
      if (ptyId === null) return reject(new Error("Claude isn't running"));
      // Node takes a moment to boot between the shell's prompt and Claude's
      // screen, so quiet alone isn't enough early on: wait for Claude's own
      // hint line, or a few seconds.
      const quiet = lastOutput > 0 && now - lastOutput > 700;
      const drawn = /for shortcuts|\/help for help/i.test(screenText()) || now - startedAt > 4000;
      if (quiet && drawn && !inDialog()) return resolve();
      if (now - t0 > timeout) return reject(new Error("Claude is waiting for an answer in its panel"));
      setTimeout(check, 200);
    };
    check();
  });
}

/** Whether a dialog is holding prompts back (the panel shows a hint). */
export const waitingOnDialog = () => ptyId !== null && inDialog();

/** The text selected in Claude's terminal, or "" (for "Send Selection to Local AI"). */
export function selectedText(): string {
  return term?.hasSelection() ? term.getSelection() : "";
}

/**
 * Types text into Claude's prompt as one paste. With `submit`, presses
 * Enter too; without, leaves it for you to finish. Starts Claude first if
 * it isn't running (or the workspace changed).
 */
export async function send(text: string, submit: boolean) {
  const root = getState().root;
  if (ptyId === null || state.root !== root) await start(false);
  await whenReady();
  if (ptyId === null) return;
  busy = true;
  await api.pty.write(ptyId, bracketedPaste(text));
  // Give the paste a moment to land before Enter, or Claude Code can treat
  // the Enter as part of the paste.
  if (submit) setTimeout(() => ptyId !== null && api.pty.write(ptyId, "\r"), 150);
}
