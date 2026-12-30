// A change Claude Code wants to make, shown as a diff in Perihelion (openDiff, from
// ide.ts). The proposed side is editable: Accept sends back what's there (so
// you can fix it up first), Reject says no. Claude writes the file itself
// once accepted; answering in its terminal closes this tab too.

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { unifiedMergeView } from "@codemirror/merge";
import type { ViewTab } from "../../moduleApi";
import * as api from "../../api";
import { getState } from "../../store";
import { baseExtensions } from "../../editor/setup";
import { languageFor } from "../../editor/languages";
import { lineStats } from "../scm/DiffTab";
import { answerDiff, onDiffsChange, pendingDiff } from "./ide";

export function ClaudeDiffTab({ tab }: { tab: ViewTab; active: boolean }) {
  const name = tab.props.tab;
  const p = useSyncExternalStore(onDiffsChange, () => pendingDiff(name));
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const [stats, setStats] = useState("");
  const [isNew, setIsNew] = useState(false);

  useEffect(() => {
    if (!p || !host.current) return;
    let live = true;
    (async () => {
      const before = await api.readFile(p.path).then(
        (f) => f.text,
        () => null,
      );
      if (!live || !host.current) return;
      setIsNew(before === null);
      const { added, removed } = lineStats(before ?? "", p.newText);
      setStats(`+${added} −${removed}`);
      host.current.replaceChildren();
      view.current = new EditorView({
        parent: host.current,
        state: EditorState.create({
          doc: p.newText,
          extensions: [
            baseExtensions(getState().settings, false),
            languageFor(p.path).support(),
            unifiedMergeView({ original: before ?? "", mergeControls: false, highlightChanges: true, collapseUnchanged: { margin: 3, minSize: 6 } }),
          ],
        }),
      });
    })();
    return () => {
      live = false;
      view.current?.destroy();
      view.current = null;
    };
  }, [p?.tabName, p?.newText, p?.path]);

  if (!p) return <div className="claude-diff-empty">This change has been answered.</div>;
  const rel = getState().root && p.path.startsWith(getState().root + "/") ? p.path.slice(getState().root!.length + 1) : p.path;
  return (
    <div className="claude-diff">
      <div className="claude-diff-bar">
        <span className="claude-diff-title">
          Claude wants to {isNew ? "create" : "change"} <code>{rel}</code>
        </span>
        <span className="muted small">{stats} · you can edit the new version before accepting</span>
        <span className="spacer" />
        <button onClick={() => answerDiff(name, null)}>Reject</button>
        <button className="primary" onClick={() => answerDiff(name, view.current?.state.doc.toString() ?? p.newText)}>
          Accept
        </button>
      </div>
      <div className="claude-diff-body" ref={host} />
    </div>
  );
}
