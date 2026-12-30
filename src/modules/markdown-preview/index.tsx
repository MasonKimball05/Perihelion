// The Markdown preview, like VS Code's: a rendered view of a .md file that
// follows your typing. ⌘K V (or the button at the right of the tab bar) opens
// it in the group to the right; ⇧⌘V opens it in place, and pressed again on
// the preview goes back to the source.
//
// Rendering is the shared parser in src/modules/claude/markdown.ts, which
// builds DOM with textContent only: HTML in a file shows as text, and no
// script from a file can run. Links are never real hrefs; clicks go through
// resolveLink (links.ts), so web links open in your browser, not in Perihelion.
// Colours are the theme's variables, so it follows light and dark themes.

import { useEffect, useRef, useState } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import * as api from "../../api";
import { registerCommand } from "../../commands";
import { registerEditorAction, registerTabView, type PerihelionModule, type ViewTab } from "../../moduleApi";
import { activeTab, getState, toast, update, type Tab } from "../../store";
import { newTabId, openFile, openView } from "../../workspace";
import { editors, onDocChanged, viewForPath } from "../../editor/registry";
import { splitAfter } from "../../editor/groups";
import { renderMarkdown } from "../claude/markdown";
import { isMarkdownPath, resolveLink, slugger, stripFrontMatter } from "./links";
import "./markdown-preview.css";

const VIEW = "markdown-preview";

/** The source path of a preview tab, or null. */
const previewOf = (t: Tab | null | undefined) => (t?.kind === "view" && t.view === VIEW ? t.props.path : null);
/** The path of a Markdown file tab, or null. */
const markdownOf = (t: Tab | null | undefined) => (t?.kind === "file" && isMarkdownPath(t.path) ? t.path : null);
const titleFor = (path: string) => `Preview ${api.basename(path)}`;

/** ⇧⌘V: the preview in this group, or from a preview, its source. */
function openPreview() {
  const t = activeTab();
  const source = previewOf(t);
  if (source) return void openFile(source);
  const path = markdownOf(t);
  if (!path) return toast("Open a Markdown file to preview it.");
  openView(VIEW, titleFor(path), { path });
}

/** ⌘K V: the preview in the group to the right (a new one if there's none), keeping the cursor in the source. */
function openPreviewToSide() {
  const s = getState();
  const t = activeTab(s);
  const path = markdownOf(t);
  if (!t || !path) return toast("Open a Markdown file to preview it.");
  const right = s.groups[s.groups.findIndex((g) => g.id === s.activeGroup) + 1];
  const existing = right?.tabs.find((id) => previewOf(s.tabs.find((x) => x.id === id)) === path);
  if (right && existing) {
    update({ groups: s.groups.map((g) => (g === right ? { ...g, active: existing } : g)) });
  } else {
    const tab: Tab = { id: newTabId(), kind: "view", view: VIEW, title: titleFor(path), props: { path } };
    const groups = right
      ? s.groups.map((g) => (g === right ? { ...g, tabs: [...g.tabs, tab.id], active: tab.id } : g))
      : splitAfter(s.groups, s.activeGroup, tab.id).groups;
    update({ tabs: [...s.tabs, tab], groups });
  }
  editors.get(t.id)?.focus();
}

function MarkdownPreview({ tab, active }: { tab: ViewTab; active: boolean }) {
  const path = tab.props.path;
  const body = useRef<HTMLDivElement>(null);
  // The open editor's text (unsaved edits included), else the file on disk.
  const [text, setText] = useState<string | null>(() => viewForPath(path)?.state.doc.toString() ?? null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (text === null) api.readFile(path).then((f) => setText(f.text), (e) => setError(String(e)));
    // Only the first text comes from disk; edits arrive below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path]);

  useEffect(() => {
    // Every view of the file reports each edit, and a paste is one edit, so re-read at most once a frame.
    let frame = 0;
    const off = onDocChanged((p) => {
      if (p !== path || frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        const v = viewForPath(path);
        if (v) setText(v.state.doc.toString());
      });
    });
    return () => {
      off();
      cancelAnimationFrame(frame);
    };
  }, [path]);

  // Hidden previews skip the work and catch up when they come to the front.
  useEffect(() => {
    if (!active || text === null) return;
    body.current?.replaceChildren(renderMarkdown(stripFrontMatter(text), "md-doc", { headingAnchor: slugger(), clickableLinks: true }));
  }, [active, text]);

  const onClick = (e: React.MouseEvent) => {
    const el = (e.target as HTMLElement).closest<HTMLElement>("[data-href]");
    if (!el) return;
    e.preventDefault();
    const target = resolveLink(el.dataset.href ?? "", path, getState().root);
    if (!target) toast(`Perihelion doesn't follow links like "${el.dataset.href}".`);
    else if (target.kind === "external") openUrl(target.url).catch((err) => toast(String(err), "error"));
    else if (target.kind === "anchor") body.current?.querySelector(`[data-anchor="${CSS.escape(target.id)}"]`)?.scrollIntoView({ block: "start" });
    else void openFile(target.path);
  };

  if (error) return <div className="empty-editor">Couldn't read {path}: {error}</div>;
  return (
    <div className="md-preview" onClick={onClick}>
      <div ref={body} />
    </div>
  );
}

// A page with a magnifier: VS Code's "Open Preview" icon. And </> for Show Source.
const PREVIEW_ICON = "M4 5h16a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1zM12 5v14M16.5 13.5a2 2 0 1 0 0-.01M18 15l1.5 1.5";
const SOURCE_ICON = "M9 7l-5 5 5 5M15 7l5 5-5 5";

export const markdownPreviewModule: PerihelionModule = {
  id: "markdown-preview",
  name: "Markdown Preview",
  description: "A rendered, live view of a Markdown file, beside it or in its place.",
  activate() {
    registerTabView({ id: VIEW, component: MarkdownPreview });
    registerCommand({ id: "markdown.preview", category: "Markdown", title: "Open Preview", key: "Mod-Shift-v", run: openPreview });
    registerCommand({ id: "markdown.previewToSide", category: "Markdown", title: "Open Preview to the Side", key: "Mod-k v", run: openPreviewToSide });
    registerCommand({ id: "markdown.showSource", category: "Markdown", title: "Show Source", run: openPreview });
    registerEditorAction({ id: "markdown.previewToSide", order: 10, icon: PREVIEW_ICON, command: "markdown.previewToSide", when: (t) => !!markdownOf(t) });
    registerEditorAction({ id: "markdown.showSource", order: 10, icon: SOURCE_ICON, command: "markdown.showSource", when: (t) => !!previewOf(t) });
  },
};
