import { describe, expect, it } from "vitest";
import { itemLine } from "./host";
import type { Item } from "../../src/modules/local-ai/agent";

describe("itemLine", () => {
  it("shows the model's narration, not just [qwen]", () => {
    const a = { id: 1, kind: "assistant", text: "Let me check the\n  decorators first.", thinking: "", streaming: false } as Item;
    expect(itemLine(a)).toMatch(/\[qwen\] Let me check the decorators first\.$/);
  });
  it("includes thinking when present", () => {
    const a = { id: 2, kind: "assistant", text: "Editing now.", thinking: "The bug is an off-by-one.", streaming: false } as Item;
    expect(itemLine(a)).toMatch(/\[qwen\] \(thinking\) The bug is an off-by-one\. \/ Editing now\.$/);
  });
  it("falls back when the turn has no text", () => {
    const a = { id: 3, kind: "assistant", text: "", thinking: "", streaming: false } as Item;
    expect(itemLine(a)).toMatch(/\[qwen\] \(no text\)$/);
  });
  it("still labels tools", () => {
    const t = { id: 4, kind: "tool", label: "Read src/x.py" } as Item;
    expect(itemLine(t)).toMatch(/\[tool\] Read src\/x\.py$/);
  });
});
