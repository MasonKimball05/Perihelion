// Settings picked from a list or a color window: the editor's font, the local
// models, and your own colors.

import { useEffect, useMemo, useRef, useState } from "react";
import { activeTheme, resolveTheme, type Settings } from "../../settings";
import type { ThemeColors } from "../../themes";
import { ollamaModels, type OllamaModel } from "../local-ai/client";
import { COLOR_GROUPS, forPicker, fromPicker } from "./colors";
import { CODE_FONTS, fontNames, installedFonts, withFont } from "./fonts";
import { TextInput } from "./inputs";
import { writeSetting } from "./write";

let fonts: string[] | null = null;
function fontsHere(): string[] {
  if (fonts) return fonts;
  const c = document.createElement("canvas").getContext("2d");
  if (!c) return [];
  return (fonts = installedFonts(CODE_FONTS, (family) => {
    c.font = `72px ${family}`;
    return c.measureText("mmMWli10O@&").width;
  }).sort());
}

export function FontInput({ label, value, onCommit }: { label: string; value: string; onCommit: (t: string) => void }) {
  const here = useMemo(fontsHere, []);
  // The first of the list that's there is the one in use.
  const inUse = fontNames(value).find((f) => here.includes(f)) ?? "";
  return (
    <>
      <select className="sui-select sui-font-select" aria-label={`${label}: the ones installed`} value={inUse} onChange={(e) => onCommit(withFont(value, e.target.value))}>
        {!inUse && <option value="">Another font</option>}
        {here.map((f) => (
          <option key={f} value={f}>
            {f}
          </option>
        ))}
      </select>
      <TextInput label={label} value={value} mono onCommit={onCommit} />
    </>
  );
}

const OTHER = "\u0000other";
const plain = (name: string) => name.replace(/:latest$/, "");

/** The models Ollama has. While it can't be reached, or for one it hasn't got yet, a box to type the name in. */
export function ModelInput({ label, value, placeholder, off, host, onCommit }: { label: string; value: string; placeholder: string; off: boolean; host: string; onCommit: (t: string) => void }) {
  const [models, setModels] = useState<OllamaModel[] | null>(null);
  const [typing, setTyping] = useState(false);
  useEffect(() => {
    let stale = false;
    setModels(null);
    ollamaModels(host).then((m) => !stale && setModels(m), () => {});
    return () => {
      stale = true;
    };
  }, [host]);
  if (!models?.length || typing)
    return <TextInput label={label} value={value} placeholder={off ? `${placeholder} (or off)` : placeholder} mono onCommit={(t) => (setTyping(false), onCommit(t.trim()))} />;
  const has = models.find((m) => plain(m.name) === plain(value));
  return (
    <select className="sui-select" aria-label={label} value={has?.name ?? value} onChange={(e) => (e.target.value === OTHER ? setTyping(true) : onCommit(e.target.value))}>
      {!has && value !== "off" && <option value={value}>{value ? `${value} (not there yet)` : "None"}</option>}
      {models.map((m) => (
        <option key={m.name} value={m.name}>
          {m.name}
        </option>
      ))}
      {off && <option value="off">Off</option>}
      <option value={OTHER}>Another one…</option>
    </select>
  );
}

export function ColorGrid({ settings }: { settings: Settings }) {
  const now = resolveTheme(settings);
  const theme = activeTheme(settings).colors;
  return (
    <div className="sui-colors">
      {COLOR_GROUPS.map((g) => (
        <fieldset key={g.title}>
          <legend>{g.title}</legend>
          {g.colors.map(([key, label]) => (
            <ColorWell key={key} name={key} label={label} value={now[key]} own={theme[key]} changed={settings.colors[key] !== undefined} />
          ))}
        </fieldset>
      ))}
    </div>
  );
}

function ColorWell({ name, label, value, own, changed }: { name: keyof ThemeColors; label: string; value: string; own: string; changed: boolean }) {
  const [picking, setPicking] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => setPicking(null), [value]);
  useEffect(() => () => clearTimeout(timer.current), []);
  const pick = (hex: string) => {
    const color = fromPicker(hex, value);
    setPicking(color);
    // Seen at once; kept once the color window has been still for a moment.
    document.documentElement.style.setProperty(`--${name}`, color);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => void writeSetting(["colors", name], color), 400);
  };
  return (
    <span className={`sui-color ${changed ? "changed" : ""}`}>
      <label title={`colors.${name}: ${value}`}>
        <input type="color" aria-label={label} value={forPicker(picking ?? value) ?? "#000000"} onChange={(e) => pick(e.target.value)} />
        <span>{label}</span>
      </label>
      {changed && (
        <button className="sui-reset" title={`Back to the theme's (${own})`} aria-label={`Reset ${label}`} onClick={() => writeSetting(["colors", name], undefined)}>
          Reset
        </button>
      )}
    </span>
  );
}
