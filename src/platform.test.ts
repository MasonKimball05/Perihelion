import { describe, expect, it } from "vitest";
import { toWebPath } from "./platform";
import { pathToUri, uriToPath } from "./lsp/positions";

describe("Windows paths", () => {
  it("uses forward slashes in the UI", () => {
    expect(toWebPath("C:\\Users\\Admin\\Lisp-Project", true)).toBe("C:/Users/Admin/Lisp-Project");
    expect(toWebPath("\\\\?\\C:\\x", true)).toBe("C:/x");
    expect(toWebPath("/Users/me/a\\b", false)).toBe("/Users/me/a\\b");
  });
  it("round-trips drive-letter paths through file URIs", () => {
    expect(pathToUri("C:/Users/Admin/my proj/a.py")).toBe("file:///c%3A/Users/Admin/my%20proj/a.py");
    expect(uriToPath("file:///c%3A/Users/Admin/my%20proj/a.py")).toBe("C:/Users/Admin/my proj/a.py");
    expect(uriToPath("file:///C:/x.py")).toBe("C:/x.py");
    expect(pathToUri("/Users/me/a.py")).toBe("file:///Users/me/a.py");
    expect(uriToPath("file:///Users/me/a.py")).toBe("/Users/me/a.py");
  });
});
