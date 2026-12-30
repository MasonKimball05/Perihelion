// The update page: a new version, what's in it, and what to do about it.

import { openReleaseNotes } from ".";
import { closeTab } from "../../workspace";
import type { ViewTab } from "../../moduleApi";
import { act, headline, megabytes, thisVersion, useUpdates } from "./state";
import { PageNotes } from "./Text";

export function UpdateTab({ tab }: { tab: ViewTab }) {
  const updates = useUpdates();
  const { status: s, info } = updates;
  const offered = s.phase === "available" || s.phase === "failed";
  const again = ["idle", "current", "unavailable", "blocked"].includes(s.phase);
  const about = [s.phase !== "current" && megabytes(s.found?.size ?? 0), `You have ${thisVersion(info)}`].filter(Boolean).join(". ");

  return (
    <div className="updates">
      <header>
        <h1>{headline(updates)}</h1>
        <p className="updates-about">{about}.</p>
        {s.reason && <p className={s.phase === "failed" ? "error-text" : ""}>{s.reason}</p>}
        {s.phase === "available" && !info.build && info.version && (
          <p>Yours was built on this computer, so it may have changes the release doesn't. Installing replaces it.</p>
        )}
        {s.phase === "downloading" && (
          <div className="updates-progress" aria-live="polite">
            <progress max={100} value={s.percent} aria-label={s.step} />
            <span>{s.step}</span>
          </div>
        )}
        <div className="updates-actions">
          {offered && (
            <>
              <button className="primary" onClick={() => act.start(s.phase === "failed" && s.onQuit)}>
                {s.phase === "failed" ? "Try Again" : "Update & Restart"}
              </button>
              {s.phase === "available" && <button onClick={() => act.start(true)}>Install When I Quit</button>}
              <button onClick={() => void act.skip().then(() => closeTab(tab.id))}>Skip This Version</button>
            </>
          )}
          {s.phase === "downloading" && <button onClick={act.cancel}>Cancel</button>}
          {s.phase === "ready" && (
            <>
              <button className="primary" onClick={act.restart}>
                Restart Now
              </button>
              <button onClick={act.discard}>Don't Install</button>
            </>
          )}
          {again && (
            <button className="primary" onClick={() => act.check(true)}>
              Check Now
            </button>
          )}
          {again && <button onClick={openReleaseNotes}>Release Notes</button>}
        </div>
        {(s.phase === "available" || s.phase === "ready") && (
          <p className="updates-about">Restarting closes your terminals. Perihelion asks about unsaved files first and opens your tabs again.</p>
        )}
      </header>
      {s.found?.notes && (
        <section className="updates-notes">
          <PageNotes text={s.found.notes} />
        </section>
      )}
    </div>
  );
}
