// A "check after changes" row (check.ts): the command Perihelion ran after the
// local model's changes, and what came of it. The transcript and the
// activity window both show it.

import type { Item } from "./agent";

type CheckItem = Extract<Item, { kind: "check" }>;

const secs = (ms?: number) => (ms ? ` (${(ms / 1000).toFixed(1)} s)` : "");

/** "/long/path/to/ruff check …" → "ruff check …", trimmed (the full command is in the tooltip). */
export function shortCommand(command: string): string {
  const m = command.trim().match(/^("([^"]+)"|(\S+))(.*)$/s);
  if (!m) return command;
  const program = (m[2] ?? m[3]).split(/[\\/]/).pop()!;
  const short = program + m[4];
  return short.length > 70 ? short.slice(0, 69) + "…" : short;
}

function headline(c: CheckItem): string {
  const cmd = c.command ? `\`${shortCommand(c.command)}\`` : "the check";
  switch (c.status) {
    case "running":
      return "Checking its changes…";
    case "passed":
      return `${cmd} passed${secs(c.ms)}`;
    case "failed":
      return c.relevant?.length
        ? `${cmd} found ${c.relevant.length} problem line${c.relevant.length === 1 ? "" : "s"} in the changed files${c.sentBack ? ": sent back to fix" : ""}`
        : `${cmd} failed${secs(c.ms)}`;
    case "error":
      return `Couldn't check: ${cmd}`;
  }
}

export function CheckRow({ item }: { item: CheckItem }) {
  return (
    <div className={`lai-check lai-check-${item.status}`} aria-live="polite">
      <div className="lai-check-head">
        <span className="lai-check-dot" />
        <span className="lai-check-title" title={item.command || undefined}>
          {headline(item)}
        </span>
      </div>
      {item.note && <div className="lai-check-note">{item.note}</div>}
      {item.relevant && item.relevant.length > 0 && <pre className="lai-check-lines">{item.relevant.join("\n")}</pre>}
      {item.output && item.status !== "passed" && (
        <details className="lai-check-output">
          <summary>All output</summary>
          <pre>{item.output}</pre>
        </details>
      )}
    </div>
  );
}
