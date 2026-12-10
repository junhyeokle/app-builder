import type { ReactNode } from 'react';

// An assistant message as text with a minimal markdown subset: **bold**,
// "- " / "* " / "1. " lists, line breaks and blank-line paragraphs; heading
// marks (#) are dropped. Everything is rendered as React text nodes - no HTML
// is ever parsed and nothing becomes a link - so model output cannot inject
// markup or anything clickable.

const BULLET = /^\s*[-*•]\s+(.*)$/;
const NUMBERED = /^\s*\d+[.)]\s+(.*)$/;

/** **bold** spans as <strong>; a lone or unmatched ** is dropped. */
function inline(text: string): ReactNode[] {
  const parts = text.split(/\*\*(.+?)\*\*/g);
  return parts.map((part, i) => (i % 2 === 1 ? <strong key={i}>{part}</strong> : part.replace(/\*\*/g, '')));
}

type Block = { kind: 'p' | 'ul' | 'ol'; lines: string[] };

export function ChatText({ text }: { text: string }) {
  const blocks: Block[] = [];
  for (const raw of text.replace(/\r\n?/g, '\n').split('\n')) {
    const line = raw.replace(/^\s*#{1,6}\s+/, '');
    const bullet = line.match(BULLET);
    const numbered = bullet ? null : line.match(NUMBERED);
    const kind: Block['kind'] = bullet ? 'ul' : numbered ? 'ol' : 'p';
    const content = bullet?.[1] ?? numbered?.[1] ?? line;
    const last = blocks[blocks.length - 1];
    if (kind === 'p' && !content.trim()) {
      blocks.push({ kind: 'p', lines: [] });
      continue;
    }
    if (last && last.kind === kind && (kind !== 'p' || last.lines.length > 0)) last.lines.push(content);
    else blocks.push({ kind, lines: [content] });
  }
  return (
    <>
      {blocks
        .filter((b) => b.lines.length > 0)
        .map((b, i) =>
          b.kind === 'p' ? (
            <p key={i}>
              {b.lines.map((l, n) => (
                <span key={n}>
                  {n > 0 && <br />}
                  {inline(l)}
                </span>
              ))}
            </p>
          ) : b.kind === 'ul' ? (
            <ul key={i} className="chat-list">
              {b.lines.map((l, n) => (
                <li key={n}>{inline(l)}</li>
              ))}
            </ul>
          ) : (
            <ol key={i} className="chat-list">
              {b.lines.map((l, n) => (
                <li key={n}>{inline(l)}</li>
              ))}
            </ol>
          )
        )}
    </>
  );
}
