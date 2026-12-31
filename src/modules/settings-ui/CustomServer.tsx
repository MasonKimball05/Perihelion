// Language servers of your own: adding one, and changing its command. They're
// "languageServers" in settings.json; anything else set there for one stays.

import { useState } from "react";
import { ask } from "@tauri-apps/plugin-dialog";
import type { LanguageServer } from "../../settings";
import { PathInput, TextInput } from "./inputs";
import { joinArgs, nameProblem, splitArgs, splitList } from "./serverText";
import { writeSetting } from "./write";

export function ServerFields({ name, server }: { name: string; server: LanguageServer }) {
  const set = (key: keyof LanguageServer, value: unknown) => writeSetting(["languageServers", name, key], value);
  const remove = async () => {
    const yes = await ask(`Remove ${name} from your settings?`, { title: "Remove language server", kind: "warning", okLabel: "Remove", cancelLabel: "Keep it" });
    if (yes) await writeSetting(["languageServers", name], undefined);
  };
  return (
    <div className="sui-server">
      <span>Command</span>
      <div>
        <PathInput label={`${name}: command`} value={server.command} pick="file" placeholder="lua-language-server" onCommit={(t) => t && set("command", t)} />
      </div>
      <span>Arguments</span>
      <TextInput label={`${name}: arguments`} value={joinArgs(server.args ?? [])} placeholder="--stdio" mono onCommit={(t) => set("args", splitArgs(t))} />
      <span>Languages</span>
      <TextInput label={`${name}: languages`} value={(server.languages ?? [name]).join(", ")} placeholder="lua" mono onCommit={(t) => splitList(t).length && set("languages", splitList(t))} />
      <button className="link" onClick={remove}>
        Remove
      </button>
    </div>
  );
}

export function AddServer({ taken }: { taken: string[] }) {
  const [draft, setDraft] = useState<{ name: string; command: string } | null>(null);
  if (!draft)
    return (
      <div className="sui-row">
        <button className="sui-button" onClick={() => setDraft({ name: "", command: "" })}>
          Add a server…
        </button>
      </div>
    );
  const problem = nameProblem(draft.name, taken);
  const args = splitArgs(draft.command);
  const add = async () => {
    await writeSetting(["languageServers", draft.name], { command: args[0], args: args.slice(1), languages: [draft.name] });
    setDraft(null);
  };
  return (
    <form
      className="sui-row sui-server"
      onSubmit={(e) => {
        e.preventDefault();
        if (draft.name && !problem && args.length) void add();
      }}
    >
      <span>Language</span>
      <input className="sui-input mono" autoFocus aria-label="Language" placeholder="lua" spellCheck={false} value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value.trim() })} />
      <span>Command</span>
      <input className="sui-input mono" aria-label="Command" placeholder="lua-language-server --stdio" spellCheck={false} value={draft.command} onChange={(e) => setDraft({ ...draft, command: e.target.value })} />
      <span className="sui-server-end">
        <button className="sui-button" type="submit" disabled={!draft.name || !!problem || !args.length}>
          Add
        </button>
        <button className="link" type="button" onClick={() => setDraft(null)}>
          Cancel
        </button>
        {problem && <span className="sui-warn">{problem}</span>}
      </span>
    </form>
  );
}
