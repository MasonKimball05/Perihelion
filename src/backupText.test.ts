import { describe, expect, it } from "vitest";
import { BEHIND, fingerprint, judge, withLineEndings } from "./backupText";

describe("copies of unsaved edits", () => {
  it("restores onto the file they were made from, and asks when it changed", () => {
    const copy = { disk: fingerprint("one\r\ntwo"), text: "one\nTWO" };
    expect(judge(copy, "one\r\ntwo")).toBe("restore");
    expect(judge(copy, "one\r\n2")).toBe("conflict");
    expect(judge(copy, undefined)).toBe("restore");
    expect(judge(copy, "one\r\nTWO")).toBe("same");
  });
  it("tells texts apart, and no file from an empty one", () => {
    expect(new Set([fingerprint(undefined), fingerprint(""), fingerprint("ab"), fingerprint("ba")]).size).toBe(4);
  });
});

describe("line endings", () => {
  it("keeps the file's own when saving", () => {
    expect(withLineEndings("a\nb\nc", "a\r\nb\r\n")).toBe("a\r\nb\r\nc");
    expect(withLineEndings("a\nb", "a\nb")).toBe("a\nb");
    expect(withLineEndings("a\nb", "a\nb\nc\r\n")).toBe("a\nb");
    expect(withLineEndings("a\nb", undefined)).toBe("a\nb");
  });
});

it("still warns after a second crash if the file had already changed on disk", () => {
  const copy = { disk: BEHIND, text: "mine" };
  expect([judge(copy, "theirs"), judge(copy, "mine"), judge(copy, undefined)]).toEqual(["conflict", "same", "restore"]);
});
