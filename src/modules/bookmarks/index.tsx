// Bookmarks: mark a line, step through the marked ones, list them.

import * as api from "../../api";
import { allBookmarks, bookmarksIn, clearBookmarks, inOrder, loadBookmarks, onwards, snapshotBookmarks, toggleBookmark, type Place } from "../../bookmarks";
import { keyText, registerCommand } from "../../commands";
import { registerEditorMenuItems } from "../../editor/contextMenu";
import { activeEditor, viewForPath } from "../../editor/registry";
import type { PerihelionModule } from "../../moduleApi";
import { registerSessionPart } from "../../sessionParts";
import { getState, toast } from "../../store";
import { pick } from "../../ui/Palette";
import { activeFilePath, openFile } from "../../workspace";
import { isUntitled } from "../../editor/untitled";
import "./bookmarks.css";

function here(): Place | null {
  const path = activeFilePath();
  const view = activeEditor();
  return path && view ? { path, line: view.state.doc.lineAt(view.state.selection.main.head).number } : null;
}

const none = () => toast(`No bookmarks in this folder. ${keyText("bookmarks.toggle")} marks a line.`);

function toggle() {
  const at = here();
  if (!at) return toast("Open a file first.");
  if (isUntitled(at.path)) return toast("Save this file first: a bookmark is remembered by the file's path.");
  toggleBookmark(at.path, at.line);
}

/** A file's lines, unsaved edits included; null if it isn't there (another branch may still have it). */
async function linesOf(path: string): Promise<string[] | null> {
  const doc = viewForPath(path)?.state.doc;
  if (doc) return doc.toString().split("\n");
  return api.readFile(path).then((f) => f.text.split(/\r\n?|\n/), () => null);
}

const go = (p: Place) => openFile(p.path, { line: p.line });

async function step(by: 1 | -1) {
  const places = onwards(allBookmarks(), here(), by);
  if (!places.length) return none();
  for (const p of places) if (viewForPath(p.path) || (await linesOf(p.path))) return go(p);
  toast("The files with bookmarks aren't there any more.");
}

async function list() {
  const places = inOrder(allBookmarks());
  if (!places.length) return none();
  const { root } = getState();
  const text = new Map(await Promise.all([...new Set(places.map((p) => p.path))].map(async (p) => [p, await linesOf(p)] as const)));
  const found = places.filter((p) => text.get(p.path));
  if (!found.length) return toast("The files with bookmarks aren't there any more.");
  const at = here();
  pick(
    "Go to a bookmark",
    found.map((p) => ({
      label: text.get(p.path)![p.line - 1]?.trim().slice(0, 120) || "(empty line)",
      detail: `${api.relativePath(root, p.path)}:${p.line}`,
      run: () => void go(p),
    })),
    { selected: Math.max(0, found.findIndex((p) => p.path === at?.path && p.line >= at.line)) },
  );
}

export const bookmarksModule: PerihelionModule = {
  id: "bookmarks",
  name: "Bookmarks",
  description: "Mark lines and step through them. They're remembered with the folder.",
  activate() {
    registerSessionPart("bookmarks", { save: snapshotBookmarks, restore: loadBookmarks });
    registerCommand({ id: "bookmarks.toggle", category: "Bookmarks", title: "Toggle Bookmark", key: "Mod-Alt-k", run: toggle });
    registerCommand({ id: "bookmarks.next", category: "Bookmarks", title: "Go to Next Bookmark", key: "Mod-Alt-l", run: () => step(1) });
    registerCommand({ id: "bookmarks.previous", category: "Bookmarks", title: "Go to Previous Bookmark", key: "Mod-Alt-j", run: () => step(-1) });
    registerCommand({ id: "bookmarks.list", category: "Bookmarks", title: "List Bookmarks…", run: list });
    registerCommand({ id: "bookmarks.clear", category: "Bookmarks", title: "Remove All Bookmarks", run: clearBookmarks });
    registerEditorMenuItems("bookmarks", 21, () => {
      const at = here();
      return [{ label: at && bookmarksIn(at.path).includes(at.line) ? "Remove Bookmark" : "Add Bookmark", command: "bookmarks.toggle" }];
    });
  },
};
