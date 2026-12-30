// The Preview pane, docked right of the editor. The page itself isn't in
// this DOM: it's a native child webview (src-tauri/src/preview.rs) that we
// keep positioned over `.preview-viewport`. A native view always draws on
// top of the page, so it's hidden while the palette or a dialog is open and
// while the splitter is dragged.

import { useEffect, useRef, useState } from "react";
import { basename } from "../../api";
import { useStore } from "../../store";
import { Icon, ICONS } from "../../ui/Icon";
import { bridge, preview, setPreview, subscribePreview, usePreview, type ConsoleEntry, type PreviewState } from "./state";
import { DEVICE_WIDTH, type Device } from "./url";
import { closePreview, navigate, openCandidate, reload, setPicking, viewport } from "./controller";
import { openUrl } from "@tauri-apps/plugin-opener";
import "./preview.css";
import { keyText, withKey } from "../../commands";
import { pressable } from "../../ui/pressable";

const PATHS = {
  back: "M15 18l-6-6 6-6",
  forward: "M9 6l6 6-6 6",
  pick: "M12 19a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM12 2v5M12 17v5M2 12h5M17 12h5",
  desktop: "M3 5h18v11H3zM8 20h8M12 16v4",
  tablet: "M6 3h12a1 1 0 0 1 1 1v16a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1zM11 18h2",
  phone: "M8 3h8a1 1 0 0 1 1 1v16a1 1 0 0 1-1 1H8a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1zM11 18h2",
  bolt: "M13 3L5 13h6l-1 8 8-10h-6z",
  console: "M4 6l5 5-5 5M11 17h9",
  devtools: "M14.7 6.3a4 4 0 0 0-5.4 5.4L4 17l3 3 5.3-5.3a4 4 0 0 0 5.4-5.4l-2.5 2.5-2.4-.6-.6-2.4z",
  external: "M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5",
  close: "M6 6l12 12M18 6L6 18",
  globe: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM3 12h18M12 3c2.5 2.6 3.8 5.6 3.8 9s-1.3 6.4-3.8 9M12 3C9.5 5.6 8.2 8.6 8.2 12s1.3 6.4 3.8 9",
  matches: "M4 6h16M4 12h16M4 18h10",
};

export function PreviewIcon({ name, size = 15 }: { name: keyof typeof PATHS; size?: number }) {
  return <Icon d={PATHS[name]} size={size} />;
}

export function PreviewPane() {
  const open = usePreview((s) => s.open);
  return open ? <Pane /> : null;
}

const MIN_W = 320;

function Pane() {
  const [width, setWidth] = useState(() => {
    try {
      return Number(localStorage.getItem("perihelion.preview.width")) || 560;
    } catch {
      return 560;
    }
  });
  const dragging = useRef(false);
  const vp = useRef<HTMLDivElement>(null);
  const s = usePreview((x) => x);

  // Keep the native webview over the viewport box.
  useEffect(() => {
    let last = "";
    let raf = 0;
    const check = () => {
      raf = 0;
      const el = vp.current;
      if (!el) return;
      const r = el.getBoundingClientRect();
      const rect = { x: Math.round(r.left), y: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height) };
      viewport.rect = rect;
      const st = preview();
      if (!st.created) {
        last = "";
        return;
      }
      const overlay = !!document.querySelector(".palette-backdrop, .dialog-backdrop");
      const visible = !overlay && !dragging.current && rect.width > 20 && rect.height > 20;
      const key = JSON.stringify([rect, visible]);
      if (key === last) return;
      last = key;
      bridge.bounds(rect, visible).catch(() => {});
    };
    const schedule = () => {
      if (!raf) raf = requestAnimationFrame(check);
    };
    const ro = new ResizeObserver(schedule);
    ro.observe(vp.current!);
    ro.observe(document.body);
    // The palette and dialogs are added to the DOM; hide the page as soon as one appears.
    const mo = new MutationObserver(schedule);
    mo.observe(document.body, { childList: true, subtree: true });
    const unsub = subscribePreview(schedule);
    const poll = setInterval(schedule, 400); // e.g. the sidebar resized without anything else changing
    window.addEventListener("resize", schedule);
    schedule();
    return () => {
      ro.disconnect();
      mo.disconnect();
      unsub();
      clearInterval(poll);
      window.removeEventListener("resize", schedule);
      cancelAnimationFrame(raf);
      viewport.rect = null;
    };
  }, []);

  const startDrag = (e: React.PointerEvent) => {
    let x = e.clientX;
    dragging.current = true;
    setPreview({}); // re-check bounds: hidden while dragging, or the webview would swallow the pointer
    const move = (ev: PointerEvent) => {
      const dx = ev.clientX - x;
      x = ev.clientX;
      setWidth((w) => Math.min(Math.max(MIN_W, w - dx), window.innerWidth - 360));
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      document.body.classList.remove("dragging");
      dragging.current = false;
      setPreview({});
      setWidth((w) => {
        try {
          localStorage.setItem("perihelion.preview.width", String(w));
        } catch {
          /* fine */
        }
        return w;
      });
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    document.body.classList.add("dragging");
  };

  const deviceWidth = DEVICE_WIDTH[s.device];
  return (
    <>
      <div className="splitter splitter-x" onPointerDown={startDrag} />
      <aside className="sheet preview-pane" style={{ width }}>
        <Toolbar s={s} />
        <div className={`preview-stage ${deviceWidth ? "framed" : ""}`}>
          <div className="preview-viewport" ref={vp} style={deviceWidth ? { width: deviceWidth } : undefined}>
            <Placeholder s={s} />
          </div>
        </div>
        {s.drawer && <Drawer s={s} />}
      </aside>
    </>
  );
}

function Toolbar({ s }: { s: PreviewState }) {
  const [text, setText] = useState(s.url);
  const input = useRef<HTMLInputElement>(null);
  const editing = useRef(false);
  useEffect(() => {
    if (!editing.current) setText(s.url);
  }, [s.url]);
  useEffect(() => {
    if (s.focusAddress) requestAnimationFrame(() => input.current?.select());
  }, [s.focusAddress]);
  const device = (d: Device, title: string) => (
    <button className={`icon-btn ${s.device === d ? "on" : ""}`} title={title} onClick={() => setPreview({ device: d })}>
      <PreviewIcon name={d} size={14} />
    </button>
  );
  const ready = s.created;
  return (
    <div className="preview-toolbar">
      <button className="icon-btn" title="Back" disabled={!ready} onClick={() => bridge.control("back")}>
        <PreviewIcon name="back" />
      </button>
      <button className="icon-btn" title="Forward" disabled={!ready} onClick={() => bridge.control("forward")}>
        <PreviewIcon name="forward" />
      </button>
      <button className={`icon-btn ${s.loading ? "spinning" : ""}`} title="Reload" disabled={!s.url} onClick={reload}>
        <Icon d={ICONS.refresh} size={14} />
      </button>
      <form
        className="preview-address"
        onSubmit={(e) => {
          e.preventDefault();
          editing.current = false;
          navigate(text);
          input.current?.blur();
        }}
      >
        <input
          ref={input}
          value={text}
          spellCheck={false}
          placeholder="127.0.0.1:8000"
          onFocus={() => (editing.current = true)}
          onBlur={() => {
            editing.current = false;
            setText(preview().url);
          }}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape") input.current?.blur();
          }}
        />
        {s.waiting && <span className="preview-pill">waiting for server…</span>}
      </form>
      <button className={`icon-btn ${s.picking ? "on accent" : ""}`} title={withKey("Select an element to locate in code", "preview.pick")} disabled={!ready} onClick={() => setPicking(!s.picking)}>
        <PreviewIcon name="pick" />
      </button>
      <span className="preview-group">
        {device("desktop", "Desktop (fill the pane)")}
        {device("tablet", "Tablet (820 px)")}
        {device("phone", "Phone (390 px)")}
      </span>
      <button
        className={`icon-btn ${s.autoReload ? "on" : ""}`}
        title={s.autoReload ? "Reload on save: on (CSS swaps in place)" : "Reload on save: off"}
        onClick={() => setPreview((x) => ({ autoReload: !x.autoReload }))}
      >
        <PreviewIcon name="bolt" size={14} />
      </button>
      <button
        className={`icon-btn preview-console-btn ${s.drawer ? "on" : ""}`}
        title="Console and matches"
        onClick={() => setPreview((x) => ({ drawer: x.drawer ? null : x.matches && !x.console.length ? "matches" : "console", unseenErrors: 0 }))}
      >
        <PreviewIcon name="console" size={14} />
        {s.unseenErrors > 0 && <span className="preview-badge">{s.unseenErrors}</span>}
      </button>
      <button className="icon-btn" title="Open the Web Inspector" disabled={!ready} onClick={() => bridge.control("devtools")}>
        <PreviewIcon name="devtools" size={14} />
      </button>
      <button className="icon-btn" title="Open in your browser" disabled={!s.url} onClick={() => openUrl(s.url)}>
        <PreviewIcon name="external" size={14} />
      </button>
      <button className="icon-btn" title={withKey("Close the preview", "preview.toggle")} onClick={closePreview}>
        <PreviewIcon name="close" size={14} />
      </button>
    </div>
  );
}

function Placeholder({ s }: { s: PreviewState }) {
  if (s.created) return null;
  if (s.waiting) {
    return (
      <div className="preview-empty">
        <div className="preview-spinner" />
        <div>
          Waiting for <code>{s.waiting}</code>
        </div>
        <div className="muted">Start your dev server ({keyText("run.run")} runs the selected run configuration). The page opens as soon as it answers.</div>
      </div>
    );
  }
  return (
    <div className="preview-empty">
      <PreviewIcon name="globe" size={28} />
      <div>Preview a local dev server</div>
      <div className="muted">Type an address above (e.g. 8000 or localhost:5173), or run your server: Perihelion picks up the address it prints.</div>
      {s.suggested && (
        <button className="primary" onClick={() => navigate(s.suggested!)}>
          Open {s.suggested}
        </button>
      )}
    </div>
  );
}

function Drawer({ s }: { s: PreviewState }) {
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (s.drawer === "console" && list.current) list.current.scrollTop = list.current.scrollHeight;
  }, [s.drawer, s.console.length]);
  const tab = (id: "console" | "matches", label: string) => (
    <button className={`preview-drawer-tab ${s.drawer === id ? "active" : ""}`} onClick={() => setPreview({ drawer: id, unseenErrors: id === "console" ? 0 : s.unseenErrors })}>
      {label}
    </button>
  );
  return (
    <div className="preview-drawer">
      <div className="preview-drawer-tabs">
        {tab("console", `Console${s.console.length ? ` (${s.console.length})` : ""}`)}
        {tab("matches", `Matches${s.matches ? ` (${s.matches.candidates.length})` : ""}`)}
        <span className="spacer" />
        {s.drawer === "console" && (
          <button className="link" onClick={() => setPreview({ console: [], unseenErrors: 0 })}>
            Clear
          </button>
        )}
        <button className="icon-btn" title="Hide" onClick={() => setPreview({ drawer: null })}>
          <PreviewIcon name="close" size={12} />
        </button>
      </div>
      <div className="preview-drawer-body" ref={list}>
        {s.drawer === "console" ? <ConsoleList entries={s.console} /> : <MatchList s={s} />}
      </div>
    </div>
  );
}

function ConsoleList({ entries }: { entries: ConsoleEntry[] }) {
  if (!entries.length) return <div className="muted preview-drawer-empty">The page's console.log output, errors and failed requests show up here.</div>;
  return (
    <>
      {entries.map((e) => (
        <div key={e.id} className={`preview-log ${e.level}`}>
          <span className="preview-log-level">{e.level === "network" ? "net" : e.level === "perihelion" ? "perihelion" : e.level}</span>
          <span className="preview-log-text">{e.text}</span>
          {e.url && /^https?:\/\//.test(e.url) && (
            <button className="link" onClick={() => openUrl(e.url!)}>
              Open in browser
            </button>
          )}
        </div>
      ))}
    </>
  );
}

function MatchList({ s }: { s: PreviewState }) {
  const root = useStore((x) => x.root);
  const m = s.matches;
  if (!m) return <div className="muted preview-drawer-empty">Click the crosshair ({keyText("preview.pick")}), then an element on the page: Perihelion opens the template that produced it and lists other candidates here.</div>;
  return (
    <>
      <div className="preview-picked" title={m.element.startTag}>
        <code>{m.element.selector || m.element.tag}</code>
        {m.element.text && <span className="muted"> “{m.element.text.slice(0, 80)}”</span>}
      </div>
      {!m.candidates.length && <div className="muted preview-drawer-empty">No template or component in {root ? basename(root) : "the workspace"} matches this element.</div>}
      {m.candidates.map((c, i) => (
        <div key={`${c.path}:${c.line}`} className={`preview-match ${i === m.current ? "current" : ""}`} {...pressable(() => openCandidate(i), { selected: i === m.current })}>
          <div className="preview-match-head">
            <span className="preview-match-path">
              {c.path}:{c.line}
            </span>
            <span className="preview-match-score">{c.score >= 200 ? "dev build" : c.score.toFixed(1)}</span>
          </div>
          {c.text && <div className="preview-match-text">{c.text.trim()}</div>}
          {c.reasons.length > 0 && <div className="preview-match-why">{c.reasons.slice(0, 6).join(" · ")}</div>}
        </div>
      ))}
    </>
  );
}
