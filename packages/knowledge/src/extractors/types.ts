import type { ExtractedDocumentFormat } from '@fugue/protocol';

export interface ExtractedDocumentResult {
  text: string;
  format: ExtractedDocumentFormat;
  pageCount?: number;
  warning?: string;
}

export function normalizeExtractedText(raw: string): string {
  return raw
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function decodeXmlEntities(input: string): string {
  return input.replace(
    /&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos|nbsp|mdash|ndash|hellip|copy|reg|trade);/g,
    (match, entity: string) => {
      switch (entity) {
        case 'amp':
          return '&';
        case 'lt':
          return '<';
        case 'gt':
          return '>';
        case 'quot':
          return '"';
        case 'apos':
          return "'";
        case 'nbsp':
          return ' ';
        case 'mdash':
          return '—';
        case 'ndash':
          return '–';
        case 'hellip':
          return '…';
        case 'copy':
          return '©';
        case 'reg':
          return '®';
        case 'trade':
          return '™';
        default:
          if (entity.startsWith('#x') || entity.startsWith('#X')) {
            const code = Number.parseInt(entity.slice(2), 16);
            if (Number.isFinite(code) && code > 0 && code <= 0x10ffff) {
              return String.fromCodePoint(code);
            }
            return match;
          }
          if (entity.startsWith('#')) {
            const code = Number.parseInt(entity.slice(1), 10);
            if (Number.isFinite(code) && code > 0 && code <= 0x10ffff) {
              return String.fromCodePoint(code);
            }
            return match;
          }
          return match;
      }
    }
  );
}
