// The controls that rows of the Settings screen are made of.

import { useEffect, useRef, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import * as api from "../../api";
import { toWebPath } from "../../platform";
import { toast } from "../../store";
import { fullPath, withoutTilde, withTilde } from "./paths";

/** A folder or program: typed, or picked in Finder (File Explorer on Windows). Says so if nothing's there. */
export function PathInput({ label, value, pick, placeholder, onCommit }: { label: string; value: string; pick: "folder" | "file"; placeholder: string; onCommit: (t: string) => void }) {
  const home = useRef("");
  const [missing, setMissing] = useState(false);
  useEffect(() => {
    let stale = false;
    (async () => {
      home.current ||= (await api.paths()).home;
      const path = fullPath(value, home.current);
      const there = !path || (await api.pathKind(path)) === pick;
      if (!stale) setMissing(!there);
    })();
    return () => {
      stale = true;
    };
  }, [value, pick]);

  // A program is started just as it's written, so only a folder is kept with a ~.
  const save = (t: string) => onCommit(pick === "folder" ? withTilde(t.trim(), home.current) : withoutTilde(t, home.current));
  const choose = async () => {
    const start = missing ? null : (fullPath(value, home.current) ?? fullPath(placeholder, home.current));
    const picked = await open({ directory: pick === "folder", multiple: false, title: `Choose: ${label}`, defaultPath: start ?? home.current });
    if (typeof picked === "string") save(toWebPath(picked));
  };
  return (
    <>
      <div className="sui-path">
        <TextInput label={label} value={value} placeholder={placeholder} mono onCommit={save} />
        <button className="sui-button" onClick={() => choose().catch((e) => toast(`Couldn't open the file window: ${e}`, "error"))}>
          Choose…
        </button>
      </div>
      {missing && <div className="sui-warn">There's no {pick === "folder" ? "folder" : "file"} there.</div>}
    </>
  );
}

export function Switch({ on, onChange, label, disabled }: { on: boolean; onChange: (on: boolean) => void; label: string; disabled?: boolean }) {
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
export function TextInput({
  label,
  value,
  placeholder,
  mono,
  validate,
  onCommit,
}: {
  label: string;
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
      aria-label={label}
      placeholder={placeholder}
      spellCheck={false}
      onFocus={() => (editing.current = true)}
      onChange={(e) => {
        const t = e.target.value;
        editing.current = true;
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
        if (e.key === "Enter") {
          commit(text);
          editing.current = false; // (until you type again: a Reset shows here)
        }
        if (e.key === "Escape") {
          clearTimeout(timer.current);
          setText(value);
        }
      }}
    />
  );
}

export function NumberInput({ label, value, min, max, step = 1, onCommit }: { label: string; value: number; min: number; max: number; step?: number; onCommit: (n: number) => void }) {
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
      <TextInput label={label} value={String(value)} validate={valid} onCommit={(t) => onCommit(Number(t))} />
      <button className="sui-step" onClick={() => nudge(1)} disabled={value >= max} aria-label="Bigger">
        +
      </button>
    </span>
  );
}
