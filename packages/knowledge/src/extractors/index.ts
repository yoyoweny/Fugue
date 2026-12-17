import { extname } from 'node:path';
import type { ExtractedDocumentFormat } from '@fugue/protocol';
import { extractDocxText } from './docx-extractor.js';
import { extractHtmlText } from './html-extractor.js';
import { extractPdfText } from './pdf-extractor.js';
import { normalizeExtractedText, type ExtractedDocumentResult } from './types.js';

export { extractDocxText } from './docx-extractor.js';
export { extractHtmlText } from './html-extractor.js';
export { extractPdfText } from './pdf-extractor.js';
export type { ExtractedDocumentResult } from './types.js';

export function extractDocumentTextFromBuffer(
  bytes: Uint8Array,
  fileName: string
): ExtractedDocumentResult {
  const ext = extname(fileName.trim()).toLowerCase();

  if (ext === '.docx') {
    return extractDocxText(bytes);
  }
  if (ext === '.pdf') {
    return extractPdfText(bytes);
  }
  if (ext === '.html' || ext === '.htm') {
    return extractHtmlText(bytes);
  }

  const rawText = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('utf8');
  const text = normalizeExtractedText(rawText);
  const format: ExtractedDocumentFormat =
    ext === '.md' || ext === '.markdown' || ext === '.mdx' ? 'markdown' : 'text';

  return {
    text,
    format,
    ...(text.length === 0 ? { warning: `File "${fileName}" contained no extractable text.` } : {})
  };
}
