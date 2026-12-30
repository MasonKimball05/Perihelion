// Which files open as images, and the numbers under one (pure; see ImageView.tsx).

/** What the webview draws on both macOS and Windows. The same list is in src-tauri/src/images.rs. */
export const isImage = (path: string) => /\.(png|jpe?g|gif|webp|avif|bmp|ico)$/i.test(path);

const ZOOMS = [0.1, 0.25, 0.5, 0.75, 1, 1.5, 2, 3, 4, 8, 16];

/** The next step up or down from any zoom. */
export function nextZoom(zoom: number, step: 1 | -1): number {
  const next = step === 1 ? ZOOMS.find((z) => z > zoom) : ZOOMS.filter((z) => z < zoom).pop();
  return next ?? zoom;
}

export function sizeText(bytes: number): string {
  if (bytes < 1024) return `${bytes} bytes`;
  const kb = bytes / 1024;
  return kb < 1024 ? `${kb < 10 ? kb.toFixed(1) : Math.round(kb)} KB` : `${(kb / 1024).toFixed(1)} MB`;
}
