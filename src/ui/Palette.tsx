// One overlay, four modes, picked by the first character like VS Code:
//   (nothing) files in the workspace     ⌘P
//   >         commands                   ⌘⇧P
//   :         go to line                 ⌃G
//   @         symbols in this file       ⇧⌘O
//   #         symbols in the project     ⌘T   (both are picks: src/modules/symbols)
//   pick      a list a command supplies (e.g. "Choose Theme")

import { useEffect, useMemo, useRef, useState } from "react";
import { allCommands, keyFor, runCommand, withKey } from "../commands";
import { displayBinding } from "../keys";
import { fuzzyFilter } from "../fuzzy";
import * as api from "../api";
import { getState, update, useStore } from "../store";
import { isRemote } from "../remote";
import { openFile } from "../workspace";
import { activeEditor } from "../editor/registry";
import { revealPosition } from "../editor/registry";
import { recentFiles } from "../recentFiles";
import { FileIcon } from "./FileIcon";

export interface PickItem {
  label: string;
  detail?: string;
  run: () => void;
  /** Called while the item is highlighted, e.g. to preview a theme. */
  preview?: () => void;
}
let pickItems: PickItem[] = [];
let pickPlaceholder = "";
let pickCancel: (() => void) | undefined;
let pickStart = 0;
let pickSearch: ((query: string) => Promise<PickItem[]>) | undefined;

/**
 * Lets a command show its own list in the palette, e.g. the theme picker.
 * `onCancel` runs if the palette closes without a choice (to undo a preview).
 * `search` fetches the items for what's typed, for lists too long to have ready.
 */
export function pick(placeholder: string, items: PickItem[], opts: { onCancel?: () => void; selected?: number; search?: (query: string) => Promise<PickItem[]> } = {}) {
  pickItems = items;
  pickPlaceholder = placeholder;
  pickCancel = opts.onCancel;
  pickStart = opts.selected ?? 0;
  pickSearch = opts.search;
  update({ palette: { mode: "pick" } });
}

let fileCache: { root: string; files: string[] } | null = null;
export function invalidateFileCache() {
  fileCache = null;
}

interface Row {
  key: string;
  label: string;
  detail?: string;
  hint?: string;
  /** A file path, shown with its file icon. */
  icon?: string;
  indices?: number[];
  run: () => void;
  preview?: () => void;
}

export function Palette() {
  const palette = useStore((s) => s.palette);
  const root = useStore((s) => s.root);
  const [query, setQuery] = useState("");
  const [sel, setSel] = useState(0);
  const [files, setFiles] = useState<string[]>([]);
  const [recent, setRecent] = useState<string[]>([]);
  const [found, setFound] = useState<PickItem[]>([]);
  const [asking, setAsking] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!palette) return;
    setQuery(palette.mode === "commands" ? ">" : palette.mode === "line" ? ":" : palette.initial ?? "");
    setSel(palette.mode === "pick" ? pickStart : 0);
    setTimeout(() => input.current?.focus(), 0);
    if (palette.mode === "files" && root) {
      if (fileCache?.root === root) setFiles(fileCache.files);
      api.listFiles(root).then((f) => {
        fileCache = { root, files: f };
        setFiles(f);
      });
      // Where you were before, unless it's gone since (one in .gitignore isn't in the list above).
      const seen = recentFiles().filter((p) => p.startsWith(root + "/"));
      const names = (paths: string[]) => paths.map((p) => p.slice(root.length + 1));
      setRecent(names(seen));
      if (!isRemote(root)) void Promise.all(seen.map((p) => api.pathKind(p))).then((kinds) => setRecent(names(seen.filter((_, i) => kinds[i] === "file"))));
    }
  }, [palette, root]);

  // A pick that searches: ask once typing pauses, and drop answers to older questions.
  const searching = palette?.mode === "pick" && !!pickSearch;
  useEffect(() => {
    setAsking(searching && !!query.trim());
    if (!searching || !query.trim()) return setFound([]);
    let old = false;
    const done = (items: PickItem[]) => {
      if (old) return;
      setFound(items);
      setAsking(false);
    };
    const timer = setTimeout(() => void pickSearch?.(query).then(done, () => done([])), 120);
    return () => {
      old = true;
      clearTimeout(timer);
    };
  }, [searching, palette, query]);

  const close = () => {
    update({ palette: null });
    if (palette?.mode === "pick") pickCancel?.();
    activeEditor()?.focus();
  };

  const rows: Row[] = useMemo(() => {
    if (!palette) return [];
    if (palette.mode === "pick") {
      const items = pickSearch ? found : pickItems;
      return fuzzyFilter(query, items, (i) => i.label).map(({ item, match }) => ({
        key: `${items.indexOf(item)}`, // two things can share a name
        label: item.label,
        detail: item.detail,
        indices: match.indices,
        run: item.run,
        preview: item.preview,
      }));
    }
    if (query.startsWith(">")) {
      const cmds = allCommands().filter((c) => !c.hidden);
      const title = (c: (typeof cmds)[number]) => (c.category ? `${c.category}: ${c.title}` : c.title);
      return fuzzyFilter(query.slice(1).trim(), cmds, title).map(({ item, match }) => ({
        key: item.id,
        label: title(item),
        hint: displayBinding(keyFor(item.id)),
        indices: match.indices,
        run: () => runCommand(item.id),
      }));
    }
    if (query.startsWith(":")) {
      const n = parseInt(query.slice(1), 10);
      const view = activeEditor();
      const id = getState().active;
      if (!view || !id) return [{ key: "none", label: "Open a file first", run: () => {} }];
      const lines = view.state.doc.lines;
      return [
        {
          key: "line",
          label: Number.isFinite(n) ? `Go to line ${Math.min(n, lines)}` : `Type a line number (1–${lines})`,
          run: () => Number.isFinite(n) && revealPosition(id, { line: n }),
        },
      ];
    }
    if (!root) return [{ key: "none", label: withKey("Open a folder first", "workspace.openFolder"), run: () => runCommand("workspace.openFolder") }];
    // Nothing typed: the files you were in, newest first, then the rest.
    const old = new Set(recent);
    const listed = query.trim() ? files : [...recent, ...files.filter((f) => !old.has(f))];
    return fuzzyFilter(query, listed, (f) => f, 100).map(({ item, match }, i) => ({
      key: item,
      detail: !query.trim() && old.has(item) && i === 0 ? "recently opened" : undefined,
      label: item,
      icon: item,
      indices: match.indices,
      run: () => openFile(`${root}/${item}`),
    }));
  }, [palette, query, files, recent, found, root]);

  // Typing a filter resets the highlight to the top (but not on open, so a
  // picker can start on the current choice).
  const firstQuery = useRef(true);
  useEffect(() => {
    if (firstQuery.current) {
      firstQuery.current = false;
      return;
    }
    setSel(0);
  }, [query]);
  useEffect(() => {
    if (!palette) firstQuery.current = true;
  }, [palette]);
  // Preview the highlighted item, if it supports that.
  useEffect(() => {
    rows[sel]?.preview?.();
  }, [sel, rows]);
  useEffect(() => {
    list.current?.querySelector(".selected")?.scrollIntoView({ block: "nearest" });
  }, [sel]);

  if (!palette) return null;

  const choose = (r: Row | undefined) => {
    if (!r) return;
    update({ palette: null });
    r.run();
  };

  const placeholder =
    palette.mode === "pick" ? pickPlaceholder : "Search files by name (> commands, : line, @ symbol, # symbol in project)";

  return (
    <div className="palette-backdrop" onMouseDown={close}>
      <div className="palette" onMouseDown={(e) => e.stopPropagation()}>
        <input
          ref={input}
          value={query}
          placeholder={placeholder}
          spellCheck={false}
          onChange={(e) => {
            const typed = e.target.value;
            const go = palette.mode === "pick" ? undefined : { "@": "editor.goToSymbol", "#": "workspace.goToSymbol" }[typed];
            if (go && allCommands().some((c) => c.id === go)) return void (update({ palette: null }), runCommand(go));
            setQuery(typed);
          }}
          onKeyDown={(e) => {
            if (e.key === "Escape") close();
            else if (e.key === "ArrowDown") (e.preventDefault(), setSel((s) => Math.min(s + 1, rows.length - 1)));
            else if (e.key === "ArrowUp") (e.preventDefault(), setSel((s) => Math.max(s - 1, 0)));
            else if (e.key === "Enter") (e.preventDefault(), choose(rows[sel]));
          }}
        />
        <div className="palette-list" ref={list}>
          {rows.map((r, i) => (
            <div
              key={r.key}
              className={`palette-row ${i === sel ? "selected" : ""}`}
              onMouseMove={() => setSel(i)}
              onClick={() => choose(r)}
            >
              {r.icon && <FileIcon path={r.icon} />}
              <Highlighted text={r.label} indices={r.indices} />
              {r.detail && <span className="detail">{r.detail}</span>}
              {r.hint && <kbd>{r.hint}</kbd>}
            </div>
          ))}
          {!rows.length && <div className="palette-empty">{searching && !query.trim() ? "Type part of its name" : asking ? "Searching…" : "No matches"}</div>}
        </div>
      </div>
    </div>
  );
}

function Highlighted({ text, indices }: { text: string; indices?: number[] }) {
  if (!indices?.length) return <span className="label">{text}</span>;
  const set = new Set(indices);
  return (
    <span className="label">
      {[...text].map((c, i) => (set.has(i) ? <b key={i}>{c}</b> : c))}
    </span>
  );
}
