// Dragging a file or folder in the tree onto another folder. Pointer events
// rather than HTML drag and drop, as with tabs (ui/EditorGroups.tsx).

import { dirname } from "../../api";
import { canMoveInto } from "../../editor/movedPath";

const OPEN_AFTER_MS = 700;

interface Handlers {
  root: string;
  onDrop: (dir: string) => void;
  /** Held over a closed folder for a moment. */
  onHover: (dir: string) => void;
}

/** The folder a drop here goes into, and the part of the tree that shows it. */
function folderAt(x: number, y: number, root: string): { dir: string; el: Element } | null {
  const at = document.elementFromPoint(x, y);
  const tree = at?.closest(".explorer .tree");
  if (!at || !tree) return null;
  const row = at.closest<HTMLElement>("[data-path]");
  if (!row) return { dir: root, el: tree };
  const path = row.dataset.path!;
  if (row.dataset.dir !== undefined) return { dir: path, el: row };
  const dir = dirname(path); // over a file: the folder it's in
  return { dir, el: tree.querySelector(`[data-path="${CSS.escape(dir)}"]`) ?? tree };
}

export function startTreeDrag(e: React.PointerEvent, path: string, name: string, { root, onDrop, onHover }: Handlers) {
  if (e.button !== 0) return;
  const { clientX: x0, clientY: y0 } = e;
  let ghost: HTMLDivElement | null = null;
  let marked: Element | null = null;
  let over: string | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const target = (ev: PointerEvent) => {
    const f = folderAt(ev.clientX, ev.clientY, root);
    return f && canMoveInto(path, f.dir) ? f : null;
  };
  const move = (ev: PointerEvent) => {
    if (!ghost) {
      if (Math.hypot(ev.clientX - x0, ev.clientY - y0) < 6) return;
      document.body.classList.add("tab-dragging");
      ghost = document.createElement("div");
      ghost.className = "tab-ghost";
      ghost.textContent = name;
      document.body.appendChild(ghost);
    }
    ghost.style.transform = `translate(${ev.clientX + 10}px, ${ev.clientY + 6}px)`;
    const f = target(ev);
    marked?.classList.remove("drop-into");
    marked = f?.el ?? null;
    marked?.classList.add("drop-into");
    if ((f?.dir ?? null) === over) return;
    over = f?.dir ?? null;
    clearTimeout(timer);
    if (over && over !== root) timer = setTimeout(onHover, OPEN_AFTER_MS, over);
  };
  const stop = () => {
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", up);
    window.removeEventListener("pointercancel", stop);
    window.removeEventListener("keydown", key, true);
    clearTimeout(timer);
    marked?.classList.remove("drop-into");
    ghost?.remove();
    document.body.classList.remove("tab-dragging");
  };
  const up = (ev: PointerEvent) => {
    const dragged = !!ghost;
    const f = dragged ? target(ev) : null;
    stop();
    if (!dragged) return;
    // Letting go over the same row counts as a click on it, which would open it.
    const swallow = (c: MouseEvent) => c.stopPropagation();
    window.addEventListener("click", swallow, { capture: true, once: true });
    setTimeout(() => window.removeEventListener("click", swallow, true), 0);
    if (f) onDrop(f.dir);
  };
  const key = (k: KeyboardEvent) => {
    if (!ghost || k.key !== "Escape") return;
    k.preventDefault();
    k.stopPropagation();
    stop();
  };
  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", up);
  window.addEventListener("pointercancel", stop);
  window.addEventListener("keydown", key, true);
}
