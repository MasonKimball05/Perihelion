// How long the local model has been working and how many tokens it used,
// for the panel (one line above the input) and the activity window. The
// numbers live on the Conversation (agent.ts); this ticks the clock.

import { useEffect, useState } from "react";
import type { Usage } from "./agent";

/** 1:05, 12:40, 1:02:03 */
export function clock(ms: number): string {
  const s = Math.floor(ms / 1000);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const pad = (n: number) => String(n).padStart(2, "0");
  return h ? `${h}:${pad(m)}:${pad(s % 60)}` : `${m}:${pad(s % 60)}`;
}

/** 950, 12.4k, 1.3M */
export function tokens(n: number): string {
  if (n < 1000) return String(n);
  if (n < 1e6) return `${(n / 1000).toFixed(n < 1e4 ? 1 : 0)}k`;
  return `${(n / 1e6).toFixed(1)}M`;
}

/** Re-renders every second while the model works, and returns the time so far. */
export function useElapsed(u: Usage): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!u.since) return;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [u.since]);
  return u.since ? Math.max(0, now - u.since) : u.turn.ms;
}

const TOKEN_TITLE =
  "Read: the conversation the model takes in on each request (each tool step sends it again). Written: what it wrote back, thinking included.";

/** "Working 0:42 · 3.1k read · 412 written" while busy; the last message's totals after. */
export function UsageLine({ usage, busy }: { usage: Usage; busy: boolean }) {
  const ms = useElapsed(usage);
  if (!usage.requests) return null;
  const t = usage.turn;
  const total = usage.input + usage.output;
  return (
    <div className="lai-usage" title={TOKEN_TITLE}>
      <span className={busy ? "lai-usage-live" : undefined}>
        {busy ? "Working" : "Took"} {clock(ms)}
      </span>
      <span>
        {tokens(t.input)} read · {tokens(t.output)} written
      </span>
      {total !== t.input + t.output && <span className="muted">{tokens(total)} in this conversation</span>}
      {(t.reviews ?? 0) > 0 && (
        <span title="Pair mode: Claude reviews of the local model's changes for this message (your Claude subscription)">
          {t.reviews} Claude review{t.reviews === 1 ? "" : "s"}
        </span>
      )}
    </div>
  );
}

/** The fuller version for the activity window's header. */
export function UsageDetail({ usage, busy }: { usage: Usage; busy: boolean }) {
  const ms = useElapsed(usage);
  if (!usage.requests) return null;
  const work = usage.workMs + (usage.since ? ms : 0);
  return (
    <dl className="act-usage" title={TOKEN_TITLE}>
      <div>
        <dt>{busy ? "Working for" : "Last message took"}</dt>
        <dd className={busy ? "lai-usage-live" : undefined}>{clock(ms)}</dd>
      </div>
      <div>
        <dt>This message</dt>
        <dd>
          {tokens(usage.turn.input)} read · {tokens(usage.turn.output)} written
        </dd>
      </div>
      <div>
        <dt>Whole conversation</dt>
        <dd>
          {tokens(usage.input + usage.output)} tokens · {usage.requests} request{usage.requests === 1 ? "" : "s"} · {clock(work)} working
          {(usage.reviews ?? 0) > 0 ? ` · ${usage.reviews} Claude review${usage.reviews === 1 ? "" : "s"}` : ""}
        </dd>
      </div>
    </dl>
  );
}
