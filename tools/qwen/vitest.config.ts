// Only for tools/qwen/run.test.ts (see its header); the normal tests don't include it.
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: { include: ["tools/qwen/*.test.ts"], testTimeout: 60 * 60 * 1000 },
});
