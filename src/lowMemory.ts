// Low memory mode ("lowMemory" in settings.json): one switch that does without
// what uses the most. Everything it changes is decided here, and `whatChanged`
// says what that is, so the Settings screen can't promise something else.
// Pure (lowMemory.test.ts).

import type { ServerConfig } from "./lsp/servers";
import type { Settings } from "./settings";

const SNOOZE_MINUTES = 5;
const LINES = 10_000;
const FEWER_LINES = 2_000;

/** Minutes until language servers snooze; 0 is never. */
export const snoozeMinutes = (s: Settings) => (s.lowMemory ? Math.min(s.snoozeAfter || SNOOZE_MINUTES, SNOOZE_MINUTES) : s.snoozeAfter);

/** How many lines a terminal keeps to scroll back through. */
export const scrollback = (s: Settings) => (s.lowMemory ? FEWER_LINES : LINES);

/** Whether an Ollama address is this computer. On another one, its models cost nothing here. */
export function isThisComputer(host: string): boolean {
  try {
    return /^(localhost|127(\.\d+){3}|\[::1\]|0\.0\.0\.0)$/.test(new URL(host.trim() || "http://localhost:11434").hostname);
  } catch {
    return false;
  }
}

/** Whether to leave out the small models that load by themselves: inline completions and search by meaning. */
export const withoutSmallModels = (s: Settings) => s.lowMemory && isThisComputer(s.localAi.host);

/** The catalog's servers that add to a language's own: linters, and Tailwind's class names. */
const HELPERS = new Set(["ruff", "eslint", "tailwindcss"]);

/**
 * One language server for each language: a helper goes where the catalog has
 * the language's own server too, whatever order they come in. Servers you
 * added yourself all stay, and never push another one out.
 */
export function leanServers(all: ServerConfig[], yours: (name: string) => boolean): ServerConfig[] {
  const helps = (c: ServerConfig) => HELPERS.has(c.name) && !yours(c.name);
  const taken = new Set(all.filter((c) => !helps(c) && !yours(c.name)).flatMap((c) => c.languages));
  return all.flatMap((c) => {
    if (helps(c)) {
      const languages = c.languages.filter((l) => !taken.has(l));
      return languages.length ? [{ ...c, languages }] : [];
    }
    // TypeScript's looks for packages' types on npm in a process of its own.
    if (c.name !== "typescript" || yours(c.name)) return [c];
    return [{ ...c, initializationOptions: { ...(c.initializationOptions as object), disableAutomaticTypingAcquisition: true } }];
  });
}

/** What low memory mode changes for these settings and servers, a line each. */
export function whatChanged(s: Settings, all: ServerConfig[]): string[] {
  const on = { ...s, lowMemory: true };
  const lean = leanServers(all, (n) => n in s.languageServers);
  const gone = all.filter((c) => !lean.some((l) => l.name === c.name)).map((c) => c.label);
  const fewer = all.filter((c) => lean.some((l) => l.name === c.name && l.languages.length < c.languages.length)).map((c) => c.label);
  const isOn = (model: string) => !["", "off"].includes(model.trim().toLowerCase());
  const models = withoutSmallModels(on) ? [isOn(s.localAi.inlineModel) && "inline completions", isOn(s.localAi.embedModel) && "search by meaning"].filter((m) => m !== false) : [];
  return [
    snoozeMinutes(on) !== s.snoozeAfter && `Language servers snooze after ${snoozeMinutes(on)} minutes${s.snoozeAfter ? ` instead of ${s.snoozeAfter}` : ""}.`,
    gone.length > 0 && `One language server for each language: ${gone.join(", ")} ${gone.length > 1 ? "are" : "is"} off.`,
    fewer.length > 0 && `${fewer.join(", ")} ${fewer.length > 1 ? "run" : "runs"} only for languages without another server.`,
    lean.some((c) => c.name === "typescript") && "TypeScript doesn't fetch types for packages that come without them.",
    `Terminals keep ${FEWER_LINES.toLocaleString("en-US")} lines instead of ${LINES.toLocaleString("en-US")}.`,
    models.length > 0 && `No ${models.join(" or ")}, as their models run on this computer.`,
    isThisComputer(s.localAi.host) && "The local model you chat with is unloaded a minute after its last answer.",
  ].filter((l) => l !== false);
}
