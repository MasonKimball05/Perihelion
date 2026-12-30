// A small form dialog any module can open and await:
//
//   const r = await openDialog({ title: "New branch", submit: "Create",
//     fields: [{ id: "name", label: "Name", type: "text" }] });
//   if (r) createBranch(r.name as string);
//
// Resolves with the field values, or null if cancelled (Esc / Cancel).

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { isSubmitKey } from "../keys";

export interface Field {
  id: string;
  label: string;
  type: "text" | "textarea" | "select" | "checkbox";
  value?: string | boolean;
  placeholder?: string;
  options?: { value: string; label: string }[];
  hint?: string;
}

export interface DialogSpec {
  title: string;
  message?: string;
  fields?: Field[];
  submit: string;
  /** Red submit button, for destructive actions. */
  danger?: boolean;
  /** Return an error message to keep the dialog open. */
  validate?: (values: Record<string, string | boolean>) => string | null;
}

type Open = DialogSpec & { resolve: (v: Record<string, string | boolean> | null) => void };
let current: Open | null = null;
const listeners = new Set<() => void>();
const set = (d: Open | null) => {
  current = d;
  listeners.forEach((f) => f());
};

export function openDialog(spec: DialogSpec): Promise<Record<string, string | boolean> | null> {
  current?.resolve(null);
  return new Promise((resolve) => set({ ...spec, resolve }));
}

export function DialogHost() {
  const d = useSyncExternalStore((f) => (listeners.add(f), () => listeners.delete(f)), () => current);
  const [values, setValues] = useState<Record<string, string | boolean>>({});
  const [error, setError] = useState<string | null>(null);
  const first = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!d) return;
    setValues(Object.fromEntries((d.fields ?? []).map((f) => [f.id, f.value ?? (f.type === "checkbox" ? false : "")])));
    setError(null);
    setTimeout(() => first.current?.focus(), 0);
  }, [d]);

  if (!d) return null;
  const close = (v: Record<string, string | boolean> | null) => {
    set(null);
    d.resolve(v);
  };
  const submit = () => {
    const problem = d.validate?.(values) ?? null;
    if (problem) return setError(problem);
    close(values);
  };

  return (
    <div className="dialog-backdrop" onMouseDown={() => close(null)}>
      <form
        className="dialog"
        role="dialog"
        aria-label={d.title}
        onMouseDown={(e) => e.stopPropagation()}
        onSubmit={(e) => (e.preventDefault(), submit())}
        onKeyDown={(e) => {
          if (e.key === "Escape") close(null);
          // ⌘↩ (Ctrl+Enter) submits from a textarea too.
          if (isSubmitKey(e)) (e.preventDefault(), submit());
        }}
      >
        <h2>{d.title}</h2>
        {d.message && <p className="dialog-message">{d.message}</p>}
        {(d.fields ?? []).map((f, i) => {
          const ref = (el: HTMLElement | null) => {
            if (i === 0) first.current = el;
          };
          const v = values[f.id];
          const change = (x: string | boolean) => setValues((old) => ({ ...old, [f.id]: x }));
          if (f.type === "checkbox") {
            return (
              <label key={f.id} className="dialog-check">
                <input ref={ref} type="checkbox" checked={!!v} onChange={(e) => change(e.target.checked)} /> {f.label}
              </label>
            );
          }
          return (
            <label key={f.id} className="dialog-field">
              <span>{f.label}</span>
              {f.type === "textarea" ? (
                <textarea ref={ref} rows={6} value={String(v ?? "")} placeholder={f.placeholder} onChange={(e) => change(e.target.value)} />
              ) : f.type === "select" ? (
                <select ref={ref} value={String(v ?? "")} onChange={(e) => change(e.target.value)}>
                  {(f.options ?? []).map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </select>
              ) : (
                <input ref={ref} value={String(v ?? "")} placeholder={f.placeholder} spellCheck={false} onChange={(e) => change(e.target.value)} />
              )}
              {f.hint && <small className="muted">{f.hint}</small>}
            </label>
          );
        })}
        {error && <p className="dialog-error error-text">{error}</p>}
        <div className="dialog-buttons">
          <button type="button" onClick={() => close(null)}>
            Cancel
          </button>
          <button type="submit" className={d.danger ? "danger-btn" : "primary"}>
            {d.submit}
          </button>
        </div>
      </form>
    </div>
  );
}
