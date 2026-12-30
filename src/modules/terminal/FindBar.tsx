// Find in a terminal: every match is marked in the output, and one is
// selected. It starts at the newest and goes up, since what you're after has
// usually just scrolled past. The looking is in search.ts.

import { useEffect, useRef, useState } from "react";
import type { IDecoration, IMarker, Terminal } from "@xterm/xterm";
import { displayBinding } from "../../keys";
import { Icon, ICONS } from "../../ui/Icon";
import { findInRows, MOST, pieces, type Match } from "./search";
import "./find.css";

/** `asked` goes up each time find is asked for, to take the focus again. */
export function FindBar({ term, asked, onClose }: { term: Terminal; asked: number; onClose: () => void }) {
  const input = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState(() => (term.getSelection().includes("\n") ? "" : term.getSelection()));
  const [matchCase, setMatchCase] = useState(false);
  const [found, setFound] = useState<{ all: Match[]; at: number }>({ all: [], at: -1 });

  useEffect(() => input.current?.select(), [asked]);

  const go = (all: Match[], at: number) => {
    const m = all[at];
    setFound({ all, at: m ? at : -1 });
    if (!m) return term.clearSelection();
    term.select(m.col, m.row, m.cells);
    // Only scroll if it's out of sight.
    const top = term.buffer.active.viewportY;
    if (m.row < top || m.row >= top + term.rows) term.scrollToLine(Math.max(0, m.row - Math.floor(term.rows / 2)));
  };
  const step = (by: 1 | -1) => found.all.length && go(found.all, (Math.max(0, found.at) + by + found.all.length) % found.all.length);

  // A new question starts at the newest match; new output only adds to the list.
  useEffect(() => {
    const look = () => findInRows(term.buffer.active, term.cols, query, matchCase);
    const first = look();
    go(first, first.length - 1);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const again = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        const all = look();
        setFound((old) => {
          const was = old.all[old.at];
          const same = was ? all.findIndex((m) => m.row === was.row && m.col === was.col) : -1;
          return { all, at: same >= 0 ? same : Math.min(old.at, all.length - 1) };
        });
      }, 250);
    };
    const subs = [term.onWriteParsed(again), term.onResize(again), term.buffer.onBufferChange(again)];
    return () => {
      clearTimeout(timer);
      subs.forEach((s) => s.dispose());
    };
  }, [term, query, matchCase]);

  // Mark them all. A marker is placed by its distance from the cursor's row,
  // and moves with the text as more is printed.
  useEffect(() => {
    const made: (IDecoration | IMarker)[] = [];
    const { baseY, cursorY } = term.buffer.active;
    for (const m of found.all)
      for (const p of pieces(m, term.cols)) {
        const marker = term.registerMarker(p.row - baseY - cursorY);
        if (!marker) continue;
        const mark = term.registerDecoration({ marker, x: p.col, width: p.cells });
        mark?.onRender((el) => el.classList.add("terminal-match"));
        made.push(marker, ...(mark ? [mark] : []));
      }
    return () => made.forEach((d) => d.dispose());
  }, [term, found.all]);

  const count = !query ? "" : !found.all.length ? "No matches" : `${found.at + 1} of ${found.all.length}${found.all.length === MOST ? "+" : ""}`;
  return (
    <div
      className="terminal-find"
      role="search"
      onKeyDown={(e) => {
        if (e.key === "Escape") onClose();
        else if (e.key === "Enter" && e.target === input.current) step(e.shiftKey ? 1 : -1);
        else return;
        e.preventDefault();
        e.stopPropagation();
      }}
    >
      <input ref={input} value={query} placeholder="Find in terminal" aria-label="Find in terminal" spellCheck={false} onChange={(e) => setQuery(e.target.value)} />
      <span className="terminal-find-count" role="status">{count}</span>
      <button className={`icon-btn ${matchCase ? "on" : ""}`} title="Match case" aria-pressed={matchCase} onClick={() => setMatchCase(!matchCase)}>
        Aa
      </button>
      <button className="icon-btn terminal-find-up" title={`Older match (${displayBinding("Enter")})`} disabled={!found.all.length} onClick={() => step(-1)}>
        <Icon d={ICONS.chevronDown} size={14} />
      </button>
      <button className="icon-btn" title={`Newer match (${displayBinding("Shift-Enter")})`} disabled={!found.all.length} onClick={() => step(1)}>
        <Icon d={ICONS.chevronDown} size={14} />
      </button>
      <button className="icon-btn" title="Close (Esc)" onClick={onClose}>
        <Icon d={ICONS.close} size={14} />
      </button>
    </div>
  );
}
