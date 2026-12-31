// A right-click menu: kept inside the window, and closed by a click anywhere
// else, Escape, or leaving the window.

import { useEffect, useLayoutEffect, useRef, useState } from "react";

/** A label and what it does, whether it can be used now, and whether it's one to be careful with. Or a line. */
export type MenuItem = [label: string, run: () => unknown, enabled?: boolean, danger?: boolean] | "-";

export function ContextMenu({ x, y, items, onClose }: { x: number; y: number; items: MenuItem[]; onClose: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState({ left: x, top: y });
  useLayoutEffect(() => {
    const r = box.current!.getBoundingClientRect();
    setAt({ left: Math.max(4, Math.min(x, innerWidth - r.width - 4)), top: Math.max(4, Math.min(y, innerHeight - r.height - 4)) });
  }, [x, y, items.length]);

  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const outside = (e: Event) => !box.current?.contains(e.target as Node) && close.current();
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      close.current();
    };
    const away = () => close.current();
    window.addEventListener("pointerdown", outside, true);
    window.addEventListener("keydown", key, true);
    window.addEventListener("blur", away);
    return () => {
      window.removeEventListener("pointerdown", outside, true);
      window.removeEventListener("keydown", key, true);
      window.removeEventListener("blur", away);
    };
  }, []);

  return (
    <div className="context-menu" role="menu" ref={box} style={at} onClick={(e) => e.stopPropagation()} onContextMenu={(e) => e.preventDefault()}>
      {items.map((it, i) =>
        it === "-" ? (
          <div key={i} className="context-sep" role="separator" />
        ) : (
          <button
            key={it[0]}
            role="menuitem"
            className={it[3] ? "danger" : ""}
            disabled={it[2] === false}
            onClick={() => {
              onClose();
              void it[1]();
            }}
          >
            {it[0]}
          </button>
        ),
      )}
    </div>
  );
}
