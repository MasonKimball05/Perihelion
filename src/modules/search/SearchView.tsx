// Find in files (⌘⇧F). The heavy lifting is Rust's workspace::search, which
// walks the tree with ripgrep's `ignore` crate so .gitignored files are skipped.

import { useEffect, useMemo, useRef, useState } from "react";
import * as api from "../../api";
import type { SearchHit } from "../../api";
import { useStore } from "../../store";
import { openFile } from "../../workspace";
import { FileIcon } from "../../ui/FileIcon";

export const focusSearch = { current: () => {} };

export function SearchView() {
  const root = useStore((s) => s.root);
  const [query, setQuery] = useState("");
  const [regex, setRegex] = useState(false);
  const [caseSensitive, setCase] = useState(false);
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
    if (!root) return;
    const id = ++run.current;
    if (!query) {
      setHits([]);
      setError(null);
      return;
    }
    const h = setTimeout(async () => {
      setBusy(true);
      try {
        const r = await api.search(root, query, regex, caseSensitive);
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
  }, [root, query, regex, caseSensitive]);

  const groups = useMemo(() => {
    const m = new Map<string, SearchHit[]>();
    for (const h of hits) m.set(h.path, [...(m.get(h.path) ?? []), h]);
    return [...m.entries()];
  }, [hits]);

  if (!root) return <div className="sidebar-empty">Open a folder to search it.</div>;

  return (
    <div className="search-view">
      <div className="search-box">
        <input ref={input} value={query} placeholder="Search" spellCheck={false} onChange={(e) => setQuery(e.target.value)} />
        <button className={`toggle ${caseSensitive ? "on" : ""}`} title="Match Case" onClick={() => setCase(!caseSensitive)}>
          Aa
        </button>
        <button className={`toggle ${regex ? "on" : ""}`} title="Use Regular Expression" onClick={() => setRegex(!regex)}>
          .*
        </button>
      </div>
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
                  onClick={() => openFile(`${root}/${path}`, { line: h.line, col: dec.decode(bytes.slice(0, h.start)).length + 1, length: match.length })}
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
    </div>
  );
}
