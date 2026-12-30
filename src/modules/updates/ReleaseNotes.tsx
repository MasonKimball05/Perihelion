// Release Notes: the parts of Perihelion on the left, a dot on the newest version's
// until you've looked, and the notes for the chosen one on the right.

import { useEffect, useMemo, useState } from "react";
import text from "../../../RELEASE_NOTES.md?raw";
import { KINDS, parseNotes } from "./notes";
import { markSeen, thisVersion, useUpdates } from "./state";
import { Words } from "./Text";

export function ReleaseNotes() {
  const { info } = useUpdates();
  const releases = useMemo(() => parseNotes(text), []);
  const newest = releases[0].version;
  const [chosen, choose] = useState({ version: newest, area: releases[0].areas[0].name });
  const area = releases.find((r) => r.version === chosen.version)?.areas.find((a) => a.name === chosen.area);
  useEffect(() => {
    if (chosen.version === newest) markSeen(chosen.version, chosen.area);
  }, [chosen, newest]);
  const seen = info.seenVersion === newest ? info.seen : [];

  return (
    <div className="release-notes">
      <nav aria-label="Release notes">
        {releases.map((r) => (
          <div key={r.version}>
            <h2>{r.version}</h2>
            {r.areas.map((a) => {
              const unseen = r.version === newest && !seen.includes(a.name);
              return (
                <button
                  key={a.name}
                  aria-current={r.version === chosen.version && a.name === chosen.area}
                  title={unseen ? "You haven't looked at this yet" : undefined}
                  onClick={() => choose({ version: r.version, area: a.name })}
                >
                  {a.name}
                  {unseen && <span className="release-dot" aria-label="new" />}
                </button>
              );
            })}
          </div>
        ))}
      </nav>
      <article className="updates-notes">
        <h1>{chosen.area}</h1>
        {area &&
          KINDS.filter((k) => area.notes[k.kind].length).map((k) => (
            <section key={k.kind}>
              <h3>{k.title}</h3>
              <ul>
                {area.notes[k.kind].map((n, i) => (
                  <li key={i}>
                    <Words text={n} />
                  </li>
                ))}
              </ul>
            </section>
          ))}
        <p className="updates-about">
          You have {thisVersion(info)}
          {info.before && `, updated from ${info.before}`}.
        </p>
      </article>
    </div>
  );
}
