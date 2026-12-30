// What the Preview does: open and navigate the page, handle its messages,
// locate a picked element, reload on save, spot dev servers in terminals.
// index.tsx registers the commands; PreviewPane.tsx is the UI.

import { openUrl } from "@tauri-apps/plugin-opener";
import * as api from "../../api";
import { getState, subscribe, toast } from "../../store";
import { openFile } from "../../workspace";
import { pick } from "../../ui/Palette";
import { bridge, log, preview, setPreview, type Rect } from "./state";
import { buildTerms, rank, resolveSourceFile, searchPattern, type Candidate, type PickedElement } from "./locate";
import { findServerUrls, isPreviewable, normalizeInput, sameOrigin } from "./url";
import { withKey } from "../../commands";

// ---------------- opening and navigating ----------------

/** Where the native webview goes; PreviewPane keeps this up to date. */
export const viewport: { rect: Rect | null } = { rect: null };

const urlKey = () => `url:${getState().root ?? ""}`;

/** The URL to show when the pane opens without one. */
function defaultUrl(): string {
  const s = preview();
  if (s.suggested) return s.suggested;
  if (s.url) return s.url;
  try {
    const saved = JSON.parse(localStorage.getItem(`perihelion.preview.${urlKey()}`) ?? "null");
    if (typeof saved === "string") return saved;
  } catch {
    /* none */
  }
  return "";
}

export function togglePreview() {
  if (preview().open) closePreview();
  else openPreview();
}

export function openPreview(url?: string) {
  const target = url ?? defaultUrl();
  setPreview({ open: true });
  if (target) navigate(target);
  else setPreview((s) => ({ focusAddress: s.focusAddress + 1 }));
}

export function closePreview() {
  stopWaiting();
  setPreview({ open: false, created: false, picking: false, loading: false });
  bridge.control("close").catch(() => {});
}

let waitToken = 0;
const stopWaiting = () => {
  waitToken++;
  setPreview({ waiting: null });
};

/**
 * Polls `url` until the server answers (any HTTP status), then runs `then`.
 * With `restart`, first waits for the server to go away: Django's runserver
 * keeps answering for a moment after a .py save before it restarts.
 */
async function whenUp(url: string, then: () => void, restart = false) {
  const token = ++waitToken;
  const live = () => token === waitToken && preview().open;
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const up = async () => (await bridge.ping(url).catch(() => null)) !== null;
  if (restart) {
    for (let i = 0; i < 12 && live(); i++) {
      if (!(await up())) break; // gone: it's restarting
      await sleep(250); // ~3 s, then assume it isn't going to
    }
  }
  if (!live()) return;
  if (!(await up())) {
    setPreview({ waiting: url });
    for (let i = 0; live(); i++) {
      await sleep(i < 20 ? 400 : 1500);
      if (await up()) break;
    }
  }
  if (!live()) return;
  setPreview({ waiting: null });
  then();
}

/** Shows `raw` in the preview, or in your browser if it isn't a local URL. */
export function navigate(raw: string) {
  const url = normalizeInput(raw);
  if (!url) return;
  if (!isPreviewable(url) || sameOrigin(url, location.href)) {
    if (/^https?:\/\//.test(url) && !sameOrigin(url, location.href)) return void openExternal(url);
    return toast(`The preview only opens local URLs (localhost, 127.0.0.1, *.test): ${raw}`, "error");
  }
  setPreview({ url, open: true, hmr: false });
  try {
    localStorage.setItem(`perihelion.preview.${urlKey()}`, JSON.stringify(url));
  } catch {
    /* fine */
  }
  whenUp(url, () => {
    const r = viewport.rect ?? { x: 0, y: 0, width: 1, height: 1 };
    setPreview({ loading: true });
    bridge
      .open(url, r)
      .then(() => setPreview({ created: true }))
      .catch((e) => {
        setPreview({ loading: false });
        toast(String(e), "error");
      });
  });
}

let lastExternal = 0;
function openExternal(url: string) {
  // A page can ask for this (target=_blank links), so: http(s) only, and not in a loop.
  if (!/^https?:\/\//i.test(url) || Date.now() - lastExternal < 1500) return;
  lastExternal = Date.now();
  openUrl(url).catch((e) => toast(String(e), "error"));
}

export function reload() {
  const s = preview();
  if (!s.url) return;
  if (!s.created) return navigate(s.url);
  whenUp(s.url, () => {
    setPreview({ loading: true });
    bridge.control("reload").catch(() => {});
  });
}

export function setPicking(on: boolean) {
  if (!preview().created) return toast("Open a page in the preview first.");
  setPreview({ picking: on });
  bridge.control(on ? "picker-on" : "picker-off").catch(() => {});
  if (on) bridge.control("focus").catch(() => {});
}

// ---------------- messages from the page ----------------

const str = (v: unknown, max = 4000) => (typeof v === "string" ? v : v == null ? "" : String(v)).slice(0, max);
const strs = (v: unknown, n: number) => (Array.isArray(v) ? v.slice(0, n).map((x) => str(x, 200)) : []);

/** The page's message is untrusted: keep only the fields and types we expect. */
function asElement(d: unknown): PickedElement | null {
  if (!d || typeof d !== "object") return null;
  const o = d as Record<string, unknown>;
  const attrs: Record<string, string> = {};
  if (o.attrs && typeof o.attrs === "object") for (const [k, v] of Object.entries(o.attrs).slice(0, 30)) attrs[str(k, 60)] = str(v, 200);
  return {
    tag: str(o.tag, 40).toLowerCase() || "div",
    id: str(o.id, 200),
    classes: strs(o.classes, 12),
    attrs,
    text: str(o.text, 200),
    ownText: str(o.ownText, 200),
    nearby: strs(o.nearby, 6),
    ancestors: (Array.isArray(o.ancestors) ? o.ancestors.slice(0, 6) : []).map((a) => {
      const x = (a ?? {}) as Record<string, unknown>;
      return { tag: str(x.tag, 40), id: str(x.id, 200), classes: strs(x.classes, 6) };
    }),
    sources: (Array.isArray(o.sources) ? o.sources.slice(0, 5) : []).map((s) => {
      const x = (s ?? {}) as Record<string, unknown>;
      const kind = (["react", "react-stack", "svelte", "vue", "attr"].includes(str(x.kind)) ? str(x.kind) : "attr") as PickedElement["sources"][0]["kind"];
      return { kind, file: str(x.file, 1000), line: Number(x.line) || 0, column: Number(x.column) || 0, exact: x.exact === true };
    }),
    startTag: str(o.startTag, 400),
    selector: str(o.selector, 400),
    url: str(o.url, 2000),
  };
}

export function onMessage(kind: string, data: unknown, trusted: boolean) {
  switch (kind) {
    case "load": {
      if (!trusted) return;
      const d = data as { url: string; phase: string };
      setPreview(d.phase === "started" ? { loading: true, url: d.url, picking: false } : { loading: false, url: d.url });
      return;
    }
    case "blocked": {
      if (!trusted) return;
      const url = str(data, 2000);
      log("perihelion", `Blocked a navigation to ${url}: the preview only loads local URLs.`, url);
      return;
    }
    case "popup":
    case "external": {
      const url = str(data, 2000);
      if (isPreviewable(url)) navigate(url);
      else openExternal(url);
      return;
    }
    case "ready": {
      const d = (data ?? {}) as Record<string, unknown>;
      setPreview({ title: str(d.title, 200), hmr: d.hmr === true });
      if (isPreviewable(str(d.url))) setPreview({ url: str(d.url, 2000) });
      return;
    }
    case "batch":
      if (Array.isArray(data)) for (const m of data.slice(0, 200)) onMessage(str((m as { kind?: unknown })?.kind, 20), (m as { data?: unknown })?.data, false);
      return;
    case "console": {
      const d = (data ?? {}) as Record<string, unknown>;
      const level = ["log", "info", "warn", "error", "debug"].includes(str(d.level)) ? (str(d.level) as "log") : "log";
      log(level, str(d.text));
      return;
    }
    case "network": {
      const d = (data ?? {}) as Record<string, unknown>;
      const status = Number(d.status) || 0;
      log("network", `${str(d.method, 10).toUpperCase() || "GET"} ${str(d.url, 1000)} ${status ? status : "failed"}${d.error ? ` (${str(d.error, 200)})` : ""}`);
      return;
    }
    case "pick": {
      setPreview({ picking: false });
      const el = asElement(data);
      if (el) locate(el).catch((e) => toast(String(e), "error"));
      return;
    }
    case "picker":
      setPreview({ picking: data === true });
      return;
    case "key": {
      // ⌘-shortcuts pressed while the page had focus.
      const d = (data ?? {}) as Record<string, unknown>;
      window.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: str(d.key, 20),
          code: str(d.code, 20),
          metaKey: true,
          shiftKey: d.shiftKey === true,
          altKey: d.altKey === true,
          ctrlKey: d.ctrlKey === true,
          bubbles: true,
          cancelable: true,
        }),
      );
      return;
    }
    case "css": {
      const d = (data ?? {}) as Record<string, unknown>;
      // No <link> to that file on this page (an @import, a bundle): reload instead.
      if (Number(d.swapped) === 0) reload();
      return;
    }
  }
}

// ---------------- locate in code ----------------

/** Where in `text` the first matching term starts (1-based), to put the cursor there. */
function columnOf(c: Candidate, el: PickedElement): number | undefined {
  for (const t of buildTerms(el)) {
    if (!t.primary) continue;
    const m = new RegExp(t.re).exec(c.text);
    if (m) return m.index + 1 + (m[0].length - m[0].trimStart().length);
  }
  return undefined;
}

export async function locate(el: PickedElement) {
  const root = getState().root;
  if (!root) return toast("Open the project's folder to locate elements in its code.");
  const found: Candidate[] = [];
  // 1. A dev build that knows where the element came from (React, Svelte, Vue).
  for (const s of el.sources) {
    const rel = resolveSourceFile(s.file, root);
    if (!rel) continue;
    const exists = await api.readFile(`${root}/${rel}`).then(
      () => true,
      () => false,
    );
    if (exists) found.push({ path: rel, line: Math.max(1, s.line), score: s.exact ? 1000 : 200, text: "", reasons: [`${s.kind} source${s.exact ? "" : " (approximate)"}`] });
  }
  // 2. Search the templates and components for what the element looks like.
  const terms = buildTerms(el);
  if (terms.length) {
    const r = await bridge.search(root, searchPattern(terms));
    for (const c of rank(el, terms, r.hits)) if (!found.some((f) => f.path === c.path && Math.abs(f.line - c.line) <= 2)) found.push(c);
  }
  if (!found.length) {
    setPreview({ matches: { element: el, candidates: [], current: -1 }, drawer: "matches" });
    return toast(`Couldn't find <${el.tag}> in this workspace's templates.`, "error");
  }
  setPreview((s) => ({ matches: { element: el, candidates: found, current: 0 }, drawer: found.length > 1 ? "matches" : s.drawer }));
  await openCandidate(0);
}

export async function openCandidate(i: number) {
  const m = preview().matches;
  const root = getState().root;
  const c = m?.candidates[i];
  if (!m || !c || !root) return;
  setPreview({ matches: { ...m, current: i } });
  await openFile(`${root}/${c.path}`, { line: c.line, col: columnOf(c, m.element) });
}

/** The alternatives for the last picked element, in the palette. */
export function showMatches() {
  const m = preview().matches;
  if (!m?.candidates.length) return toast(`${withKey("Pick an element in the preview first", "preview.pick")}.`);
  pick(
    `Source for ${m.element.selector || m.element.tag}`,
    m.candidates.map((c, i) => ({ label: `${c.path}:${c.line}`, detail: c.reasons.join(" · ") || c.text.trim(), run: () => void openCandidate(i) })),
    { selected: Math.max(0, m.current) },
  );
}

// ---------------- live reload ----------------

const ext = (p: string) => p.slice(p.lastIndexOf(".") + 1).toLowerCase();
const HMR_HANDLES = new Set(["js", "jsx", "ts", "tsx", "mjs", "vue", "svelte", "css", "scss", "sass", "less", "astro"]);
let savedPaths: string[] = [];
let saveTimer: ReturnType<typeof setTimeout> | undefined;

function onSaved(path: string) {
  const s = preview();
  const root = getState().root;
  if (!s.open || !s.created || !s.autoReload || !root || !path.startsWith(root + "/")) return;
  savedPaths.push(path);
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    const paths = savedPaths;
    savedPaths = [];
    const exts = paths.map(ext);
    if (preview().hmr && exts.every((e) => HMR_HANDLES.has(e))) return; // the dev server hot-reloads these itself
    if (exts.every((e) => e === "css")) {
      for (const p of new Set(paths)) bridge.css(api.basename(p)).catch(() => {});
      return;
    }
    // Django's runserver restarts on .py saves; wait for it to come back.
    whenUp(preview().url, () => {
      setPreview({ loading: true });
      bridge.control("reload").catch(() => {});
    }, exts.includes("py"));
  }, 300);
}

/** Calls onSaved when a file tab goes from unsaved to saved (⌘S, save all, save on blur). */
export function watchSaves() {
  let dirty = new Map<string, boolean>();
  subscribe(() => {
    const next = new Map<string, boolean>();
    for (const t of getState().tabs) {
      if (t.kind !== "file") continue;
      next.set(t.id, t.dirty);
      if (dirty.get(t.id) === true && !t.dirty) onSaved(t.path);
    }
    dirty = next;
  });
}

// ---------------- dev servers in the terminal ----------------

export function watchTerminals() {
  const tails = new Map<number, string>();
  const offered = new Set<number>();
  api.on.ptyData(({ id, data }) => {
    if (offered.has(id)) return;
    // A URL can arrive split across two chunks; keep a little of the last one.
    const text = (tails.get(id) ?? "") + data;
    tails.set(id, text.slice(-300));
    const url = findServerUrls(text)[0];
    if (!url) return;
    offered.add(id);
    tails.delete(id);
    setPreview({ suggested: url });
    const s = preview();
    if (s.open) {
      // Nothing shown yet, or waiting for this server: show it.
      if (!s.url || (s.waiting && sameOrigin(s.waiting, url))) navigate(url);
      return;
    }
    toast(`Dev server running at ${url}`, "info", { label: "Open preview", run: () => openPreview(url) });
  });
  api.on.ptyExit((id) => {
    tails.delete(id);
    offered.delete(id);
  });
}
