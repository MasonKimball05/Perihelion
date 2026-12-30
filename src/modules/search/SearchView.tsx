// Find in files (⌘⇧F). The heavy lifting is Rust's workspace::search, which
// walks the tree with ripgrep's `ignore` crate so .gitignored files are skipped.

import { useEffect, useMemo, useRef, useState } from "react";
import * as api from "../../api";
import type { SearchHit } from "../../api";
import { useStore } from "../../store";
import { openFile, keepTab } from "../../workspace";
import { isRemote } from "../../remote";
import { FileIcon } from "../../ui/FileIcon";
import { Icon, ICONS } from "../../ui/Icon";
import { ReplaceResults } from "./ReplaceResults";
import { indexNow, indexStatus, onIndexProgress, searchByMeaning, type IndexStatus, type MeaningHit } from "../local-ai/semantic";
import { pressable } from "../../ui/pressable";

export const focusSearch = { current: () => {} };
/** Opens the Replace box too. */
export const focusReplace = { current: () => {} };

export function SearchView() {
  const [mode, setMode] = useState<"text" | "meaning">(() => {
    try {
      return localStorage.getItem("perihelion.searchMode") === "meaning" ? "meaning" : "text";
    } catch {
      return "text";
    }
  });
  const pickMode = (m: "text" | "meaning") => {
    setMode(m);
    try {
      localStorage.setItem("perihelion.searchMode", m);
    } catch {
      /* fine */
    }
  };
  const [replacing, setReplacing] = useState(false);
  useEffect(() => {
    focusReplace.current = () => {
      setMode("text");
      setReplacing(true);
      setTimeout(() => focusSearch.current(), 0);
    };
  }, []);
  const root = useStore((s) => s.root);
  if (root && mode === "meaning") return <MeaningSearch mode={mode} onMode={pickMode} root={root} />;
  return <TextSearch mode={mode} onMode={pickMode} replacing={replacing} onReplacing={setReplacing} />;
}

function ModeSwitch({ mode, onMode }: { mode: "text" | "meaning"; onMode: (m: "text" | "meaning") => void }) {
  return (
    <div className="search-modes" role="tablist" aria-label="Search by">
      <button role="tab" aria-selected={mode === "text"} className={mode === "text" ? "on" : ""} onClick={() => onMode("text")} title="Find the exact text (or a regular expression)">
        Text
      </button>
      <button role="tab" aria-selected={mode === "meaning"} className={mode === "meaning" ? "on" : ""} onClick={() => onMode("meaning")} title="Find code by what it does, e.g. “where is the tax computed”">
        Meaning
      </button>
    </div>
  );
}

interface TextSearchProps {
  mode: "text" | "meaning";
  onMode: (m: "text" | "meaning") => void;
  replacing: boolean;
  onReplacing: (on: boolean) => void;
}

function TextSearch({ mode, onMode, replacing: wanted, onReplacing }: TextSearchProps) {
  const root = useStore((s) => s.root);
  // A folder on another machine can be searched, but its files aren't Perihelion's to change in bulk.
  const replacing = wanted && !!root && !isRemote(root);
  const [replacement, setReplacement] = useState("");
  const [query, setQuery] = useState("");
  const [regex, setRegex] = useState(false);
  const [caseSensitive, setCase] = useState(false);
  const [filtering, setFiltering] = useState(false);
  const [include, setInclude] = useState("");
  const [exclude, setExclude] = useState("");
  const canFilter = !!root && !isRemote(root);
  // A closed filter doesn't quietly hide files.
  const only = useMemo(() => (filtering && canFilter ? { include, exclude } : { include: "", exclude: "" }), [filtering, canFilter, include, exclude]);
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [truncated, setTruncated] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const run = useRef(0);

  useEffect(() => {
    focusSearch.current = () => {
      input.current?.focus();
      input.current?.select();
    };
  }, []);

  // Search as you type, after a short pause.
  useEffect(() => {
    if (!root || replacing) return;
    const id = ++run.current;
    if (!query) {
      setHits([]);
      setError(null);
      return;
    }
    const h = setTimeout(async () => {
      setBusy(true);
      try {
        const r = await api.search(root, query, regex, caseSensitive, { everyMatch: true, files: only });
        if (id !== run.current) return;
        setHits(r.hits);
        setTruncated(r.truncated);
        setError(null);
      } catch (e) {
        if (id === run.current) setError(String(e));
      } finally {
        if (id === run.current) setBusy(false);
      }
    }, 200);
    return () => clearTimeout(h);
  }, [root, query, regex, caseSensitive, only, replacing]);

  const groups = useMemo(() => {
    const m = new Map<string, SearchHit[]>();
    for (const h of hits) m.set(h.path, [...(m.get(h.path) ?? []), h]);
    return [...m.entries()];
  }, [hits]);

  if (!root) return <div className="sidebar-empty">Open a folder to search it.</div>;

  const results = (
    <>
      <div className="search-summary muted">
        {error ? <span className="error-text">{error}</span> : query && !busy && `${hits.length}${truncated ? "+" : ""} results in ${groups.length} files`}
      </div>
      <div className="search-results">
        {groups.map(([path, list]) => (
          <div key={path} className="search-file">
            <div className="search-file-name" title={path}>
              <FileIcon path={path} />
              {api.basename(path)} <span className="muted">{api.dirname(path) === "/" || !path.includes("/") ? "" : api.dirname(path)}</span>
              <span className="badge">{list.length}</span>
            </div>
            {list.map((h) => {
              // Rust gives byte offsets; convert to string indices for highlighting.
              const bytes = new TextEncoder().encode(h.text);
              const dec = new TextDecoder();
              const before = dec.decode(bytes.slice(0, h.start)).trimStart();
              const match = dec.decode(bytes.slice(h.start, h.end));
              const after = dec.decode(bytes.slice(h.end));
              return (
                <div
                  key={`${h.line}:${h.start}`}
                  className="search-hit"
                  {...pressable(() => openFile(`${root}/${path}`, { line: h.line, col: dec.decode(bytes.slice(0, h.start)).length + 1, length: match.length }, { preview: true }))}
                  onDoubleClick={() => keepTab()}
                >
                  <span className="line-no">{h.line}</span>
                  <span className="hit-text">
                    {before.length > 40 ? "…" + before.slice(-40) : before}
                    <mark>{match}</mark>
                    {after}
                  </span>
                </div>
              );
            })}
          </div>
        ))}
      </div>
    </>
  );

  return (
    <div className="search-view">
      <ModeSwitch mode={mode} onMode={onMode} />
      <div className="search-row">
        <button
          className={`icon-btn ${replacing ? "open" : ""}`}
          title={root && isRemote(root) ? "Replacing works in folders on this computer" : "Replace in Files"}
          aria-expanded={replacing}
          disabled={isRemote(root)}
          onClick={() => onReplacing(!replacing)}
        >
          <Icon d={ICONS.chevron} size={12} />
        </button>
        <div className="boxes">
          <div className="search-box">
            <input ref={input} value={query} placeholder="Search" spellCheck={false} onChange={(e) => setQuery(e.target.value)} />
            <button className={`toggle ${caseSensitive ? "on" : ""}`} title="Match Case" onClick={() => setCase(!caseSensitive)}>
              Aa
            </button>
            <button className={`toggle ${regex ? "on" : ""}`} title="Use Regular Expression" onClick={() => setRegex(!regex)}>
              .*
            </button>
            {canFilter && (
              <button className={`toggle ${filtering ? "on" : ""}`} title="Choose Which Files to Search" aria-expanded={filtering} onClick={() => setFiltering(!filtering)}>
                …
              </button>
            )}
          </div>
          {replacing && (
            <div className="search-box">
              <input
                value={replacement}
                placeholder="Replace with"
                title={regex ? "$1 is the first group, \\n a new line" : undefined}
                spellCheck={false}
                onChange={(e) => setReplacement(e.target.value)}
              />
            </div>
          )}
          {filtering && canFilter && (
            <>
              <div className="search-box">
                <input value={include} placeholder="Only in, e.g. *.ts, src/ui" aria-label="Files to include" spellCheck={false} onChange={(e) => setInclude(e.target.value)} />
              </div>
              <div className="search-box">
                <input value={exclude} placeholder="Not in, e.g. tests, *.min.js" aria-label="Files to exclude" spellCheck={false} onChange={(e) => setExclude(e.target.value)} />
              </div>
            </>
          )}
        </div>
      </div>
      {replacing ? <ReplaceResults root={root} query={query} regex={regex} caseSensitive={caseSensitive} replacement={replacement} only={only} /> : results}
    </div>
  );
}

// ---------------- by meaning ----------------

function MeaningSearch({ mode, onMode, root }: { mode: "text" | "meaning"; onMode: (m: "text" | "meaning") => void; root: string }) {
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<MeaningHit[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<[number, number] | null>(null);
  const [status, setStatus] = useState<IndexStatus | null>(null);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    focusSearch.current = () => {
      input.current?.focus();
      input.current?.select();
    };
    void indexStatus().then(setStatus);
    return onIndexProgress((done, total) => setProgress(done >= total ? null : [done, total]));
  }, [root]);

  const go = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(String(e instanceof Error ? e.message : e));
    } finally {
      setBusy(false);
      setProgress(null);
      void indexStatus().then(setStatus);
    }
  };
  const search = () => query.trim() && go(async () => setHits(await searchByMeaning(query.trim(), 12)));

  const summary = progress
    ? `Indexing: ${progress[0]} of ${progress[1]} pieces…`
    : busy
      ? "Searching…"
      : status?.chunks
        ? `${status.files} files indexed${status.updated ? `, updated ${new Date(status.updated).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}` : ""}`
        : "Not indexed yet: the first search indexes this folder (a minute or two).";

  return (
    <div className="search-view">
      <ModeSwitch mode={mode} onMode={onMode} />
      <form
        className="search-box"
        onSubmit={(e) => {
          e.preventDefault();
          void search();
        }}
      >
        <input ref={input} value={query} placeholder="What it does, e.g. where is the tax computed" spellCheck={false} onChange={(e) => setQuery(e.target.value)} />
        <button type="submit" className="toggle" title="Search (Enter)" disabled={busy || !query.trim()}>
          ↵
        </button>
      </form>
      <div className="search-summary muted">
        {error ? <span className="error-text">{error}</span> : summary}
        {!busy && !error && (
          <button className="link search-reindex" title="Catch the index up with the files now" onClick={() => void go(indexNow)}>
            {status?.chunks ? "Update index" : "Index now"}
          </button>
        )}
      </div>
      <div className="search-results">
        {hits?.length === 0 && <div className="sidebar-empty">Nothing close. Try describing it differently.</div>}
        {hits?.map((h) => (
          <div key={`${h.path}:${h.start}`} className="search-file meaning-hit" {...pressable(() => openFile(`${root}/${h.path}`, { line: h.start, col: 1, length: 0 }, { preview: true }))} onDoubleClick={() => keepTab()}>
            <div className="search-file-name" title={`${h.path}, lines ${h.start}–${h.end}`}>
              <FileIcon path={h.path} />
              {api.basename(h.path)}
              <span className="meaning-score" title="How close it is to what you asked">
                {Math.round(h.score * 100)}%
              </span>
              <span className="muted">
                {h.start}–{h.end}
                {h.path.includes("/") ? ` · ${api.dirname(h.path)}` : ""}
              </span>
            </div>
            <pre className="meaning-snippet">{snippet(h.text)}</pre>
          </div>
        ))}
      </div>
    </div>
  );
}

/** The first lines that say something. */
function snippet(text: string): string {
  const lines = text.split("\n");
  const first = lines.findIndex((l) => l.trim());
  return lines.slice(Math.max(0, first), Math.max(0, first) + 6).join("\n");
}
