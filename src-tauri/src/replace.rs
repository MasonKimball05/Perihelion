//! Replace across files: every match of a search and what it would become, so
//! the Search view can show each change before any is made. Nothing is written
//! here; src/modules/search/replace.ts applies what you keep, the way a rename
//! is applied (open files as an unsaved edit, the rest on disk, one undo).
//!
//! The same regex engine as the search, so what it finds is what gets
//! replaced. Unlike the search it finds every match on a line, and reads open
//! files as they are in the editor, not on disk.

use crate::workspace::{pattern, text_files, FileFilter, SearchOpts};
use regex::{Captures, Regex};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::Path;

/// More than this isn't a replacement anyone checks: it's refused, never done in part.
const MAX_MATCHES: usize = 5000;
/// Characters of a line's text shown on either side of a match.
const CONTEXT: usize = 60;

#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Match {
    /// 0-based line and UTF-16 columns, as edits from language servers use.
    pub line: usize,
    pub start: usize,
    pub end: usize,
    /// What's there, and what replaces it.
    pub text: String,
    pub insert: String,
    /// The line around it, cut short.
    pub before: String,
    pub after: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileMatches {
    /// Relative to the project.
    pub path: String,
    pub matches: Vec<Match>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Preview {
    pub files: Vec<FileMatches>,
    /// There are more than Perihelion replaces at once.
    pub too_many: bool,
}

/// A file as it is in an editor.
#[derive(Deserialize)]
pub struct OpenText {
    path: String,
    text: String,
}

/// Lines without their line breaks: "\n", "\r\n" or a lone "\r", as src/lsp/edits.ts counts them.
fn lines(text: &str) -> Vec<&str> {
    let bytes = text.as_bytes();
    let mut out = Vec::new();
    let mut from = 0;
    let mut i = 0;
    while i < bytes.len() {
        match bytes[i] {
            b'\n' => {
                out.push(&text[from..i]);
                from = i + 1;
            }
            b'\r' => {
                out.push(&text[from..i]);
                if bytes.get(i + 1) == Some(&b'\n') {
                    i += 1;
                }
                from = i + 1;
            }
            _ => {}
        }
        i += 1;
    }
    out.push(&text[from..]);
    out
}

fn utf16_len(s: &str) -> usize {
    s.encode_utf16().count()
}

/// What a replacement stands for. With a regular expression `$1`, `$name` and
/// `$0` are what its groups matched, `$$` is a dollar sign, and `\n` and `\t`
/// are a new line and a tab. Without one it's exactly the text typed.
struct Template {
    text: String,
    regex: bool,
}

impl Template {
    fn new(typed: &str, regex: bool, newline: &str) -> Self {
        if !regex {
            return Self { text: typed.to_string(), regex };
        }
        let mut text = String::new();
        let mut chars = typed.chars().peekable();
        while let Some(c) = chars.next() {
            match c {
                '\\' => match chars.next() {
                    Some('n') => text.push_str(newline),
                    Some('t') => text.push('\t'),
                    Some('\\') => text.push('\\'),
                    Some(other) => text.extend(['\\', other]),
                    None => text.push('\\'),
                },
                '$' if chars.peek() == Some(&'$') => {
                    chars.next();
                    text.push_str("$$");
                }
                // The engine reads `$1px` as a group called "1px": say where the number ends.
                '$' if chars.peek().is_some_and(char::is_ascii_digit) => {
                    text.push_str("${");
                    while let Some(d) = chars.next_if(char::is_ascii_digit) {
                        text.push(d);
                    }
                    text.push('}');
                }
                c => text.push(c),
            }
        }
        Self { text, regex }
    }

    fn fill(&self, caps: &Captures) -> String {
        if !self.regex {
            return self.text.clone();
        }
        let mut out = String::new();
        caps.expand(&self.text, &mut out);
        out
    }
}

/// Every match in one text, up to `most`. The second value says there were more.
fn matches_in(text: &str, re: &Regex, typed: &str, regex: bool, most: usize) -> (Vec<Match>, bool) {
    let newline = if text.contains("\r\n") { "\r\n" } else { "\n" };
    let template = Template::new(typed, regex, newline);
    let mut out = Vec::new();
    for (n, line) in lines(text).into_iter().enumerate() {
        for caps in re.captures_iter(line) {
            if out.len() >= most {
                return (out, true);
            }
            let m = caps.get(0).expect("group 0 always matches");
            let start = utf16_len(&line[..m.start()]);
            let before: Vec<char> = line[..m.start()].chars().rev().take(CONTEXT + 1).collect();
            let cut = before.len() > CONTEXT;
            let before: String = before.into_iter().take(CONTEXT).collect::<Vec<_>>().into_iter().rev().collect();
            out.push(Match {
                line: n,
                start,
                end: start + utf16_len(m.as_str()),
                text: m.as_str().to_string(),
                insert: template.fill(&caps),
                before: if cut { format!("…{before}") } else { before.trim_start().to_string() },
                after: line[m.end()..].chars().take(CONTEXT).collect(),
            });
        }
    }
    (out, false)
}

pub fn preview(root: &Path, query: &str, opts: SearchOpts, with: &str, open: Vec<OpenText>, keep: &dyn Fn(&Path) -> bool) -> Result<Preview, String> {
    let mut files: Vec<FileMatches> = Vec::new();
    if query.is_empty() {
        return Ok(Preview { files, too_many: false });
    }
    let re = pattern(query, &opts)?;
    let mut open: HashMap<String, String> = open.into_iter().map(|o| (o.path, o.text)).collect();
    let mut left = MAX_MATCHES;
    let mut too_many = false;
    text_files(root, keep, &mut |path, text| {
        let text = open.remove(&path).unwrap_or(text);
        let (matches, more) = matches_in(&text, &re, with, opts.regex, left);
        left -= matches.len();
        too_many = more;
        if !matches.is_empty() {
            files.push(FileMatches { path, matches });
        }
        !more
    });
    Ok(Preview { files, too_many })
}

#[tauri::command]
pub async fn replace_preview(root: String, query: String, regex: bool, case_sensitive: bool, with: String, open: Vec<OpenText>, files: Option<FileFilter>) -> Result<Preview, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let keep = files.unwrap_or_default().compile(Path::new(&root))?;
        preview(Path::new(&root), &query, SearchOpts { regex, case_sensitive }, &with, open, &keep)
    })
    .await.map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn run(text: &str, query: &str, regex: bool, with: &str) -> Vec<(usize, usize, usize, String)> {
        let re = pattern(query, &SearchOpts { regex, case_sensitive: false }).unwrap();
        matches_in(text, &re, with, regex, 100).0.into_iter().map(|m| (m.line, m.start, m.end, m.insert)).collect()
    }

    #[test]
    fn finds_every_match_on_a_line_in_utf16_columns() {
        assert_eq!(run("é😀 foo foo\r\nFoo", "foo", false, "x"), vec![(0, 4, 7, "x".into()), (0, 8, 11, "x".into()), (1, 0, 3, "x".into())]);
    }

    #[test]
    fn plain_text_is_put_in_as_typed() {
        assert_eq!(run("a.b axb", "a.b", false, r"$1\n$$"), vec![(0, 0, 3, r"$1\n$$".into())]);
    }

    #[test]
    fn groups_and_escapes_work_with_a_regular_expression() {
        assert_eq!(run("width: 12", r"(\w+): (?<n>\d+)", true, r"$1px=$n$$\t$0")[0].3, "widthpx=12$\twidth: 12");
        assert_eq!(run("a,b\r\n", ",", true, r"\n")[0].3, "\r\n");
        assert_eq!(run("a,b\n", ",", true, r"\\n")[0].3, r"\n");
    }

    #[test]
    fn a_line_end_is_before_its_carriage_return() {
        assert_eq!(run("ab\r\ncd", "$", true, ";"), vec![(0, 2, 2, ";".into()), (1, 2, 2, ";".into())]);
    }

    #[test]
    fn open_files_are_read_from_the_editor_and_too_many_is_said() {
        let t = tempfile::tempdir().unwrap();
        fs::write(t.path().join("a.txt"), "foo\n").unwrap();
        fs::write(t.path().join("b.txt"), "foo foo\n").unwrap();
        fs::write(t.path().join("big.txt"), "x".repeat(MAX_MATCHES + 1)).unwrap();
        let opts = || SearchOpts { regex: false, case_sensitive: true };
        let open = vec![OpenText { path: "b.txt".into(), text: "bar\n\nfoo".into() }];
        let p = preview(t.path(), "foo", opts(), "y", open, &|_| true).unwrap();
        let mut found: Vec<_> = p.files.iter().flat_map(|f| f.matches.iter().map(|m| (f.path.as_str(), m.line))).collect();
        found.sort();
        assert_eq!((found, p.too_many), (vec![("a.txt", 0), ("b.txt", 2)], false));
        assert!(preview(t.path(), "x", opts(), "y", vec![], &|_| true).unwrap().too_many);
    }
}
