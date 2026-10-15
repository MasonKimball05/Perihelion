// The PC's load, for the small box at the top of the Local AI panel: what
// homebase reports (CPU, memory, the GPU) when the host is homebase's proxy,
// and what Ollama says is loaded. The numbers come from ollama_machine in
// src-tauri/src/ollama.rs; this file only turns them into display rows (no
// DOM, tested in local-ai.test.ts).

/** homebase's "resources", the parts used here. */
export interface Resources {
  cpu_percent: number;
  mem_used_bytes: number;
  mem_total_bytes: number;
  gpus?: { name: string; util_percent: number; mem_used_bytes: number; mem_total_bytes: number; temperature_c: number }[];
}

/** One of Ollama's /api/ps models. */
export interface Loaded {
  name: string;
  size: number;
  size_vram: number;
}

export interface MachineStats {
  resources: Resources | null;
  loaded: Loaded[];
}

export type Level = "ok" | "warn" | "bad";

export interface Meter {
  label: string;
  value: string;
  /** 0–100, for the bar. */
  percent: number;
  level: Level;
  title?: string;
}

export interface MachineView {
  meters: Meter[];
  /** "GPU 74°C" style extras. */
  notes: { text: string; level: Level }[];
  /** How each loaded model sits: "qwen3-coder:30b · 41% on GPU". */
  models: { text: string; level: Level; title: string }[];
}

const gb = (b: number) => `${(b / 1e9).toFixed(1)}`;
const level = (p: number, warn: number, bad: number): Level => (p >= bad ? "bad" : p >= warn ? "warn" : "ok");

export function machineView(s: MachineStats | null): MachineView | null {
  if (!s || (!s.resources && !s.loaded.length)) return null;
  const meters: Meter[] = [];
  const notes: MachineView["notes"] = [];
  const r = s.resources;
  const gpu = r?.gpus?.[0];
  if (gpu) {
    const vram = (gpu.mem_used_bytes / gpu.mem_total_bytes) * 100;
    // A busy GPU is the point while a model answers, so load stays "ok".
    meters.push({ label: "GPU", value: `${Math.round(gpu.util_percent)}%`, percent: gpu.util_percent, level: "ok", title: gpu.name });
    meters.push({ label: "VRAM", value: `${gb(gpu.mem_used_bytes)}/${gb(gpu.mem_total_bytes)} GB`, percent: vram, level: level(vram, 85, 95) });
    notes.push({ text: `${Math.round(gpu.temperature_c)}°C`, level: level(gpu.temperature_c, 78, 85) });
  }
  if (r && r.mem_total_bytes) {
    const ram = (r.mem_used_bytes / r.mem_total_bytes) * 100;
    meters.push({ label: "RAM", value: `${gb(r.mem_used_bytes)}/${gb(r.mem_total_bytes)} GB`, percent: ram, level: level(ram, 80, 90) });
    meters.push({ label: "CPU", value: `${Math.round(r.cpu_percent)}%`, percent: r.cpu_percent, level: level(r.cpu_percent, 80, 95) });
  }
  const models = s.loaded.map((m) => {
    const onGpu = m.size ? m.size_vram / m.size : 1;
    const all = onGpu >= 0.98;
    return {
      text: all ? `${m.name} · all on GPU` : `${m.name} · ${Math.round(onGpu * 100)}% on GPU`,
      level: (all ? "ok" : "warn") as Level,
      title: all
        ? `${gb(m.size)} GB, all in the GPU's memory`
        : `${gb(m.size)} GB: ${gb(m.size_vram)} GB on the GPU, ${gb(m.size - m.size_vram)} GB in system RAM (slower)`,
    };
  });
  return { meters, notes, models };
}
