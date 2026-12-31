// The theme's colors as the Settings screen names and changes them. Pure (pickers.test.ts).

import type { ThemeColors } from "../../themes";

export const COLOR_GROUPS: { title: string; colors: [key: keyof ThemeColors, label: string][] }[] = [
  {
    title: "Window",
    colors: [
      ["accent", "Accent"], ["onAccent", "Text on the accent"], ["chrome", "Sidebar and bars"], ["bg", "Editor"], ["panel", "Terminal"], ["raised", "Menus"],
      ["border", "Borders"], ["text", "Text"], ["muted", "Quiet text"], ["selection", "Selection"], ["lineHighlight", "Current line"], ["cursor", "Cursor"],
    ],
  },
  {
    title: "Code",
    colors: [
      ["kw", "Keywords"], ["str", "Strings"], ["num", "Numbers"], ["comment", "Comments"], ["fn", "Functions"], ["type", "Types"],
      ["variable", "Variables"], ["prop", "Properties"], ["op", "Operators"], ["constant", "Constants"],
    ],
  },
  { title: "Messages", colors: [["error", "Errors"], ["warning", "Warnings"], ["info", "Notes"], ["added", "Added"], ["modified", "Changed"]] },
];

/** "#abc" or "#aabbccdd" as the picker takes it: six digits. Null for a color it can't show ("rgb(…)"). */
export function forPicker(color: string): string | null {
  const h = /^#([0-9a-f]{3,8})$/i.exec(color.trim())?.[1];
  if (!h || h.length === 5 || h.length === 7) return null;
  const full = h.length < 6 ? [...h].map((c) => c + c).join("") : h;
  return `#${full.slice(0, 6).toLowerCase()}`;
}

/** What was picked, as see-through as the color it replaces (the picker only knows solid ones). */
export function fromPicker(picked: string, was: string): string {
  const h = /^#([0-9a-f]{4}|[0-9a-f]{8})$/i.exec(was.trim())?.[1];
  const alpha = !h ? "" : h.length === 4 ? h[3] + h[3] : h.slice(6);
  return picked.toLowerCase() + alpha.toLowerCase();
}
