import { expect, it } from "vitest";
import { addBeside, afterClosing, besides, groupsFrom } from "./panes";

const list = [{ key: 1, group: 1 }, { key: 2, group: 2 }, { key: 3, group: 2 }, { key: 4, group: 3 }];

it("puts a split terminal beside the one it came from", () => {
  expect(addBeside(list, { key: 9, group: 0 }, 2).map((p) => [p.key, p.group])).toEqual([[1, 1], [2, 2], [9, 2], [3, 2], [4, 3]]);
  expect(addBeside(list, { key: 9, group: 7 }, 99).map((p) => p.key)).toEqual([1, 2, 3, 4, 9]);
});

it("stays with the terminals beside a closed one", () => {
  expect([afterClosing(list, 2, 2), afterClosing(list, 3, 3), afterClosing(list, 1, 1), afterClosing(list, 1, 3)]).toEqual([3, 2, 4, 3]);
  expect(afterClosing([list[0]], 1, 1)).toBeNull();
});

it("saves and restores what's side by side, and old sessions without it", () => {
  expect(besides(list)).toEqual([false, false, true, false]);
  let n = 0;
  expect(groupsFrom(besides(list).map((beside) => ({ beside })), () => ++n)).toEqual([1, 2, 2, 3]);
  expect(groupsFrom([{ beside: true }, {}], () => ++n)).toEqual([4, 5]);
});
