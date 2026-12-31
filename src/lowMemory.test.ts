import { describe, expect, it } from "vitest";
import type { ServerConfig } from "./lsp/servers";
import { isThisComputer, leanServers, scrollback, snoozeMinutes, whatChanged, withoutSmallModels } from "./lowMemory";
import { DEFAULT_SETTINGS, type Settings } from "./settings";

const server = (name: string, languages: string[]): ServerConfig => ({ name, label: name, command: name, args: [], languages });
const with_ = (more: Partial<Settings>): Settings => ({ ...DEFAULT_SETTINGS, ...more });
// In the catalog's order (language_servers.rs), where Tailwind comes before TypeScript.
const ALL = [
  server("basedpyright", ["python"]),
  server("ruff", ["python"]),
  server("tailwindcss", ["html", "typescriptreact"]),
  server("typescript", ["typescript", "typescriptreact"]),
  server("eslint", ["typescript", "typescriptreact"]),
];

describe("low memory mode", () => {
  it("changes nothing while it's off", () => {
    expect([snoozeMinutes(DEFAULT_SETTINGS), scrollback(DEFAULT_SETTINGS), withoutSmallModels(DEFAULT_SETTINGS)]).toEqual([15, 10_000, false]);
  });
  it("snoozes after five minutes, or sooner if you said so", () => {
    expect([15, 0, 3].map((snoozeAfter) => snoozeMinutes(with_({ lowMemory: true, snoozeAfter })))).toEqual([5, 5, 3]);
  });
  it("keeps each language's own server, whatever the order", () => {
    const lean = leanServers(ALL, () => false);
    expect(lean.map((s) => [s.name, s.languages])).toEqual([["basedpyright", ["python"]], ["tailwindcss", ["html"]], ["typescript", ["typescript", "typescriptreact"]]]);
    expect(lean[2].initializationOptions).toEqual({ disableAutomaticTypingAcquisition: true });
    expect(leanServers(ALL.slice(4), () => false).map((s) => s.name)).toEqual(["eslint"]);
  });
  it("keeps yours, and yours don't push another out", () => {
    const mine = [server("my-lint", ["typescript", "python"]), ...ALL];
    expect(leanServers(mine, (n) => n === "my-lint" || n === "ruff").map((s) => s.name)).toEqual(["my-lint", "basedpyright", "ruff", "tailwindcss", "typescript"]);
  });
  it("leaves models on another computer alone", () => {
    expect(["http://localhost:11434", "http://127.0.0.1:1", "http://[::1]:11434", "", "http://my-pc:8090/ollama", "nonsense"].map(isThisComputer)).toEqual([true, true, true, true, false, false]);
    const far = with_({ lowMemory: true, localAi: { ...DEFAULT_SETTINGS.localAi, host: "http://my-pc:11434" } });
    expect(withoutSmallModels(far)).toBe(false);
    expect(whatChanged(far, []).join()).not.toMatch(/model|completions/);
  });
  it("says what it does without", () => {
    const list = whatChanged(DEFAULT_SETTINGS, ALL);
    expect(list).toContain("One language server for each language: ruff, eslint are off.");
    expect(list).toContain("tailwindcss runs only for languages without another server.");
    expect(list).toContain("No inline completions or search by meaning, as their models run on this computer.");
    expect(whatChanged(with_({ snoozeAfter: 5 }), []).join()).not.toMatch(/snooze/);
  });
});
