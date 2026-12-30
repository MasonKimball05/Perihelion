// Problems a language server only tells when it's asked ("pull diagnostics",
// which ESLint uses), beside those servers send by themselves. Pure parts;
// manager.ts asks.

import type { LspPosition } from "./positions";

export interface LspDiagnostic {
  range: { start: LspPosition; end: LspPosition };
  severity?: 1 | 2 | 3 | 4;
  message: string;
  source?: string;
}

/** An answer to textDocument/diagnostic. "unchanged" means what it said last time still holds. */
export type DiagnosticReport = { kind: "full"; resultId?: string; items: LspDiagnostic[] } | { kind: "unchanged"; resultId: string };

/** What a server advertises as diagnosticProvider. */
export interface DiagnosticProvider {
  identifier?: string;
  /** A change in one file can change another's problems. */
  interFileDependencies?: boolean;
}

/** The key a server's answers are kept under, apart from what it sends by itself. */
export const pulledKey = (server: string) => `${server} (asked)`;

/** Every list together, each problem once. */
export function mergeDiagnostics(lists: Iterable<LspDiagnostic[]>): LspDiagnostic[] {
  const seen = new Map<string, LspDiagnostic>();
  for (const d of [...lists].flat()) {
    const { start, end } = d.range;
    const key = JSON.stringify([start.line, start.character, end.line, end.character, d.message, d.source]);
    if (!seen.has(key)) seen.set(key, d);
  }
  return [...seen.values()];
}
