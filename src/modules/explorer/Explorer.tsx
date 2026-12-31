// The file tree. Folders load lazily (one list_dir per expand), and the
// expanded set is remembered per workspace. Git status colours names:
// modified (M), added (A), untracked (U), deleted (D), renamed (R).

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { isWindows } from "../../platform";
import { compareItems } from "../compare/open";
import { openFileHistory } from "../history/open";
import { ask } from "@tauri-apps/plugin-dialog";
import * as api from "../../api";
import { basename, dirname, joinPath, type Entry } from "../../api";
import { isRemote } from "../../remote";
import { getState, toast, useStore } from "../../store";
import { openInUmbra } from "../../umbra";
import { activeFilePath, bumpFs, closeTab, openFile, openFolder } from "../../workspace";
import { invalidateFileCache } from "../../ui/Palette";
import { onFsChange } from "../../editor/diskSync";
import { Icon, ICONS } from "../../ui/Icon";
import { FileIcon } from "../../ui/FileIcon";
import { Outline } from "../symbols/Outline";
import { pressable } from "../../ui/pressable";
import { eventToBinding, isMac } from "../../keys";
import { copyName, movedPath } from "../../editor/movedPath";
import { moveFiles, type Move } from "../../editor/moveFiles";
import { ContextMenu, type MenuItem } from "../../ui/ContextMenu";
import { between, copyInto, movesInto, nameOf, topMost } from "./selection";
import { startTreeDrag } from "./drag";
import "./explorer.css";

/** Keys a row in the tree handles itself (see ownsKey in commands.ts). */
const TRASH_KEY = isMac ? "Mod-Backspace" : "Delete";
const ROW_KEYS = `F2 ${TRASH_KEY} Mod-c Mod-x Mod-v Shift-ArrowDown Shift-ArrowUp`;

/** Files copied or cut in the explorer, for its own Paste. The system's clipboard isn't touched. */
let held: { paths: string[]; cut: boolean } | null = null;

type Editing = { kind: "file" | "folder"; parent: string } | { kind: "rename"; path: string };

const expandedKey = (root: string) => `perihelion.expanded:${root}`;

export function Explorer() {
  const root = useStore((s) => s.root);
  const fsVersion = useStore((s) => s.fsVersion);
  const changes = useStore((s) => s.git.changes);
  const umbra = useStore((s) => s.umbra);
  const active = useStore((s) => {
    const t = s.tabs.find((x) => x.id === s.active);
    return t?.kind === "file" ? t.path : null;
  });
  const [children, setChildren] = useState<Map<string, Entry[]>>(new Map());
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [editing, setEditing] = useState<Editing | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; entry: Entry } | null>(null);
  /** Rows picked with ⌘ or Shift, to act on together. */
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const anchor = useRef<string | null>(null);
  const [cut, setCut] = useState<readonly string[]>(held?.cut ? held.paths : []);

  // The row to focus once the tree shows it, so the keyboard keeps its place.
  const focusNext = useRef<string | null>(null);
  useEffect(() => {
    if (!focusNext.current || editing) return;
    const row = document.querySelector<HTMLElement>(`.explorer [data-path="${CSS.escape(focusNext.current)}"]`);
    if (!row) return;
    focusNext.current = null;
    row.focus();
  }, [children, editing]);

  // Restore the expanded folders for this workspace.
  useEffect(() => {
    if (!root) return;
    let saved: string[] = [];
    try {
      saved = JSON.parse(localStorage.getItem(expandedKey(root)) ?? "[]");
    } catch {
      /* start collapsed */
    }
    setExpanded(new Set([root, ...saved]));
    setChildren(new Map());
    setPicked(new Set());
  }, [root]);

  // (Re)load every expanded folder whenever the file system may have changed.
  useEffect(() => {
    if (!root) return;
    let cancelled = false;
    Promise.all(
      [...expanded].map((dir) =>
        api
          .listDir(dir)
          .then((e) => [dir, e] as const)
          .catch(() => null),
      ),
    ).then((pairs) => {
      if (cancelled) return;
      setChildren(new Map(pairs.filter((p): p is readonly [string, Entry[]] => p !== null)));
    });
    return () => {
      cancelled = true;
    };
  }, [root, expanded, fsVersion]);

  // The file watcher reported changes: re-read just the open folders they touched
  // (a file's folder, or a folder that itself appeared or vanished).
  useEffect(
    () =>
      onFsChange((paths) => {
        const dirs = new Set<string>();
        for (const p of paths) {
          if (expanded.has(dirname(p))) dirs.add(dirname(p));
          if (expanded.has(p)) dirs.add(p);
        }
        if (!dirs.size) return;
        Promise.all([...dirs].map((d) => api.listDir(d).then((e) => [d, e] as const, () => [d, null] as const))).then((pairs) =>
          setChildren((old) => {
            const next = new Map(old);
            for (const [d, e] of pairs) {
              if (e) next.set(d, e);
              else next.delete(d);
            }
            return next;
          }),
        );
      }),
    [expanded],
  );

  // A fallback for anything the watcher can't see (a network drive, say):
  // re-read the tree when the window regains focus.
  useEffect(() => {
    const onFocus = () => bumpFs();
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, []);

  const toggle = useCallback(
    (dir: string) => {
      setExpanded((old) => {
        const next = new Set(old);
        if (next.has(dir)) next.delete(dir);
        else next.add(dir);
        if (root) {
          try {
            localStorage.setItem(expandedKey(root), JSON.stringify([...next].filter((d) => d !== root)));
          } catch {
            /* not critical */
          }
        }
        return next;
      });
    },
    [root],
  );

  // Folders that contain a changed file get a dot.
  const dirtyDirs = useMemo(() => {
    const s = new Set<string>();
    for (const p of Object.keys(changes)) for (let d = dirname(p); d.length > 1 && !s.has(d); d = dirname(d)) s.add(d);
    return s;
  }, [changes]);

  if (!root) {
    return (
      <div className="sidebar-empty">
        <p>No folder open.</p>
        <button className="primary" onClick={() => openFolder()}>
          Open Folder…
        </button>
      </div>
    );
  }

  /** Renames or moves them. Their open tabs, open folders and the imports that name them come along. */
  const relocate = async (moves: Move[]) => {
    const follow = (back: boolean) => (paths: ReadonlySet<string>) =>
      new Set([...paths].map((p) => moves.reduce((at, m) => (back ? movedPath(at, m.to, m.from) : movedPath(at, m.from, m.to)), p)));
    const moved = await moveFiles(moves);
    setExpanded(follow(false));
    setPicked(follow(false));
    const undo = async () => {
      const problems = await moved.undo();
      setExpanded(follow(true));
      setPicked(follow(true));
      if (problems.length) toast(`Put back, except: ${problems.join("; ")}`, "error");
    };
    return { also: moved.also, undo: { label: "Undo", run: () => void undo() } };
  };

  const moveInto = async (paths: string[], dir: string) => {
    const moves = movesInto(paths, dir);
    if (!moves) return;
    try {
      const { also, undo } = await relocate(moves);
      setExpanded((old) => new Set(old).add(dir));
      toast(`Moved ${nameOf(moves.map((m) => m.from))} to ${dir === root ? basename(root) : api.relativePath(root, dir)}${also}`, "info", undo);
    } catch (err) {
      toast(`Nothing was moved: ${err instanceof Error ? err.message : err}`, "error");
    }
  };

  // ---------------- several at once ----------------

  /** The rows on screen, top to bottom. */
  const rows = () => [...document.querySelectorAll<HTMLElement>(".explorer .tree [data-path]")].map((r) => r.dataset.path!);
  /** What an action on this row is about: everything picked, if it's one of them. */
  const targets = (path: string): string[] => {
    if (!picked.has(path)) return [path];
    return topMost(rows().filter((r) => picked.has(r))); // not what a closed folder hides
  };
  const pickRow = (path: string) => (anchor.current = path, setPicked(new Set([path])));

  const click = (ev: React.MouseEvent, e: Entry) => {
    if (ev.shiftKey) return setPicked(new Set(between(rows(), anchor.current, e.path)));
    if (isMac ? ev.metaKey : ev.ctrlKey) {
      anchor.current = e.path;
      return setPicked((old) => {
        const next = new Set(old);
        if (!next.delete(e.path)) next.add(e.path);
        return next;
      });
    }
    pickRow(e.path);
    if (e.isDir) toggle(e.path);
    else void openFile(e.path, undefined, { preview: true });
  };

  const extend = (row: HTMLElement, step: 1 | -1) => {
    const all = rows();
    const next = all[all.indexOf(row.dataset.path!) + step];
    if (!next) return;
    if (anchor.current === null || !picked.has(row.dataset.path!)) anchor.current = row.dataset.path!;
    setPicked(new Set(between(all, anchor.current, next)));
    document.querySelector<HTMLElement>(`.explorer [data-path="${CSS.escape(next)}"]`)?.focus();
  };

  const hold = (paths: string[], cutting: boolean) => {
    if (paths.some(isRemote)) return toast("Copying files works in folders on this computer.");
    held = { paths, cut: cutting };
    setCut(cutting ? paths : []);
    toast(`${cutting ? "Cut" : "Copied"} ${nameOf(paths)}. Paste in a folder here.`);
  };

  const paste = async (onto: string) => {
    if (!held || isRemote(onto)) return;
    const { paths, cut: cutting } = held;
    if (cutting) {
      held = null;
      setCut([]);
      return moveInto(paths, onto);
    }
    const dir = copyInto(paths, onto);
    if (dir === null) return toast("A folder can't be copied into itself.");
    const made: string[] = [];
    try {
      const taken = new Set((await api.listDir(dir)).map((e) => e.name));
      for (const from of paths) {
        const isDir = (await api.pathKind(from)) === "folder";
        const name = [...taken].some((t) => t.toLowerCase() === basename(from).toLowerCase()) ? copyName(basename(from), isDir, taken) : basename(from);
        await api.copyPath(from, joinPath(dir, name));
        taken.add(name);
        made.push(joinPath(dir, name));
      }
    } catch (err) {
      toast(`${made.length ? `Copied ${made.length} of ${paths.length}, then stopped` : "Nothing was copied"}: ${err}`, "error");
    }
    if (!made.length) return;
    setExpanded((old) => new Set(old).add(dir));
    setPicked(new Set(made));
    invalidateFileCache();
    bumpFs();
  };

  const duplicate = async (entry: Entry) => {
    const dir = dirname(entry.path);
    try {
      const to = joinPath(dir, copyName(entry.name, entry.isDir, new Set((await api.listDir(dir)).map((e) => e.name))));
      await api.copyPath(entry.path, to);
      invalidateFileCache();
      bumpFs();
      setEditing({ kind: "rename", path: to });
    } catch (err) {
      toast(String(err), "error");
    }
  };

  const commitEdit = async (name: string) => {
    const e = editing;
    setEditing(null);
    name = name.trim();
    if (!e || !name) return;
    try {
      if (e.kind === "rename") {
        const to = joinPath(dirname(e.path), name);
        if (to === e.path) return;
        const { also, undo } = await relocate([{ from: e.path, to }]);
        focusNext.current = to;
        if (also) toast(`Renamed ${basename(e.path)}${also}`, "info", undo);
        return;
      } else {
        const path = joinPath(e.parent, name);
        await api.createPath(path, e.kind === "folder");
        if (e.kind === "file") openFile(path);
      }
      invalidateFileCache();
      bumpFs();
    } catch (err) {
      toast(String(err), "error");
    }
  };

  const startNew = (kind: "file" | "folder") => {
    // New items go in the folder of the selected file, or the root.
    const a = activeFilePath();
    const parent = a && a.startsWith(root) ? dirname(a) : root;
    setExpanded((old) => new Set(old).add(parent));
    setEditing({ kind, parent });
  };

  const remove = async (paths: string[]) => {
    const names = paths.slice(0, 8).map((p) => basename(p));
    if (paths.length > 8) names.push(`and ${paths.length - 8} more`);
    const question = paths.length === 1 ? `Move "${names[0]}" to the Trash?` : `Move these ${paths.length} items to the Trash?\n\n${names.join("\n")}`;
    if (!(await ask(question, { title: "Delete", kind: "warning", okLabel: "Move to Trash", cancelLabel: "Cancel" }))) return;
    const all = rows();
    const gone = (p: string) => paths.some((d) => movedPath(p, d, "") !== p);
    const at = all.findIndex(gone);
    try {
      for (const path of paths) {
        await api.trashPath(path);
        for (const t of getState().tabs) if (t.kind === "file" && movedPath(t.path, path, "") !== t.path) await closeTab(t.id);
      }
      focusNext.current = all.slice(Math.max(0, at)).find((p) => !gone(p)) ?? all[at - 1] ?? null;
      setPicked(new Set());
    } catch (err) {
      toast(String(err), "error");
    }
    invalidateFileCache();
    bumpFs();
  };

  const menuItems = (e: Entry): MenuItem[] => {
    const paths = targets(e.path);
    const here = !isRemote(e.path);
    const dir = e.isDir ? e.path : dirname(e.path);
    const add = (kind: "file" | "folder") => () => (setExpanded((o) => new Set(o).add(dir)), setEditing({ kind, parent: dir }));
    const copyPaths = (of: (p: string) => string) => () => navigator.clipboard.writeText(paths.map(of).join("\n"));
    const moving: MenuItem[] = here
      ? [
          ["Cut", () => hold(paths, true)],
          ["Copy", () => hold(paths, false)],
          ["Paste", () => paste(dir), !!held],
        ]
      : [];
    if (paths.length > 1)
      return [
        ...moving,
        "-",
        ["Copy Paths", copyPaths((p) => p)],
        ["Copy Relative Paths", copyPaths((p) => api.relativePath(root, p))],
        "-",
        [`Move ${paths.length} Items to Trash`, () => remove(paths), true, true],
      ];
    return [
      ["New File…", add("file")],
      ["New Folder…", add("folder")],
      ["Rename…", () => setEditing({ kind: "rename", path: e.path })],
      ...(here ? ([["Duplicate", () => duplicate(e)], "-", ...moving, "-"] as MenuItem[]) : []),
      [isWindows ? "Reveal in File Explorer" : "Reveal in Finder", () => revealItemInDir(e.path)],
      ...(e.isDir && umbra && here ? ([["Open in Umbra", () => openInUmbra(e.path)]] as MenuItem[]) : []),
      ...(e.isDir ? [] : ([["Show Local History", () => openFileHistory(e.path)], ...compareItems(e.path)] as MenuItem[])),
      ["Copy Path", copyPaths((p) => p)],
      ["Copy Relative Path", copyPaths((p) => api.relativePath(root, p))],
      ["Move to Trash", () => remove(paths), true, true],
    ];
  };

  const renderDir = (dir: string, depth: number): React.ReactNode => {
    const entries = children.get(dir);
    if (!entries) return null;
    const pendingNew = editing && editing.kind !== "rename" && editing.parent === dir;
    return (
      <>
        {pendingNew && <NameInput depth={depth} folder={editing.kind === "folder"} initial="" onDone={commitEdit} />}
        {entries.map((e) => {
          if (editing?.kind === "rename" && editing.path === e.path) {
            return <NameInput key={e.path} depth={depth} folder={e.isDir} initial={e.name} onDone={commitEdit} />;
          }
          const open = expanded.has(e.path);
          const code = changes[e.path];
          const row = pressable(() => (pickRow(e.path), e.isDir ? toggle(e.path) : openFile(e.path, undefined, { preview: true })), { expanded: e.isDir ? open : undefined, selected: active === e.path });
          return (
            <div key={e.path}>
              <div
                className={`tree-row ${active === e.path ? "selected" : ""} ${picked.size > 1 && picked.has(e.path) ? "picked" : ""} ${cut.includes(e.path) ? "cut" : ""} ${code ? `git-${code}` : ""} ${dirtyDirs.has(e.path) ? "git-dir" : ""}`}
                style={{ paddingLeft: 8 + depth * 12 }}
                title={e.path}
                data-path={e.path}
                data-dir={e.isDir ? "" : undefined}
                data-keys={ROW_KEYS}
                {...row}
                {...(picked.size > 1 && picked.has(e.path) ? { "aria-pressed": true } : {})}
                onClick={(ev) => click(ev, e)}
                onKeyDown={(ev) => {
                  const key = eventToBinding(ev);
                  if (key === "F2") setEditing({ kind: "rename", path: e.path });
                  else if (key === TRASH_KEY) void remove(targets(e.path));
                  else if (key === "Mod-c") hold(targets(e.path), false);
                  else if (key === "Mod-x") hold(targets(e.path), true);
                  else if (key === "Mod-v") void paste(e.isDir ? e.path : dirname(e.path));
                  else if (key === "Shift-ArrowDown") extend(ev.currentTarget, 1);
                  else if (key === "Shift-ArrowUp") extend(ev.currentTarget, -1);
                  else if (key === "Escape" && (picked.size > 1 || cut.length)) {
                    setPicked(new Set());
                    if (cut.length) held = null;
                    setCut([]);
                  } else return row.onKeyDown(ev);
                  ev.preventDefault();
                  ev.stopPropagation();
                }}
                onPointerDown={(ev) =>
                  startTreeDrag(ev, targets(e.path), nameOf(targets(e.path)), { root, onDrop: (dir) => void moveInto(targets(e.path), dir), onHover: (dir) => setExpanded((old) => (old.has(dir) ? old : new Set(old).add(dir))) })
                }
                onDoubleClick={(ev) => !e.isDir && !ev.shiftKey && !ev.metaKey && !ev.ctrlKey && openFile(e.path)}
                onContextMenu={(ev) => {
                  ev.preventDefault();
                  if (!picked.has(e.path)) pickRow(e.path);
                  setMenu({ x: ev.clientX, y: ev.clientY, entry: e });
                }}
              >
                <span className={`twisty ${e.isDir ? "" : "hidden"} ${open ? "open" : ""}`}>
                  <Icon d={ICONS.chevron} size={12} />
                </span>
                <FileIcon path={e.path} folder={e.isDir} open={open} />
                <span className="tree-name">{e.name}</span>
                {code && <span className="git-code">{code}</span>}
              </div>
              {e.isDir && open && renderDir(e.path, depth + 1)}
            </div>
          );
        })}
      </>
    );
  };

  return (
    <div className="explorer">
      <div className="sidebar-toolbar">
        <span className="root-name" title={root}>
          {basename(root)}
        </span>
        <button className="icon-btn" title="New File" onClick={() => startNew("file")}>
          <Icon d={ICONS.newFile} size={15} />
        </button>
        <button className="icon-btn" title="New Folder" onClick={() => startNew("folder")}>
          <Icon d={ICONS.newFolder} size={15} />
        </button>
        <button className="icon-btn" title="Refresh" onClick={() => (invalidateFileCache(), bumpFs())}>
          <Icon d={ICONS.refresh} size={15} />
        </button>
        <button className="icon-btn" title="Collapse All" onClick={() => setExpanded(new Set([root]))}>
          <Icon d={ICONS.collapse} size={15} />
        </button>
      </div>
      <div className="tree">{renderDir(root, 0)}</div>
      <Outline />
      {menu && <ContextMenu x={menu.x} y={menu.y} items={menuItems(menu.entry)} onClose={() => setMenu(null)} />}
    </div>
  );
}

function NameInput({ depth, folder, initial, onDone }: { depth: number; folder: boolean; initial: string; onDone: (name: string) => void }) {
  const [v, setV] = useState(initial);
  return (
    <div className="tree-row editing" style={{ paddingLeft: 8 + depth * 12 }}>
      <span className="twisty hidden" />
      <input
        autoFocus
        value={v}
        placeholder={folder ? "folder name" : "file name"}
        spellCheck={false}
        onFocus={(e) => {
          // Select the name but not the extension, like Finder.
          const dot = initial.lastIndexOf(".");
          e.target.setSelectionRange(0, dot > 0 && !folder ? dot : initial.length);
        }}
        onChange={(e) => setV(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") onDone(v);
          if (e.key === "Escape") onDone("");
        }}
        onBlur={() => onDone(v)}
      />
    </div>
  );
}
