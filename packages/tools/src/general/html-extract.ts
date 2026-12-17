const NAMED_HTML_ENTITIES: Readonly<Record<string, string>> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ndash: '–',
  mdash: '—',
  hellip: '…',
  copy: '©',
  reg: '®',
  trade: '™',
  lsquo: '‘',
  rsquo: '’',
  ldquo: '“',
  rdquo: '”',
  bull: '•',
  middot: '·'
};

export function decodeHtmlEntities(input: string): string {
  if (!input.includes('&')) {
    return input;
  }
  return input.replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z]+);/gi, (full, body: string) => {
    const lower = body.toLowerCase();
    if (lower.startsWith('#x')) {
      const codePoint = Number.parseInt(lower.slice(2), 16);
      if (Number.isInteger(codePoint) && codePoint >= 0 && codePoint <= 0x10ffff) {
        try {
          return String.fromCodePoint(codePoint);
        } catch {
          return full;
        }
      }
      return full;
    }
    if (lower.startsWith('#')) {
      const codePoint = Number.parseInt(lower.slice(1), 10);
      if (Number.isInteger(codePoint) && codePoint >= 0 && codePoint <= 0x10ffff) {
        try {
          return String.fromCodePoint(codePoint);
        } catch {
          return full;
        }
      }
      return full;
    }
    return NAMED_HTML_ENTITIES[lower] ?? full;
  });
}

export function stripInlineTags(html: string): string {
  return decodeHtmlEntities(html.replace(/<[^>]+>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();
}

export function extractTextFromHtml(html: string): { title?: string; text: string } {
  const titleMatch = html.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i);
  const title = titleMatch?.[1] ? stripInlineTags(titleMatch[1]) : undefined;

  let cleaned = html
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript|svg|template)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ');

  // Preserve readable paragraph / heading / list / table boundaries before stripping tags.
  cleaned = cleaned
    .replace(/<(?:br|hr)\b[^>]*\/?>/gi, '\n')
    .replace(
      /<\/(?:p|div|section|article|main|header|footer|aside|nav|h[1-6]|li|tr|blockquote|pre|dt|dd|figcaption)>/gi,
      '\n'
    )
    .replace(/<\/(?:td|th)>/gi, '\t')
    .replace(/<[^>]+>/g, ' ');

  const decoded = decodeHtmlEntities(cleaned).replace(/\r\n?/g, '\n');
  const lines = decoded
    .split('\n')
    .map((line) => line.replace(/[ \t\f\v]+/g, ' ').trim());

  const collapsed: string[] = [];
  let blankStreak = 0;
  for (const line of lines) {
    if (line.length === 0) {
      blankStreak += 1;
      if (blankStreak <= 1 && collapsed.length > 0) {
        collapsed.push('');
      }
    } else {
      blankStreak = 0;
      collapsed.push(line);
    }
  }

  while (collapsed.length > 0 && collapsed[collapsed.length - 1] === '') {
    collapsed.pop();
  }

  return {
    ...(title && title.length > 0 ? { title } : {}),
    text: collapsed.join('\n')
  };
}
