// What a copy of unsaved edits needs to know about text (pure; see backup.ts).

/** Text as the editor holds it: lines end in \n, whatever the file uses. */
export const editorText = (text: string) => (text.includes("\r") ? text.replace(/\r\n?/g, "\n") : text);

/** The editor's text with the line endings the file on disk has. */
export function withLineEndings(text: string, disk: string | undefined): string {
  if (!disk?.includes("\r\n")) return text;
  const crlf = disk.split("\r\n").length - 1;
  const all = disk.split("\n").length - 1;
  return crlf * 2 > all ? editorText(text).replace(/\n/g, "\r\n") : text;
}

/** A short fingerprint of a file's text, to tell later whether the file changed. "" = there was no file. */
export function fingerprint(text: string | undefined): string {
  if (text === undefined) return "";
  let a = 0xdeadbeef;
  let b = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    a = Math.imul(a ^ c, 2654435761);
    b = Math.imul(b ^ c, 1597334677);
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return `${text.length.toString(36)}-${(a >>> 0).toString(36)}-${(b >>> 0).toString(36)}`;
}

/** In place of a fingerprint: these edits were already behind the disk, so whatever is there now is a conflict. */
export const BEHIND = "behind";

/** What to do with a copy, given the file on disk now (undefined: it's gone). */
export function judge(copy: { disk: string; text: string }, disk: string | undefined): "same" | "restore" | "conflict" {
  if (disk !== undefined && editorText(disk) === copy.text) return "same";
  return copy.disk === fingerprint(disk) || disk === undefined ? "restore" : "conflict";
}
