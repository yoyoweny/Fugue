import {
  decodeXmlEntities,
  normalizeExtractedText,
  type ExtractedDocumentResult
} from './types.js';

export function extractHtmlText(bytes: Uint8Array): ExtractedDocumentResult {
  const html = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('utf8');
  let cleaned = html
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(script|style|noscript|svg|template)\b[^>]*>[\s\S]*?<\/\1>/gi, '');

  // Preserve headings as Markdown headings for structured chunking
  cleaned = cleaned.replace(
    /<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi,
    (_m, level: string, inner: string) => {
      const innerText = decodeXmlEntities(inner.replace(/<[^>]+>/g, ' '))
        .replace(/\s+/g, ' ')
        .trim();
      if (!innerText) return '';
      return `\n\n${'#'.repeat(Number.parseInt(level, 10))} ${innerText}\n\n`;
    }
  );

  cleaned = cleaned
    .replace(/<li\b[^>]*>/gi, '\n- ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(
      /<\/(p|div|section|article|header|footer|main|aside|blockquote|pre|tr|ul|ol|dl|dt|dd)>/gi,
      '\n\n'
    )
    .replace(/<\/(td|th)>/gi, ' | ')
    .replace(/<[^>]+>/g, '');

  const text = normalizeExtractedText(decodeXmlEntities(cleaned));
  return {
    text,
    format: 'html',
    ...(text.length === 0 ? { warning: 'HTML document contained no visible text content.' } : {})
  };
}
