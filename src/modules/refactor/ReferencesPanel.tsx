// The References panel: results of Find All References (and of Go to
// Implementation / Type Definition when there's more than one), grouped by
// file, each with its line and the match highlighted. Click to open.

import { useState } from "react";
import { relativePath } from "../../api";
import { useStore } from "../../store";
import { clearResults, openItem, useReferences, type RefItem } from "../../lsp/locations";
import { keyText } from "../../commands";
import { pressable } from "../../ui/pressable";

function Line({ item }: { item: RefItem }) {
  // Trim the indentation, keeping the highlight in the right place.
  const indent = item.text.length - item.text.trimStart().length;
  const cut = Math.min(indent, item.from);
  const t = item.text.slice(cut);
  const from = item.from - cut;
  const to = item.to - cut;
  return (
    <span className="ref-text">
      {t.slice(0, from)}
      {to > from && <mark>{t.slice(from, to)}</mark>}
      {t.slice(Math.max(from, to))}
    </span>
  );
}

export function ReferencesPanel() {
  const r = useReferences();
  const root = useStore((s) => s.root);
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  if (!r) return <div className="panel-empty muted">Put the cursor on a name and press {keyText("editor.findReferences")} to find its references.</div>;
  return (
    <div className="problems references">
      <div className="ref-title">
        <span>{r.title}</span>
        <button className="icon-btn" title="Clear" onClick={clearResults}>
          ✕
        </button>
      </div>
      {r.files.map(({ path, items }) => {
        const key = `${r.at}:${path}`;
        return (
          <div key={path}>
            <div className="problems-file ref-file" {...pressable(() => setCollapsed((c) => ({ ...c, [key]: !c[key] })), { expanded: !collapsed[key] })}>
              <span className="ref-chevron">{collapsed[key] ? "▸" : "▾"}</span>
              {relativePath(root, path)} <span className="badge">{items.length}</span>
            </div>
            {!collapsed[key] &&
              items.map((item, i) => (
                <div key={i} className="problem ref" {...pressable(() => openItem(path, item))}>
                  <span className="muted ref-line">{item.line}</span>
                  <Line item={item} />
                </div>
              ))}
          </div>
        );
      })}
    </div>
  );
}
