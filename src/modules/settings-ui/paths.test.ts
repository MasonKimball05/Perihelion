import { describe, expect, it } from "vitest";
import { fullPath, withoutTilde, withTilde } from "./paths";

describe("paths in Settings", () => {
  it("shortens your home folder to ~, and nothing that only looks like it", () => {
    expect(withTilde("/Users/me/code", "/Users/me")).toBe("~/code");
    expect(withTilde("/Users/me", "/Users/me")).toBe("~");
    expect(withTilde("/Users/meg/code", "/Users/me")).toBe("/Users/meg/code");
    expect(withTilde("C:/Users/me/code", "C:\\Users\\me")).toBe("~/code");
    expect(withTilde("/Volumes/work", "/Users/me")).toBe("/Volumes/work");
  });

  it("finds the whole path again", () => {
    expect(withoutTilde(" ~/code ", "/Users/me/")).toBe("/Users/me/code");
    expect(withoutTilde("~", "/Users/me")).toBe("/Users/me");
    expect(withoutTilde("~other/x", "/Users/me")).toBe("~other/x");
    expect(fullPath("~\\code", "C:\\Users\\me")).toBe("C:/Users/me/code");
    expect(fullPath("D:\\tools\\claude.exe", "C:/Users/me")).toBe("D:\\tools\\claude.exe");
  });

  it("leaves a bare name to be found on PATH", () => {
    expect(fullPath("claude", "/Users/me")).toBeNull();
    expect(fullPath("", "/Users/me")).toBeNull();
  });
});
