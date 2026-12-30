// An image's tab. SVG files open as text, like other code.

import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { isRemote } from "../remote";
import { onFsChange } from "./diskSync";
import { nextZoom, sizeText } from "./imageFiles";
import "./image.css";

interface ImageFile {
  mime: string;
  data: string;
  bytes: number;
}

export function ImageView({ path, active }: { path: string; active: boolean }) {
  const [image, setImage] = useState<ImageFile | null>(null);
  const [error, setError] = useState("");
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);
  /** Shown size over real size; null fits the image to the tab. */
  const [zoom, setZoom] = useState<number | null>(null);

  const load = useCallback(() => {
    if (isRemote(path)) return setError("Images on another computer can't be shown here yet.");
    invoke<ImageFile>("read_image", { path }).then(
      (i) => (setImage(i), setError("")),
      (e) => setError(String(e)),
    );
  }, [path]);
  useEffect(load, [load]);
  // Saved again by another program.
  useEffect(() => onFsChange((paths) => paths.includes(path) && load()), [path, load]);

  return (
    <div className="image-view" style={{ display: active ? "flex" : "none" }}>
      {error ? (
        <div className="empty-editor">{error}</div>
      ) : (
        <div className={`image-stage ${zoom === null ? "fit" : ""}`}>
          {image && (
            <img
              src={`data:${image.mime};base64,${image.data}`}
              alt={path.slice(path.lastIndexOf("/") + 1)}
              style={zoom === null || !size ? undefined : { width: size.w * zoom, height: size.h * zoom, imageRendering: zoom > 2 ? "pixelated" : undefined }}
              onLoad={(e) => setSize({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })}
              onError={() => setError("This image can't be shown. It may be damaged.")}
            />
          )}
        </div>
      )}
      {image && size && !error && (
        <div className="image-bar">
          <span>
            {size.w} × {size.h} px, {sizeText(image.bytes)}
          </span>
          <span className="spacer" />
          <button onClick={() => setZoom((z) => nextZoom(z ?? 1, -1))} aria-label="Zoom out">
            −
          </button>
          <button onClick={() => setZoom(1)} title="Show it at its real size">
            {zoom === null ? "100%" : `${Math.round(zoom * 100)}%`}
          </button>
          <button onClick={() => setZoom((z) => nextZoom(z ?? 1, 1))} aria-label="Zoom in">
            +
          </button>
          <button className={zoom === null ? "on" : ""} onClick={() => setZoom(null)}>
            Fit
          </button>
        </div>
      )}
    </div>
  );
}
