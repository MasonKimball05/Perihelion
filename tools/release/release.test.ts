import { describe, expect, it } from "vitest";
import { buildNumber, nextVersion, notesFor, pageText, publishedVersions } from "./lib";

describe("releases", () => {
  it("numbers them as Eclipse does", () => {
    const v = publishedVersions(["Perihelion 26.1.3.0", "Perihelion 26.1.10.1", "26.1.9.0", "Perihelion beta", "Perihelion 25.4.2.0"]);
    expect(v).toHaveLength(4);
    expect(nextVersion("week", v, 2026)).toBe("26.1.11.0");
    expect(nextVersion("minor", v, 2026)).toBe("26.1.10.2");
    expect(nextVersion("major", v, 2026)).toBe("26.2.0.0");
    expect(nextVersion("minor", v, 2027)).toBe("27.1.0.0");
    expect(nextVersion("week", [], 2026)).toBe("26.1.0.0");
  });

  it("builds are the minute they were made", () => {
    expect(buildNumber(new Date("2026-12-28T13:06:59Z"))).toBe("202612281306");
  });

  it("needs notes for the version it's making", () => {
    const text = "# 26.1.1.0\n## Git\n+ One\n# 26.1.0.0\n## Git\n+ Older\n";
    expect(pageText(notesFor(text, "26.1.1.0"), "11.0")).toBe("## Git\n### New\n- One\n\n<!-- needs macOS 11.0 -->");
    expect(() => notesFor(text, "26.1.2.0")).toThrow('Add "# 26.1.2.0"');
    expect(() => notesFor("# 26.1.1.0\n## Nowhere\n+ x", "26.1.1.0")).toThrow("isn't a part");
  });
});
