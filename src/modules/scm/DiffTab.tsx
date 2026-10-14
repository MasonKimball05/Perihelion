// A diff tab: one file's change, side by side (or inline), using
// @codemirror/merge. Staged diffs compare HEAD with the index; working-tree
// diffs compare the index with the file on disk. The tab reloads whenever the
// git status changes (you saved, staged or committed).

import { useEffect, useRef, useState } from "react";
import { EditorView } from "@codemirror/view";
import { EditorState } from "@codemirror/state";
import { MergeView, unifiedMergeView } from "@codemirror/merge";
import type { ViewTab } from "../../moduleApi";
import { getState, toast } from "../../store";
import { viewerExtensions } from "../../editor/setup";
import { languageFor } from "../../editor/languages";
import { openFile } from "../../workspace";
import { Icon, ICONS } from "../../ui/Icon";
import { stage, unstage, useScm, versions } from "./state";

const MODE_KEY = "loom.diffMode";

export function DiffTab({ tab }: { tab: ViewTab; active: boolean }) {
  const { top, path, staged } = tab.props;
  const isStaged = staged === "1";
  const host = useRef<HTMLDivElement>(null);
  const scm = useScm(); // changes whenever git status is re-read
  const [mode, setMode] = useState<"split" | "inline">(() => {
    try {
      return localStorage.getItem(MODE_KEY) === "inline" ? "inline" : "split";
    } catch {
      return "split";
    }
  });
  const [note, setNote] = useState<string | null>(null);
  const [stats, setStats] = useState<{ added: number; removed: number } | null>(null);

  useEffect(() => {
    let destroyed = false;
    let cleanup = () => {};
    versions(top, path, isStaged)
      .then((v) => {
        if (destroyed || !host.current) return;
        setNote(v.note);
        setStats(lineStats(v.original, v.modified));
        host.current.replaceChildren();
        if (v.note) return;
        const ext = [viewerExtensions(getState().settings), languageFor(path).support()];
        if (mode === "split") {
          const mv = new MergeView({
            a: { doc: v.original, extensions: ext },
            b: { doc: v.modified, extensions: ext },
            parent: host.current,
            gutter: true,
            highlightChanges: true,
            collapseUnchanged: { margin: 3, minSize: 6 },
          });
          cleanup = () => mv.destroy();
        } else {
          const view = new EditorView({
            parent: host.current,
            state: EditorState.create({
              doc: v.modified,
              extensions: [
                ext,
                unifiedMergeView({ original: v.original, mergeControls: false, highlightChanges: true, collapseUnchanged: { margin: 3, minSize: 6 } }),
              ],
            }),
          });
          cleanup = () => view.destroy();
        }
      })
      .catch((e) => setNote(`Couldn't load the diff: ${e}`));
    return () => {
      destroyed = true;
      cleanup();
    };
  }, [top, path, isStaged, mode, scm]);

  const setModeSaved = (m: "split" | "inline") => {
    setMode(m);
    try {
      localStorage.setItem(MODE_KEY, m);
    } catch {
      /* not critical */
    }
  };

  // Is the file still in this half (staged / unstaged)? If not, say so.
  const list = isStaged ? scm?.staged : scm?.changes;
  const gone = scm && !list?.some((c) => c.path === path);

  return (
    <div className="diff-tab">
      <div className="diff-bar">
        <span className="diff-path">{path}</span>
        <span className="muted">{isStaged ? "Staged: last commit → staged" : "Working tree: staged → your file"}</span>
        {stats && !note && (
          <span className="diff-stats">
            <span className="added">+{stats.added}</span> <span className="removed">−{stats.removed}</span>
          </span>
        )}
        <span className="spacer" />
        <div className="seg" role="group" aria-label="Diff layout">
          <button className={mode === "split" ? "on" : ""} onClick={() => setModeSaved("split")}>
            Side by side
          </button>
          <button className={mode === "inline" ? "on" : ""} onClick={() => setModeSaved("inline")}>
            Inline
          </button>
        </div>
        <button className="icon-btn" title="Open file" onClick={() => openFile(`${top}/${path}`)}>
          <Icon d={ICONS.files} size={15} />
        </button>
        {!gone && (
          <button
            className="diff-action"
            onClick={() => (isStaged ? unstage([path]) : stage([path])).catch((e) => toast(String(e), "error"))}
          >
            {isStaged ? "Unstage" : "Stage"}
          </button>
        )}
      </div>
      {gone && <div className="editor-note">This file has no {isStaged ? "staged" : "unstaged"} changes any more.</div>}
      {note && <div className="diff-note muted">{note}</div>}
      <div className={`diff-host ${mode}`} ref={host} />
    </div>
  );
}

/** Rough added/removed line counts (a line-set comparison, not a real diff). */
export function lineStats(a: string, b: string): { added: number; removed: number } {
  const count = (lines: string[]) => lines.reduce((m, l) => m.set(l, (m.get(l) ?? 0) + 1), new Map<string, number>());
  const la = a ? a.split("\n") : [];
  const lb = b ? b.split("\n") : [];
  const ca = count(la);
  const cb = count(lb);
  let removed = 0;
  let added = 0;
  for (const [l, n] of ca) removed += Math.max(0, n - (cb.get(l) ?? 0));
  for (const [l, n] of cb) added += Math.max(0, n - (ca.get(l) ?? 0));
  return { added, removed };
}
