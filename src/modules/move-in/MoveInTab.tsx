// The "Move in" screen: what VS Code has that you don't, each with a switch,
// and what has to stay behind.

import { useEffect, useRef, useState } from "react";
import { getState, subscribe, toast, useStore } from "../../store";
import { openFile, settingsPath } from "../../workspace";
import { allCommands, keyFor, runCommand } from "../../commands";
import { Switch } from "../settings-ui/inputs";
import { showKey } from "../settings-ui/SettingsView";
import { bringIn, findSources, planFor, undo, type Moved, type Source } from "./load";
import { losers, type Item, type Plan } from "./vscode";

const LEFT_SHOWN = 8;

export function MoveInTab({ active }: { active: boolean }) {
  const settingsError = useStore((s) => s.settingsError);
  const [sources, setSources] = useState<Source[] | null>(null);
  const [source, setSource] = useState<Source | null>(null);
  const [plan, setPlan] = useState<Plan | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [off, setOff] = useState<ReadonlySet<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [moved, setMoved] = useState<Moved | null>(null);
  const [allLeft, setAllLeft] = useState(false);
  const reading = useRef(0);

  const look = async (from: Source | null) => {
    const turn = ++reading.current;
    try {
      const found = await findSources();
      const use = found.find((s) => s.user === from?.user) ?? found[0] ?? null;
      const next = use && (await planFor(use));
      if (turn !== reading.current) return;
      setSources(found);
      setSource(use);
      setPlan(next);
      setError(null);
    } catch (e) {
      if (turn !== reading.current) return;
      setPlan(null);
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  // Read again when you come back to it, and when your settings change under it.
  const latest = useRef(source);
  latest.current = source;
  useEffect(() => {
    if (!active) return;
    void look(latest.current);
    let { settings } = getState();
    const again = () => void look(latest.current);
    const stop = subscribe(() => {
      if (getState().settings === settings) return;
      ({ settings } = getState());
      again();
    });
    window.addEventListener("focus", again);
    return () => {
      stop();
      window.removeEventListener("focus", again);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active]);

  const items = plan ? [...plan.settings, ...plan.keys, ...plan.snippets] : [];
  const chosen = items.filter((i) => !off.has(i.id));
  const lost = losers(chosen, allCommands().map((c) => ({ id: c.id, title: c.title, key: keyFor(c.id) })));

  const go = async () => {
    setBusy(true);
    try {
      const m = await bringIn(chosen);
      setMoved(m);
      await look(source);
    } catch (e) {
      toast(`Couldn't finish: ${e instanceof Error ? e.message : e}`, "error");
    } finally {
      setBusy(false);
    }
  };
  const back = async () => {
    if (!moved) return;
    setBusy(true);
    try {
      const kept = await undo(moved);
      setMoved(null);
      if (kept.length) toast(`Left alone, because it changed since: ${kept.join(", ")}.`);
      await look(source);
    } catch (e) {
      toast(`Couldn't put everything back: ${e instanceof Error ? e.message : e}`, "error");
    } finally {
      setBusy(false);
    }
  };

  const row = (i: Item) => {
    const say = (v: string) => (i.key ? (v ? <kbd>{showKey(v)}</kbd> : "no shortcut") : v);
    const takes = i.key?.binding ? lost.filter((l) => l.to === i.key!.command) : [];
    return (
      <div key={i.id} className={`sui-row ${off.has(i.id) ? "mi-off" : ""}`}>
        <div className="sui-text">
          <span className="sui-label">{i.label}</span>
          <div className="sui-desc mi-change">
            {i.was !== undefined && <span className="mi-was">{say(i.was)}</span>}
            {i.was !== undefined && <span aria-label="becomes">→</span>}
            <span className="mi-new">{say(i.value)}</span>
          </div>
          {i.note && <div className="sui-desc">{i.note}</div>}
          {takes.map((l) => (
            <div key={l.id} className="sui-desc mi-takes">
              {l.title} loses this key.
            </div>
          ))}
        </div>
        <Switch
          on={!off.has(i.id)}
          disabled={busy}
          label={`Bring over ${i.label}`}
          onChange={(on) => {
            const next = new Set(off);
            if (on) next.delete(i.id);
            else next.add(i.id);
            setOff(next);
          }}
        />
      </div>
    );
  };
  const group = (title: string, list: Item[]) =>
    list.length > 0 && (
      <div className="sui-group">
        <h3>{title}</h3>
        <div className="sui-card">{list.map(row)}</div>
      </div>
    );

  const name = source?.name ?? "VS Code";
  const left = plan?.left ?? [];
  return (
    <div className="sui mi">
      <div className="sui-content">
        <section className="sui-section" aria-label="Move in from VS Code">
          <h2>Move in from {name}</h2>
          <p className="sui-intro muted">
            Choose what to bring over from the {name} on this computer. It's only read, never changed, and you can undo this afterwards.
          </p>
          {sources && sources.length > 1 && (
            <div className="mi-sources seg" role="group" aria-label="Which editor">
              {sources.map((s) => (
                <button
                  key={s.user}
                  className={s.user === source?.user ? "on" : ""}
                  disabled={busy}
                  onClick={() => {
                    setOff(new Set());
                    setSource(s);
                    void look(s);
                  }}
                >
                  {s.name}
                </button>
              ))}
            </div>
          )}
          {settingsError && (
            <div className="sui-banner inline">
              Your settings.json has an error, so nothing can be added to it yet.
              <button className="link" onClick={() => openFile(settingsPath())}>
                Fix it
              </button>
            </div>
          )}
          {error && <div className="sui-banner inline">{error}</div>}
          {moved && (
            <div className="mi-done" role="status">
              <span>
                {moved.count ? `Brought over ${moved.count} ${moved.count === 1 ? "thing" : "things"}.` : "Nothing was brought over."}
                {moved.problems.map((p) => (
                  <span key={p} className="mi-problem">
                    {p}
                  </span>
                ))}
              </span>
              {moved.count > 0 && (
                <button className="sui-button" disabled={busy} onClick={back}>
                  Undo
                </button>
              )}
            </div>
          )}
          {sources?.length === 0 && !error && <p className="sui-none muted">There's no VS Code, VSCodium, Cursor or Windsurf with settings on this computer.</p>}
          {plan && (
            <>
              {items.length === 0 && (
                <p className="sui-none muted">{plan.same ? `Everything Perihelion can use from ${name} is already here.` : `${name} has nothing of yours that Perihelion can use.`}</p>
              )}
              {group("Settings", plan.settings)}
              {group("Shortcuts", plan.keys)}
              {group("Snippets", plan.snippets)}
              {items.length > 0 && (
                <div className="mi-go">
                  <button className="primary" disabled={busy || !chosen.length || !!settingsError} onClick={go}>
                    {busy ? "Bringing it over…" : `Bring over ${chosen.length === items.length ? "all " : ""}${chosen.length}`}
                  </button>
                  {plan.same > 0 && <span className="muted">{plan.same} more {plan.same === 1 ? "is" : "are"} already the same here.</span>}
                </div>
              )}
              {left.length > 0 && (
                <div className="sui-group mi-left">
                  <h3>Stays in {name}</h3>
                  <div className="sui-card">
                    {(allLeft ? left : left.slice(0, LEFT_SHOWN)).map((l, n) => (
                      <div key={n} className="mi-left-row">
                        <span className="mi-left-name">{l.name}</span>
                        <span className="muted">{l.why}</span>
                      </div>
                    ))}
                    {left.length > LEFT_SHOWN && (
                      <button className="link mi-more" onClick={() => setAllLeft(!allLeft)}>
                        {allLeft ? "Show fewer" : `Show all ${left.length}`}
                      </button>
                    )}
                  </div>
                </div>
              )}
              <p className="mi-extensions muted">
                VS Code's extensions don't run in Perihelion. It has its own language servers, themes and snippets in{" "}
                <button className="link" onClick={() => void runCommand("view.extensions").catch(() => {})}>
                  Extensions
                </button>
                .
              </p>
            </>
          )}
        </section>
      </div>
    </div>
  );
}
