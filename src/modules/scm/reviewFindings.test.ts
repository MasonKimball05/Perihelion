import { describe, expect, it } from "vitest";
import { parseFindings, reviewPrompt } from "./reviewFindings";

describe("reviewing changes", () => {
  it("asks with the diff and the new files", () => {
    const p = reviewPrompt({ diff: "+two\n", newFiles: ["new.txt"], recent: ["Not needed"], truncated: true });
    expect(p).toContain("```diff\n+two\n```");
    expect(p).toContain("read them, they're part of the change): new.txt");
    expect(p).toContain("cut short");
    expect(p).not.toContain("Not needed");
  });

  it("reads the findings", () => {
    const { findings, clean } = parseFindings(
      ["Here's what I found:", "", "- [bug] src/a b.ts:42: crashes when `x: y` is empty", "  and also when it's null", "* **[Risk]** `src/b.ts:7-9` — may loop", "1. [note] README.md: says the old name", "- [bug] the migration is missing"].join("\n"),
    );
    expect(clean).toBe(false);
    expect(findings).toEqual([
      { severity: "bug", path: "src/a b.ts", line: 42, text: "crashes when `x: y` is empty and also when it's null" },
      { severity: "risk", path: "src/b.ts", line: 7, text: "may loop" },
      { severity: "note", path: "README.md", line: null, text: "says the old name" },
      { severity: "bug", path: "", line: null, text: "the migration is missing" },
    ]);
  });

  it("tells nothing found from an answer it can't read", () => {
    expect(parseFindings("NO PROBLEMS")).toEqual({ findings: [], clean: true });
    expect(parseFindings("**No problems.**").clean).toBe(true);
    expect(parseFindings("I couldn't read the repository.")).toEqual({ findings: [], clean: false });
  });
});
