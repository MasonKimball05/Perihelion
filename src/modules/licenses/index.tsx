// Help → Third-Party Licenses: what Perihelion is made with, and the license of
// each. The text is THIRD_PARTY_LICENSES.txt, which tools/licenses writes. It's
// big and rarely read, so it's only loaded when the page is opened.

import { useEffect, useState } from "react";
import { registerCommand } from "../../commands";
import { registerTabView, type PerihelionModule } from "../../moduleApi";
import { openView } from "../../workspace";
import { matching, parseLicenses, type Licenses } from "./parse";
import "./licenses.css";

function LicensesTab() {
  const [all, setAll] = useState<Licenses | null>(null);
  const [failed, setFailed] = useState(false);
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  useEffect(() => {
    import("../../../THIRD_PARTY_LICENSES.txt?raw").then(
      (m) => setAll(parseLicenses(m.default)),
      () => setFailed(true),
    );
  }, []);
  if (!all) return <div className="licenses">{failed && <p>The licenses couldn't be loaded. They're also in THIRD_PARTY_LICENSES.txt, where Perihelion's source is.</p>}</div>;

  const shown = matching(all.groups, query);
  const toggle = (key: string, on: boolean) =>
    setOpen((was) => {
      const now = new Set(was);
      if (on) now.add(key);
      else now.delete(key);
      return now;
    });
  return (
    <div className="licenses">
      <h1>Third-Party Licenses</h1>
      <p>Perihelion is made with the software, fonts and pictures below. Packages with the same license text are listed together.</p>
      <input type="search" placeholder="Find a package" aria-label="Find a package" value={query} onChange={(e) => setQuery(e.target.value)} />
      {shown.length === 0 && <p>No package has that in its name.</p>}
      {shown.map((g) => {
        const key = g.packages[0];
        return (
          <details key={key} open={open.has(key)} onToggle={(e) => toggle(key, e.currentTarget.open)}>
            <summary>{g.packages.map((p) => p.replace(/ https?:\/\/\S+$/, "")).join(", ")}</summary>
            {open.has(key) && <pre>{`${g.packages.join("\n")}\n\n${g.text}`}</pre>}
          </details>
        );
      })}
    </div>
  );
}

export const licensesModule: PerihelionModule = {
  id: "licenses",
  name: "Third-Party Licenses",
  description: "The licenses of what Perihelion is made with.",
  activate() {
    registerTabView({ id: "licenses", component: LicensesTab });
    registerCommand({ id: "help.licenses", category: "Perihelion", title: "Third-Party Licenses", run: () => openView("licenses", "Third-Party Licenses") });
  },
};
