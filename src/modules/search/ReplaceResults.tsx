// What a replace would change: each match with its old and new text, ticked
// until you untick it. Nothing is changed before you press Replace.

import { useEffect, useRef, useState } from "react";
import * as api from "../../api";
import { useStore } from "../../store";
import { keepTab, openFile } from "../../workspace";
import { FileIcon } from "../../ui/FileIcon";
import { plural } from "../../lsp/edits";
import { applyReplace, previewReplace } from "./replace";
import { countMatches, kept, matchKey, type ReplaceFile, type ReplacePreview } from "./replacePlan";
import "./replace.css";
import { pressable } from "../../ui/pressable";

interface Props {
  root: string;
  query: string;
  regex: boolean;
  caseSensitive: boolean;
  replacement: string;
  only: api.FileFilter;
}

export function ReplaceResults({ root, query, regex, caseSensitive, replacement, only }: Props) {
  const fsVersion = useStore((s) => s.fsVersion);
  const [found, setFound] = useState<(ReplacePreview & { of: string }) | null>(null);
  const [skipped, setSkipped] = useState<ReadonlySet<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const [working, setWorking] = useState(false);
  const [round, setRound] = useState(0);
  const run = useRef(0);
  const asked = JSON.stringify([root, query, regex, caseSensitive, replacement, only]);

  // What was unticked belongs to these matches; another search starts over.
  useEffect(() => setSkipped(new Set()), [root, query, regex, caseSensitive, only]);

  useEffect(() => {
    const id = ++run.current;
    setError(null);
    if (!query) return setFound(null);
    const timer = setTimeout(() => {
      previewReplace(root, query, regex, caseSensitive, replacement, only).then(
        (p) => id === run.current && setFound({ ...p, of: asked }),
        (e) => id === run.current && setError(String(e)),
      );
    }, 200);
    return () => clearTimeout(timer);
  }, [asked, round, fsVersion]);

  const files = found?.files ?? [];
  // While the list catches up with what's typed, it isn't what would be replaced.
  const ready = found?.of === asked && !working;
  const chosen = kept(files, skipped);
  const n = countMatches(chosen);

  const toggle = (keys: string[], on: boolean) => {
    const next = new Set(skipped);
    for (const k of keys) if (on) next.delete(k);
      else next.add(k);
    setSkipped(next);
  };
  const replace = async () => {
    setWorking(true);
    try {
      if (await applyReplace(root, chosen)) setFound(null);
    } catch (e) {
      setError(String(e instanceof Error ? e.message : e));
    } finally {
      setWorking(false);
      setRound((r) => r + 1);
    }
  };

  return (
    <>
      <div className="search-summary muted replace-summary">
        {error ? (
          <span className="error-text">{error}</span>
        ) : found?.tooMany ? (
          <span className="error-text">There are more than {countMatches(files).toLocaleString()} matches. Search for something narrower to replace it.</span>
        ) : !query ? null : !found ? (
          "Searching…"
        ) : !files.length ? (
          "No results"
        ) : (
          <button className="primary" disabled={!n || !ready} onClick={() => void replace()}>
            {working ? "Replacing…" : !n ? "Nothing to replace" : `${replacement ? "Replace" : "Remove"} ${n.toLocaleString()} in ${plural(chosen.length, "file")}`}
          </button>
        )}
      </div>
      <div className="search-results">{!found?.tooMany && files.map((f) => <File key={f.path} root={root} file={f} skipped={skipped} onToggle={toggle} />)}</div>
    </>
  );
}

function File({ root, file, skipped, onToggle }: { root: string; file: ReplaceFile; skipped: ReadonlySet<string>; onToggle: (keys: string[], on: boolean) => void }) {
  const { path, matches } = file;
  const keys = matches.map((m) => matchKey(path, m));
  const on = keys.filter((k) => !skipped.has(k)).length;
  const box = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (box.current) box.current.indeterminate = on > 0 && on < keys.length;
  });
  return (
    <div className="search-file replace-file">
      <label className="search-file-name" title={path}>
        <input ref={box} type="checkbox" checked={on === keys.length} onChange={(e) => onToggle(keys, e.target.checked)} aria-label={`Replace in ${path}`} />
        <FileIcon path={path} />
        {api.basename(path)} <span className="muted">{path.includes("/") ? api.dirname(path) : ""}</span>
        <span className="badge">{matches.length}</span>
      </label>
      {matches.map((m, i) => (
        <div key={keys[i]} className={`search-hit ${skipped.has(keys[i]) ? "skipped" : ""}`}>
          <input type="checkbox" checked={!skipped.has(keys[i])} onChange={(e) => onToggle([keys[i]], e.target.checked)} aria-label={`Replace on line ${m.line + 1}`} />
          <span
            className="hit-text"
            title={`Line ${m.line + 1}`}
            {...pressable(() => openFile(`${root.replace(/\/+$/, "")}/${path}`, { line: m.line + 1, col: m.start + 1, length: m.end - m.start }, { preview: true }))}
            onDoubleClick={() => keepTab()}
          >
            {m.before.length > 12 ? "…" + m.before.slice(-12).replace(/^…/, "") : m.before}
            <del>{m.text}</del>
            <ins>{m.insert}</ins>
            {m.after}
          </span>
        </div>
      ))}
    </div>
  );
}
