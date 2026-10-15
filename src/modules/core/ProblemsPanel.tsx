import { relativePath } from "../../api";
import { useStore } from "../../store";
import { openFile } from "../../workspace";
import { activeEditorReady } from "../../editor/registry";
import { quickFix } from "../../lsp/codeActions";

const ORDER = { error: 0, warning: 1, info: 2, hint: 3 };

/** Goes to the problem, then shows its fixes (the same list as ⌘. there). */
async function fixProblem(path: string, line: number, col: number) {
  await openFile(path, { line, col });
  const view = await activeEditorReady();
  if (view) await quickFix(view, path);
}

export function ProblemsPanel() {
  const diagnostics = useStore((s) => s.diagnostics);
  const root = useStore((s) => s.root);
  const files = Object.entries(diagnostics).filter(([, l]) => l.length);
  if (!files.length) return <div className="panel-empty muted">No problems in open files.</div>;
  return (
    <div className="problems">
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
                onClick={() => openFile(path, { line: d.line, col: d.col })}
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
