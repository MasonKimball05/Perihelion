import { expect, it } from "vitest";
import { readHints, type LspHint } from "./hints";
import { mergeDiagnostics, type LspDiagnostic } from "./pulled";

const at = (line: number, character: number) => ({ line, character });

it("shows inline hints in the file's order, names only if you like", () => {
  const all: LspHint[] = [
    { position: at(2, 4), label: [{ value: ": " }, { value: "Map<string,\n  number>" }], kind: 1 },
    { position: at(0, 9), label: "width:", kind: 2, paddingRight: true },
    { position: at(1, 0), label: "  " },
  ];
  expect(readHints(all, "all").map((h) => [h.text, h.before])).toEqual([["width: ", true], [": Map<string, number>", false]]);
  expect(readHints(all, "names").map((h) => h.text)).toEqual(["width: "]);
  expect(readHints(all, "off")).toEqual([]);
});

it("cuts a long type short but keeps all of it", () => {
  const [h] = readHints([{ position: at(0, 0), label: `: ${"x".repeat(90)}`, kind: 1 }], "all");
  expect([h.text.length, h.text.endsWith("…"), h.full.length]).toEqual([40, true, 92]);
});

it("lists a problem once when a server both sends it and answers with it", () => {
  const d = (message: string, line = 0): LspDiagnostic => ({ message, source: "x", range: { start: at(line, 0), end: at(line, 1) } });
  expect(mergeDiagnostics([[d("a"), d("b")], [d("a"), d("a", 3)]]).map((x) => `${x.message}${x.range.start.line}`)).toEqual(["a0", "b0", "a3"]);
});
