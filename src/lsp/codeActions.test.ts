import { describe, expect, it } from "vitest";
import { kindMatches, rankActions, toActions, type CodeAction } from "./codeActions";

describe("code actions", () => {
  it("normalises bare Commands into actions", () => {
    const out = toActions([{ title: "Run tests", command: "x.run", arguments: [1] }, { title: "Fix", kind: "quickfix", edit: { changes: {} } }]);
    expect(out[0]).toEqual({ title: "Run tests", command: { title: "Run tests", command: "x.run", arguments: [1] } });
    expect(out[1].kind).toBe("quickfix");
    expect(toActions(null)).toEqual([]);
  });

  it("matches kinds hierarchically", () => {
    expect(kindMatches("source.fixAll.ruff", ["source.fixAll"])).toBe(true);
    expect(kindMatches("source.fixAllOther", ["source.fixAll"])).toBe(false);
    expect(kindMatches("quickfix", [])).toBe(true);
    expect(kindMatches(undefined, ["source"])).toBe(false);
  });

  it("ranks preferred fixes first and disabled ones last", () => {
    const a = (title: string, extra: Partial<CodeAction> = {}) => ({ action: { title, ...extra } });
    const ranked = rankActions([
      a("Organize imports", { kind: "source.organizeImports" }),
      a("Can't extract", { kind: "refactor.extract", disabled: { reason: "no selection" } }),
      a("Import 'os'", { kind: "quickfix" }),
      a("Remove unused import", { kind: "quickfix", isPreferred: true }),
      a("Extract variable", { kind: "refactor.extract" }),
    ]).map((x) => x.action.title);
    expect(ranked).toEqual(["Remove unused import", "Import 'os'", "Extract variable", "Organize imports", "Can't extract"]);
  });
});

import { stepProblem } from "./problemNav";

describe("next / previous problem", () => {
  const d = (line: number, col: number, severity: "error" | "warning" | "hint" = "warning") => ({ path: "/a.py", line, col, severity, message: `${line}:${col}` });
  const list = [d(9, 1), d(2, 5, "error"), d(2, 1), d(5, 3, "hint")];
  it("moves forward and back, wrapping, skipping hints when there are warnings", () => {
    expect(stepProblem(list, 1, 1, 1)?.message).toBe("2:1");
    expect(stepProblem(list, 2, 1, 1)?.message).toBe("2:5");
    expect(stepProblem(list, 9, 1, 1)?.message).toBe("2:1");
    expect(stepProblem(list, 2, 1, -1)?.message).toBe("9:1");
    expect(stepProblem([d(5, 3, "hint")], 1, 1, 1)?.message).toBe("5:3");
    expect(stepProblem([], 1, 1, 1)).toBeNull();
  });
});
