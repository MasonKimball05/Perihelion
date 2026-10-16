// File icons for the explorer, tabs, quick open and search results.
//
// Loom's own small set of line glyphs on a 16×16 grid, drawn like the UI
// icons in Icon.tsx (round caps, no fills). Each kind is coloured from a
// theme variable rather than a fixed brand colour, so every theme (including
// imported VS Code ones) recolours them: the syntax colours are the "dyes".
//
//   <FileIcon path="/w/app/views.py" />          a file, by name/extension
//   <FileIcon path="/w/app" folder open />       a folder
//
// Turn them off with "fileIcons": false in settings.json.

import { useStore } from "../store";
import { fileKind, type FileKind } from "./fileKinds";
import "./file-icons.css";

export { fileKind, type FileKind };

// A page with a folded corner, the base for anything without its own glyph.
const PAGE = "M4 2.5h4.8L12 5.7v7.8H4z M8.6 2.6v3.3H12";

const GLYPHS: Record<FileKind | "folder" | "folderOpen", { d: string; color: string }> = {
  // A snake: one S-curve, head up top with a forked tongue.
  python: { d: "M11 3.6H7.1a2.2 2.2 0 0 0 0 4.4h1.8a2.2 2.2 0 0 1 0 4.4H4.6 M11 3.6l1.6-1 M11 3.6l1.6 1", color: "var(--str)" },
  // Braces; JSX/TSX add a dot in the middle, "something rendered".
  js: { d: "M6 3c-1.4 0-1.6.8-1.6 2.2S4 7.9 3 8c1 .1 1.4 1.4 1.4 2.8S4.6 13 6 13 M10 3c1.4 0 1.6.8 1.6 2.2S12 7.9 13 8c-1 .1-1.4 1.4-1.4 2.8S11.4 13 10 13", color: "var(--type)" },
  jsx: { d: "M6 3c-1.4 0-1.6.8-1.6 2.2S4 7.9 3 8c1 .1 1.4 1.4 1.4 2.8S4.6 13 6 13 M10 3c1.4 0 1.6.8 1.6 2.2S12 7.9 13 8c-1 .1-1.4 1.4-1.4 2.8S11.4 13 10 13 M8 8h.01", color: "var(--type)" },
  ts: { d: "M6 3c-1.4 0-1.6.8-1.6 2.2S4 7.9 3 8c1 .1 1.4 1.4 1.4 2.8S4.6 13 6 13 M10 3c1.4 0 1.6.8 1.6 2.2S12 7.9 13 8c-1 .1-1.4 1.4-1.4 2.8S11.4 13 10 13", color: "var(--fn)" },
  tsx: { d: "M6 3c-1.4 0-1.6.8-1.6 2.2S4 7.9 3 8c1 .1 1.4 1.4 1.4 2.8S4.6 13 6 13 M10 3c1.4 0 1.6.8 1.6 2.2S12 7.9 13 8c-1 .1-1.4 1.4-1.4 2.8S11.4 13 10 13 M8 8h.01", color: "var(--fn)" },
  // A cog, for a systems language.
  rust: { d: "M8 5.2a2.8 2.8 0 1 1 0 5.6 2.8 2.8 0 0 1 0-5.6z M8 2v1.6 M8 12.4V14 M2 8h1.6 M12.4 8H14 M3.8 3.8 4.9 4.9 M11.1 11.1l1.1 1.1 M3.8 12.2l1.1-1.1 M11.1 4.9l1.1-1.1", color: "var(--kw)" },
  // Speed lines and a chevron: "go".
  go: { d: "M2.5 5.5h4 M3.5 8h4.5 M2.5 10.5h4 M9.5 4.5 13 8l-3.5 3.5", color: "var(--info)" },
  html: { d: "M5.5 4.5 2 8l3.5 3.5 M10.5 4.5 14 8l-3.5 3.5 M9.2 3.5l-2.4 9", color: "var(--prop)" },
  // Angle brackets holding two dots, like {% %} in a Django template.
  template: { d: "M5.5 4.5 2 8l3.5 3.5 M10.5 4.5 14 8l-3.5 3.5 M6.8 8h.01 M9.2 8h.01", color: "var(--prop)" },
  css: { d: "M6.5 3 5.5 13 M11 3l-1 10 M3.5 6.2h9.5 M3 9.8h9.5", color: "var(--num)" },
  // Square brackets around two short entries.
  data: { d: "M5 3H3.5v10H5 M11 3h1.5v10H11 M6.5 6.5h3 M6.5 9.5h2", color: "var(--op)" },
  text: { d: "M3 4h10 M3 6.7h10 M3 9.4h10 M3 12.1h5.5", color: "var(--muted)" },
  shell: { d: "M3 4.5 6.5 8 3 11.5 M8.5 12H13", color: "var(--added)" },
  // A framed hill and sun.
  image: { d: "M2.5 3.5h11v9h-11z M2.5 11 6 7.5l3 3 1.8-1.8 2.7 2.7 M10.5 6h.01", color: "var(--num)" },
  lock: { d: "M5.2 7.2V5.5a2.8 2.8 0 0 1 5.6 0v1.7 M3.8 7.2h8.4v6.3H3.8z M8 9.6v1.5", color: "var(--muted)" },
  // Two sliders.
  config: { d: "M2.5 5h11 M2.5 11h11 M7.5 5a1.5 1.5 0 1 1-3 0 1.5 1.5 0 0 1 3 0z M11.5 11a1.5 1.5 0 1 1-3 0 1.5 1.5 0 0 1 3 0z", color: "var(--muted)" },
  // Stacked blocks: things that build things (Dockerfile, Makefile, compose).
  build: { d: "M2.5 9h5v4.5h-5z M8.5 9h5v4.5h-5z M5.5 3.5h5V8h-5z", color: "var(--info)" },
  // A letter C; C++ adds a plus.
  c: { d: "M11.5 5A4.2 4.2 0 1 0 11.5 11", color: "var(--info)" },
  cpp: { d: "M9.5 5.2A3.6 3.6 0 1 0 9.5 10.8 M10.5 8h3.5 M12.25 6.25v3.5", color: "var(--info)" },
  // A steaming cup.
  java: { d: "M3.5 7.5h7v2.5a3 3 0 0 1-3 3h-1a3 3 0 0 1-3-3z M10.5 8.5h1a1.4 1.4 0 0 1 0 2.8h-1 M6 2.5c-.6.8.6 1.5 0 2.4 M8.5 2.5c-.6.8.6 1.5 0 2.4", color: "var(--num)" },
  // A cut gem.
  ruby: { d: "M5 3.5h6l2.5 3-5.5 6.5-5.5-6.5z M2.5 6.5h11 M6.5 3.5 5.5 6.5 8 13 10.5 6.5l-1-3", color: "var(--error)" },
  // The swoosh of a bird diving, like Swift's logo.
  swift: { d: "M2.5 3.5c2.6 3 5.6 5.4 9 6.5 M4 6.3c2 2.4 4.7 3.9 7.7 4.4 M12.2 10.7c.9-1.6.7-3.7-.9-5.7 M12.2 10.7c-2.6 2.1-6.3 2.3-9.4.6", color: "var(--kw)" },
  file: { d: PAGE, color: "var(--muted)" },
  folder: { d: "M1.8 4.3a.8.8 0 0 1 .8-.8h3.6l1.5 1.6h5.7a.8.8 0 0 1 .8.8v6.6a.8.8 0 0 1-.8.8H2.6a.8.8 0 0 1-.8-.8z", color: "var(--folder-icon)" },
  folderOpen: { d: "M1.8 12.5V4.3a.8.8 0 0 1 .8-.8h3.6l1.5 1.6h4.9a.8.8 0 0 1 .8.8v1.4 M1.8 12.5l1.9-5h10.7l-1.9 5z", color: "var(--folder-icon)" },
};

export function FileIcon({ path, folder = false, open = false, size = 16 }: { path: string; folder?: boolean; open?: boolean; size?: number }) {
  const on = useStore((s) => s.settings.fileIcons !== false);
  if (!on) return null;
  const kind = folder ? (open ? "folderOpen" : "folder") : fileKind(path);
  const g = GLYPHS[kind];
  return (
    <svg
      className={`file-icon file-icon-${kind}`}
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      style={{ stroke: g.color }}
      strokeWidth={1.35}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={g.d} />
    </svg>
  );
}
