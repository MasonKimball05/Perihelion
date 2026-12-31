import { describe, expect, it } from "vitest";
import { hold, readSide, savedSide, sideName, tabTitle } from "./sides";

describe("a compare tab's sides", () => {
  it("are files, a file as saved, or text", () => {
    expect(readSide("C:/p/a.ts")).toEqual({ kind: "file", path: "C:/p/a.ts" });
    expect(readSide(savedSide("/p/a.ts"))).toEqual({ kind: "saved", path: "/p/a.ts" });
    expect(tabTitle(savedSide("/p/a.ts"), "/p/a.ts")).toBe("Saved ↔ a.ts");
    expect(sideName(savedSide("/p/a.ts"), (p) => p.slice(3))).toBe("a.ts (saved)");
  });
  it("don't carry the clipboard's text into what's saved", () => {
    const [a, b] = [1, 2].map(() => hold({ name: "Clipboard", path: "/p/a.ts", text: "a secret" }));
    expect(a).not.toBe(b);
    expect(a + tabTitle(a, "/p/a.ts")).not.toContain("secret");
    expect(readSide(a)).toMatchObject({ kind: "text", held: { text: "a secret" } });
    expect(sideName("@text/999", String)).toBe("Text that wasn't kept"); // a restored tab
  });
});
