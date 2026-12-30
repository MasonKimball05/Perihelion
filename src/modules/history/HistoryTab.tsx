// The Local History tabs. With a `path`: that file's versions, newest first,
// each shown as a diff against the file as it is now, with Restore. Without:
// the project's recent changes, a local-model message's edits grouped as one
// row with "Undo these changes".

import { useEffect, useRef, useState } from "react";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { unifiedMergeView } from "@codemirror/merge";
import type { ViewTab } from "../../moduleApi";
import * as api from "../../api";
import { listHistory, onHistoryChange, readVersion, type HistoryEntry } from "../../history";
import { getState, useStore } from "../../store";
import { viewerExtensions } from "../../editor/setup";
import { languageFor } from "../../editor/languages";
import { openFile } from "../../workspace";
import { lineStats } from "../scm/DiffTab";
import { groupRecent, SOURCE_LABEL, undoPlan, type Group } from "./plan";
import { applyUndo, restoreVersion } from "./restore";
import { openFileHistory } from "./open";

export function when(t: number, now = Date.now()): string {
  const d = new Date(t);
  const time = d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  const s = (now - t) / 1000;
  if (s < 60) return `${time} (just now)`;
  if (s < 3600) return `${time} (${Math.round(s / 60)} min ago)`;
  const sameDay = new Date(now).toDateString() === d.toDateString();
  return sameDay ? time : `${d.toLocaleDateString([], { month: "short", day: "numeric" })}, ${time}`;
}

function useHistory(path: string | undefined, since?: number): HistoryEntry[] | null {
  const root = useStore((s) => s.root);
  const [list, setList] = useState<HistoryEntry[] | null>(null);
  useEffect(() => {
    let live = true;
    const load = () => void listHistory({ path, since }).then((l) => live && setList(l), () => live && setList([]));
    load();
    const off = onHistoryChange(load);
    return () => {
      live = false;
      off();
    };
  }, [root, path, since]);
  return list;
}

export function HistoryTab({ tab }: { tab: ViewTab; active: boolean }) {
  return tab.props.path ? <FileHistory rel={tab.props.path} /> : <ProjectHistory />;
}

// ---------------- one file ----------------

function FileHistory({ rel }: { rel: string }) {
  const root = useStore((s) => s.root) ?? "";
  const list = useHistory(rel);
  const [selected, setSelected] = useState(0);
  const host = useRef<HTMLDivElement>(null);
  const [info, setInfo] = useState<string>("");
  const entry = list?.[selected];
  const path = `${root.replace(/[\\/]+$/, "")}/${rel}`;

  useEffect(() => {
    if (!entry || !host.current) return;
    let view: EditorView | null = null;
    let live = true;
    (async () => {
      const then = entry.hash ? await readVersion(entry.hash).catch(() => null) : "";
      const now = await api.readFile(path).then((f) => f.text, () => "");
      if (!live || !host.current) return;
      host.current.replaceChildren();
      if (then === null) return setInfo("That version is no longer kept.");
      const { added, removed } = lineStats(then, now);
      setInfo(then === now ? "Same as the file now." : `The file now, compared with this version: +${added} −${removed} lines`);
      view = new EditorView({
        parent: host.current,
        state: EditorState.create({
          doc: now,
          extensions: [
            viewerExtensions(getState().settings),
            languageFor(rel).support(),
            EditorState.readOnly.of(true),
            // Folding unchanged lines only helps when something changed.
            unifiedMergeView({ original: then, mergeControls: false, highlightChanges: true, ...(then === now ? {} : { collapseUnchanged: { margin: 3, minSize: 6 } }) }),
          ],
        }),
      });
    })();
    return () => {
      live = false;
      view?.destroy();
    };
  }, [entry?.hash, entry?.t, path, rel]);

  if (!list) return <div className="hist-empty">Reading Local History…</div>;
  if (!list.length) {
    return (
      <div className="hist-empty">
        <p>No history for {rel} yet.</p>
        <p className="muted">Perihelion keeps a version each time you save it, the local model edits it, or it changes outside Perihelion while open.</p>
      </div>
    );
  }
  return (
    <div className="hist">
      <ul className="hist-list" aria-label={`Versions of ${rel}`}>
        {list.map((e, i) => (
          <li key={`${e.t}:${e.hash}`}>
            <button className={i === selected ? "selected" : ""} onClick={() => setSelected(i)}>
              <span className="hist-when">{when(e.t)}</span>
              <span className={`hist-source hist-${e.source}`}>{e.source === "before" ? "Before Perihelion's first change" : SOURCE_LABEL[e.source] ?? e.source}</span>
              {e.label && <span className="hist-label">{e.label}</span>}
              {!e.hash && <span className="hist-label">(file didn't exist)</span>}
            </button>
          </li>
        ))}
      </ul>
      <div className="hist-main">
        <div className="hist-bar">
          <span className="hist-title">
            {rel} · {entry ? when(entry.t) : ""}
          </span>
          <span className="muted small">{info}</span>
          <span className="spacer" />
          <button onClick={() => void openFile(path)}>Open file</button>
          <button className="primary" disabled={!entry || (selected === 0 && entry.source !== "before")} onClick={() => entry && void restoreVersion(rel, entry.hash, when(entry.t))}>
            Restore this version
          </button>
        </div>
        <div className="hist-diff" ref={host} />
      </div>
    </div>
  );
}

// ---------------- the whole project ----------------

const DAY = 24 * 3600 * 1000;
const SINCE: [string, number][] = [
  ["the last 15 minutes", 15 * 60 * 1000],
  ["the last hour", 3600 * 1000],
  ["today", DAY],
];

function ProjectHistory() {
  const [since] = useState(() => Date.now() - 7 * DAY);
  const list = useHistory(undefined, since);
  const [span, setSpan] = useState(1);
  if (!list) return <div className="hist-empty">Reading Local History…</div>;
  const groups = groupRecent(list);

  const undoGroup = (g: Group) => {
    const tag = g.tag;
    if (!tag) return;
    void applyUndo(
      undoPlan(list, (e) => e.tag === tag),
      `the local model's changes for "${g.label || "that message"}"`,
    );
  };
  const undoSince = () => {
    const [name, ms] = SINCE[span];
    const from = Date.now() - ms;
    void applyUndo(
      undoPlan(list, (e) => e.source === "local-ai" && e.t >= from),
      `everything the local model changed in ${name}`,
    );
  };

  return (
    <div className="hist-project">
      <div className="hist-bar">
        <span className="hist-title">Local History: the last 7 days</span>
        <span className="spacer" />
        <label className="muted small">
          Undo everything the local model changed in{" "}
          <select value={span} onChange={(e) => setSpan(Number(e.target.value))}>
            {SINCE.map(([n], i) => (
              <option key={n} value={i}>
                {n}
              </option>
            ))}
          </select>
        </label>
        <button onClick={undoSince}>Undo…</button>
      </div>
      {!groups.length ? (
        <div className="hist-empty">
          <p>Nothing recorded in this folder in the last 7 days.</p>
        </div>
      ) : (
        <ul className="hist-groups">
          {groups.map((g) => {
            const files = [...new Set(g.entries.map((e) => e.path))];
            return (
              <li key={g.key} className={`hist-group hist-${g.source}`}>
                <span className="hist-when">{when(g.t)}</span>
                <span className={`hist-source hist-${g.source}`}>{SOURCE_LABEL[g.source] ?? g.source}</span>
                <span className="hist-files">
                  {g.label && g.tag && <span className="hist-label">"{g.label}" · </span>}
                  {files.map((f, i) => (
                    <span key={f}>
                      {i > 0 && ", "}
                      <button className="link" title="Show this file's history" onClick={() => openFileHistory(f)}>
                        {f}
                      </button>
                    </span>
                  ))}
                </span>
                {g.tag && (
                  <button className="hist-undo" onClick={() => undoGroup(g)}>
                    Undo these changes
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
