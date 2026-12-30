// The file tree. Folders load lazily (one list_dir per expand), and the
// expanded set is remembered per workspace. Git status colours names:
// modified (M), added (A), untracked (U), deleted (D), renamed (R).

import { useCallback, useEffect, useMemo, useState } from "react";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { isWindows } from "../../platform";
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

type Editing = { kind: "file" | "folder"; parent: string } | { kind: "rename"; path: string };

const expandedKey = (root: string) => `loom.expanded:${root}`;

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

  const commitEdit = async (name: string) => {
    const e = editing;
    setEditing(null);
    name = name.trim();
    if (!e || !name) return;
    try {
      if (e.kind === "rename") {
        const to = joinPath(dirname(e.path), name);
        if (to === e.path) return;
        await api.renamePath(e.path, to);
        // Re-point an open tab at the new path by closing and reopening it.
        const tab = getState().tabs.find((t) => t.kind === "file" && t.path === e.path);
        if (tab && tab.kind === "file" && !tab.dirty) {
          await closeTab(tab.id);
          await openFile(to);
        }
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

  const remove = async (entry: Entry) => {
    const ok = await ask(`Move "${entry.name}" to the Trash?`, { title: "Delete", kind: "warning", okLabel: "Move to Trash" });
    if (!ok) return;
    try {
      await api.trashPath(entry.path);
      for (const t of getState().tabs) if (t.kind === "file" && (t.path === entry.path || t.path.startsWith(entry.path + "/"))) await closeTab(t.id);
      invalidateFileCache();
      bumpFs();
    } catch (err) {
      toast(String(err), "error");
    }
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
          return (
            <div key={e.path}>
              <div
                className={`tree-row ${active === e.path ? "selected" : ""} ${code ? `git-${code}` : ""} ${dirtyDirs.has(e.path) ? "git-dir" : ""}`}
                style={{ paddingLeft: 8 + depth * 12 }}
                title={e.path}
                {...pressable(() => (e.isDir ? toggle(e.path) : openFile(e.path, undefined, { preview: true })), { expanded: e.isDir ? open : undefined, selected: active === e.path })}
                onDoubleClick={() => !e.isDir && openFile(e.path)}
                onContextMenu={(ev) => {
                  ev.preventDefault();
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
    <div className="explorer" onClick={() => setMenu(null)}>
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
      {menu && (
        <div className="context-menu" style={{ left: menu.x, top: menu.y }} onClick={(e) => e.stopPropagation()}>
          {(
            [
              ["New File…", () => (setExpanded((o) => new Set(o).add(menu.entry.isDir ? menu.entry.path : dirname(menu.entry.path))), setEditing({ kind: "file", parent: menu.entry.isDir ? menu.entry.path : dirname(menu.entry.path) }))],
              ["New Folder…", () => (setExpanded((o) => new Set(o).add(menu.entry.isDir ? menu.entry.path : dirname(menu.entry.path))), setEditing({ kind: "folder", parent: menu.entry.isDir ? menu.entry.path : dirname(menu.entry.path) }))],
              ["Rename…", () => setEditing({ kind: "rename", path: menu.entry.path })],
              [isWindows ? "Reveal in File Explorer" : "Reveal in Finder", () => revealItemInDir(menu.entry.path)],
              ...(menu.entry.isDir && umbra && !isRemote(menu.entry.path) ? ([["Open in Umbra", () => openInUmbra(menu.entry.path)]] as [string, () => void][]) : []),
              ...(menu.entry.isDir ? [] : ([["Show Local History", () => openFileHistory(menu.entry.path)]] as [string, () => void][])),
              ["Copy Path", () => navigator.clipboard.writeText(menu.entry.path)],
              ["Copy Relative Path", () => navigator.clipboard.writeText(api.relativePath(root, menu.entry.path))],
              ["Move to Trash", () => remove(menu.entry)],
            ] as [string, () => void][]
          ).map(([label, run]) => (
            <button
              key={label}
              className={label === "Move to Trash" ? "danger" : ""}
              onClick={() => {
                setMenu(null);
                run();
              }}
            >
              {label}
            </button>
          ))}
        </div>
      )}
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
