import { describe, expect, it } from "vitest";
import text from "../../../RELEASE_NOTES.md?raw";
import { compareVersions, notesProblems, parseMarkdown, parseNotes, spans, toMarkdown } from "./notes";

describe("release notes", () => {
  it("RELEASE_NOTES.md is in order, and every note is under a part there is", () => {
    expect(notesProblems(parseNotes(text))).toEqual([]);
  });

  it("reads a note on one line or several, and points out a slip", () => {
    const [r] = parseNotes("<!-- a\nb -->\n# 1.0.0.0\n\n## Editor\n+ One that\n  carries on.\n! Fixed.\n~ Changed.\n");
    expect(r).toEqual({ version: "1.0.0.0", areas: [{ name: "Editor", notes: { new: ["One that carries on."], fixed: ["Fixed."], changed: ["Changed."] } }] });
    expect(() => parseNotes("<!-- a\nb -->\n# 1.0.0.0\n## Editor\n- An old bullet\n")).toThrow("line 5");
    expect(() => parseNotes("## Editor\n")).toThrow("line 1");
  });

  it("says what's wrong with them", () => {
    const wrong = (t: string) => notesProblems(parseNotes(t)).join(" ");
    expect(wrong("")).toContain("no notes");
    expect(wrong("# 1.0.0.0\n## Nowhere\n+ x")).toContain("isn't a part");
    expect(wrong("# 1.0.0.0\n## Git\n+ x\n## Git\n+ y")).toContain("twice");
    expect(wrong("# 1.0.0.0\n## Git\n")).toContain("Git has no notes");
    expect(wrong("# 26.1.9.0\n## Git\n+ x\n# 26.1.10.0\n## Git\n+ x")).toContain("out of order");
    expect(wrong("# 1.0\n## Git\n+ x")).toContain("isn't a version");
    expect(compareVersions("26.1.10.0", "26.1.9.4")).toBeGreaterThan(0);
  });

  it("goes to GitHub and comes back", () => {
    const [r] = parseNotes("# 1.0.0.0\n## Editor\n+ **A** b\n+ c\n! d\n## Git\n~ e\n");
    const md = toMarkdown(r);
    expect(md).toBe("## Editor\n### New\n- **A** b\n- c\n### Fixed\n- d\n\n## Git\n### Changed\n- e");
    expect(parseMarkdown(`${md}\n\nBy hand <!-- needs macOS 11.0 -->`)).toEqual([
      { kind: "area", text: "Editor" },
      { kind: "group", text: "New" },
      { kind: "list", items: ["**A** b", "c"] },
      { kind: "group", text: "Fixed" },
      { kind: "list", items: ["d"] },
      { kind: "area", text: "Git" },
      { kind: "group", text: "Changed" },
      { kind: "list", items: ["e"] },
      { kind: "text", text: "By hand" },
    ]);
  });

  it("styles words, and leaves a lone star alone", () => {
    expect(spans("**Go:** *Perihelion → Check* or `a*b`, 2 * 3")).toEqual([
      { style: "bold", text: "Go:" },
      { style: "plain", text: " " },
      { style: "italic", text: "Perihelion → Check" },
      { style: "plain", text: " or " },
      { style: "code", text: "a*b" },
      { style: "plain", text: ", 2 * 3" },
    ]);
  });
});
