import { expect, it } from "vitest";
import { isImage, nextZoom, sizeText } from "./imageFiles";

it("opens pictures as pictures, and SVG as the text it is", () => {
  expect(["/a/b.PNG", "x.jpeg", "favicon.ico"].every(isImage)).toBe(true);
  expect(["logo.svg", "png", "a.png.txt"].some(isImage)).toBe(false);
});
it("steps the zoom and stops at the ends", () => {
  expect([nextZoom(1, 1), nextZoom(1, -1), nextZoom(16, 1), nextZoom(0.1, -1)]).toEqual([1.5, 0.75, 16, 0.1]);
});
it("says sizes the short way", () => {
  expect([sizeText(12), sizeText(2048), sizeText(50 * 1024), sizeText(3.5 * 1024 * 1024)]).toEqual(["12 bytes", "2.0 KB", "50 KB", "3.5 MB"]);
});
