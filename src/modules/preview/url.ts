// The Preview's URL rules, kept pure so they're unit-tested
// (src/modules/preview/preview.test.ts). Rust enforces the same allow-list
// again (allowed_url in src-tauri/src/preview.rs) and Tauri a third time
// (capabilities/preview.json); this copy is for the UI: what the address
// bar accepts, and which URLs go to the system browser instead.

/** localhost, 127.0.0.1, 0.0.0.0, [::1], *.localhost and *.test, over http(s). */
export function isPreviewable(raw: string): boolean {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return false;
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return false;
  if (u.username || u.password) return false;
  const h = u.hostname.toLowerCase().replace(/\.$/, "");
  return h === "localhost" || h === "127.0.0.1" || h === "0.0.0.0" || h === "[::1]" || h.endsWith(".localhost") || h.endsWith(".test");
}

/**
 * What you typed in the address bar → a URL. "8000" and ":8000/admin" mean
 * 127.0.0.1:8000; "localhost:3000" gets http://; 0.0.0.0 (what servers
 * listening on every interface print) becomes 127.0.0.1.
 */
export function normalizeInput(input: string): string {
  let s = input.trim();
  if (!s) return s;
  if (/^\d{2,5}(\/.*)?$/.test(s)) s = `127.0.0.1:${s}`;
  else if (/^:\d{2,5}/.test(s)) s = `127.0.0.1${s}`;
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) s = `http://${s}`;
  try {
    const u = new URL(s);
    if (u.hostname === "0.0.0.0") u.hostname = "127.0.0.1";
    return u.href;
  } catch {
    return s;
  }
}

// ESC [ ... letter (colours, cursor moves) and OSC ... BEL / ST (hyperlinks, titles).
// eslint-disable-next-line no-control-regex
const ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g;

/**
 * Dev-server URLs in terminal output, in order: Django's "Starting
 * development server at http://127.0.0.1:8000/", Vite's "Local:
 * http://localhost:5173/", Next's "- Local: http://localhost:3000"…
 * Only previewable ones, normalized, without duplicates.
 */
export function findServerUrls(output: string): string[] {
  const text = output.replace(ANSI, "");
  const out: string[] = [];
  for (const m of text.matchAll(/\bhttps?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]|[\w.-]+\.(?:localhost|test))(?::\d{1,5})?(?:\/[^\s'"<>)\]]*)?/gi)) {
    const url = normalizeInput(m[0].replace(/[.,;:]+$/, ""));
    if (isPreviewable(url) && !out.includes(url)) out.push(url);
  }
  return out;
}

/** Same server? (scheme, host and port; the path doesn't matter.) */
export const sameOrigin = (a: string, b: string) => {
  try {
    return new URL(a).origin === new URL(b).origin;
  } catch {
    return false;
  }
};

export type Device = "desktop" | "tablet" | "phone";
/** Viewport widths in CSS pixels; desktop fills the pane. */
export const DEVICE_WIDTH: Record<Device, number | null> = { desktop: null, tablet: 820, phone: 390 };
