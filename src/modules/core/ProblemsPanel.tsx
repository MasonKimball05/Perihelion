import { relativePath } from "../../api";
import { useStore } from "../../store";
import { openFile } from "../../workspace";
import { activeEditorReady } from "../../editor/registry";
import { quickFix } from "../../lsp/codeActions";
import { byFile, clearErrorList, useErrorList } from "../../errorList";
import { openError } from "../../links";
import { pressable } from "../../ui/pressable";

const ORDER = { error: 0, warning: 1, info: 2, hint: 3 };

/** Goes to the problem, then shows its fixes (the same list as ⌘. there). */
async function fixProblem(path: string, line: number, col: number) {
  await openFile(path, { line, col });
  const view = await activeEditorReady();
  if (view) await quickFix(view, path);
}

/** What another app sent with a perihelion://errors link, such as a failed command in Umbra. */
function SentErrors() {
  const list = useErrorList();
  const root = useStore((s) => s.root);
  if (!list) return null;
  let n = 0;
  return (
    <div className="sent-errors">
      <div className="sent-title">
        <span>
          {list.title || "Errors from another app"} <span className="badge">{list.items.length}</span>
        </span>
        <span className="muted">F4 for the next</span>
        <button className="icon-btn" title="Clear this list" onClick={clearErrorList}>
          ✕
        </button>
      </div>
      {byFile(list.items).map(({ path, items }) => (
        <div key={path}>
          <div className="problems-file">{relativePath(root, path)}</div>
          {items.map((item) => {
            const at = n++;
            return (
              <div key={at} className={`problem ${at === list.at ? "current" : ""}`} {...pressable(() => openError(at), { selected: at === list.at })}>
                <span className={`sev ${item.kind}`}>{item.kind === "error" ? "✕" : "!"}</span>
                <span className="msg">{item.message || `Line ${item.line}`}</span>
                <span className="muted">
                  [{item.line}
                  {item.col ? `:${item.col}` : ""}]
                </span>
              </div>
            );
          })}
        </div>
      ))}
    </div>
  );
}

export function ProblemsPanel() {
  const sent = useErrorList();
  const diagnostics = useStore((s) => s.diagnostics);
  const root = useStore((s) => s.root);
  const files = Object.entries(diagnostics).filter(([, l]) => l.length);
  if (!files.length && !sent) return <div className="panel-empty muted">No problems in open files.</div>;
  return (
    <div className="problems">
      <SentErrors />
      {files.map(([path, list]) => (
        <div key={path}>
          <div className="problems-file">
            {relativePath(root, path)} <span className="badge">{list.length}</span>
          </div>
          {[...list]
            .sort((a, b) => ORDER[a.severity] - ORDER[b.severity] || a.line - b.line)
            .map((d, i) => (
              <div
                key={i}
                className="problem"
                {...pressable(() => openFile(path, { line: d.line, col: d.col }))}
                onContextMenu={(e) => {
                  e.preventDefault();
                  fixProblem(path, d.line, d.col);
                }}
              >
                <span className={`sev ${d.severity}`}>{d.severity === "error" ? "✕" : d.severity === "warning" ? "!" : "i"}</span>
                <span className="msg">
                  {d.message.split("\n")[0]}
                  {/* Ruff and others add hints ("help: Remove unused import") on later lines. */}
                  {d.message.includes("\n") && <span className="problem-hint">{d.message.split("\n").slice(1).join(" ").trim()}</span>}
                </span>
                <span className="muted">
                  {d.source ? `${d.source} ` : ""}[{d.line}:{d.col}]
                </span>
                <button
                  className="problem-fix"
                  title="Show fixes for this problem (or right-click it)"
                  onClick={(e) => {
                    e.stopPropagation();
                    fixProblem(path, d.line, d.col);
                  }}
                >
                  Quick fix
                </button>
              </div>
            ))}
        </div>
      ))}
    </div>
  );
}
