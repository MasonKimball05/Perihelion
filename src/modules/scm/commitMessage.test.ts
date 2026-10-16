import { describe, expect, it } from "vitest";
import { cleanMessage, commitMessagePrompt } from "./commitMessage";

describe("writing the commit message", () => {
  it("asks with the diff, the new files and the project's style", () => {
    const p = commitMessagePrompt({ diff: "--- a/a.txt\n+++ b/a.txt\n+two\n", newFiles: ["new.txt"], recent: ["Menu bar and more windows support"], truncated: true });
    expect(p).toContain("```diff\n--- a/a.txt\n+++ b/a.txt\n+two\n```");
    expect(p).toContain("- Menu bar and more windows support");
    expect(p).toContain("New files (not in the diff below; read them if their content matters): new.txt");
    expect(p).toContain("cut short");
  });

  it("strips what the model wraps around it", () => {
    expect(cleanMessage("Add a branch picker\n\nLists remote branches too.")).toBe("Add a branch picker\n\nLists remote branches too.");
    expect(cleanMessage("```\nAdd a branch picker\n```")).toBe("Add a branch picker");
    expect(cleanMessage("Here's the commit message:\n\nFix the loop guard")).toBe("Fix the loop guard");
    expect(cleanMessage('"Fix the loop guard"')).toBe("Fix the loop guard");
    expect(cleanMessage('Say "hi" on start')).toBe('Say "hi" on start');
  });
});
