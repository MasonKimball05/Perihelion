// The window layout. Nothing here knows about specific features: it renders
// whatever modules registered (sidebar views, panels, tab views, status items).
//
//  ┌───────────────────────────────────────────────┐
//  │ ●●●  breadcrumb      [ search ⌘P ]        ▢ ▭ │  title bar (drag to move)
//  ├──┬──────────┬─────────────────────────────────┤
//  │  │          │ ╭─ tabs ──────────────────────╮ │
//  │A │ sidebar  │ │ editor / tab view           │ │  the editor "sheet"
//  │c │ view     │ ╰─────────────────────────────╯ │
//  │t │          │ ╭─ panel (terminal, problems)╮  │  the panel "sheet"
//  │  │          │ ╰─────────────────────────────╯ │
//  ├──┴──────────┴─────────────────────────────────┤
//  │ status bar                                    │
//  └───────────────────────────────────────────────┘
//
// The chrome (title bar, activity bar, sidebar, status bar) shares one
// canvas colour; the editor and panel sit on it as raised sheets.

import { useEffect, useRef, useState } from "react";
import { registry } from "../moduleApi";
import { activeTab, update, useStore } from "../store";
import { basename, relativePath } from "../api";
import { EditorGroups } from "./EditorGroups";
import { Palette } from "./Palette";
import { DialogHost } from "./Dialog";
import { Welcome } from "./Welcome";
import { Boundary } from "./Boundary";
import { Icon, ICONS } from "./Icon";
import { keyText, withKey } from "../commands";

export function Shell() {
  const root = useStore((s) => s.root);
  const sidebarVisible = useStore((s) => s.sidebarVisible);
  const panelVisible = useStore((s) => s.panelVisible);
  const tabCount = useStore((s) => s.tabs.length);
  // Saved per folder with the session (session.ts).
  const sideW = useStore((s) => s.layout.sidebarWidth);
  const panelH = useStore((s) => s.layout.panelHeight);
  const setSideW = (f: (w: number) => number) => update((s) => ({ layout: { ...s.layout, sidebarWidth: f(s.layout.sidebarWidth) } }));
  const setPanelH = (f: (h: number) => number) => update((s) => ({ layout: { ...s.layout, panelHeight: f(s.layout.panelHeight) } }));

  return (
    <div className="shell">
      <TitleBar />
      <div className="shell-main">
        <ActivityBar />
        {sidebarVisible && (
          <>
            <aside className="sidebar" style={{ width: sideW }}>
              <SidebarContent />
            </aside>
            <Splitter dir="x" onDrag={(d) => setSideW((w) => clamp(w + d, 160, 700))} />
          </>
        )}
        <section className="workbench">
          <div className="sheet editor-sheet">
            {root || tabCount ? (
              <EditorGroups />
            ) : (
              <>
                <div className="tabbar empty" />
                <div className="editor-area">
                  <Welcome />
                </div>
              </>
            )}
          </div>
          {panelVisible && (
            <>
              <Splitter dir="y" onDrag={(d) => setPanelH((h) => clamp(h - d, 80, 900))} />
              <div className="sheet panel" style={{ height: panelH }}>
                <PanelContent />
              </div>
            </>
          )}
        </section>
        {registry.sidePanes.map((p) => (
          <Boundary key={p.id} name="This side view">
            <p.component />
          </Boundary>
        ))}
      </div>
      <StatusBar />
      <Palette />
      <DialogHost />
      <Toast />
    </div>
  );
}

/** The window's own title bar (macOS draws only the traffic lights over it). */
function TitleBar() {
  const root = useStore((s) => s.root);
  const tab = useStore((s) => activeTab(s));
  const sidebarVisible = useStore((s) => s.sidebarVisible);
  const panelVisible = useStore((s) => s.panelVisible);
  const crumbs = root ? [basename(root)] : [];
  if (tab?.kind === "file") crumbs.push(...relativePath(root, tab.path).split("/").slice(root && tab.path.startsWith(root) ? 0 : -1));
  else if (tab) crumbs.push(tab.title);
  return (
    <header className="titlebar" data-tauri-drag-region>
      <nav className="crumbs" data-tauri-drag-region aria-label="Location">
        {crumbs.map((c, i) => (
          <span key={i} className={i === crumbs.length - 1 ? "crumb current" : "crumb"} data-tauri-drag-region>
            {c}
          </span>
        ))}
      </nav>
      <button className="command-pill" onClick={() => update({ palette: { mode: "files" } })} title="Go to a file, or type > for commands">
        <Icon d={ICONS.search} size={14} />
        <span>{root ? `Search ${basename(root)}` : "Search"}</span>
        <kbd>{keyText("palette.files")}</kbd>
      </button>
      <div className="title-actions" data-tauri-drag-region>
        <button
          className={`icon-btn ${sidebarVisible ? "on" : ""}`}
          title={withKey("Toggle sidebar", "view.toggleSidebar")}
          onClick={() => update((s) => ({ sidebarVisible: !s.sidebarVisible }))}
        >
          <Icon d={ICONS.sidebar} size={16} />
        </button>
        <button
          className={`icon-btn ${panelVisible ? "on" : ""}`}
          title={withKey("Toggle terminal", "terminal.toggle")}
          onClick={() => update((s) => ({ panelVisible: !s.panelVisible }))}
        >
          <Icon d={ICONS.panel} size={16} />
        </button>
      </div>
    </header>
  );
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

function Splitter({ dir, onDrag }: { dir: "x" | "y"; onDrag: (delta: number) => void }) {
  const last = useRef(0);
  const start = (e: React.PointerEvent) => {
    last.current = dir === "x" ? e.clientX : e.clientY;
    const move = (ev: PointerEvent) => {
      const p = dir === "x" ? ev.clientX : ev.clientY;
      onDrag(p - last.current);
      last.current = p;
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
  return <div className={`splitter splitter-${dir}`} onPointerDown={start} />;
}

function ActivityBar() {
  const sidebar = useStore((s) => s.sidebar);
  const visible = useStore((s) => s.sidebarVisible);
  return (
    <nav className="activity">
      {registry.sidebar.map((v) => (
        <button
          key={v.id}
          className={visible && sidebar === v.id ? "active" : ""}
          title={v.title}
          onClick={() => update((s) => (s.sidebar === v.id && s.sidebarVisible ? { sidebarVisible: false } : { sidebar: v.id, sidebarVisible: true }))}
        >
          <Icon d={v.icon} />
          {v.badge && <v.badge />}
        </button>
      ))}
    </nav>
  );
}

function SidebarContent() {
  const id = useStore((s) => s.sidebar);
  // Every view stays mounted (just hidden) so it keeps its state, e.g. search results.
  return (
    <>
      {registry.sidebar.map((v) => (
        <div key={v.id} className="sidebar-view" style={{ display: v.id === id ? "flex" : "none" }}>
          <div className="sidebar-title">{v.title}</div>
          <Boundary name={v.title}>
            <v.component />
          </Boundary>
        </div>
      ))}
    </>
  );
}

function PanelContent() {
  const id = useStore((s) => s.panel);
  const problems = useStore((s) => Object.values(s.diagnostics).reduce((n, l) => n + l.length, 0));
  return (
    <>
      <div className="panel-tabs">
        {registry.panels.map((p) => (
          <button key={p.id} className={p.id === id ? "active" : ""} onClick={() => update({ panel: p.id })}>
            {p.title}
            {p.id === "problems" && problems > 0 && <span className="badge">{problems}</span>}
          </button>
        ))}
        <div className="spacer" />
        <button className="icon-btn" title="Close panel" onClick={() => update({ panelVisible: false })}>
          <Icon d="M6 6l12 12M18 6L6 18" />
        </button>
      </div>
      {registry.panels.map((p) => (
        <div key={p.id} className="panel-view" style={{ display: p.id === id ? "flex" : "none" }}>
          <Boundary name={p.title}>
            <p.component />
          </Boundary>
        </div>
      ))}
    </>
  );
}

function StatusBar() {
  return (
    <footer className="statusbar">
      {(["left", "right"] as const).map((side) => (
        <div key={side} className={`status-${side}`}>
          {registry.status
            .filter((s) => s.align === side)
            .map((s) => (
              <Boundary key={s.id} name="Part of this bar" small>
                <s.component />
              </Boundary>
            ))}
        </div>
      ))}
    </footer>
  );
}

function Toast() {
  const t = useStore((s) => s.toast);
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    if (!t) return;
    setVisible(true);
    // Toasts with a button stay long enough to read and decide.
    const h = setTimeout(() => setVisible(false), t.action ? 12000 : t.tone === "error" ? 6000 : 2500);
    return () => clearTimeout(h);
  }, [t]);
  if (!t) return null;
  return (
    <div className={`toast ${t.tone} ${visible ? "show" : ""} ${t.action ? "has-action" : ""}`} role="status">
      <span>{t.text}</span>
      {t.action && (
        <>
          <button
            className="toast-action"
            onClick={() => {
              setVisible(false);
              t.action!.run();
            }}
          >
            {t.action.label}
          </button>
          <button className="icon-btn toast-dismiss" title="Dismiss" onClick={() => setVisible(false)}>
            <Icon d="M7 7l10 10M17 7L7 17" size={14} />
          </button>
        </>
      )}
    </div>
  );
}
