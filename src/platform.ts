// What differs on Windows, for the frontend. Paths from Rust already use "/"
// (src-tauri/src/platform.rs); paths from elsewhere (the folder picker, a
// pasted path) go through toWebPath. See docs/WINDOWS.md.

/** WebView2 (Windows) says "Windows NT" in its user agent; WebKit on macOS doesn't. */
export const isWindows = typeof navigator !== "undefined" && /Windows/i.test(navigator.userAgent);

/** "C:\Users\me\proj" → "C:/Users/me/proj" (on Windows only; "\" is a legal file-name character on macOS). */
export function toWebPath(p: string, windows = isWindows): string {
  if (!windows) return p;
  return p.replace(/^\\\\\?\\/, "").replace(/\\/g, "/");
}
