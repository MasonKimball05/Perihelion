//! An image file for its tab (src/editor/ImageView.tsx), as base64: the page
//! may only load pictures that come with it, not files from the disk.

use crate::repos::history::base64;
use serde::Serialize;
use std::path::Path;

const MAX_BYTES: u64 = 40 * 1024 * 1024;

#[derive(Debug, Serialize)]
pub struct ImageFile {
    mime: &'static str,
    data: String,
    bytes: u64,
}

/// The same list as `isImage` in src/editor/imageFiles.ts.
fn mime(path: &Path) -> Option<&'static str> {
    Some(match path.extension()?.to_str()?.to_ascii_lowercase().as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "avif" => "image/avif",
        "bmp" => "image/bmp",
        "ico" => "image/x-icon",
        _ => return None,
    })
}

fn read(path: &Path) -> Result<ImageFile, String> {
    let mime = mime(path).ok_or("Not an image Perihelion can show.")?;
    let bytes = std::fs::metadata(path).map_err(|e| format!("Couldn't open: {e}"))?.len();
    if bytes > MAX_BYTES {
        return Err(format!("{} MB is too big to show here.", bytes / 1024 / 1024));
    }
    let data = std::fs::read(path).map_err(|e| format!("Couldn't open: {e}"))?;
    Ok(ImageFile { mime, data: base64(&data), bytes })
}

#[tauri::command(async)]
pub fn read_image(path: String) -> Result<ImageFile, String> {
    read(Path::new(&path))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_images_and_nothing_else() {
        let tmp = tempfile::tempdir().unwrap();
        let png = tmp.path().join("a.PNG");
        std::fs::write(&png, b"foobar").unwrap();
        let image = read(&png).unwrap();
        assert_eq!((image.mime, image.data.as_str(), image.bytes), ("image/png", "Zm9vYmFy", 6));
        assert!(read(&tmp.path().join("gone.png")).is_err());
        assert!(read(&tmp.path().join(".env")).is_err());
    }
}
