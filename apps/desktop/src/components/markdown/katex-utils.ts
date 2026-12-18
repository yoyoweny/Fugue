import katex from 'katex';

export type PreviewableArtifactLanguage = 'html' | 'svg' | 'mermaid';

export function resolvePreviewableArtifactLang(
  rawLang: string
): PreviewableArtifactLanguage | null {
  const normalized = rawLang.trim().toLowerCase();
  if (normalized === 'html' || normalized === 'htm') {
    return 'html';
  }
  if (normalized === 'svg') {
    return 'svg';
  }
  if (normalized === 'mermaid') {
    return 'mermaid';
  }
  return null;
}

export function isEscapedAt(text: string, index: number): boolean {
  let backslashes = 0;
  for (let k = index - 1; k >= 0 && text[k] === '\\'; k -= 1) {
    backslashes += 1;
  }
  return backslashes % 2 === 1;
}

export function findUnescapedDelimiter(
  text: string,
  delimiter: string,
  fromIndex: number
): number {
  let pos = fromIndex;
  while (pos < text.length) {
    const found = text.indexOf(delimiter, pos);
    if (found === -1) {
      return -1;
    }
    if (!isEscapedAt(text, found)) {
      return found;
    }
    pos = found + delimiter.length;
  }
  return -1;
}

const KATEX_CACHE_MAX_ENTRIES = 512;
const katexHtmlCache = new Map<string, string>();

export function renderKatexHtml(tex: string, displayMode: boolean): string {
  const cacheKey = `${displayMode ? 'D' : 'I'}:${tex}`;
  const cached = katexHtmlCache.get(cacheKey);
  if (cached !== undefined) {
    // Refresh recency for LRU eviction
    katexHtmlCache.delete(cacheKey);
    katexHtmlCache.set(cacheKey, cached);
    return cached;
  }
  try {
    const html = katex.renderToString(tex, {
      displayMode,
      throwOnError: false,
      strict: 'ignore',
      trust: false
    });
    if (katexHtmlCache.size >= KATEX_CACHE_MAX_ENTRIES) {
      const oldestKey = katexHtmlCache.keys().next().value;
      if (oldestKey !== undefined) {
        katexHtmlCache.delete(oldestKey);
      }
    }
    katexHtmlCache.set(cacheKey, html);
    return html;
  } catch {
    return '';
  }
}

export function findInlineDollarMathEnd(text: string, openIndex: number): number {
  if (text[openIndex] !== '$' || text[openIndex + 1] === '$') {
    return -1;
  }
  if (isEscapedAt(text, openIndex)) {
    return -1;
  }
  const prevChar = openIndex > 0 ? (text[openIndex - 1] ?? '') : '';
  if (prevChar && /[A-Za-z0-9]/.test(prevChar)) {
    return -1;
  }
  if (
    openIndex >= 2 &&
    /[-–—/~,]/.test(prevChar) &&
    /[0-9]/.test(text[openIndex - 2] ?? '')
  ) {
    return -1;
  }
  const firstChar = text[openIndex + 1] ?? '';
  if (!firstChar || /\s/.test(firstChar)) {
    return -1;
  }

  for (let k = openIndex + 1; k < text.length; k += 1) {
    const ch = text[k] ?? '';
    if (ch === '\\') {
      k += 1;
      continue;
    }
    if (ch === '\n' || ch === '`') {
      return -1;
    }
    if (ch === '$') {
      if (text[k + 1] === '$' || k <= openIndex + 1) {
        return -1;
      }
      const beforeClose = text[k - 1] ?? '';
      if (/\s/.test(beforeClose)) {
        return -1;
      }
      const afterClose = text[k + 1] ?? '';
      if (afterClose && /[0-9]/.test(afterClose)) {
        return -1;
      }
      const inner = text.slice(openIndex + 1, k);
      if (
        /^\d[\d.,]*(?:\s+[A-Za-z]{2,}|[)\]}]|[\u3000-\u303f\u4e00-\u9fff\uff00-\uffef])/.test(
          inner
        )
      ) {
        return -1;
      }
      return k;
    }
  }
  return -1;
}

const TABLE_DELIM_RE = /^\s*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)*\|?\s*$/;

/**
 * Returns true when a user message contains LaTeX math or rich Markdown constructs
 * that benefit from KaTeX / Markdown rendering inside the user message bubble.
 */
export function hasRichMarkdownOrMath(text: string): boolean {
  if (!text) {
    return false;
  }
  if (
    text.includes('$$') ||
    text.includes('\\[') ||
    text.includes('\\(') ||
    text.includes('```') ||
    text.includes('~~~') ||
    text.includes('**') ||
    text.includes('~~')
  ) {
    return true;
  }
  if (/`[^`\n]+`/.test(text)) {
    return true;
  }
  if (/^#{1,6}\s+\S/m.test(text)) {
    return true;
  }
  if (/\[[^\]]+\]\(https?:\/\/[^)\s]+\)/.test(text)) {
    return true;
  }
  if (text.includes('|') && text.split('\n').some((line) => TABLE_DELIM_RE.test(line))) {
    return true;
  }
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === '$' && findInlineDollarMathEnd(text, i) !== -1) {
      return true;
    }
  }
  return false;
}
