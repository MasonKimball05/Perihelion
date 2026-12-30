// Claude's review of the changes, under the commit box. Click a finding to
// go to its line.

import { basename } from "../../api";
import { plural } from "../../lsp/edits";
import { useStore } from "../../store";
import { unsavedNames } from "../../unsaved";
import { openFile } from "../../workspace";
import { Icon } from "../../ui/Icon";
import { dismissReview, useReview } from "./review";
import type { Finding } from "./reviewFindings";

const WORD = { bug: "Bug", risk: "Risk", note: "Note" };

export function ReviewBox({ top }: { top: string }) {
  const r = useReview();
  const unsaved = useStore((s) => unsavedNames(s.tabs).length);
  if (!r || r.top !== top) return null;
  const what = r.staged ? "the staged changes" : "your changes";
  const title = r.running ? `Reviewing ${what}…` : r.error ? "The review didn't finish" : r.findings.length ? `${plural(r.findings.length, "finding")} in ${what}` : r.clean ? `No problems found in ${what}` : "Claude's review";
  return (
    <section className="scm-review" aria-label="Review">
      <div className="scm-review-head">
        <b role="status">{title}</b>
        <button className="icon-btn" title={r.running ? "Stop the review" : "Close the review"} onClick={dismissReview}>
          <Icon d="M6 6l12 12M18 6L6 18" size={13} />
        </button>
      </div>
      {r.running && r.status && <div className="muted">{r.status}</div>}
      {r.error && <div className="error-text">{r.error}</div>}
      {unsaved > 0 && <div className="muted">Unsaved edits aren't part of the review.</div>}
      {r.findings.map((f, i) => (
        <Row key={i} f={f} top={top} />
      ))}
      {!r.running && !r.error && !r.findings.length && !r.clean && <div className="scm-review-text">{r.text || "Claude didn't answer."}</div>}
    </section>
  );
}

function Row({ f, top }: { f: Finding; top: string }) {
  const body = (
    <>
      <span className={`scm-review-kind ${f.severity}`}>{WORD[f.severity]}</span> {f.text}
      {f.path && <span className="scm-review-at">{`${basename(f.path)}${f.line ? `:${f.line}` : ""}`}</span>}
    </>
  );
  // Only a path inside the repository opens.
  if (!f.path || f.path.startsWith("/") || f.path.split(/[\\/]/).includes("..")) return <div className="scm-review-row">{body}</div>;
  return (
    <button className="scm-review-row" title={`Go to ${f.path}`} onClick={() => void openFile(`${top}/${f.path}`, f.line ? { line: f.line } : undefined)}>
      {body}
    </button>
  );
}
