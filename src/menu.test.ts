import { describe, expect, it } from "vitest";
import { buildMenus, layout, toAccelerator, type NativeItem, type NativeMenu } from "./menuSpec";

const commands: Record<string, { title: string; key: string }> = {
  "file.save": { title: "Save", key: "Mod-s" },
  "palette.commands": { title: "Command Palette…", key: "Mod-Shift-p" },
  "preferences.theme": { title: "Color Theme…", key: "Mod-k Mod-t" },
  "preferences.settings": { title: "Open Settings", key: "Mod-," },
  "terminal.toggle": { title: "Toggle Terminal", key: "Ctrl-`" },
  "edit.find": { title: "Find", key: "Mod-f" },
  "debug.stepOver": { title: "Step Over", key: "F10" },
  "repos.dashboard": { title: "Show Dashboard", key: "" },
};
const lookup = (id: string) => commands[id] ?? null;

const flat = (items: NativeItem[]): NativeItem[] => items.flatMap((i) => (i.kind === "submenu" ? [i, ...flat(i.items)] : [i]));
const find = (menus: NativeMenu[], label: string) => menus.find((m) => m.label.replace("&", "") === label);
const cmd = (menus: NativeMenu[], id: string) => menus.flatMap((m) => flat(m.items)).find((i) => i.kind === "command" && i.id === id) as Extract<NativeItem, { kind: "command" }> | undefined;

describe("menu bar", () => {
  it("turns keybindings into macOS shortcuts", () => {
    expect(toAccelerator("Mod-Shift-p")).toBe("Cmd+Shift+P");
    expect(toAccelerator("Ctrl-`")).toBe("Ctrl+Backquote");
    expect(toAccelerator("Alt-Shift-ArrowUp")).toBe("Alt+Shift+Up");
    expect(toAccelerator("Mod-,")).toBe("Cmd+Comma");
    expect(toAccelerator("Mod-\\")).toBe("Cmd+Backslash");
    expect(toAccelerator("F10")).toBe("F10");
    expect(toAccelerator("Mod-k Mod-t")).toBeNull(); // a chord can't be a menu shortcut
    expect(toAccelerator("")).toBeNull();
  });

  it("builds the Mac menus: app menu first, shortcuts as accelerators, missing commands left out", () => {
    const m = buildMenus("mac", lookup);
    expect(m[0].label).toBe("Perihelion");
    expect(m.map((x) => x.label)).toContain("Window");
    expect(cmd(m, "file.save")).toMatchObject({ label: "Save", accelerator: "Cmd+S" });
    expect(cmd(m, "preferences.settings")).toMatchObject({ label: "Settings…", accelerator: "Cmd+Comma" });
    expect(cmd(m, "preferences.theme")!.accelerator).toBeUndefined();
    expect(cmd(m, "git.fetch")).toBeUndefined(); // not registered here
    expect(find(m, "Window")!.special).toBe("window");
    expect(find(m, "Help")!.special).toBe("help");
  });

  it("builds the Windows menus: no app menu, shortcuts after a tab, Exit in File, no Mac-only items", () => {
    const m = buildMenus("windows", lookup);
    expect(m[0].label).toBe("&File");
    expect(cmd(m, "file.save")).toMatchObject({ label: "Save\tCtrl+S" });
    expect(cmd(m, "file.save")!.accelerator).toBeUndefined(); // Perihelion's key handler does the work
    expect(cmd(m, "terminal.toggle")!.label).toBe("Terminal\tCtrl+`");
    const roles = m.flatMap((x) => flat(x.items)).flatMap((i) => (i.kind === "role" ? [i.role] : []));
    expect(roles).toContain("quit");
    expect(roles).toContain("copy");
    for (const macOnly of ["services", "hide", "fullscreen"] as const) expect(roles).not.toContain(macOnly);
    const file = flat(find(m, "File")!.items);
    expect(file[file.length - 1]).toMatchObject({ kind: "role", role: "quit", label: "Exit" });
    // Settings live under File → Preferences.
    expect(file.some((i) => i.kind === "submenu" && i.label === "Preferences")).toBe(true);
  });

  it("never leaves separators first, last or doubled, or empty submenus", () => {
    for (const p of ["mac", "windows"] as const) {
      for (const menu of buildMenus(p, lookup)) {
        const check = (items: NativeItem[]) => {
          expect(items.length).toBeGreaterThan(0);
          expect(items[0].kind).not.toBe("separator");
          expect(items[items.length - 1].kind).not.toBe("separator");
          items.forEach((it, i) => {
            if (it.kind === "separator") expect(items[i - 1].kind).not.toBe("separator");
            if (it.kind === "submenu") check(it.items);
          });
        };
        check(menu.items);
      }
    }
  });

  it("lays out most of Perihelion's commands", () => {
    const all = new Set<string>();
    const collect = (items: unknown[]) =>
      items.forEach((e) => {
        if (typeof e === "string" && e !== "-") all.add(e);
        else if (e && typeof e === "object" && "command" in e) all.add((e as { command: string }).command);
        else if (e && typeof e === "object" && "items" in e) collect((e as { items: unknown[] }).items);
      });
    layout("mac").forEach((m) => collect(m.items));
    expect(all.size).toBeGreaterThan(100);
  });
});
