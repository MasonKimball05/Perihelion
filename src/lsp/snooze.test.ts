import { expect, it } from "vitest";
import { timeToSnooze } from "./snooze";

it("snoozes a window left alone long enough, unless something needs it", () => {
  const min = 60_000;
  expect(timeToSnooze(20 * min, 5 * min, 15, false)).toBe(true);
  expect(timeToSnooze(19 * min, 5 * min, 15, false)).toBe(false);
  expect(timeToSnooze(99 * min, null, 15, false)).toBe(false);
  expect(timeToSnooze(99 * min, 5 * min, 0, false)).toBe(false);
  expect(timeToSnooze(99 * min, 5 * min, 15, true)).toBe(false);
});
