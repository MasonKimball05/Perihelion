// Only for tools/bench/bench.test.ts, which runs models (see README.md). The
// graders' own checks (graders.test.ts) run with the normal tests.
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: { include: ["tools/bench/bench.test.ts"], testTimeout: 6 * 60 * 60 * 1000 },
});
