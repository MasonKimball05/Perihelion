# Writing a module

A module is a folder in `src/modules/` that exports a `LoomModule`. Its
`activate()` registers whatever it adds: commands, sidebar views, panels, tab
views, status items. The built-in features use the same API
(`src/modules/core/index.tsx`), so that file is the reference.

## Worked example: a TODO finder

Goal: a sidebar view that lists every `TODO` / `FIXME` in the workspace, plus
a command to refresh it. It reuses the Rust `search` command, so no Rust is
needed.

`src/modules/todos/index.tsx`:

```tsx
import { useEffect, useState } from "react";
import * as api from "../../api";
import { registerCommand } from "../../commands";
import { registerSidebarView, type LoomModule } from "../../moduleApi";
import { useStore, update } from "../../store";
import { openFile } from "../../workspace";

let refresh = () => {};

function Todos() {
  const root = useStore((s) => s.root);
  const [hits, setHits] = useState<api.SearchHit[]>([]);
  useEffect(() => {
    refresh = () => {
      if (root) api.search(root, String.raw`\b(TODO|FIXME)\b`, true, true).then((r) => setHits(r.hits));
    };
    refresh();
  }, [root]);
  return (
    <div className="search-results">
      {hits.map((h) => (
        <div key={`${h.path}:${h.line}`} className="search-hit" onClick={() => openFile(`${root}/${h.path}`, { line: h.line })}>
          <span className="line-no">{h.line}</span>
          <span className="hit-text">{h.path}: {h.text.trim()}</span>
        </div>
      ))}
    </div>
  );
}

export const todosModule: LoomModule = {
  id: "todos",
  name: "TODOs",
  description: "Lists TODO and FIXME comments in the workspace.",
  activate() {
    registerSidebarView({
      id: "todos",
      title: "TODOs",
      icon: "M9 11l3 3 8-8M20 12v7a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11",
      order: 30,
      component: Todos,
    });
    registerCommand({
      id: "todos.show",
      category: "TODOs",
      title: "Show TODOs",
      key: "Mod-Shift-t",
      run: () => {
        update({ sidebar: "todos", sidebarVisible: true });
        refresh();
      },
    });
  },
};
```

Then add it to `src/modules/index.ts`:

```ts
import { todosModule } from "./todos";
export const MODULES: LoomModule[] = [coreModule, reposModule, todosModule];
```

Save, and the dev window reloads with a new icon in the activity bar.

## The API

| Function | What it adds | Example in the code |
|---|---|---|
| `registerCommand({ id, title, category?, key?, run })` | an action in the palette, optionally with a default key | `modules/core/index.tsx` |
| `registerSidebarView({ id, title, icon, order, component })` | an activity-bar icon + sidebar panel | Explorer, Search, Repos |
| `registerPanel({ id, title, order, component })` | a tab in the bottom panel | Terminal, Problems |
| `registerTabView({ id, component })` + `openView(id, title, props)` | a non-file editor tab | Repos dashboard, History |
| `registerStatusItem({ id, align, order, component })` | a status-bar item | branch, Ln/Col, LSP state |

Useful things to import:

- `store.ts`: `useStore(selector)` to read state in a component, `getState()` outside one, `update(patch)`, `toast(text)`.
- `workspace.ts`: `openFile(path, { line, col })`, `openView`, `openFolder`, `saveTab`, `activeFilePath()`.
- `editor/registry.ts`: `activeEditor()` gives you the CodeMirror `EditorView` to read or edit text.
- `ui/Palette.tsx`: `pick(placeholder, items)` shows your own list in the palette.
- `api.ts`: every Rust command.

## When you need Rust

If the module needs the OS (run a program, read something outside the
workspace, watch files), add a `#[tauri::command]` in a new file under
`src-tauri/src/`, list it in `generate_handler![...]` in `lib.rs`, and call it
with `invoke("your_command", { args })`. Look at `src-tauri/src/repos/mod.rs`:
a whole module's Rust side, with its commands next to the code they call.

Two rules from the existing code:

- Blocking work goes in `spawn_blocking` (see the `blocking()` helper), or the
  window freezes.
- Don't take raw paths from the webview when a name will do. History takes a
  repo *name* and resolves it inside a root, so even a bug in the UI can't
  make it read arbitrary folders.
