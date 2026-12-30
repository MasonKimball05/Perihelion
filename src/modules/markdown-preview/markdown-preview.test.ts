import { describe, expect, it } from "vitest";
import { isMarkdownPath, resolveLink, slugger, stripFrontMatter } from "./links";

describe("markdown preview", () => {
  it("knows Markdown files by extension", () => {
    expect(isMarkdownPath("/w/README.md")).toBe(true);
    expect(isMarkdownPath("C:/w/Notes.MARKDOWN")).toBe(true);
    expect(isMarkdownPath("/w/md/main.ts")).toBe(false);
  });

  it("hides front matter, and only at the very top", () => {
    expect(stripFrontMatter("---\ntitle: x\ntags: [a]\n---\n# Hi")).toBe("# Hi");
    expect(stripFrontMatter("---\r\ntitle: x\r\n...\r\nbody")).toBe("body");
    expect(stripFrontMatter("# Hi\n\n---\n\nmore\n---\n")).toBe("# Hi\n\n---\n\nmore\n---\n");
  });

  it("makes GitHub-style anchors, numbering repeats", () => {
    const slug = slugger();
    expect(slug("Getting Started!")).toBe("getting-started");
    expect(slug("What's `new` in 2.0?")).toBe("whats-new-in-20");
    expect(slug("Getting Started!")).toBe("getting-started-1");
    expect(slug("Getting Started")).toBe("getting-started-2");
    expect(slugger()("Getting Started")).toBe("getting-started");
  });

  it("sends web and mail links to the system, and scrolls to anchors", () => {
    expect(resolveLink("https://x.dev/a?b#c", "/w/a.md", "/w")).toEqual({ kind: "external", url: "https://x.dev/a?b#c" });
    expect(resolveLink("mailto:me@x.dev", "/w/a.md", "/w")).toEqual({ kind: "external", url: "mailto:me@x.dev" });
    expect(resolveLink("#getting-started", "/w/a.md", "/w")).toEqual({ kind: "anchor", id: "getting-started" });
  });

  it("follows nothing that could run code or reach elsewhere", () => {
    for (const bad of ["javascript:alert(1)", "JavaScript:alert(1)", "data:text/html,<script>", "file:///etc/passwd", "//evil.dev/x", "vbscript:x", ""]) {
      expect(resolveLink(bad, "/w/a.md", "/w")).toBeNull();
    }
  });

  it("opens relative paths next to the file, and /paths from the workspace root", () => {
    expect(resolveLink("docs/GUIDE.md#setup", "/w/README.md", "/w")).toEqual({ kind: "file", path: "/w/docs/GUIDE.md" });
    expect(resolveLink("../src/./main.ts", "/w/docs/a.md", "/w")).toEqual({ kind: "file", path: "/w/src/main.ts" });
    expect(resolveLink("/src/main.ts", "/w/docs/a.md", "/w")).toEqual({ kind: "file", path: "/w/src/main.ts" });
    expect(resolveLink("My%20Notes.md", "/w/a.md", null)).toEqual({ kind: "file", path: "/w/My Notes.md" });
  });

  it("keeps Windows drives and remote projects as the floor for ..", () => {
    expect(resolveLink("../../../x.md", "C:/Users/me/a.md", null)).toEqual({ kind: "file", path: "C:/x.md" });
    expect(resolveLink("C:/Users/me/b.md", "D:/w/a.md", null)).toEqual({ kind: "file", path: "C:/Users/me/b.md" });
    expect(resolveLink("../../up.md", "homebase://perihelion/docs/a.md", "homebase://perihelion")).toEqual({ kind: "file", path: "homebase://perihelion/up.md" });
  });
});
