// The marks a shell puts around its commands (OSC 133, see
// src-tauri/src/shell_marks.rs), without the drawing: what each means, and
// which command to jump to. Pure: tested in marks.test.ts.

export type Mark = { is: "prompt" } | { is: "start" } | { is: "end"; code: number | null };

/** "A", "C", "D;1", "D;0;aid=7"… Null for the ones that don't matter here. */
export function readMark(data: string): Mark | null {
  const [kind, code] = data.split(";");
  if (kind === "A") return { is: "prompt" };
  if (kind === "C") return { is: "start" };
  if (kind === "D") return { is: "end", code: /^\d+$/.test(code ?? "") ? Number(code) : null };
  return null;
}

export type Ended = "ok" | "failed" | "stopped";
/** 130 is Ctrl-C: you stopped it, so it didn't go wrong. */
export const howItEnded = (code: number | null): Ended => (code === 130 ? "stopped" : code ? "failed" : "ok");

/** "Exit code 1, after 3.2 s". */
export function describeEnd(code: number | null, ms: number): string {
  const s = ms / 1000;
  const took = s < 60 ? `${s.toFixed(1)} s` : s < 3600 ? `${Math.floor(s / 60)} min ${Math.floor(s % 60)} s` : `${Math.floor(s / 3600)} h ${Math.floor((s % 3600) / 60)} min`;
  const how = { ok: "Worked", failed: `Exit code ${code}`, stopped: "Stopped" }[howItEnded(code)];
  return `${how}, after ${took}`;
}

/** The line to put at the top for the command before or after what's shown. Null if there's none. */
export function jumpTo(lines: number[], top: number, step: 1 | -1): number | null {
  const there = lines.filter((l) => (step < 0 ? l < top : l > top));
  return there.length ? (step < 0 ? Math.max(...there) : Math.min(...there)) : null;
}
