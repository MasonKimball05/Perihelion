// The editor area: one or more editor groups side by side, each a tab bar
// over its tabs' bodies. Splitters between groups resize them; tabs can be
// dragged within a bar, onto another group, or onto a group's right edge to
// split it. (Pointer events, not HTML drag-and-drop, which the webview
// shares with dropping files from Finder.)

import { Fragment, useRef } from "react";
import { registry } from "../moduleApi";
import { update, useStore, type Tab } from "../store";
import type { EditorGroup } from "../editor/groups";
import { resizePair } from "../editor/groups";
import { FileEditor } from "../editor/FileEditor";
import { moveTabTo, moveTabToNewGroup } from "../editor/groupActions";
import { closeTab } from "../workspace";
import { Icon } from "./Icon";
import { FileIcon } from "./FileIcon";
import "./editorGroups.css";
import { keyFor } from "../commands";
import { displayBinding } from "../keys";

const key = (id: string) => displayBinding(keyFor(id));

export function EditorGroups() {
  const groups = useStore((s) => s.groups);
  const activeGroup = useStore((s) => s.activeGroup);
  const row = useRef<HTMLDivElement>(null);
  const multi = groups.length > 1;
  return (
    <div className="editor-groups" ref={row}>
      {groups.map((g, i) => (
        <Fragment key={g.id}>
          {i > 0 && <GroupSplitter left={i - 1} row={row} />}
          <GroupView group={g} focused={g.id === activeGroup} multi={multi} />
        </Fragment>
      ))}
    </div>
  );
}

function GroupView({ group, focused, multi }: { group: EditorGroup; focused: boolean; multi: boolean }) {
  const all = useStore((s) => s.tabs);
  const tabs = group.tabs.map((id) => all.find((t) => t.id === id)).filter((t): t is Tab => !!t);
  return (
    <div
      className={`editor-group ${focused ? "focused" : ""} ${multi ? "multi" : ""}`}
      style={{ flex: `${group.size} 1 0` }}
      data-group-id={group.id}
      // Clicking anywhere in a group (its tabs, its editor) focuses it.
      onPointerDownCapture={() => !focused && update({ activeGroup: group.id })}
    >
      <TabBar group={group} tabs={tabs} />
      <div className="editor-area" data-drop-area={group.id}>
        {tabs.length ? tabs.map((t) => <TabBody key={t.id} tab={t} active={t.id === group.active} focused={focused} />) : <EmptyEditor />}
      </div>
    </div>
  );
}

function TabBar({ group, tabs }: { group: EditorGroup; tabs: Tab[] }) {
  const diagnostics = useStore((s) => s.diagnostics);
  if (!tabs.length) return <div className="tabbar empty" />;
  return (
    <div className="tabbar" role="tablist" data-tabbar={group.id}>
      {tabs.map((t) => {
        const errs = t.kind === "file" ? (diagnostics[t.path] ?? []).filter((d) => d.severity === "error").length : 0;
        const deleted = t.kind === "file" && t.deleted;
        return (
          <div
            key={t.id}
            role="tab"
            data-tab-id={t.id}
            aria-selected={t.id === group.active}
            className={`tab ${t.id === group.active ? "active" : ""} ${errs ? "has-errors" : ""} ${deleted ? "deleted" : ""}`}
            title={t.kind === "file" ? (deleted ? `${t.path} (deleted on disk)` : t.path) : t.title}
            onMouseDown={(e) => {
              if (e.button === 1) closeTab(t.id); // middle-click closes, like a browser
              else if (e.button === 0) update({ active: t.id });
            }}
            onPointerDown={(e) => e.button === 0 && startTabDrag(e, t)}
          >
            {t.kind === "file" && <FileIcon path={t.path} />}
            <span className="tab-title">{t.title}</span>
            <button
              className={`tab-close ${t.kind === "file" && t.dirty ? "dirty" : ""}`}
              title="Close (⌘W)"
              onMouseDown={(e) => e.stopPropagation()}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={() => closeTab(t.id)}
            >
              <span className="dot" />
              <Icon d="M7 7l10 10M17 7L7 17" />
            </button>
          </div>
        );
      })}
    </div>
  );
}

type Drop = { kind: "tab"; group: string; index: number; el: Element } | { kind: "group"; group: string; el: Element } | { kind: "split"; group: string; el: Element };

/** Where a tab dropped at (x, y) would go: before/after a tab, into a group, or a new group. */
function dropAt(x: number, y: number): Drop | null {
  const el = document.elementFromPoint(x, y);
  if (!el) return null;
  const tabEl = el.closest("[data-tab-id]");
  const bar = el.closest("[data-tabbar]");
  if (tabEl && bar) {
    const ids = [...bar.querySelectorAll("[data-tab-id]")].map((n) => n.getAttribute("data-tab-id"));
    const r = tabEl.getBoundingClientRect();
    const index = ids.indexOf(tabEl.getAttribute("data-tab-id")) + (x > r.left + r.width / 2 ? 1 : 0);
    return { kind: "tab", group: bar.getAttribute("data-tabbar")!, index, el: tabEl };
  }
  if (bar) return { kind: "group", group: bar.getAttribute("data-tabbar")!, el: bar };
  const area = el.closest("[data-drop-area]");
  if (area) {
    const r = area.getBoundingClientRect();
    const group = area.getAttribute("data-drop-area")!;
    // The right quarter of an editor splits; the rest drops into that group.
    return x > r.right - r.width / 4 ? { kind: "split", group, el: area } : { kind: "group", group, el: area };
  }
  return null;
}

function startTabDrag(e: React.PointerEvent, tab: Tab) {
  const x0 = e.clientX;
  const y0 = e.clientY;
  let dragging = false;
  let ghost: HTMLDivElement | null = null;
  let marked: Element | null = null;
  const mark = (d: Drop | null) => {
    marked?.classList.remove("drop-before", "drop-after", "drop-into", "drop-split");
    marked = d?.el ?? null;
    if (!d) return;
    if (d.kind === "tab") {
      const ids = [...(d.el.parentElement?.querySelectorAll("[data-tab-id]") ?? [])].map((n) => n.getAttribute("data-tab-id"));
      d.el.classList.add(ids.indexOf(d.el.getAttribute("data-tab-id")) < d.index ? "drop-after" : "drop-before");
    } else d.el.classList.add(d.kind === "split" ? "drop-split" : "drop-into");
  };
  const move = (ev: PointerEvent) => {
    if (!dragging && Math.hypot(ev.clientX - x0, ev.clientY - y0) < 6) return;
    if (!dragging) {
      dragging = true;
      document.body.classList.add("tab-dragging");
      ghost = document.createElement("div");
      ghost.className = "tab-ghost";
      ghost.textContent = tab.title;
      document.body.appendChild(ghost);
    }
    ghost!.style.transform = `translate(${ev.clientX + 10}px, ${ev.clientY + 6}px)`;
    mark(dropAt(ev.clientX, ev.clientY));
  };
  const up = (ev: PointerEvent) => {
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", up);
    if (!dragging) return;
    mark(null);
    ghost?.remove();
    document.body.classList.remove("tab-dragging");
    const d = dropAt(ev.clientX, ev.clientY);
    if (!d) return;
    if (d.kind === "tab") moveTabTo(tab.id, d.group, d.index);
    else if (d.kind === "group") moveTabTo(tab.id, d.group);
    else moveTabToNewGroup(tab.id, d.group);
  };
  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", up);
}

function GroupSplitter({ left, row }: { left: number; row: React.RefObject<HTMLDivElement | null> }) {
  const start = (e: React.PointerEvent) => {
    let last = e.clientX;
    const move = (ev: PointerEvent) => {
      const width = row.current?.clientWidth ?? 1;
      update((s) => {
        const total = s.groups.reduce((n, g) => n + g.size, 0);
        return { groups: resizePair(s.groups, left, ((ev.clientX - last) * total) / width, total * 0.12) };
      });
      last = ev.clientX;
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      document.body.classList.remove("dragging");
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    document.body.classList.add("dragging");
  };
  return <div className="group-splitter" onPointerDown={start} />;
}

function TabBody({ tab, active, focused }: { tab: Tab; active: boolean; focused: boolean }) {
  if (tab.kind === "file") return <FileEditor tab={tab} active={active} focused={focused} />;
  const view = registry.tabViews.get(tab.view);
  if (!view) return active ? <div className="empty-editor">No module provides "{tab.view}".</div> : null;
  const C = view.component;
  return (
    <div className="tab-view" style={{ display: active ? "flex" : "none" }}>
      <C tab={tab} active={active} />
    </div>
  );
}

export function EmptyEditor() {
  // Re-render when you rebind a key, so the hints stay true.
  useStore((s) => s.settings.keybindings);
  return (
    <div className="empty-editor">
      <div className="hints">
        {/* The real bindings (yours if you changed them), in this OS's notation: ⌘P on a Mac, Ctrl+P on Windows. */}
        <div><kbd>{key("palette.files")}</kbd> Go to file</div>
        <div><kbd>{key("palette.commands")}</kbd> All commands</div>
        <div><kbd>{key("view.search")}</kbd> Search in files</div>
        <div><kbd>{key("terminal.toggle")}</kbd> Terminal</div>
      </div>
    </div>
  );
}
