import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { fileIcons } from "./tools/icons/plugin.ts";
// @ts-expect-error type error without @types/node package
import process from "node:process";
const host = process.env.TAURI_DEV_HOST;

export default defineConfig(() => ({
  plugins: [react(), fileIcons()],
  clearScreen: false,
  // Two pages: the IDE itself, and the History view (KrakenLite's UI), which the
  // IDE shows inside an editor tab.
  build: {
    // A desktop app loads from disk, so one big bundle is fine.
    chunkSizeWarningLimit: 4000,
    rollupOptions: {
      input: { main: "index.html", graph: "graph.html" },
    },
  },
  server: {
    port: 1430,
    strictPort: true,
    host: host || false,
    hmr: host ? { protocol: "ws", host, port: 1431 } : undefined,
    watch: { ignored: ["**/src-tauri/**"] },
  },
  test: { include: ["src/**/*.test.ts", "tools/bench/graders.test.ts", "tools/release/release.test.ts", "tools/licenses/licenses.test.ts"] },
}));
