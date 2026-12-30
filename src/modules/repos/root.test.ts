import { describe, expect, it } from "vitest";
import { reposRootFrom } from "./root";

const paths = { home: "/Users/me", reposRoot: "/Users/me/projects/GitHub" };

describe("reposRootFrom", () => {
  it("uses Perihelion's default when the setting is empty", () => {
    expect(reposRootFrom("", paths)).toBe("/Users/me/projects/GitHub");
    expect(reposRootFrom("   ", paths)).toBe("/Users/me/projects/GitHub");
  });

  it("starts ~ paths at the home folder", () => {
    expect(reposRootFrom("~/code", paths)).toBe("/Users/me/code");
    expect(reposRootFrom("~", paths)).toBe("/Users/me");
  });

  it("keeps a full path and drops a trailing slash", () => {
    expect(reposRootFrom("/Volumes/work/repos/", paths)).toBe("/Volumes/work/repos");
  });
});
