// A task's changes (its branch against where it started) or its log, as a tab.

import { useEffect, useState } from "react";
import type { ViewTab } from "../../moduleApi";
import { taskDiff, taskLog } from "./api";
import { useAway } from "./state";

export interface DiffFile {
  path: string;
  added: number;
  removed: number;
  lines: { kind: "add" | "del" | "hunk" | "ctx"; text: string }[];
}

/** A unified diff, split by file (pure; away.test.ts). */
export function parseDiff(text: string): DiffFile[] {
  const files: DiffFile[] = [];
  let cur: DiffFile | null = null;
  for (const line of text.split("\n")) {
    if (line.startsWith("diff --git ")) {
      const m = / b\/(.+)$/.exec(line);
      cur = { path: m ? m[1] : line.slice(11), added: 0, removed: 0, lines: [] };
      files.push(cur);
      continue;
    }
    if (!cur || line.startsWith("index ") || line.startsWith("--- ") || line.startsWith("+++ ") || line.startsWith("new file mode") || line.startsWith("deleted file mode") || line.startsWith("similarity index") || line.startsWith("rename ")) continue;
    if (line.startsWith("@@")) cur.lines.push({ kind: "hunk", text: line });
    else if (line.startsWith("+")) (cur.added++, cur.lines.push({ kind: "add", text: line.slice(1) }));
    else if (line.startsWith("-")) (cur.removed++, cur.lines.push({ kind: "del", text: line.slice(1) }));
    else if (line.startsWith(" ")) cur.lines.push({ kind: "ctx", text: line.slice(1) });
  }
  return files;
}

export function AwayDiffTab({ tab }: { tab: ViewTab; active: boolean }) {
  const { id, kind } = tab.props;
  const { state } = useAway();
  const task = state?.tasks.find((t) => t.id === id);
  const [text, setText] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Reload when the task moves on (a new round committed, or it finished).
  const version = `${task?.status}:${task?.rounds?.length ?? 0}`;
  useEffect(() => {
    let live = true;
    (kind === "log" ? taskLog(id) : taskDiff(id)).then(
      (t) => live && (setText(t), setError(null)),
      (e) => live && setError(String(e instanceof Error ? e.message : e)),
    );
    return () => {
      live = false;
    };
  }, [id, kind, version]);

  return (
    <div className="away-tab">
      {task && (
        <div className="away-tab-head">
          <strong>{task.project}</strong>
          <span className="away-meta">{task.branch}</span>
          <p className="away-text">{task.text}</p>
        </div>
      )}
      {error && <p className="away-error">{error}</p>}
      {text === null && !error && <p className="away-meta">Loading…</p>}
      {text !== null && kind === "log" && <pre className="away-log">{text || "(empty)"}</pre>}
      {text !== null && kind !== "log" && <Diff text={text} />}
    </div>
  );
}

function Diff({ text }: { text: string }) {
  const files = parseDiff(text);
  if (!files.length) return <p className="away-meta">No changes on the branch.</p>;
  return (
    <div className="away-diff">
      {files.map((f) => (
        <details key={f.path} open={files.length <= 8}>
          <summary>
            <span className="away-diff-path">{f.path}</span>
            <span className="away-diff-stat">
              <span className="add">+{f.added}</span> <span className="del">−{f.removed}</span>
            </span>
          </summary>
          <div className="away-diff-lines">
            {f.lines.map((l, i) => (
              <div key={i} className={`dl dl-${l.kind}`}>
                {l.kind === "add" ? "+" : l.kind === "del" ? "-" : l.kind === "ctx" ? " " : ""}
                {l.text || " "}
              </div>
            ))}
          </div>
        </details>
      ))}
    </div>
  );
}
