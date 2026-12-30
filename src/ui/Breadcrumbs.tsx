// Where you are, above the editor: the folders down to the file, then the
// class and function around the cursor. Each part opens a list of what's
// beside it. Every editor group has its own, following its own cursor.

import { useEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent, type ReactNode } from "react";
import * as api from "../api";
import { editors, onCursorMoved, revealPosition } from "../editor/registry";
import { trail, type CodeSymbol } from "../editor/symbols";
import { useSymbols } from "../lsp/useSymbols";
import { KIND_LETTER } from "../modules/symbols/kinds";
import { toast, useStore, type Tab } from "../store";
import { openFile } from "../workspace";
import { FileIcon } from "./FileIcon";
import { pathCrumbs } from "./pathCrumbs";
import "./breadcrumbs.css";

type FileTab = Extract<Tab, { kind: "file" }>;
type Open = { x: number; y: number } & ({ kind: "folder"; dir: string; here: string } | { kind: "symbols"; list: CodeSymbol[]; here: CodeSymbol | null });

/** The line the cursor is on in this tab's own editor. */
const useLine = (tab: string) =>
  useSyncExternalStore(
    (f) => onCursorMoved((id) => id === tab && f()),
    () => {
      const state = editors.get(tab)?.state;
      return state ? state.doc.lineAt(state.selection.main.head).number : 0;
    },
  );

export function Breadcrumbs({ tab }: { tab: FileTab }) {
  const root = useStore((s) => s.root);
  const line = useLine(tab.id);
  const symbols = useSymbols(tab.path, true);
  const [open, setOpen] = useState<Open | null>(null);
  const bar = useRef<HTMLElement>(null);
  useEffect(() => setOpen(null), [tab.id]);
  const inside = trail(symbols, line);
  // The end of a long path matters most.
  useEffect(() => {
    if (bar.current) bar.current.scrollLeft = bar.current.scrollWidth;
  }, [tab.path, inside.length]);

  const show = (e: React.MouseEvent, what: { kind: "folder"; dir: string; here: string } | { kind: "symbols"; list: CodeSymbol[]; here: CodeSymbol | null }) => {
    const r = e.currentTarget.getBoundingClientRect();
    setOpen({ x: r.left, y: r.bottom + 3, ...what });
  };
  const crumbs = pathCrumbs(root, tab.path);
  return (
    <nav className="breadcrumbs" aria-label="Path" ref={bar}>
      {crumbs.map((c, i) => (
        <button key={c.path} className="crumb" title={c.path} onClick={(e) => show(e, { kind: "folder", dir: c.parent, here: c.path })}>
          {i === crumbs.length - 1 && <FileIcon path={c.path} />}
          {c.name}
        </button>
      ))}
      {inside.map(({ symbol, beside }) => (
        <button key={`${symbol.line}:${symbol.col}`} className="crumb" title={`${symbol.name}, line ${symbol.line}`} onClick={(e) => show(e, { kind: "symbols", list: beside, here: symbol })}>
          <span className={`symbol-kind ${symbol.kind}`}>{KIND_LETTER[symbol.kind]}</span>
          {symbol.name}
        </button>
      ))}
      {!inside.length && symbols.length > 0 && (
        <button className="crumb" title="What's in this file" aria-label="What's in this file" onClick={(e) => show(e, { kind: "symbols", list: symbols, here: null })}>
          …
        </button>
      )}
      {open?.kind === "folder" && <FolderMenu key={open.dir} {...open} onClose={() => setOpen(null)} />}
      {open?.kind === "symbols" && (
        <Menu x={open.x} y={open.y} onClose={() => setOpen(null)}>
          {open.list.map((s) => (
            <button
              key={`${s.line}:${s.col}`}
              role="menuitem"
              className={s === open.here ? "here" : ""}
              onClick={() => {
                setOpen(null);
                revealPosition(tab.id, { line: s.line, col: s.col });
              }}
            >
              <span className={`symbol-kind ${s.kind}`}>{KIND_LETTER[s.kind]}</span>
              {s.name}
            </button>
          ))}
        </Menu>
      )}
    </nav>
  );
}

/** What's in a folder; choosing a folder in it goes there, choosing a file opens it. */
function FolderMenu({ x, y, dir: first, here, onClose }: { x: number; y: number; dir: string; here: string; onClose: () => void }) {
  const [dir, setDir] = useState(first);
  const [entries, setEntries] = useState<api.Entry[] | null>(null);
  useEffect(() => {
    let gone = false;
    api.listDir(dir).then(
      (list) => !gone && setEntries(list),
      (e) => {
        if (gone) return;
        toast(String(e), "error");
        onClose();
      },
    );
    return () => {
      gone = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dir]);
  if (!entries) return null;
  return (
    <Menu key={dir} x={x} y={y} onClose={onClose}>
      {dir !== first && (
        <button role="menuitem" onClick={() => setDir(dir.slice(0, dir.lastIndexOf("/")))}>
          <span className="symbol-kind">‹</span>
          {api.basename(dir)}
        </button>
      )}
      {entries.map((e) => (
        <button
          key={e.path}
          role="menuitem"
          className={e.path === here ? "here" : ""}
          onClick={() => {
            if (e.isDir) return setDir(e.path);
            onClose();
            void openFile(e.path);
          }}
        >
          <FileIcon path={e.path} folder={e.isDir} />
          {e.name}
        </button>
      ))}
      {!entries.length && <div className="muted crumb-empty">Empty folder</div>}
    </Menu>
  );
}

function Menu({ x, y, onClose, children }: { x: number; y: number; onClose: () => void; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const here = box.current?.querySelector<HTMLElement>(".here") ?? box.current?.querySelector("button");
    here?.focus();
    here?.scrollIntoView({ block: "center" });
    const away = (e: MouseEvent) => !box.current?.contains(e.target as Node) && onClose();
    window.addEventListener("mousedown", away);
    window.addEventListener("blur", onClose);
    return () => {
      window.removeEventListener("mousedown", away);
      window.removeEventListener("blur", onClose);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const onKeyDown = (e: KeyboardEvent) => {
    const items = [...(box.current?.querySelectorAll("button") ?? [])];
    const at = items.indexOf(document.activeElement as HTMLButtonElement);
    const go = (i: number) => items[Math.min(Math.max(i, 0), items.length - 1)]?.focus();
    if (e.key === "Escape") onClose();
    else if (e.key === "ArrowDown") go(at + 1);
    else if (e.key === "ArrowUp") go(at - 1);
    else if (e.key === "Home") go(0);
    else if (e.key === "End") go(items.length - 1);
    else if (e.key.length === 1 && e.key !== " " && !e.metaKey && !e.ctrlKey) {
      // A letter goes to the next name that starts with it.
      const names = [...items.slice(at + 1), ...items.slice(0, at + 1)];
      names.find((b) => b.lastChild?.textContent?.toLowerCase().startsWith(e.key.toLowerCase()))?.focus();
    } else return;
    e.preventDefault();
    e.stopPropagation();
  };
  return (
    <div className="context-menu crumb-menu" role="menu" ref={box} style={{ left: Math.min(x, innerWidth - 300), top: y }} onKeyDown={onKeyDown}>
      {children}
    </div>
  );
}
