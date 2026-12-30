// The outline under the explorer: what's in the active file, with the part
// the cursor is in marked. Click to go there. The title folds it away.

import { useEffect, useRef, useState } from "react";
import { revealPosition } from "../../editor/registry";
import { flatten, symbolAt } from "../../editor/symbols";
import { useSymbols } from "../../lsp/useSymbols";
import { useStore } from "../../store";
import { Icon, ICONS } from "../../ui/Icon";
import { KIND_LABEL, KIND_LETTER } from "./kinds";
import "./symbols.css";
import { pressable } from "../../ui/pressable";

const KEY = "perihelion.outline";
const remembered = () => {
  try {
    return localStorage.getItem(KEY) !== "closed";
  } catch {
    return true;
  }
};

export function Outline() {
  const [open, setOpen] = useState(remembered);
  const tab = useStore((s) => s.active);
  const path = useStore((s) => {
    const t = s.tabs.find((x) => x.id === s.active);
    return t?.kind === "file" ? t.path : null;
  });
  const line = useStore((s) => s.cursor?.line ?? 0);
  const symbols = useSymbols(path, open);
  const here = symbolAt(symbols, line);
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    list.current?.querySelector(".selected")?.scrollIntoView({ block: "nearest" });
  }, [here]);

  const toggle = () => {
    setOpen(!open);
    try {
      localStorage.setItem(KEY, open ? "closed" : "open");
    } catch {
      /* not critical */
    }
  };
  return (
    <div className={`outline-view ${open ? "open" : ""}`}>
      <button className="outline-title" aria-expanded={open} onClick={toggle}>
        <span className={`twisty ${open ? "open" : ""}`}>
          <Icon d={ICONS.chevron} size={12} />
        </span>
        Outline
      </button>
      {open && (
        <div className="outline-list" ref={list}>
          {flatten(symbols).map(({ symbol: s, inside }, i) => (
            <div
              key={i}
              className={`tree-row ${s === here ? "selected" : ""}`}
              style={{ paddingLeft: 10 + inside.length * 12 }}
              title={`${KIND_LABEL[s.kind]} ${s.name}, line ${s.line}`}
              {...pressable(() => tab && revealPosition(tab, { line: s.line, col: s.col }), { selected: s === here })}
            >
              <span className={`symbol-kind ${s.kind}`}>{KIND_LETTER[s.kind]}</span>
              <span className="tree-name">{s.name}</span>
            </div>
          ))}
          {!symbols.length && <div className="outline-empty muted">{path ? "Nothing to list in this file." : "Open a file to see what's in it."}</div>}
        </div>
      )}
    </div>
  );
}
