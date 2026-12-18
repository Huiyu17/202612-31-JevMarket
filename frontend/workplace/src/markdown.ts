/** Minimal, safe Markdown subset for model answers: paragraphs, bullet/numbered lists and **bold**.
 * Produces plain data that React renders as text nodes, so model output can never inject HTML. */
export type Inline = { text: string; bold: boolean };
export type Block = { kind: 'p'; parts: Inline[] } | { kind: 'ul' | 'ol'; items: Inline[][] };

export function inline(text: string): Inline[] {
  const parts: Inline[] = [];
  text.split(/(\*\*[^*]+\*\*)/g).forEach((piece) => {
    if (!piece) return;
    const bold = piece.length > 4 && piece.startsWith('**') && piece.endsWith('**');
    parts.push({ text: bold ? piece.slice(2, -2) : piece, bold });
  });
  return parts;
}

export function parseMarkdown(source: string): Block[] {
  const blocks: Block[] = [];
  let paragraph: string[] = [];
  const flush = () => {
    if (paragraph.length) blocks.push({ kind: 'p', parts: inline(paragraph.join(' ')) });
    paragraph = [];
  };
  for (const raw of source.replace(/\r\n/g, '\n').split('\n')) {
    const line = raw.trim();
    const bullet = /^[-*•]\s+(.*)$/.exec(line),
      numbered = /^\d+[.)]\s+(.*)$/.exec(line);
    if (!line) {
      flush();
      continue;
    }
    const match = bullet || numbered;
    if (match) {
      flush();
      const kind = bullet ? 'ul' : 'ol';
      const last = blocks.at(-1);
      if (last && last.kind === kind) last.items.push(inline(match[1]));
      else blocks.push({ kind, items: [inline(match[1])] });
      continue;
    }
    // Headings are rendered as bold paragraphs: answers live in a narrow side panel.
    const heading = /^#{1,6}\s+(.*)$/.exec(line);
    if (heading) {
      flush();
      blocks.push({ kind: 'p', parts: [{ text: heading[1], bold: true }] });
      continue;
    }
    paragraph.push(line);
  }
  flush();
  return blocks;
}
