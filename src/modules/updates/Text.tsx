import { parseMarkdown, spans } from "./notes";

const TAG = { bold: "strong", italic: "em", code: "code" } as const;

/** A note's **bold**, *italics* and `code`. */
export function Words({ text }: { text: string }) {
  return spans(text).map((s, i) => {
    if (s.style === "plain") return s.text;
    const Tag = TAG[s.style];
    return <Tag key={i}>{s.text}</Tag>;
  });
}

/** A release page's notes, as text: nothing from GitHub is ever put in as HTML. */
export function PageNotes({ text }: { text: string }) {
  return parseMarkdown(text).map((b, i) =>
    b.kind === "list" ? (
      <ul key={i}>
        {b.items.map((t, n) => (
          <li key={n}>
            <Words text={t} />
          </li>
        ))}
      </ul>
    ) : b.kind === "area" ? (
      <h2 key={i}>{b.text}</h2>
    ) : b.kind === "group" ? (
      <h3 key={i}>{b.text}</h3>
    ) : (
      <p key={i}>
        <Words text={b.text} />
      </p>
    ),
  );
}
