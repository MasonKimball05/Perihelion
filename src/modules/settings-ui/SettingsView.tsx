// The Settings screen: a left rail of sections, a search box, and one row per
// setting. Every control writes straight through to ~/.perihelion/settings.json
// (write.ts), so the file stays the single source of truth and the screen is
// just a nicer way to edit it.

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ask } from "@tauri-apps/plugin-dialog";
import { allCommands, keyFor, runCommand, type Command } from "../../commands";
import { displayBinding, eventToBinding, normalize } from "../../keys";
import { registry } from "../../moduleApi";
import { activeTheme, DEFAULT_SETTINGS, type LanguageServer, type Settings } from "../../settings";
import { allThemes, type Theme } from "../../themes";
import { useStore } from "../../store";
import { useCatalog } from "../../lsp/catalog";
import { offerTrust, openFile, setFolderTrust, settingsPath } from "../../workspace";
import { isFromProject, type ProjectSettingsInfo } from "../../projectSettings";
import { Icon, ICONS } from "../../ui/Icon";
import {
  SECTIONS,
  SETTINGS,
  getPath,
  isModified,
  matchesQuery,
  parseNumberList,
  sameBinding,
  sameValue,
  settingMatches,
  type SectionId,
  type SettingDef,
} from "./schema";
import { writeSetting } from "./write";

const RESET_ICON = "M4 12a8 8 0 1 0 2.3-5.7M4 4v5h5";

// ---------- navigation from commands ("Open Keyboard Shortcuts") ----------

let pendingSection: SectionId | null = null;
let pendingSearch = "";
const revealListeners = new Set<() => void>();
/** Scrolls to a section, or (with `search`) shows only the settings matching it. */
export function revealSection(id: SectionId, search = "") {
  pendingSection = id;
  pendingSearch = search;
  revealListeners.forEach((f) => f());
}

// ---------- key recording ----------

/**
 * While a shortcut is being recorded, every key goes to this callback instead
 * of running commands. index.tsx installs the window listener that calls it
 * during module activation, which is before App installs the global key
 * handler, so it gets each key first and can swallow it.
 */
export const recorder: { current: ((e: KeyboardEvent) => void) | null } = { current: null };

export function onRecordKey(e: KeyboardEvent) {
  if (!recorder.current) return;
  e.preventDefault();
  e.stopImmediatePropagation();
  if (["Meta", "Shift", "Control", "Alt", "CapsLock", "Fn"].includes(e.key)) return;
  recorder.current(e);
}

/** "Mod-k Mod-t" → "⌘K ⌘T"; anything unparseable is shown as written. */
export function showKey(binding: string): string {
  return binding
    .trim()
    .split(/\s+/)
    .map((k) => {
      try {
        return displayBinding(k);
      } catch {
        return k;
      }
    })
    .join(" ");
}

const defaultKey = (c: Command) => c.key ?? "";
const sameKey = (a: string, b: string) => sameBinding(a, b, (k) => normalize(k));

// ---------- the view ----------

export function SettingsView({ active }: { active: boolean }) {
  const settings = useStore((s) => s.settings);
  const settingsError = useStore((s) => s.settingsError);
  const project = useStore((s) => s.projectSettings);
  const catalog = useCatalog();
  const [query, setQuery] = useState("");
  const [current, setCurrent] = useState<SectionId>("appearance");
  const content = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const q = query.trim();

  useEffect(() => {
    if (active) search.current?.focus();
  }, [active]);

  // A new search starts at the top of its results.
  useEffect(() => {
    content.current?.scrollTo({ top: 0 });
  }, [q]);

  const scrollTo = (id: SectionId, behavior: ScrollBehavior = "smooth") => {
    const el = content.current?.querySelector<HTMLElement>(`[data-section="${id}"]`);
    if (el && content.current) content.current.scrollTo({ top: el.offsetTop - 8, behavior });
    setCurrent(id);
  };

  useEffect(() => {
    const go = () => {
      if (!pendingSection) return;
      const id = pendingSection;
      pendingSection = null;
      setQuery(pendingSearch);
      if (!pendingSearch) requestAnimationFrame(() => scrollTo(id, "instant"));
      pendingSearch = "";
    };
    go();
    revealListeners.add(go);
    return () => void revealListeners.delete(go);
  }, []);

  const onScroll = () => {
    const el = content.current;
    if (!el) return;
    let id = current;
    for (const s of el.querySelectorAll<HTMLElement>("[data-section]")) if (s.offsetTop - el.scrollTop <= 48) id = s.dataset.section as SectionId;
    // At the very bottom, the last section counts even if it's too short to reach the top.
    if (el.scrollTop + el.clientHeight >= el.scrollHeight - 2) {
      const all = el.querySelectorAll<HTMLElement>("[data-section]");
      if (all.length) id = all[all.length - 1].dataset.section as SectionId;
    }
    if (id !== current) setCurrent(id);
  };

  // Every row, filtered by the search box.
  const plain = SETTINGS.filter((d) => (!d.when || d.when(settings)) && (!q || settingMatches(d, q)));
  const commands = useMemo(
    () => allCommands().sort((a, b) => (a.category ?? "").localeCompare(b.category ?? "") || a.title.localeCompare(b.title)),
    // Modules can register commands late; settings changes are a good moment to look again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [settings],
  );
  const keyRows = commands.filter(
    (c) => !q || matchesQuery(q, c.title, c.category, c.id, keyFor(c.id), showKey(keyFor(c.id)), "keyboard shortcuts keybindings"),
  );
  const servers = serverRows(settings, catalog).filter((r) => !q || matchesQuery(q, r.label, r.name, r.languages.join(" "), "language servers lsp"));
  const modules = registry.modules.filter((m) => !q || matchesQuery(q, m.name, m.id, m.description, "modules"));

  const counts: Record<SectionId, number> = {
    appearance: plain.filter((d) => d.section === "appearance").length,
    editor: plain.filter((d) => d.section === "editor").length,
    terminal: plain.filter((d) => d.section === "terminal").length,
    tools: plain.filter((d) => d.section === "tools").length,
    updates: plain.filter((d) => d.section === "updates").length,
    languages: servers.length,
    keyboard: keyRows.length,
    modules: modules.length,
  };
  const modifiedIn: Record<SectionId, boolean> = {
    appearance: SETTINGS.some((d) => d.section === "appearance" && isModified(settings, d.path)),
    editor: SETTINGS.some((d) => d.section === "editor" && isModified(settings, d.path)),
    terminal: SETTINGS.some((d) => d.section === "terminal" && isModified(settings, d.path)),
    tools: SETTINGS.some((d) => d.section === "tools" && isModified(settings, d.path)),
    updates: SETTINGS.some((d) => d.section === "updates" && isModified(settings, d.path)),
    languages: Object.keys(settings.languageServers).some((k) => !sameValue(settings.languageServers[k], DEFAULT_SETTINGS.languageServers[k])),
    keyboard: Object.keys(settings.keybindings).length > 0,
    modules: settings.disabledModules.length > 0,
  };
  const total = Object.values(counts).reduce((a, b) => a + b, 0);

  return (
    <div className="sui">
      <header className="sui-head">
        <div className="search-box sui-search">
          <span className="sui-search-icon">
            <Icon d={ICONS.search} size={15} />
          </span>
          <input
            ref={search}
            value={query}
            placeholder="Search settings"
            spellCheck={false}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => e.key === "Escape" && setQuery("")}
          />
          {q && <span className="sui-count muted">{total === 1 ? "1 setting" : `${total} settings`}</span>}
        </div>
        <button className="link sui-json" onClick={() => openFile(settingsPath())}>
          Open settings.json
        </button>
      </header>
      {settingsError && (
        <div className="sui-banner">
          settings.json has an error, so changes here can't be saved until it's fixed: {settingsError}
          <button className="link" onClick={() => openFile(settingsPath())}>
            Fix it
          </button>
        </div>
      )}
      {project && <ProjectBanner project={project} />}
      <div className="sui-body">
        <nav className="sui-rail">
          {SECTIONS.map((s) => (
            <button
              key={s.id}
              className={`sui-rail-item ${current === s.id ? "active" : ""} ${q && !counts[s.id] ? "empty" : ""}`}
              onClick={() => scrollTo(s.id)}
              disabled={!!q && !counts[s.id]}
            >
              <span>{s.title}</span>
              {q ? <span className="sui-rail-count">{counts[s.id] || ""}</span> : modifiedIn[s.id] && <span className="sui-rail-dot" title="Has changes" />}
            </button>
          ))}
        </nav>
        <div className="sui-content" ref={content} onScroll={onScroll}>
          {!total && <p className="sui-none muted">No settings match “{q}”.</p>}
          {(["appearance", "editor", "terminal", "tools", "updates"] as const).map(
            (id) =>
              counts[id] > 0 && (
                <Section key={id} id={id}>
                  {plain
                    .filter((d) => d.section === id)
                    .map((d) => (
                      <SettingRow key={d.path.join(".")} def={d} settings={settings} project={project} />
                    ))}
                </Section>
              ),
          )}
          {counts.languages > 0 && (
            <Section id="languages" intro="Language servers give Perihelion errors, completion and go-to-definition. Install more from Extensions → Languages.">
              {servers.map((r) => (
                <ServerRow key={r.name} row={r} fromProject={isFromProject(project, ["languageServers", r.name])} />
              ))}
            </Section>
          )}
          {counts.keyboard > 0 && (
            <Section id="keyboard" intro="Click a shortcut to record a new one. Esc cancels.">
              <KeyboardList commands={keyRows} all={commands} settings={settings} />
            </Section>
          )}
          {counts.modules > 0 && (
            <Section id="modules" intro="Everything in Perihelion is a module. Switched-off modules don't load at all.">
              <ModuleList modules={modules} settings={settings} />
            </Section>
          )}
          <div className="sui-tail" />
        </div>
      </div>
    </div>
  );
}

function Section({ id, intro, children }: { id: SectionId; intro?: string; children: ReactNode }) {
  return (
    <section className="sui-section" data-section={id}>
      <h2>{SECTIONS.find((s) => s.id === id)!.title}</h2>
      {intro && <p className="sui-intro muted">{intro}</p>}
      {children}
    </section>
  );
}

// ---------- the open folder's .perihelion/settings.json ----------

/** What the project's file sets, and (when it sets commands) whether you trust it to. */
function ProjectBanner({ project }: { project: ProjectSettingsInfo }) {
  const file = project.path.split("/").slice(-2).join("/");
  const open = (
    <button className="link" onClick={() => openFile(project.path)}>
      Open {file}
    </button>
  );
  if (project.error)
    return (
      <div className="sui-banner">
        This folder's {file} has an error, so none of it applies: {project.error}
        {open}
      </div>
    );
  const n = project.fromProject.length;
  const keys = project.held.map((h) => h.key).join(", ");
  return (
    <div className="sui-banner project">
      <span>
        {n ? `${n === 1 ? "1 setting comes" : `${n} settings come`} from this folder's ${file} (marked Project) and override yours while it's open.` : `This folder has a ${file}.`}
        {project.trust === "trusted" && ` You trust it to set ${keys}.`}
        {(project.trust === "ask" || project.trust === "declined") && ` Held back until you trust the folder: ${keys}.`}
      </span>
      {(project.trust === "ask" || project.trust === "declined") && (
        <button className="link" onClick={() => offerTrust()}>
          Review…
        </button>
      )}
      {project.trust === "trusted" && (
        <button className="link" onClick={() => setFolderTrust(false)}>
          Stop trusting
        </button>
      )}
      {open}
    </div>
  );
}

// ---------- plain settings ----------

function describeDefault(v: unknown): string {
  if (Array.isArray(v)) return v.length ? v.join(", ") : "none";
  if (typeof v === "boolean") return v ? "on" : "off";
  if (v === "") return "empty";
  return String(v);
}

function SettingRow({ def, settings, project }: { def: SettingDef; settings: Settings; project: ProjectSettingsInfo | null }) {
  const value = getPath(settings, def.path);
  const fromProject = isFromProject(project, def.path);
  const held = project && project.trust !== "trusted" && project.held.some((h) => h.key === def.path.join("."));
  const modified = isModified(settings, def.path);
  const set = (v: unknown) => writeSetting(def.path, sameValue(v, getPath(DEFAULT_SETTINGS, def.path)) ? undefined : v);
  const c = def.control;
  return (
    <div className={`sui-row ${modified ? "modified" : ""}`}>
      <div className="sui-row-head">
        <span className="sui-label">{def.label}</span>
        <code className="sui-key">{def.path.join(".")}</code>
        {fromProject && (
          <span className="sui-tag project" title="Set by this folder's .perihelion/settings.json, which overrides your settings.json while the folder is open. Changing it here edits your own settings.">
            Project
          </span>
        )}
        {held && (
          <span className="sui-tag" title="This folder's .perihelion/settings.json sets it too, but that waits until you trust the folder (see the note at the top).">
            Project value held back
          </span>
        )}
        {modified && (
          <button className="sui-reset" title={`Reset to the default (${describeDefault(getPath(DEFAULT_SETTINGS, def.path))})`} onClick={() => writeSetting(def.path, undefined)}>
            <Icon d={RESET_ICON} size={13} />
            Reset
          </button>
        )}
      </div>
      {c.kind === "bool" ? (
        <label className="sui-check">
          <Switch on={!!value} onChange={(on) => set(on)} label={def.label} />
          <span className="sui-desc">{def.description}</span>
        </label>
      ) : (
        <>
          <div className="sui-desc">{def.description}</div>
          <div className="sui-control">
            {c.kind === "number" && <NumberInput value={value as number} min={c.min} max={c.max} step={c.step} onCommit={set} />}
            {c.kind === "text" && <TextInput value={value as string} placeholder={c.placeholder} mono={c.mono} onCommit={set} />}
            {c.kind === "numberList" && (
              <TextInput
                value={(value as number[]).join(", ")}
                placeholder={c.placeholder}
                validate={(t) => parseNumberList(t) !== null}
                onCommit={(t) => set(parseNumberList(t))}
              />
            )}
            {c.kind === "select" && (
              <select className="sui-select" value={String(value)} onChange={(e) => set(c.options.find(([v]) => String(v) === e.target.value)![0])}>
                {c.options.map(([v, label]) => (
                  <option key={String(v)} value={String(v)}>
                    {label}
                  </option>
                ))}
              </select>
            )}
            {c.kind === "theme" && c.dark === undefined && <ThemeGrid settings={settings} />}
            {c.kind === "theme" && c.dark !== undefined && <ThemeSelect value={value as string} dark={c.dark} onCommit={set} />}
            {def.path[0] === "fontFamily" && (
              <div className="sui-font-sample" style={{ fontFamily: value as string }}>
                {"fn orbit(sun: &Star) -> Ellipse { 0O1lI }"}
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}

function Switch({ on, onChange, label, disabled }: { on: boolean; onChange: (on: boolean) => void; label: string; disabled?: boolean }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      disabled={disabled}
      className={`sui-switch ${on ? "on" : ""}`}
      onClick={(e) => {
        e.preventDefault();
        onChange(!on);
      }}
    />
  );
}

/** Text that saves when you stop typing (or press Enter / leave the field), not on every keystroke. */
function TextInput({
  value,
  placeholder,
  mono,
  validate,
  onCommit,
}: {
  value: string;
  placeholder?: string;
  mono?: boolean;
  validate?: (t: string) => boolean;
  onCommit: (t: string) => void;
}) {
  const [text, setText] = useState(value);
  const editing = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  // Follow outside changes (a reset, another window) unless you're mid-edit.
  useEffect(() => {
    if (!editing.current) setText(value);
  }, [value]);
  const valid = !validate || validate(text);
  const commit = (t: string) => {
    clearTimeout(timer.current);
    if ((!validate || validate(t)) && t !== value) onCommit(t);
  };
  return (
    <input
      className={`sui-input ${mono ? "mono" : ""} ${valid ? "" : "invalid"}`}
      value={text}
      placeholder={placeholder}
      spellCheck={false}
      onFocus={() => (editing.current = true)}
      onChange={(e) => {
        const t = e.target.value;
        setText(t);
        clearTimeout(timer.current);
        timer.current = setTimeout(() => commit(t), 700);
      }}
      onBlur={() => {
        editing.current = false;
        commit(text);
        if (!valid) setText(value);
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter") commit(text);
        if (e.key === "Escape") {
          clearTimeout(timer.current);
          setText(value);
        }
      }}
    />
  );
}

function NumberInput({ value, min, max, step = 1, onCommit }: { value: number; min: number; max: number; step?: number; onCommit: (n: number) => void }) {
  const valid = (t: string) => t.trim() !== "" && Number.isFinite(Number(t)) && Number(t) >= min && Number(t) <= max;
  const round = (n: number) => Math.round(n / step) * step;
  const nudge = (d: number) => {
    const n = Math.min(max, Math.max(min, round(value + d * step)));
    if (n !== value) onCommit(Number(n.toFixed(4)));
  };
  return (
    <span className="sui-number">
      <button className="sui-step" onClick={() => nudge(-1)} disabled={value <= min} aria-label="Smaller">
        −
      </button>
      <TextInput value={String(value)} validate={valid} onCommit={(t) => onCommit(Number(t))} />
      <button className="sui-step" onClick={() => nudge(1)} disabled={value >= max} aria-label="Bigger">
        +
      </button>
    </span>
  );
}

// ---------- themes ----------

function ThemeSwatch({ t }: { t: Theme }) {
  const c = t.colors;
  return (
    <span className="sui-swatch" style={{ background: c.chrome }} aria-hidden="true">
      <span className="sui-swatch-sheet" style={{ background: c.bg, boxShadow: `0 0 0 1px ${c.border}` }}>
        <span className="sui-swatch-line">
          <i style={{ background: c.kw, width: "22%" }} />
          <i style={{ background: c.fn, width: "34%" }} />
        </span>
        <span className="sui-swatch-line" style={{ paddingLeft: "12%" }}>
          <i style={{ background: c.prop, width: "20%" }} />
          <i style={{ background: c.op, width: "6%" }} />
          <i style={{ background: c.str, width: "38%" }} />
        </span>
        <span className="sui-swatch-line" style={{ paddingLeft: "12%" }}>
          <i style={{ background: c.comment, width: "52%" }} />
        </span>
        <span className="sui-swatch-line">
          <i style={{ background: c.type, width: "16%" }} />
          <i style={{ background: c.num, width: "10%" }} />
        </span>
      </span>
      <span className="sui-swatch-accent" style={{ background: c.accent }} />
    </span>
  );
}

function ThemeGrid({ settings }: { settings: Settings }) {
  const themes = allThemes();
  const ordered = [...themes.filter((t) => !t.dark), ...themes.filter((t) => t.dark)];
  const inUse = activeTheme(settings).name;
  const choose = (t: Theme) => {
    if (settings.autoTheme) {
      const key = t.dark ? "darkTheme" : "lightTheme";
      writeSetting([key], t.name === DEFAULT_SETTINGS[key] ? undefined : t.name);
    } else writeSetting(["theme"], t.name === DEFAULT_SETTINGS.theme ? undefined : t.name);
  };
  return (
    <div className="sui-themes">
      {ordered.map((t) => {
        const chosen = settings.autoTheme ? t.name === (t.dark ? settings.darkTheme : settings.lightTheme) : t.name === settings.theme;
        return (
          <button key={t.name} className={`sui-theme ${chosen ? "chosen" : ""}`} onClick={() => choose(t)} title={`${t.name} (${t.family}, ${t.dark ? "dark" : "light"})`}>
            <ThemeSwatch t={t} />
            <span className="sui-theme-name">{t.name}</span>
            <span className="sui-theme-meta muted">
              {t.name === inUse ? "In use" : settings.autoTheme && chosen ? (t.dark ? "Dark half" : "Light half") : t.dark ? "Dark" : "Light"}
            </span>
          </button>
        );
      })}
    </div>
  );
}

function ThemeSelect({ value, dark, onCommit }: { value: string; dark: boolean; onCommit: (v: string) => void }) {
  const themes = allThemes().filter((t) => t.dark === dark);
  const t = themes.find((x) => x.name === value);
  return (
    <span className="sui-theme-select">
      {t && <ThemeSwatch t={t} />}
      <select className="sui-select" value={value} onChange={(e) => onCommit(e.target.value)}>
        {!t && <option value={value}>{value} (not installed)</option>}
        {themes.map((x) => (
          <option key={x.name} value={x.name}>
            {x.name}
          </option>
        ))}
      </select>
    </span>
  );
}

// ---------- language servers ----------

interface ServerRowData {
  name: string;
  label: string;
  languages: string[];
  description: string;
  status: string;
  tone: "ok" | "muted" | "warn";
  off: boolean;
  /** A server you defined yourself in settings.json (not a default, not from the catalog). */
  custom: boolean;
  modified: boolean;
  installable: boolean;
}

function serverRows(settings: Settings, catalog: ReturnType<typeof useCatalog>): ServerRowData[] {
  const user = settings.languageServers;
  const defaults = DEFAULT_SETTINGS.languageServers;
  // Catalog servers that are running replace some defaults (basedpyright replaces pyright).
  const replacedBy = new Map<string, string>();
  for (const c of catalog) if (c.available && c.command && user[c.id] !== null) for (const r of c.replaces) replacedBy.set(r, c.label);
  const names = [...new Set([...Object.keys(user), ...catalog.map((c) => c.id)])];
  return names.map((name) => {
    const entry = catalog.find((c) => c.id === name);
    const cfg = user[name] as LanguageServer | null | undefined;
    const off = cfg === null;
    const custom = !entry && !(name in defaults);
    let status: string;
    let tone: ServerRowData["tone"] = "muted";
    if (off) status = "Off";
    else if (replacedBy.has(name)) status = `Replaced by ${replacedBy.get(name)}`;
    else if (entry) {
      if (entry.available) {
        status = entry.source === "openvsx" ? `Installed, ${entry.installedVersion}` : "Found on this Mac";
        tone = "ok";
      } else if (entry.problem && (entry.installedVersion || entry.source === "system")) {
        status = entry.problem;
        tone = "warn";
      } else status = "Not installed";
    } else {
      status = `Runs ${[cfg?.command, ...(cfg?.args ?? [])].join(" ")}`;
      tone = "ok";
    }
    return {
      name,
      label: entry?.label ?? name,
      languages: entry?.languages ?? cfg?.languages ?? [name],
      description: entry?.description ?? (name in defaults ? "Bundled with Perihelion." : "Defined in your settings.json."),
      status,
      tone,
      off,
      custom,
      modified: !custom && !sameValue(cfg, defaults[name]),
      installable: !!entry && !entry.available && !entry.installedVersion,
    };
  });
}

function ServerRow({ row, fromProject }: { row: ServerRowData; fromProject: boolean }) {
  const path = ["languageServers", row.name];
  const toggle = async (on: boolean) => {
    if (!on && row.custom) {
      const ok = await ask(`Turning off ${row.name} replaces its configuration in settings.json with null. Turn it off anyway?`, {
        title: "Turn off language server",
        kind: "warning",
        okLabel: "Turn off",
        cancelLabel: "Keep it",
      });
      if (!ok) return;
    }
    // On means "no entry" for defaults and catalog servers; off is an explicit null.
    await writeSetting(path, on ? undefined : null);
  };
  return (
    <div className={`sui-row sui-item ${row.modified ? "modified" : ""}`}>
      <div className="sui-item-main">
        <div className="sui-row-head">
          <span className="sui-label">{row.label}</span>
          <code className="sui-key">languageServers.{row.name}</code>
          {row.custom && <span className="sui-tag">Custom</span>}
          {fromProject && (
            <span className="sui-tag project" title="Set by this folder's .perihelion/settings.json while it's open.">
              Project
            </span>
          )}
        </div>
        <div className="sui-desc">{row.description}</div>
        <div className="sui-meta">
          <span className="muted">{row.languages.join(", ")}</span>
          <span className={`sui-status ${row.tone}`}>{row.status}</span>
          {row.installable && !row.off && (
            <button className="link" onClick={() => runCommand("view.extensions").catch(() => {})}>
              Install…
            </button>
          )}
        </div>
      </div>
      <Switch on={!row.off} onChange={toggle} label={`${row.label} language server`} />
    </div>
  );
}

// ---------- keyboard shortcuts ----------

interface Pending {
  id: string;
  binding: string;
  conflicts: Command[];
}

function KeyboardList({ commands, all, settings }: { commands: Command[]; all: Command[]; settings: Settings }) {
  const [recording, setRecording] = useState<string | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);

  // Which commands share each key, to flag clashes.
  const sharing = useMemo(() => {
    const m = new Map<string, Command[]>();
    for (const c of all) {
      const k = keyFor(c.id);
      if (!k) continue;
      let n: string;
      try {
        n = k.trim().split(/\s+/).map((x) => normalize(x)).join(" ");
      } catch {
        n = k;
      }
      m.set(n, [...(m.get(n) ?? []), c]);
    }
    return m;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [all, settings.keybindings]);
  const clashes = (c: Command) => {
    const k = keyFor(c.id);
    if (!k) return [];
    for (const list of sharing.values()) if (list.includes(c)) return list.filter((x) => x !== c);
    return [];
  };

  const save = (id: string, binding: string) => {
    const cmd = all.find((c) => c.id === id)!;
    setPending(null);
    // Choosing the default again just drops the override.
    return writeSetting(["keybindings", id], binding === defaultKey(cmd) || (binding && sameKey(binding, defaultKey(cmd))) ? undefined : binding);
  };

  useEffect(() => {
    if (!recording) return;
    recorder.current = (e) => {
      if (e.key === "Escape") return setRecording(null);
      const binding = eventToBinding(e);
      const id = recording;
      setRecording(null);
      const conflicts = all.filter((c) => c.id !== id && sameKey(keyFor(c.id), binding));
      if (conflicts.length) setPending({ id, binding, conflicts });
      else save(id, binding);
    };
    return () => {
      recorder.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recording]);

  return (
    <div className="sui-keys" role="table">
      {commands.map((c) => {
        const key = keyFor(c.id);
        const overridden = c.id in settings.keybindings && settings.keybindings[c.id] !== defaultKey(c);
        const clash = clashes(c);
        const isRec = recording === c.id;
        const isPending = pending?.id === c.id;
        return (
          <div key={c.id} className={`sui-key-row ${overridden ? "modified" : ""}`} role="row">
            <div className="sui-key-cmd" role="cell">
              <span className="sui-key-title">
                {c.category && <span className="muted">{c.category}: </span>}
                {c.title}
              </span>
              <code className="sui-key">{c.id}</code>
              {clash.length > 0 && !isPending && (
                <span className="sui-warn" title={clash.map((x) => x.title).join(", ")}>
                  Same shortcut as {clash.map((x) => x.title).join(", ")}
                </span>
              )}
              {isPending && (
                <span className="sui-warn">
                  {showKey(pending.binding)} is already used by {pending.conflicts.map((x) => x.title).join(", ")}.{" "}
                  <button className="link" onClick={() => save(pending.id, pending.binding)}>
                    Use it anyway
                  </button>{" "}
                  <button className="link" onClick={() => setPending(null)}>
                    Cancel
                  </button>
                </span>
              )}
            </div>
            <div className="sui-key-actions" role="cell">
              <button
                className={`sui-binding ${isRec ? "recording" : ""}`}
                onClick={() => {
                  setPending(null);
                  setRecording(isRec ? null : c.id);
                }}
                onBlur={() => isRec && setRecording(null)}
                title={isRec ? "Press the new shortcut, or Esc to cancel" : "Click to record a new shortcut"}
              >
                {isRec ? <span className="sui-recording">Press a key…</span> : key ? <kbd>{showKey(key)}</kbd> : <span className="muted">Unbound</span>}
              </button>
              <span className="sui-key-btns">
                {key && (
                  <button className="sui-icon-btn" title="Remove this shortcut" onClick={() => save(c.id, "")}>
                    <Icon d={ICONS.minus} size={14} />
                  </button>
                )}
                {overridden && (
                  <button className="sui-icon-btn" title={`Reset to default (${defaultKey(c) ? showKey(defaultKey(c)) : "unbound"})`} onClick={() => writeSetting(["keybindings", c.id], undefined)}>
                    <Icon d={RESET_ICON} size={14} />
                  </button>
                )}
              </span>
            </div>
          </div>
        );
      })}
    </div>
  );
}

// ---------- modules ----------

/** What was switched off when this window started; changes apply after a reload. */
let startupDisabled: string[] | null = null;
export function rememberStartupModules(list: string[]) {
  startupDisabled = [...list];
}

function ModuleList({ modules, settings }: { modules: typeof registry.modules; settings: Settings }) {
  const off = new Set(settings.disabledModules);
  const changed = startupDisabled !== null && !sameValue([...off].sort(), [...startupDisabled].sort());
  const toggle = (id: string, on: boolean) => {
    const next = on ? settings.disabledModules.filter((m) => m !== id) : [...settings.disabledModules, id];
    return writeSetting(["disabledModules"], next.length ? next : undefined);
  };
  return (
    <>
      {changed && (
        <div className="sui-banner inline">
          Module changes apply when the window reloads.
          <button className="primary" onClick={() => runCommand("app.reload")}>
            Reload window
          </button>
        </div>
      )}
      {modules.map((m) => {
        const locked = m.id === "core";
        return (
          <div key={m.id} className={`sui-row sui-item ${off.has(m.id) ? "modified" : ""}`}>
            <div className="sui-item-main">
              <div className="sui-row-head">
                <span className="sui-label">{m.name}</span>
                <code className="sui-key">{m.id}</code>
                {locked && <span className="sui-tag">Required</span>}
              </div>
              <div className="sui-desc">{m.description}</div>
            </div>
            <Switch on={!off.has(m.id)} onChange={(on) => toggle(m.id, on)} label={`${m.name} module`} disabled={locked} />
          </div>
        );
      })}
    </>
  );
}
