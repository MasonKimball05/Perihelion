//! Text files that aren't UTF-8: UTF-16 (with the mark at its start that says
//! so) and Windows-1252, which older Windows programs write and which contains
//! Latin-1. A file is saved in the encoding it already has, and saving is
//! refused rather than losing a character it can't hold.
//!
//! Each byte of a Windows-1252 file stands for one character and back again,
//! so a file nobody edited is saved exactly as it was.

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Encoding {
    Utf8,
    Utf16Le,
    Utf16Be,
    Windows1252,
}

/// Bytes 0x80 to 0x9F. The five Windows leaves unused stand for the control
/// characters with the same number, as they do in browsers.
const HIGH: [char; 32] = [
    '€', '\u{81}', '‚', 'ƒ', '„', '…', '†', '‡', 'ˆ', '‰', 'Š', '‹', 'Œ', '\u{8d}', 'Ž', '\u{8f}', '\u{90}', '‘', '’', '“', '”', '•', '–', '—', '˜', '™',
    'š', '›', 'œ', '\u{9d}', 'ž', 'Ÿ',
];

impl Encoding {
    /// Its name in the status bar; None for UTF-8, which goes without saying.
    pub fn label(self) -> Option<&'static str> {
        match self {
            Self::Utf8 => None,
            Self::Utf16Le => Some("UTF-16 LE"),
            Self::Utf16Be => Some("UTF-16 BE"),
            Self::Windows1252 => Some("Windows-1252"),
        }
    }

    pub fn encode(self, text: &str) -> Result<Vec<u8>, String> {
        match self {
            Self::Utf8 => Ok(text.as_bytes().to_vec()),
            Self::Utf16Le => Ok(std::iter::once(0xfeff).chain(text.encode_utf16()).flat_map(u16::to_le_bytes).collect()),
            Self::Utf16Be => Ok(std::iter::once(0xfeff).chain(text.encode_utf16()).flat_map(u16::to_be_bytes).collect()),
            Self::Windows1252 => text
                .chars()
                .map(|c| match c {
                    '\0'..='\x7f' | '\u{a0}'..='\u{ff}' => Ok(c as u8),
                    _ => HIGH.iter().position(|h| *h == c).map(|i| 0x80 + i as u8).ok_or_else(|| format!("this file is Windows-1252, which has no “{c}”")),
                })
                .collect(),
        }
    }
}

/// The text of a file, or None for one that isn't text.
pub fn decode(bytes: Vec<u8>) -> Option<(String, Encoding)> {
    let utf16 = |of: fn([u8; 2]) -> u16| {
        let (units, rest) = bytes[2..].as_chunks::<2>();
        rest.is_empty().then(|| String::from_utf16(&units.iter().map(|u| of(*u)).collect::<Vec<_>>()).ok())?
    };
    match bytes.get(..2) {
        Some([0xff, 0xfe]) => return Some((utf16(u16::from_le_bytes)?, Encoding::Utf16Le)),
        Some([0xfe, 0xff]) => return Some((utf16(u16::from_be_bytes)?, Encoding::Utf16Be)),
        _ => {}
    }
    match String::from_utf8(bytes) {
        Ok(text) => Some((text, Encoding::Utf8)),
        Err(e) => {
            let bytes = e.into_bytes();
            // Text has tabs, line ends and the odd form feed or escape; other control characters mean a picture or a program.
            let text = |b: &u8| *b >= 0x20 && *b != 0x7f || matches!(*b, b'\t' | b'\n' | b'\r' | 0x0c | 0x1b);
            bytes.iter().all(text).then(|| {
                let of = |b: &u8| if (0x80..0xa0).contains(b) { HIGH[*b as usize - 0x80] } else { *b as char };
                (bytes.iter().map(of).collect(), Encoding::Windows1252)
            })
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_byte_of_a_windows_1252_file_comes_back() {
        let mut all: Vec<u8> = (0x20..=0xffu8).filter(|b| *b != 0x7f).collect();
        all.extend(b"\t\r\n");
        let (text, enc) = decode(all.clone()).unwrap();
        assert_eq!(enc, Encoding::Windows1252);
        assert!(text.contains("€") && text.contains("é"));
        assert_eq!(enc.encode(&text).unwrap(), all);
        for b in 0..=0xffu8 {
            let c = if (0x80..0xa0).contains(&b) { HIGH[b as usize - 0x80] } else { b as char };
            assert_eq!(enc.encode(&c.to_string()).unwrap(), [b]);
        }
        assert!(enc.encode("a → b").unwrap_err().contains("“→”"));
    }

    #[test]
    fn utf_16_keeps_its_byte_order_and_mark() {
        for (bytes, enc) in [(b"\xff\xfeh\0i\0\x3d\xd8\0\xde".to_vec(), Encoding::Utf16Le), (b"\xfe\xff\0h\0i\xd8\x3d\xde\0".to_vec(), Encoding::Utf16Be)] {
            assert_eq!(decode(bytes.clone()).unwrap(), ("hi😀".to_string(), enc));
            assert_eq!(enc.encode("hi😀").unwrap(), bytes);
        }
        assert!(decode(b"\xff\xfeh".to_vec()).is_none(), "half a character");
        assert!(decode(b"\xff\xfe\0\xd8".to_vec()).is_none(), "half a pair");
    }

    #[test]
    fn utf_8_is_left_alone_and_pictures_arent_text() {
        assert_eq!(decode("\u{feff}né\0".as_bytes().to_vec()).unwrap(), ("\u{feff}né\0".to_string(), Encoding::Utf8));
        assert!(decode(b"\x89PNG\r\n\x1a\n\0\0\0".to_vec()).is_none());
    }
}
