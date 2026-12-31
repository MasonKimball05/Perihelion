import { describe, expect, it } from "vitest";
import { describeEnd, howItEnded, jumpTo, readMark } from "./marks";

describe("the shell's marks", () => {
  it("reads them, with whatever else a shell adds", () => {
    expect(readMark("A;click_events=1")).toEqual({ is: "prompt" });
    expect(readMark("C")).toEqual({ is: "start" });
    expect(readMark("D;1")).toEqual({ is: "end", code: 1 });
    expect(readMark("D;0;aid=7")).toEqual({ is: "end", code: 0 });
    expect(readMark("D")).toEqual({ is: "end", code: null });
    expect(readMark("B")).toBeNull();
  });
  it("says how a command ended", () => {
    expect(howItEnded(0)).toBe("ok");
    expect(howItEnded(null)).toBe("ok");
    expect(howItEnded(130)).toBe("stopped");
    expect(describeEnd(1, 3210)).toBe("Exit code 1, after 3.2 s");
    expect(describeEnd(0, 125_000)).toBe("Worked, after 2 min 5 s");
    expect(describeEnd(130, 7_300_000)).toBe("Stopped, after 2 h 1 min");
  });
  it("finds the command before and after what's shown", () => {
    expect(jumpTo([2, 10, 40], 30, -1)).toBe(10);
    expect(jumpTo([2, 10, 40], 10, -1)).toBe(2);
    expect(jumpTo([2, 10, 40], 10, 1)).toBe(40);
    expect(jumpTo([2, 10, 40], 40, 1)).toBeNull();
    expect(jumpTo([], 0, -1)).toBeNull();
  });
});
