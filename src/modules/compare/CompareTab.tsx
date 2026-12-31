// Two files next to each other, or a file and a piece of text. It follows both:
// type in either file's own tab, or change it on disk, and this redraws.

import { useEffect, useRef, useState } from "react";
import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { EditorState, type Extension } from "@codemirror/state";
import { EditorView, keymap, placeholder } from "@codemirror/view";
import * as api from "../../api";
import { editorText } from "../../backupText";
import { onFsChange } from "../../editor/diskSync";
import { languageFor } from "../../editor/languages";
import { onDocChanged, viewForPath } from "../../editor/registry";
import { viewerExtensions } from "../../editor/setup";
import { displayBinding } from "../../keys";
import type { ViewTab } from "../../moduleApi";
import { getState, useStore } from "../../store";
import { Icon } from "../../ui/Icon";
import { openFile, setViewProps } from "../../workspace";
import { lineStats } from "../scm/DiffTab";
import { LayoutSwitch, showDiff, useDiffLayout } from "../scm/diffView";
import { readSide, sideName, tabTitle } from "./sides";

const SWAP = "M7 4L3 8l4 4M3 8h14M17 12l4 4-4 4M21 16H7";

async function textOf(side: string): Promise<string> {
  const s = readSide(side);
  if (s.kind === "text") {
    if (!s.held) throw new Error("This text was only kept until Perihelion closed. Compare again to see it.");
    return editorText(s.held.text ?? "");
  }
  const open = s.kind === "file" ? viewForPath(s.path)?.state.doc.toString() : undefined;
  if (open !== undefined) return open;
  const file = await api.readFile(s.path).catch(() => null);
  if (!file) throw new Error(`Couldn't read ${s.path}.`);
  if (!file.text && file.note) throw new Error(`${api.basename(s.path)}: ${file.note}`);
  return editorText(file.text);
}

const colors = (side: string): Extension => {
  const s = readSide(side);
  const path = s.kind === "text" ? s.held?.path : s.path;
  return path ? languageFor(path).support() : [];
};

export function CompareTab({ tab }: { tab: ViewTab; active: boolean }) {
  const { left, right } = tab.props;
  const root = useStore((s) => s.root);
  const host = useRef<HTMLDivElement>(null);
  const scroll = useRef(0);
  const [chosen, setLayout] = useDiffLayout();
  const [note, setNote] = useState<string | null>(null);
  const [stats, setStats] = useState<{ added: number; removed: number; same: boolean } | null>(null);
  const [turn, setTurn] = useState(0);
  const [sideA, sideB] = [readSide(left), readSide(right)];
  // The clipboard's side can be typed and pasted into, which needs an editor of its own.
  const editable = (s: typeof sideA) => (s.kind === "text" && s.held?.name === "Clipboard" ? s.held : null);
  const layout = editable(sideA) || editable(sideB) ? "split" : chosen;

  useEffect(() => {
    const paths = [readSide(left), readSide(right)].flatMap((s) => (s.kind === "text" ? [] : [s.path]));
    let timer: ReturnType<typeof setTimeout> | undefined;
    const again = (changed: string[]) => {
      if (!paths.some((p) => changed.includes(p))) return;
      clearTimeout(timer);
      timer = setTimeout(() => setTurn((n) => n + 1), 300);
    };
    const off = [onDocChanged((p) => again([p])), onFsChange(again)];
    return () => {
      clearTimeout(timer);
      off.forEach((f) => f());
    };
  }, [left, right]);

  useEffect(() => {
    let live = true;
    let destroy = () => {};
    Promise.all([textOf(left), textOf(right)]).then(
      ([original, modified]) => {
        if (!live || !host.current) return;
        const say = (a: string, b: string) => setStats({ ...lineStats(a, b), same: a === b });
        setNote(null);
        say(original, modified);
        host.current.replaceChildren();
        const base = viewerExtensions(getState().settings);
        const extensions = (side: string): Extension => {
          const text = editable(readSide(side));
          if (!text) return [base, colors(side)];
          return [
            // Ahead of the viewer's own, which make it read-only.
            EditorState.readOnly.of(false),
            EditorView.editable.of(true),
            history(),
            keymap.of([...defaultKeymap, ...historyKeymap]),
            placeholder(`Press ${displayBinding("Mod-v")} to paste here`),
            EditorView.updateListener.of((u) => {
              if (!u.docChanged) return;
              text.text = u.state.doc.toString();
              say(views.a?.state.doc.toString() ?? original, views.b.state.doc.toString());
            }),
            base,
            colors(side),
          ];
        };
        const views = showDiff(host.current, { original, modified, layout, a: extensions(left), b: extensions(right) });
        const empty = editable(readSide(left))?.text === null ? views.a : editable(readSide(right))?.text === null ? views.b : null;
        empty?.focus();
        const top = scroll.current;
        if (top) requestAnimationFrame(() => (views.scroller.scrollTop = top));
        destroy = () => {
          scroll.current = views.scroller.scrollTop;
          views.destroy();
        };
      },
      (e) => {
        if (!live) return;
        host.current?.replaceChildren();
        setStats(null);
        setNote(e instanceof Error ? e.message : String(e));
      },
    );
    return () => {
      live = false;
      destroy();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [left, right, layout, turn]);

  const name = (side: string) => {
    const s = readSide(side);
    const label = sideName(side, (p) => api.relativePath(root, p));
    return s.kind === "file" ? (
      <button className="link diff-path" title={`Open ${s.path}`} onClick={() => void openFile(s.path)}>
        {label}
      </button>
    ) : (
      <span className="diff-path">{label}</span>
    );
  };
  const swap = () => {
    scroll.current = 0;
    setViewProps(tab.id, tabTitle(right, left), { left: right, right: left });
  };

  return (
    <div className="diff-tab">
      <div className="diff-bar">
        {name(left)}
        <button className="icon-btn" title="Swap sides" aria-label="Swap sides" onClick={swap}>
          <Icon d={SWAP} size={15} />
        </button>
        {name(right)}
        {stats &&
          (stats.same ? (
            <span className="muted">No differences</span>
          ) : (
            <span className="diff-stats">
              <span className="added">+{stats.added}</span> <span className="removed">−{stats.removed}</span>
            </span>
          ))}
        <span className="spacer" />
        {layout === chosen && <LayoutSwitch layout={layout} onChange={setLayout} />}
      </div>
      {note && <div className="diff-note muted">{note}</div>}
      <div className={`diff-host ${layout}`} ref={host} />
    </div>
  );
}
