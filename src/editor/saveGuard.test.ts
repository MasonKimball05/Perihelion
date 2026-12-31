import { describe, expect, it } from "vitest";
import { maySave } from "./saveGuard";

describe("saving over the disk", () => {
  it("saves a file only Perihelion changed", () => {
    expect(maySave({}, false)).toBe("yes");
    expect(maySave({}, true)).toBe("yes");
  });
  it("asks before replacing a version you haven't seen, and auto save just waits", () => {
    expect(maySave({ changedOnDisk: true }, false)).toBe("ask");
    expect(maySave({ changedOnDisk: true }, true)).toBe("wait");
    expect(maySave({ changedOnDisk: true, deleted: true }, false)).toBe("ask");
  });
  it("brings a deleted file back only when you save it yourself", () => {
    expect(maySave({ deleted: true }, false)).toBe("yes");
    expect(maySave({ deleted: true }, true)).toBe("wait");
  });
});
