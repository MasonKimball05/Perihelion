import { describe, expect, it } from "vitest";
import { fileOperation, wantsFile } from "./fileOperations";

// As typescript-language-server says it.
const capabilities = {
  workspace: {
    fileOperations: {
      willRename: {
        filters: [
          { scheme: "file", pattern: { glob: "**/*.{ts,js,jsx,tsx,mjs,mts,cjs,cts}", matches: "file" as const } },
          { scheme: "file", pattern: { glob: "**", matches: "folder" as const } },
        ],
      },
    },
  },
};

describe("the moves a server wants to hear about", () => {
  const ts = fileOperation(capabilities, "willRename");
  it("goes by the file's name", () => {
    expect(wantsFile(ts, "/Users/me/p/src/a.tsx", false)).toBe(true);
    expect(wantsFile(ts, "/Users/me/p/src/a.py", false)).toBe(false);
    expect(wantsFile(ts, "C:/p/a.ts", false)).toBe(true);
  });
  it("tells folders from files", () => {
    expect(wantsFile(ts, "/Users/me/p/src", true)).toBe(true);
    expect(wantsFile(ts, "/Users/me/p/Makefile", false)).toBe(false);
  });
  it("is nothing for a server that doesn't say", () => {
    expect(fileOperation(capabilities, "didRename")).toEqual([]);
    expect(fileOperation({}, "willRename")).toEqual([]);
    expect(wantsFile([], "/a.ts", false)).toBe(false);
    expect(wantsFile([{ scheme: "untitled", pattern: { glob: "**/*" } }], "/a.ts", false)).toBe(false);
  });
});
