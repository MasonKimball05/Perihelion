import { expect, it } from "vitest";
import { visited } from "./recentFiles";

it("lists the files you've been in, newest first and each once", () => {
  expect(visited(["b", "a"], "a")).toEqual(["a", "b"]);
  expect(visited(["b"], "c")).toEqual(["c", "b"]);
  expect(visited(Array.from({ length: 50 }, (_, i) => String(i)), "new")).toHaveLength(50);
});
