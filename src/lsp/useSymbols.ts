// A file's symbols, kept up as you type and as its server starts. The outline
// and the path above the editor show the same file: they share one request.

import { lspManager } from "./manager";
import { useEffect, useState } from "react";
import { onDocChanged, viewForPath } from "../editor/registry";
import type { CodeSymbol } from "../editor/symbols";
import { getState, subscribe } from "../store";
import { symbolsOf } from "./symbols";

interface Watch {
  symbols: CodeSymbol[] | null;
  listeners: Set<() => void>;
  stop: () => void;
}
const watches = new Map<string, Watch>();

function start(path: string): Watch {
  const w: Watch = { symbols: null, listeners: new Set(), stop: () => {} };
  let gone = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let asked = 0;
  const load = async (tries = 0) => {
    if (lspManager.resting && w.symbols) return; // keep the list until its server is back
    const id = ++asked;
    const symbols = viewForPath(path) ? await symbolsOf(path) : null;
    if (gone || id !== asked) return;
    if (symbols) {
      w.symbols = symbols;
      w.listeners.forEach((f) => f());
    } else if (tries < 20) timer = setTimeout(() => void load(tries + 1), 100); // its editor is still opening
  };
  const soon = (ms: number) => {
    clearTimeout(timer);
    timer = setTimeout(() => void load(), ms);
  };
  void load();
  const stopDoc = onDocChanged((changed) => changed === path && soon(400));
  let { lsp } = getState();
  const stopStore = subscribe(() => {
    if (getState().lsp === lsp) return;
    lsp = getState().lsp;
    soon(0);
  });
  w.stop = () => {
    gone = true;
    clearTimeout(timer);
    stopDoc();
    stopStore();
  };
  return w;
}

const NONE: CodeSymbol[] = [];

export function useSymbols(path: string | null, on: boolean): CodeSymbol[] {
  const [, redraw] = useState(0);
  useEffect(() => {
    if (!path || !on) return;
    let w = watches.get(path);
    if (!w) watches.set(path, (w = start(path)));
    const mine = w;
    const changed = () => redraw((n) => n + 1);
    mine.listeners.add(changed);
    changed();
    return () => {
      mine.listeners.delete(changed);
      if (mine.listeners.size) return;
      mine.stop();
      watches.delete(path);
    };
  }, [path, on]);
  return (on && path && watches.get(path)?.symbols) || NONE;
}
