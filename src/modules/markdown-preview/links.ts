// The Markdown preview's pure parts (tested in markdown-preview.test.ts):
// which files it previews, front matter to hide, heading anchors, and where a
// clicked link goes.

export const isMarkdownPath = (path: string) => /\.(md|markdown|mdown|mkd|mdx)$/i.test(path);

/** Drops a leading YAML front matter block (---, then lines, then --- or ...): it's metadata, not text. */
export function stripFrontMatter(text: string): string {
  const m = /^---[ \t]*\r?\n[\s\S]*?\r?\n(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/.exec(text);
  return m ? text.slice(m[0].length) : text;
}

/**
 * GitHub-style heading anchors: "Getting Started!" → "getting-started", and a
 * repeated heading gets "-1", "-2". One slugger per render, so repeats count
 * within one document.
 */
export function slugger() {
  const seen = new Map<string, number>();
  return (text: string) => {
    const base = text.trim().toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, "").replace(/\s/g, "-");
    const n = seen.get(base);
    seen.set(base, (n ?? -1) + 1);
    return n === undefined ? base : `${base}-${n + 1}`;
  };
}

export type LinkTarget = { kind: "external"; url: string } | { kind: "anchor"; id: string } | { kind: "file"; path: string };

// The part of a path ".." can't climb above: "/", "C:/", or a remote "homebase://project/".
const ROOT = /^(?:[a-z][a-z0-9+.-]*:\/\/[^/]*\/|[A-Za-z]:\/|\/)/i;

function resolvePath(base: string, rel: string): string {
  const root = ROOT.exec(base)?.[0] ?? "";
  const parts = base.slice(root.length).split("/").filter(Boolean);
  for (const seg of rel.split("/")) {
    if (seg === "..") parts.pop();
    else if (seg && seg !== ".") parts.push(seg);
  }
  return root + parts.join("/");
}

const safeDecode = (s: string) => {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};

/**
 * Where a link in `docPath` goes. Web and mail links open in the system
 * browser or mail app, "#heading" scrolls the preview, and a relative path
 * opens that file in Perihelion ("/x" counts from the workspace root, as on GitHub).
 * Anything else (javascript:, file:, data:, //host) is null and does nothing.
 */
export function resolveLink(href: string, docPath: string, root: string | null): LinkTarget | null {
  const url = href.trim();
  if (url.startsWith("#")) return { kind: "anchor", id: safeDecode(url.slice(1)) };
  if (/^(https?:\/\/|mailto:)/i.test(url)) return { kind: "external", url };
  if (url.startsWith("//") || (/^[a-z][a-z0-9+.-]*:/i.test(url) && !/^[A-Za-z]:\//.test(url))) return null;
  const path = safeDecode(url.replace(/[?#].*$/, ""));
  if (!path) return null;
  if (/^[A-Za-z]:\//.test(path)) return { kind: "file", path: resolvePath(path, "") };
  const dir = docPath.slice(0, docPath.lastIndexOf("/") + 1);
  const base = path.startsWith("/") ? (root ?? ROOT.exec(docPath)?.[0] ?? "/") : dir;
  return { kind: "file", path: resolvePath(base, path) };
}
