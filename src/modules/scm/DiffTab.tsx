// A diff tab: one file's change, side by side (or inline), using
// @codemirror/merge. Staged diffs compare HEAD with the index; working-tree
// diffs compare the index with the file on disk. The tab reloads whenever the
// git status changes (you saved, staged or committed).
//
// Each changed hunk has its own Stage / Discard (or Unstage) buttons, and the
// bar's "… selected lines" acts on just the lines you've selected, on either
// side (src-tauri/src/hunks.rs builds the patch). With a `sha` prop the tab
// shows one commit's change to the file instead, read-only.

import { useEffect, useRef, useState } from "react";
import { EditorView, WidgetType, Decoration, type DecorationSet } from "@codemirror/view";
import { EditorState, StateField, type Extension, type Text } from "@codemirror/state";
import { MergeView, getChunks, getOriginalDoc, unifiedMergeView, type Chunk } from "@codemirror/merge";
import { invoke } from "@tauri-apps/api/core";
import { ask } from "@tauri-apps/plugin-dialog";
import type { ViewTab } from "../../moduleApi";
import { getState, toast } from "../../store";
import { viewerExtensions } from "../../editor/setup";
import { languageFor } from "../../editor/languages";
import { openFile } from "../../workspace";
import { Icon, ICONS } from "../../ui/Icon";
import { applyLines, stage, unstage, useScm, versions } from "./state";
import { chunkSelection, fingerprint, hasRealSelection, selectedLines, type HunkAction, type LineSelection } from "./hunks";

const MODE_KEY = "perihelion.diffMode";

type Versions = { original: string; modified: string; note: string | null };

const ACTION_WORD: Record<HunkAction, string> = { stage: "Stage", unstage: "Unstage", discard: "Discard" };

/** Runs a hunk/line action, asking first before throwing changes away. */
async function runAction(path: string, action: HunkAction, sel: LineSelection, v: Versions, what: string) {
  if (action === "discard") {
    const ok = await ask(`Discard ${what}? The lines go back to their staged version, and this can't be undone.`, {
      title: "Discard changes",
      kind: "warning",
      okLabel: "Discard",
    });
    if (!ok) return;
  }
  try {
    await applyLines(path, action, sel, fingerprint(v.original, v.modified));
  } catch (e) {
    toast(String(e).replace(/^Error: /, ""), "error");
  }
}

// ---------------- per-hunk buttons ----------------

class HunkBar extends WidgetType {
  constructor(
    readonly fromB: number,
    readonly actions: HunkAction[],
    readonly onAction: (view: EditorView, fromB: number, action: HunkAction) => void,
  ) {
    super();
  }
  eq(o: HunkBar) {
    return o.fromB === this.fromB && o.actions.join() === this.actions.join();
  }
  toDOM(view: EditorView) {
    const el = document.createElement("div");
    el.className = "hunk-bar";
    for (const a of this.actions) {
      const b = document.createElement("button");
      b.textContent = `${ACTION_WORD[a]} hunk`;
      b.className = a === "discard" ? "danger" : "";
      b.onmousedown = (e) => e.preventDefault();
      b.onclick = () => this.onAction(view, this.fromB, a);
      el.append(b);
    }
    return el;
  }
  ignoreEvent() {
    return true;
  }
}

/** A row of buttons above every chunk of the "b" editor (or the unified one). */
function hunkBars(actions: HunkAction[], onAction: HunkBar["onAction"]): Extension {
  const build = (state: EditorState): DecorationSet => {
    const chunks = getChunks(state)?.chunks ?? [];
    return Decoration.set(
      chunks.map((c) => Decoration.widget({ widget: new HunkBar(c.fromB, actions, onAction), block: true, side: -1 }).range(state.doc.lineAt(Math.min(c.fromB, state.doc.length)).from)),
      true,
    );
  };
  const field = StateField.define<{ chunks: readonly Chunk[] | undefined; deco: DecorationSet }>({
    create: (state) => ({ chunks: getChunks(state)?.chunks, deco: build(state) }),
    update(v, tr) {
      const chunks = getChunks(tr.state)?.chunks;
      return chunks === v.chunks ? v : { chunks, deco: build(tr.state) };
    },
    provide: (f) => EditorView.decorations.from(f, (v) => v.deco),
  });
  return field;
}

// ---------------- the tab ----------------

export function DiffTab({ tab }: { tab: ViewTab; active: boolean }) {
  const { top, path, staged, sha, previousPath } = tab.props;
  const isStaged = staged === "1";
  const isCommit = !!sha;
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
  // The live editors and what they show, for "… selected lines".
  const views = useRef<{ a: EditorView | null; b: EditorView; v: Versions } | null>(null);
  const scroll = useRef<{ top: number; left: number } | null>(null);
  const actions: HunkAction[] = isCommit ? [] : isStaged ? ["unstage"] : ["stage", "discard"];

  useEffect(() => {
    let destroyed = false;
    let cleanup = () => {};
    const load: Promise<Versions> = isCommit
      ? invoke<Versions>("scm_commit_versions", { top, sha, path, previousPath: previousPath || null })
      : versions(top, path, isStaged);
    load
      .then((v) => {
        if (destroyed || !host.current) return;
        setNote(v.note);
        setStats(lineStats(v.original, v.modified));
        host.current.replaceChildren();
        views.current = null;
        if (v.note) return;
        const ext = [viewerExtensions(getState().settings), languageFor(path).support()];
        // A hunk button: find the chunk again by position (the view may have changed).
        const onAction = (view: EditorView, fromB: number, action: HunkAction) => {
          const chunk = getChunks(view.state)?.chunks.find((c) => c.fromB === fromB);
          if (!chunk) return;
          const aDoc: Text = views.current?.a ? views.current.a.state.doc : getOriginalDoc(view.state);
          runAction(path, action, chunkSelection(chunk, aDoc, view.state.doc), v, "this hunk");
        };
        const bars = actions.length ? [hunkBars(actions, onAction)] : [];
        let scroller: HTMLElement;
        if (mode === "split") {
          const mv = new MergeView({
            a: { doc: v.original, extensions: ext },
            b: { doc: v.modified, extensions: [ext, bars] },
            parent: host.current,
            gutter: true,
            highlightChanges: true,
            collapseUnchanged: { margin: 3, minSize: 6 },
          });
          views.current = { a: mv.a, b: mv.b, v };
          scroller = mv.dom;
          cleanup = () => mv.destroy();
        } else {
          const view = new EditorView({
            parent: host.current,
            state: EditorState.create({
              doc: v.modified,
              extensions: [
                ext,
                unifiedMergeView({ original: v.original, mergeControls: false, highlightChanges: true, collapseUnchanged: { margin: 3, minSize: 6 } }),
                bars,
              ],
            }),
          });
          views.current = { a: null, b: view, v };
          scroller = view.scrollDOM;
          cleanup = () => view.destroy();
        }
        // Staging a hunk reloads the diff: stay where you were.
        if (scroll.current) {
          const s = scroll.current;
          requestAnimationFrame(() => {
            scroller.scrollTop = s.top;
            scroller.scrollLeft = s.left;
          });
        }
        const destroy = cleanup;
        cleanup = () => {
          scroll.current = { top: scroller.scrollTop, left: scroller.scrollLeft };
          destroy();
        };
      })
      .catch((e) => setNote(`Couldn't load the diff: ${e}`));
    return () => {
      destroyed = true;
      cleanup();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [top, path, isStaged, sha, mode, isCommit ? null : scm]);

  const setModeSaved = (m: "split" | "inline") => {
    setMode(m);
    try {
      localStorage.setItem(MODE_KEY, m);
    } catch {
      /* not critical */
    }
  };

  /** Stage / unstage / discard the lines selected in either editor. */
  const onSelected = (action: HunkAction) => {
    const cur = views.current;
    if (!cur) return;
    const a = cur.a && hasRealSelection(cur.a.state.selection.ranges) ? selectedLines(cur.a.state.doc, cur.a.state.selection.ranges.filter((r) => !r.empty)) : [];
    const bRanges = cur.b.state.selection.ranges.filter((r) => !r.empty);
    const b = bRanges.length ? selectedLines(cur.b.state.doc, bRanges) : [];
    if (!a.length && !b.length) return toast("Select some lines in the diff first (on either side).");
    runAction(path, action, { old: a, new: b, whole: false }, cur.v, "the selected lines");
  };

  // Is the file still in this half (staged / unstaged)? If not, say so.
  const list = isStaged ? scm?.staged : scm?.changes;
  const gone = !isCommit && scm && !list?.some((c) => c.path === path);

  return (
    <div className="diff-tab">
      <div className="diff-bar">
        <span className="diff-path">{path}</span>
        <span className="muted">
          {isCommit ? `Commit ${sha.slice(0, 10)}: before → after` : isStaged ? "Staged: last commit → staged" : "Working tree: staged → your file"}
        </span>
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
        {!gone && !isCommit && !note && (
          <div className="seg diff-lines" role="group" aria-label="Selected lines">
            {actions.map((a) => (
              <button key={a} title={`${ACTION_WORD[a]} just the lines selected in the diff (either side)`} onMouseDown={(e) => e.preventDefault()} onClick={() => onSelected(a)}>
                {ACTION_WORD[a]} selected lines
              </button>
            ))}
          </div>
        )}
        {!gone && !isCommit && (
          <button
            className="diff-action"
            onClick={() => (isStaged ? unstage([path]) : stage([path])).catch((e) => toast(String(e), "error"))}
          >
            {isStaged ? "Unstage file" : "Stage file"}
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
