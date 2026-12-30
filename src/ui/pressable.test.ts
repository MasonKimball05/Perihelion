import { describe, expect, it, vi } from "vitest";
import { pressable } from "./pressable";

const press = (key: string, more = {}, inside = false) => {
  const run = vi.fn();
  const row = {} as HTMLElement;
  const e = { key, currentTarget: row, target: inside ? ({} as HTMLElement) : row, preventDefault: vi.fn(), stopPropagation: vi.fn(), metaKey: false, ctrlKey: false, altKey: false, shiftKey: false };
  pressable(run, more).onKeyDown(e);
  return [run.mock.calls.length, e.preventDefault.mock.calls.length];
};

describe("rows you can press", () => {
  it("runs on Enter and Space, without the page scrolling, and leaves other keys", () => {
    expect(press("Enter")).toEqual([1, 1]);
    expect(press(" ")).toEqual([1, 1]);
    expect(press("a")).toEqual([0, 0]);
  });
  it("ignores keys meant for a button inside the row", () => {
    expect(press("Enter", {}, true)).toEqual([0, 0]);
  });
  it("opens with the right arrow and closes with the left", () => {
    expect(press("ArrowRight", { expanded: false })).toEqual([1, 1]);
    expect(press("ArrowRight", { expanded: true })).toEqual([0, 1]);
    expect(press("ArrowLeft", { expanded: true })).toEqual([1, 1]);
    expect(press("ArrowRight")).toEqual([0, 0]);
  });
});
