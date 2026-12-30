// Props for a list row that isn't a <button> because it holds other buttons
// or fields: it can be focused, Enter and Space do what a click does, and the
// arrow keys move to the row above or below.
//
//   <div className="scm-row" {...pressable(() => open(c))}>…</div>

import type { KeyboardEvent } from "react";

type Row = Pick<KeyboardEvent<HTMLElement>, "key" | "target" | "currentTarget" | "preventDefault" | "stopPropagation" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey">;

/** `more.expanded` is for rows that open and close; `more.selected` for the one that's current. */
export function pressable(run: () => unknown, more: { expanded?: boolean; selected?: boolean } = {}) {
  return {
    role: "button",
    tabIndex: 0,
    "data-row": "",
    ...(more.expanded === undefined ? {} : { "aria-expanded": more.expanded }),
    ...(more.selected ? { "aria-current": true } : {}),
    onClick: () => void run(),
    onKeyDown: (e: Row) => {
      // A key in one of the row's own buttons is that button's.
      if (e.target !== e.currentTarget || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
      if (e.key === "Enter" || e.key === " ") run();
      else if (more.expanded !== undefined && (e.key === "ArrowRight" || e.key === "ArrowLeft")) {
        if (more.expanded === (e.key === "ArrowLeft")) run();
      } else if (e.key === "ArrowDown" || e.key === "ArrowUp") neighbour(e.currentTarget, e.key === "ArrowDown" ? 1 : -1)?.focus();
      else return;
      e.preventDefault();
      e.stopPropagation();
    },
  };
}

/** The next row on screen in the same view, or the one before. */
function neighbour(row: HTMLElement, step: 1 | -1): HTMLElement | undefined {
  const view = row.closest(".sidebar-view, .panel-view, .tab-view, .preview-drawer") ?? row.parentElement;
  const rows = [...(view?.querySelectorAll<HTMLElement>("[data-row]") ?? [])].filter((r) => r.offsetParent);
  return rows[rows.indexOf(row) + step];
}
