// The editor area: one or more editor groups side by side, each a tab bar
// over its tabs' bodies. Splitters between groups resize them; tabs can be
// dragged within a bar, onto another group, or onto a group's right edge to
// split it. (Pointer events, not HTML drag-and-drop, which the webview
// shares with dropping files from Finder.)

import { Fragment, useEffect, useRef, useState } from "react";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { relativePath } from "../api";
import { isWindows } from "../platform";
import { compareItems } from "../modules/compare/open";
import { tabsToClose, type CloseWhich } from "./tabMenu";
import { registry } from "../moduleApi";
import { toast, update, useStore, type Tab } from "../store";
import type { EditorGroup } from "../editor/groups";
import { resizePair } from "../editor/groups";
import { ImageView } from "../editor/ImageView";
import { isImage } from "../editor/imageFiles";
import { FileEditor } from "../editor/FileEditor";
import { moveTabTo, moveTabToNewGroup } from "../editor/groupActions";
import { closeTab, keepTab, pinTab } from "../workspace";
import { Boundary } from "./Boundary";
import { Icon, ICONS } from "./Icon";
import { FileIcon } from "./FileIcon";
import { Breadcrumbs } from "./Breadcrumbs";
import "./editorGroups.css";
import { allCommands, keyText, runCommand, withKey } from "../commands";
import { isUntitled, pathOnDisk } from "../editor/untitled";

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
  const breadcrumbs = useStore((s) => s.settings.breadcrumbs);
  const front = tabs.find((t) => t.id === group.active);
  return (
    <div
      className={`editor-group ${focused ? "focused" : ""} ${multi ? "multi" : ""}`}
      style={{ flex: `${group.size} 1 0` }}
      data-group-id={group.id}
      // Clicking anywhere in a group (its tabs, its editor) focuses it.
      onPointerDownCapture={() => !focused && update({ activeGroup: group.id })}
    >
      <TabBar group={group} tabs={tabs} />
      {breadcrumbs && front?.kind === "file" && !isUntitled(front.path) && (
        <Boundary key={front.id} name="The path" small>
          <Breadcrumbs tab={front} />
        </Boundary>
      )}
      <div className="editor-area" data-drop-area={group.id}>
        {tabs.length ? tabs.map((t) => (
          <Boundary key={t.id} name={t.title} hidden={t.id !== group.active}>
            <TabBody tab={t} active={t.id === group.active} focused={focused} />
          </Boundary>
        )) : <EmptyEditor />}
      </div>
    </div>
  );
}

function TabBar({ group, tabs }: { group: EditorGroup; tabs: Tab[] }) {
  const diagnostics = useStore((s) => s.diagnostics);
  const [menu, setMenu] = useState<{ x: number; y: number; tab: Tab } | null>(null);
  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && close();
    window.addEventListener("mousedown", close);
    window.addEventListener("keydown", onKey);
    window.addEventListener("blur", close);
    return () => {
      window.removeEventListener("mousedown", close);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("blur", close);
    };
  }, [menu]);
  if (!tabs.length) return <div className="tabbar empty" />;
  return (
    <div className="tabbar" role="tablist" data-tabbar={group.id}>
      {menu && <TabMenu x={menu.x} y={menu.y} tab={menu.tab} group={group} tabs={tabs} onClose={() => setMenu(null)} />}
      {tabs.map((t) => {
        const errs = t.kind === "file" ? (diagnostics[t.path] ?? []).filter((d) => d.severity === "error").length : 0;
        const deleted = t.kind === "file" && t.deleted;
        const preview = t.kind === "file" && t.preview;
        return (
          <div
            key={t.id}
            role="tab"
            data-tab-id={t.id}
            aria-selected={t.id === group.active}
            className={`tab ${t.id === group.active ? "active" : ""} ${errs ? "has-errors" : ""} ${deleted ? "deleted" : ""} ${preview ? "preview" : ""} ${t.pinned ? "pinned" : ""}`}
            title={t.kind === "file" ? (isUntitled(t.path) ? `${t.title} (not saved yet)` : deleted ? `${t.path} (deleted on disk)` : t.path) : t.title}
            onMouseDown={(e) => {
              if (e.button === 1) void (!t.pinned && closeTab(t.id)); // middle-click closes, like a browser
              else if (e.button === 0) update({ active: t.id });
            }}
            onDoubleClick={() => keepTab(t.id)}
            onPointerDown={(e) => e.button === 0 && startTabDrag(e, t)}
            onContextMenu={(e) => {
              e.preventDefault();
              setMenu({ x: e.clientX, y: e.clientY, tab: t });
            }}
          >
            {t.kind === "file" && <FileIcon path={t.path} />}
            <span className="tab-title">{t.title}</span>
            <button
              className={`tab-close ${t.kind === "file" && t.dirty ? "dirty" : ""}`}
              title={t.pinned ? withKey("Unpin", "tab.pin") : withKey("Close", "tab.close")}
              onMouseDown={(e) => e.stopPropagation()}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={() => (t.pinned ? pinTab(t.id) : closeTab(t.id))}
            >
              <span className="dot" />
              <Icon d={t.pinned ? ICONS.pin : "M7 7l10 10M17 7L7 17"} />
            </button>
          </div>
        );
      })}
      <EditorActions tab={tabs.find((t) => t.id === group.active)} />
    </div>
  );
}

/** The active tab's buttons (registerEditorAction), pinned to the right end of the bar. */
function EditorActions({ tab }: { tab: Tab | undefined }) {
  useStore((s) => s.settings.keybindings); // the tooltips show your keys
  const actions = tab ? registry.editorActions.filter((a) => a.when(tab)) : [];
  if (!actions.length) return null;
  return (
    <div className="editor-actions">
      {actions.map((a) => {
        const title = allCommands().find((c) => c.id === a.command)?.title ?? a.command;
        return (
          <button
            key={a.id}
            className="icon-btn"
            title={withKey(title, a.command)}
            onClick={() => runCommand(a.command).catch((e) => toast(String(e), "error"))}
          >
            <Icon d={a.icon} size={16} />
          </button>
        );
      })}
    </div>
  );
}

/** A tab's right-click menu: closing groups of tabs, its path, and where it lives. */
function TabMenu({ x, y, tab, group, tabs, onClose }: { x: number; y: number; tab: Tab; group: EditorGroup; tabs: Tab[]; onClose: () => void }) {
  const root = useStore((s) => s.root);
  const order = tabs.map((t) => t.id);
  const dirty = (id: string) => tabs.some((t) => t.id === id && t.kind === "file" && t.dirty);
  const pinned = (id: string) => tabs.some((t) => t.id === id && t.pinned);
  const closeMany = async (which: CloseWhich) => {
    // One at a time: each may ask about unsaved changes, and Cancel stops the rest.
    for (const id of tabsToClose(order, tab.id, which, dirty, pinned)) if (!(await closeTab(id))) return;
  };
  const right = tabsToClose(order, tab.id, "right", dirty, pinned).length;
  const others = tabsToClose(order, tab.id, "others", dirty, pinned).length;
  const left = tabsToClose(order, tab.id, "left", dirty, pinned).length;
  const file = pathOnDisk(tab);
  type MenuItem = [string, () => unknown, boolean?] | "-";
  const items: MenuItem[] = [
    ...(tab.kind === "file" && tab.preview ? ([["Keep Open", () => keepTab(tab.id)]] as MenuItem[]) : []),
    [tab.pinned ? "Unpin" : "Pin", () => pinTab(tab.id)],
    ["Close", () => closeTab(tab.id)],
    ["Close Others", () => closeMany("others"), others > 0],
    ["Close to the Left", () => closeMany("left"), left > 0],
    ["Close to the Right", () => closeMany("right"), right > 0],
    ["Close Saved", () => closeMany("saved"), tabs.some((t) => !dirty(t.id) && !t.pinned)],
    ["Close All", () => closeMany("all")],
    "-",
    ["Split Right", () => moveTabToNewGroup(tab.id, group.id), tabs.length > 1],
    ...(file
      ? ([
          "-",
          ["Copy Path", () => navigator.clipboard.writeText(file)],
          ["Copy Relative Path", () => navigator.clipboard.writeText(relativePath(root, file))],
          ...compareItems(file),
          [isWindows ? "Reveal in File Explorer" : "Reveal in Finder", () => revealItemInDir(file)],
        ] as MenuItem[])
      : []),
  ];
  // Keep it on screen near the right and bottom edges.
  const style = { left: Math.min(x, innerWidth - 230), top: Math.min(y, innerHeight - items.length * 30 - 20) };
  return (
    <div className="context-menu" role="menu" style={style} onMouseDown={(e) => e.stopPropagation()}>
      {items.map((it, i) =>
        it === "-" ? (
          <div key={i} className="context-sep" role="separator" />
        ) : (
          <button
            key={it[0]}
            role="menuitem"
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
  if (tab.kind === "file" && isImage(tab.path)) return <ImageView path={tab.path} active={active} />;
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
        <div><kbd>{keyText("palette.files")}</kbd> Go to file</div>
        <div><kbd>{keyText("palette.commands")}</kbd> All commands</div>
        <div><kbd>{keyText("view.search")}</kbd> Search in files</div>
        <div><kbd>{keyText("terminal.toggle")}</kbd> Terminal</div>
      </div>
    </div>
  );
}
