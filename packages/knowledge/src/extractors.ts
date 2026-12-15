import { extname } from 'node:path';
import { inflateRawSync, inflateSync } from 'node:zlib';
import type { ExtractedDocumentFormat } from '@fugue/protocol';

export interface ExtractedDocumentResult {
  text: string;
  format: ExtractedDocumentFormat;
  pageCount?: number;
  warning?: string;
}

const MAX_INFLATED_PART_BYTES = 20 * 1024 * 1024;
const MAX_PDF_INFLATED_STREAM_BYTES = 16 * 1024 * 1024;

// Windows-1252 / WinAnsi mapping for 0x80..0x9F
const WIN_ANSI_HIGH: Readonly<Record<number, string>> = {
  0x80: '\u20ac',
  0x82: '\u201a',
  0x83: '\u0192',
  0x84: '\u201e',
  0x85: '\u2026',
  0x86: '\u2020',
  0x87: '\u2021',
  0x88: '\u02c6',
  0x89: '\u2030',
  0x8a: '\u0160',
  0x8b: '\u2039',
  0x8c: '\u0152',
  0x8e: '\u017d',
  0x91: '\u2018',
  0x92: '\u2019',
  0x93: '\u201c',
  0x94: '\u201d',
  0x95: '\u2022',
  0x96: '\u2013',
  0x97: '\u2014',
  0x98: '\u02dc',
  0x99: '\u2122',
  0x9a: '\u0161',
  0x9b: '\u203a',
  0x9c: '\u0153',
  0x9e: '\u017e',
  0x9f: '\u0178'
};

function normalizeExtractedText(raw: string): string {
  return raw
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function decodeXmlEntities(input: string): string {
  return input.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos|nbsp|mdash|ndash|hellip|copy|reg|trade);/g, (match, entity: string) => {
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
  });
}

// ---------------------------------------------------------------------------
// 1. Minimal Pure-Node ZIP Reader & DOCX -> Markdown Extractor
// ---------------------------------------------------------------------------

interface ZipEntryRef {
  name: string;
  compressionMethod: number;
  compressedSize: number;
  localHeaderOffset: number;
}

function readZipEntries(bytes: Uint8Array): Map<string, Uint8Array> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const refs: ZipEntryRef[] = [];

  // Search backwards for End of Central Directory (PK\x05\x06)
  const minEocdOffset = Math.max(0, bytes.byteLength - 65_557);
  let eocdOffset = -1;
  for (let pos = bytes.byteLength - 22; pos >= minEocdOffset; pos -= 1) {
    if (view.getUint32(pos, true) === 0x06054b50) {
      eocdOffset = pos;
      break;
    }
  }

  if (eocdOffset >= 0) {
    const entryCount = view.getUint16(eocdOffset + 10, true);
    const cdSize = view.getUint32(eocdOffset + 12, true);
    const cdOffset = view.getUint32(eocdOffset + 16, true);
    let cursor = cdOffset;
    const cdEnd = Math.min(bytes.byteLength, cdOffset + cdSize);

    for (let i = 0; i < entryCount && cursor + 46 <= cdEnd; i += 1) {
      if (view.getUint32(cursor, true) !== 0x02014b50) {
        break;
      }
      const compressionMethod = view.getUint16(cursor + 10, true);
      const compressedSize = view.getUint32(cursor + 20, true);
      const nameLen = view.getUint16(cursor + 28, true);
      const extraLen = view.getUint16(cursor + 30, true);
      const commentLen = view.getUint16(cursor + 32, true);
      const localHeaderOffset = view.getUint32(cursor + 42, true);
      const nameStart = cursor + 46;
      const nameEnd = nameStart + nameLen;
      if (nameEnd > bytes.byteLength) {
        break;
      }
      const name = Buffer.from(bytes.buffer, bytes.byteOffset + nameStart, nameLen).toString('utf8');
      refs.push({ name, compressionMethod, compressedSize, localHeaderOffset });
      cursor = nameEnd + extraLen + commentLen;
    }
  } else {
    // Fallback: sequential Local File Header scan (PK\x03\x04)
    let cursor = 0;
    while (cursor + 30 <= bytes.byteLength && view.getUint32(cursor, true) === 0x04034b50) {
      const compressionMethod = view.getUint16(cursor + 8, true);
      const compressedSize = view.getUint32(cursor + 18, true);
      const nameLen = view.getUint16(cursor + 26, true);
      const extraLen = view.getUint16(cursor + 28, true);
      const nameStart = cursor + 30;
      const dataStart = nameStart + nameLen + extraLen;
      if (dataStart + compressedSize > bytes.byteLength) {
        break;
      }
      const name = Buffer.from(bytes.buffer, bytes.byteOffset + nameStart, nameLen).toString('utf8');
      refs.push({ name, compressionMethod, compressedSize, localHeaderOffset: cursor });
      cursor = dataStart + compressedSize;
    }
  }

  const out = new Map<string, Uint8Array>();
  for (const ref of refs) {
    // Only inflate relevant OOXML Word XML entries to stay fast & memory-bounded.
    if (
      ref.name !== 'word/document.xml' &&
      !/^word\/(?:header|footer)\d*\.xml$/i.test(ref.name) &&
      ref.name !== 'word/footnotes.xml' &&
      ref.name !== 'word/endnotes.xml'
    ) {
      continue;
    }
    const lh = ref.localHeaderOffset;
    if (lh + 30 > bytes.byteLength || view.getUint32(lh, true) !== 0x04034b50) {
      continue;
    }
    const localNameLen = view.getUint16(lh + 26, true);
    const localExtraLen = view.getUint16(lh + 28, true);
    const dataStart = lh + 30 + localNameLen + localExtraLen;
    const dataEnd = dataStart + ref.compressedSize;
    if (dataEnd > bytes.byteLength) {
      continue;
    }
    const compressed = bytes.subarray(dataStart, dataEnd);
    if (ref.compressionMethod === 0) {
      out.set(ref.name, compressed);
    } else if (ref.compressionMethod === 8) {
      const inflated = inflateRawSync(compressed, { maxOutputLength: MAX_INFLATED_PART_BYTES });
      out.set(ref.name, new Uint8Array(inflated.buffer, inflated.byteOffset, inflated.byteLength));
    }
  }

  return out;
}

function extractParagraphPlainText(paragraphXml: string): string {
  const parts: string[] = [];
  const tokenRegex = /<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|<w:tab(?:\s[^>]*)?\/>|<w:(?:br|cr)(?:\s[^>]*)?\/>/g;
  let match: RegExpExecArray | null = tokenRegex.exec(paragraphXml);
  while (match !== null) {
    if (match[1] !== undefined) {
      parts.push(decodeXmlEntities(match[1]));
    } else if (match[0].startsWith('<w:tab')) {
      parts.push('\t');
    } else {
      parts.push('\n');
    }
    match = tokenRegex.exec(paragraphXml);
  }
  return parts.join('');
}

function detectParagraphHeadingLevel(paragraphXml: string): number | undefined {
  const pPrMatch = /<w:pPr\b[^>]*>([\s\S]*?)<\/w:pPr>/.exec(paragraphXml);
  if (!pPrMatch || !pPrMatch[1]) {
    return undefined;
  }
  const pPr = pPrMatch[1];
  const styleMatch = /<w:pStyle\b[^>]*\bw:val="([^"]+)"/.exec(pPr);
  if (styleMatch && styleMatch[1]) {
    const val = styleMatch[1].trim();
    if (/^title$/i.test(val)) {
      return 1;
    }
    if (/^subtitle$/i.test(val)) {
      return 2;
    }
    const headingMatch = /^(?:heading|标题)\s*([1-6])$/i.exec(val);
    if (headingMatch && headingMatch[1]) {
      return Number.parseInt(headingMatch[1], 10);
    }
  }
  const outlineMatch = /<w:outlineLvl\b[^>]*\bw:val="([0-5])"/.exec(pPr);
  if (outlineMatch && outlineMatch[1]) {
    return Number.parseInt(outlineMatch[1], 10) + 1;
  }
  return undefined;
}

function formatDocxParagraph(paragraphXml: string): string {
  const rawText = extractParagraphPlainText(paragraphXml).trim();
  if (rawText.length === 0) {
    return '';
  }
  const headingLevel = detectParagraphHeadingLevel(paragraphXml);
  if (headingLevel !== undefined && headingLevel >= 1 && headingLevel <= 6) {
    return `${'#'.repeat(headingLevel)} ${rawText.replace(/\n+/g, ' ')}`;
  }
  if (/<w:numPr\b/.test(paragraphXml)) {
    return `- ${rawText}`;
  }
  return rawText;
}

function formatDocxTable(tableXml: string): string {
  const rows: string[][] = [];
  const trRegex = /<w:tr\b[^>]*>([\s\S]*?)<\/w:tr>/g;
  let trMatch: RegExpExecArray | null = trRegex.exec(tableXml);
  while (trMatch !== null) {
    const trBody = trMatch[1] ?? '';
    const cells: string[] = [];
    const tcRegex = /<w:tc\b[^>]*>([\s\S]*?)<\/w:tc>/g;
    let tcMatch: RegExpExecArray | null = tcRegex.exec(trBody);
    while (tcMatch !== null) {
      const tcBody = tcMatch[1] ?? '';
      const cellParagraphs: string[] = [];
      const pRegex = /<w:p\b[^>]*>([\s\S]*?)<\/w:p>/g;
      let pMatch: RegExpExecArray | null = pRegex.exec(tcBody);
      while (pMatch !== null) {
        const text = extractParagraphPlainText(pMatch[0]).trim();
        if (text.length > 0) {
          cellParagraphs.push(text);
        }
        pMatch = pRegex.exec(tcBody);
      }
      const cellText = cellParagraphs
        .join(' ')
        .replace(/\s*\n\s*/g, ' ')
        .replace(/\|/g, '\\|')
        .trim();
      cells.push(cellText);
      tcMatch = tcRegex.exec(trBody);
    }
    if (cells.length > 0) {
      rows.push(cells);
    }
    trMatch = trRegex.exec(tableXml);
  }

  if (rows.length === 0) {
    return '';
  }

  const colCount = Math.max(...rows.map((r) => r.length));
  const normalizeRow = (r: string[]): string[] =>
    Array.from({ length: colCount }, (_, idx) => r[idx] ?? '');

  const header = normalizeRow(rows[0] ?? []);
  const lines: string[] = [
    `| ${header.join(' | ')} |`,
    `| ${Array.from({ length: colCount }, () => '---').join(' | ')} |`
  ];
  for (let i = 1; i < rows.length; i += 1) {
    const row = normalizeRow(rows[i] ?? []);
    lines.push(`| ${row.join(' | ')} |`);
  }
  return lines.join('\n');
}

function extractXmlBodyBlocks(xml: string): string[] {
  const bodyMatch = /<w:body\b[^>]*>([\s\S]*?)<\/w:body>/.exec(xml);
  const content = bodyMatch?.[1] ?? xml;
  const blocks: string[] = [];

  // Walk top-level <w:tbl> and <w:p> blocks in document order without double-parsing paragraphs inside tables.
  let cursor = 0;
  const tagRegex = /<w:(tbl|p)(?=[\s>])/g;
  while (cursor < content.length) {
    tagRegex.lastIndex = cursor;
    const match = tagRegex.exec(content);
    if (!match || !match[1]) {
      break;
    }
    const kind = match[1];
    const openStart = match.index;
    const closeTag = kind === 'tbl' ? '</w:tbl>' : '</w:p>';
    const openTagRegex = kind === 'tbl' ? /<w:tbl(?=[\s>])/g : /<w:p(?=[\s>])/g;

    // Handle nested tables safely via tag depth counting
    let depth = 1;
    let searchPos = openStart + match[0].length;
    let blockEnd = -1;
    while (depth > 0 && searchPos < content.length) {
      const nextClose = content.indexOf(closeTag, searchPos);
      if (nextClose === -1) {
        break;
      }
      openTagRegex.lastIndex = searchPos;
      const nextOpen = openTagRegex.exec(content);
      if (nextOpen && nextOpen.index < nextClose) {
        depth += 1;
        searchPos = nextOpen.index + nextOpen[0].length;
      } else {
        depth -= 1;
        searchPos = nextClose + closeTag.length;
        if (depth === 0) {
          blockEnd = searchPos;
        }
      }
    }

    if (blockEnd === -1) {
      cursor = openStart + match[0].length;
      continue;
    }

    const slice = content.slice(openStart, blockEnd);
    const formatted = kind === 'tbl' ? formatDocxTable(slice) : formatDocxParagraph(slice);
    if (formatted.length > 0) {
      blocks.push(formatted);
    }
    cursor = blockEnd;
  }

  return blocks;
}

export function extractDocxText(bytes: Uint8Array): ExtractedDocumentResult {
  if (bytes.byteLength < 4 || bytes[0] !== 0x50 || bytes[1] !== 0x4b) {
    throw new Error('Invalid DOCX archive: missing ZIP signature.');
  }

  const entries = readZipEntries(bytes);
  const documentXmlBytes = entries.get('word/document.xml');
  if (!documentXmlBytes) {
    throw new Error('Invalid DOCX archive: missing word/document.xml.');
  }

  const sections: string[] = [];

  // Optional headers
  const headerKeys = [...entries.keys()]
    .filter((k) => /^word\/header\d*\.xml$/i.test(k))
    .sort();
  for (const key of headerKeys) {
    const raw = entries.get(key);
    if (!raw) continue;
    const headerBlocks = extractXmlBodyBlocks(Buffer.from(raw).toString('utf8'));
    if (headerBlocks.length > 0) {
      sections.push(headerBlocks.join('\n'));
    }
  }

  // Primary document body
  const docXml = Buffer.from(documentXmlBytes).toString('utf8');
  const bodyBlocks = extractXmlBodyBlocks(docXml);
  if (bodyBlocks.length > 0) {
    sections.push(bodyBlocks.join('\n\n'));
  }

  // Optional footnotes / endnotes
  for (const noteKey of ['word/footnotes.xml', 'word/endnotes.xml']) {
    const raw = entries.get(noteKey);
    if (!raw) continue;
    const xml = Buffer.from(raw).toString('utf8');
    const noteBlocks: string[] = [];
    const noteRegex = /<w:(?:footnote|endnote)\b[^>]*>([\s\S]*?)<\/w:(?:footnote|endnote)>/g;
    let m: RegExpExecArray | null = noteRegex.exec(xml);
    while (m !== null) {
      if (!/\bw:type="(?:separator|continuationSeparator)"/.test(m[0])) {
        const blocks = extractXmlBodyBlocks(m[1] ?? '');
        if (blocks.length > 0) {
          noteBlocks.push(blocks.join(' '));
        }
      }
      m = noteRegex.exec(xml);
    }
    if (noteBlocks.length > 0) {
      sections.push(`## Notes\n\n${noteBlocks.map((n) => `- ${n}`).join('\n')}`);
    }
  }

  const text = normalizeExtractedText(sections.join('\n\n'));
  return {
    text,
    format: 'docx',
    ...(text.length === 0
      ? { warning: 'DOCX document contained no extractable paragraph or table text.' }
      : {})
  };
}

// ---------------------------------------------------------------------------
// 2. Pure-JS PDF Text Extractor (Raw + FlateDecode + ToUnicode CMap)
// ---------------------------------------------------------------------------

function decodeWinAnsiBytes(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 1) {
    const b = bytes[i] ?? 0;
    if (b >= 0x80 && b <= 0x9f) {
      out += WIN_ANSI_HIGH[b] ?? String.fromCharCode(b);
    } else {
      out += String.fromCharCode(b);
    }
  }
  return out;
}

function decodeUtf16BeBytes(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i + 1 < bytes.length; i += 2) {
    const codeUnit = ((bytes[i] ?? 0) << 8) | (bytes[i + 1] ?? 0);
    if (codeUnit !== 0) {
      out += String.fromCharCode(codeUnit);
    }
  }
  return out;
}

function hexToBytes(hex: string): Uint8Array {
  const cleaned = hex.replace(/\s+/g, '');
  const padded = cleaned.length % 2 === 1 ? `${cleaned}0` : cleaned;
  const out = new Uint8Array(padded.length / 2);
  for (let i = 0; i < out.length; i += 1) {
    out[i] = Number.parseInt(padded.slice(i * 2, i * 2 + 2), 16) || 0;
  }
  return out;
}

function decodeHexToUnicodeTarget(hex: string): string {
  const bytes = hexToBytes(hex);
  if (bytes.length === 0) {
    return '';
  }
  if (bytes.length === 1) {
    return decodeWinAnsiBytes(bytes);
  }
  return decodeUtf16BeBytes(bytes);
}

function parseToUnicodeCMap(cmapText: string, map: Map<string, string>): void {
  // 1. beginbfchar ... endbfchar
  const bfcharRegex = /beginbfchar([\s\S]*?)endbfchar/g;
  let charBlock: RegExpExecArray | null = bfcharRegex.exec(cmapText);
  while (charBlock !== null) {
    const body = charBlock[1] ?? '';
    const pairRegex = /<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g;
    let pair: RegExpExecArray | null = pairRegex.exec(body);
    while (pair !== null) {
      const src = pair[1]?.toUpperCase();
      const dst = pair[2];
      if (src && dst) {
        const decoded = decodeHexToUnicodeTarget(dst);
        if (decoded.length > 0) {
          map.set(src, decoded);
        }
      }
      pair = pairRegex.exec(body);
    }
    charBlock = bfcharRegex.exec(cmapText);
  }

  // 2. beginbfrange ... endbfrange
  const bfrangeRegex = /beginbfrange([\s\S]*?)endbfrange/g;
  let rangeBlock: RegExpExecArray | null = bfrangeRegex.exec(cmapText);
  while (rangeBlock !== null) {
    const body = rangeBlock[1] ?? '';
    const lineRegex =
      /<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*(?:<([0-9A-Fa-f]+)>|\[([^\]]+)\])/g;
    let entry: RegExpExecArray | null = lineRegex.exec(body);
    while (entry !== null) {
      const startHex = entry[1];
      const endHex = entry[2];
      if (!startHex || !endHex) {
        entry = lineRegex.exec(body);
        continue;
      }
      const keyWidth = startHex.length;
      const startVal = Number.parseInt(startHex, 16);
      const endVal = Number.parseInt(endHex, 16);
      const span = Math.min(2048, Math.max(0, endVal - startVal + 1));

      if (entry[3]) {
        const dstStartVal = Number.parseInt(entry[3], 16);
        for (let offset = 0; offset < span; offset += 1) {
          const srcKey = (startVal + offset).toString(16).toUpperCase().padStart(keyWidth, '0');
          const codePoint = dstStartVal + offset;
          if (codePoint > 0 && codePoint <= 0x10ffff) {
            map.set(srcKey, String.fromCodePoint(codePoint));
          }
        }
      } else if (entry[4]) {
        const dstTargets = [...entry[4].matchAll(/<([0-9A-Fa-f]+)>/g)];
        for (let offset = 0; offset < Math.min(span, dstTargets.length); offset += 1) {
          const dstHex = dstTargets[offset]?.[1];
          if (!dstHex) continue;
          const srcKey = (startVal + offset).toString(16).toUpperCase().padStart(keyWidth, '0');
          const decoded = decodeHexToUnicodeTarget(dstHex);
          if (decoded.length > 0) {
            map.set(srcKey, decoded);
          }
        }
      }
      entry = lineRegex.exec(body);
    }
    rangeBlock = bfrangeRegex.exec(cmapText);
  }
}

function decodeAsciiHexStream(bytes: Uint8Array): Uint8Array {
  const str = Buffer.from(bytes).toString('latin1');
  const eod = str.indexOf('>');
  const body = eod >= 0 ? str.slice(0, eod) : str;
  return hexToBytes(body);
}

function decodePdfLiteralString(rawInsideParens: string, cmap: Map<string, string>): string {
  const byteList: number[] = [];
  for (let i = 0; i < rawInsideParens.length; i += 1) {
    const ch = rawInsideParens[i];
    if (ch !== '\\') {
      byteList.push(rawInsideParens.charCodeAt(i) & 0xff);
      continue;
    }
    const next = rawInsideParens[i + 1];
    if (next === undefined) {
      break;
    }
    if (next === '\r' || next === '\n') {
      // Escaped line continuation
      i += 1;
      if (next === '\r' && rawInsideParens[i + 1] === '\n') {
        i += 1;
      }
      continue;
    }
    if (next >= '0' && next <= '7') {
      let oct = next;
      let consumed = 1;
      for (let k = 2; k <= 3; k += 1) {
        const d = rawInsideParens[i + k];
        if (d !== undefined && d >= '0' && d <= '7') {
          oct += d;
          consumed += 1;
        } else {
          break;
        }
      }
      byteList.push(Number.parseInt(oct, 8) & 0xff);
      i += consumed;
      continue;
    }
    i += 1;
    switch (next) {
      case 'n':
        byteList.push(0x0a);
        break;
      case 'r':
        byteList.push(0x0d);
        break;
      case 't':
        byteList.push(0x09);
        break;
      case 'b':
        byteList.push(0x08);
        break;
      case 'f':
        byteList.push(0x0c);
        break;
      case '(':
      case ')':
      case '\\':
        byteList.push(next.charCodeAt(0));
        break;
      default:
        byteList.push(next.charCodeAt(0) & 0xff);
        break;
    }
  }

  const bytes = Uint8Array.from(byteList);
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return decodeUtf16BeBytes(bytes.subarray(2));
  }
  if (cmap.size > 0) {
    const mapped = tryDecodeBytesWithCMap(bytes, cmap);
    if (mapped !== undefined) {
      return mapped;
    }
  }
  return decodeWinAnsiBytes(bytes);
}

function tryDecodeBytesWithCMap(bytes: Uint8Array, cmap: Map<string, string>): string | undefined {
  if (bytes.length === 0 || cmap.size === 0) {
    return undefined;
  }

  // Try 2-byte CID lookups first when byte length is even
  if (bytes.length % 2 === 0) {
    let out2 = '';
    let hits2 = 0;
    const total2 = bytes.length / 2;
    for (let i = 0; i < bytes.length; i += 2) {
      const hex =
        ((bytes[i] ?? 0).toString(16).padStart(2, '0') +
          (bytes[i + 1] ?? 0).toString(16).padStart(2, '0')).toUpperCase();
      const mapped = cmap.get(hex);
      if (mapped !== undefined) {
        out2 += mapped;
        hits2 += 1;
      } else {
        out2 += decodeWinAnsiBytes(bytes.subarray(i, i + 2));
      }
    }
    if (hits2 > 0 && hits2 >= total2 * 0.5) {
      return out2;
    }
  }

  // Try 1-byte lookups
  let out1 = '';
  let hits1 = 0;
  for (let i = 0; i < bytes.length; i += 1) {
    const hex = (bytes[i] ?? 0).toString(16).toUpperCase().padStart(2, '0');
    const mapped = cmap.get(hex);
    if (mapped !== undefined) {
      out1 += mapped;
      hits1 += 1;
    } else {
      out1 += decodeWinAnsiBytes(bytes.subarray(i, i + 1));
    }
  }
  return hits1 > 0 ? out1 : undefined;
}

function decodePdfHexString(rawInsideAngles: string, cmap: Map<string, string>): string {
  const bytes = hexToBytes(rawInsideAngles);
  if (bytes.length === 0) {
    return '';
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return decodeUtf16BeBytes(bytes.subarray(2));
  }
  if (cmap.size > 0) {
    const mapped = tryDecodeBytesWithCMap(bytes, cmap);
    if (mapped !== undefined) {
      return mapped;
    }
  }
  // Heuristic: UTF-16BE without BOM (e.g. 0048 0065 006C 006C 006F)
  if (bytes.length >= 4 && bytes.length % 2 === 0) {
    let zeroEven = 0;
    for (let i = 0; i < bytes.length; i += 2) {
      if (bytes[i] === 0) {
        zeroEven += 1;
      }
    }
    if (zeroEven >= bytes.length / 4) {
      return decodeUtf16BeBytes(bytes);
    }
  }
  return decodeWinAnsiBytes(bytes);
}

type PdfToken =
  | { kind: 'string'; value: string }
  | { kind: 'number'; value: number }
  | { kind: 'array'; items: PdfToken[] }
  | { kind: 'op'; value: string };

function tokenizePdfContentBlock(block: string, cmap: Map<string, string>): PdfToken[] {
  const tokens: PdfToken[] = [];
  let i = 0;
  const len = block.length;

  const readToken = (): PdfToken | undefined => {
    while (i < len) {
      const ch = block[i]!;
      // Whitespace
      if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n' || ch === '\f' || ch === '\0') {
        i += 1;
        continue;
      }
      // Comment
      if (ch === '%') {
        while (i < len && block[i] !== '\n' && block[i] !== '\r') {
          i += 1;
        }
        continue;
      }
      break;
    }
    if (i >= len) {
      return undefined;
    }

    const ch = block[i]!;
    // Literal string (...)
    if (ch === '(') {
      i += 1;
      const start = i;
      let depth = 1;
      while (i < len && depth > 0) {
        const cur = block[i]!;
        if (cur === '\\') {
          i += 2;
          continue;
        }
        if (cur === '(') {
          depth += 1;
        } else if (cur === ')') {
          depth -= 1;
          if (depth === 0) {
            const raw = block.slice(start, i);
            i += 1;
            return { kind: 'string', value: decodePdfLiteralString(raw, cmap) };
          }
        }
        i += 1;
      }
      return { kind: 'string', value: decodePdfLiteralString(block.slice(start, i), cmap) };
    }

    // Hex string <...> (skip dict delimiters << / >>)
    if (ch === '<') {
      if (block[i + 1] === '<') {
        i += 2;
        return { kind: 'op', value: '<<' };
      }
      i += 1;
      const start = i;
      while (i < len && block[i] !== '>') {
        i += 1;
      }
      const raw = block.slice(start, i);
      if (i < len && block[i] === '>') {
        i += 1;
      }
      return { kind: 'string', value: decodePdfHexString(raw, cmap) };
    }
    if (ch === '>' && block[i + 1] === '>') {
      i += 2;
      return { kind: 'op', value: '>>' };
    }

    // Array [...]
    if (ch === '[') {
      i += 1;
      const items: PdfToken[] = [];
      while (i < len) {
        while (
          i < len &&
          (block[i] === ' ' ||
            block[i] === '\t' ||
            block[i] === '\r' ||
            block[i] === '\n' ||
            block[i] === '\f')
        ) {
          i += 1;
        }
        if (i >= len) break;
        if (block[i] === ']') {
          i += 1;
          break;
        }
        const item = readToken();
        if (!item) break;
        items.push(item);
      }
      return { kind: 'array', items };
    }
    if (ch === ']') {
      i += 1;
      return { kind: 'op', value: ']' };
    }

    // Name /Foo
    if (ch === '/') {
      const start = i;
      i += 1;
      while (
        i < len &&
        !/[\s()<>[\]{}/%]/.test(block[i]!)
      ) {
        i += 1;
      }
      return { kind: 'op', value: block.slice(start, i) };
    }

    // Number or operator
    const start = i;
    while (i < len && !/[\s()<>[\]{}/%]/.test(block[i]!)) {
      i += 1;
    }
    const word = block.slice(start, i);
    if (/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(word)) {
      return { kind: 'number', value: Number.parseFloat(word) };
    }
    return { kind: 'op', value: word };
  };

  while (i < len) {
    const tok = readToken();
    if (!tok) break;
    tokens.push(tok);
  }
  return tokens;
}

function extractTextFromPdfContentStream(content: string, cmap: Map<string, string>): string {
  const chunks: string[] = [];
  const btRegex = /\bBT\b([\s\S]*?)\bET\b/g;
  let match: RegExpExecArray | null = btRegex.exec(content);

  while (match !== null) {
    const block = match[1] ?? '';
    const tokens = tokenizePdfContentBlock(block, cmap);
    const operands: PdfToken[] = [];
    let currentLine = '';
    let lastTmY: number | undefined;

    const flushLine = (): void => {
      if (currentLine.trim().length > 0) {
        chunks.push(currentLine.trimEnd());
      }
      currentLine = '';
    };

    for (const tok of tokens) {
      if (tok.kind !== 'op') {
        operands.push(tok);
        continue;
      }

      switch (tok.value) {
        case 'Tj': {
          const arg = operands[operands.length - 1];
          if (arg?.kind === 'string') {
            currentLine += arg.value;
          }
          operands.length = 0;
          break;
        }
        case 'TJ': {
          const arg = operands[operands.length - 1];
          if (arg?.kind === 'array') {
            for (const item of arg.items) {
              if (item.kind === 'string') {
                currentLine += item.value;
              } else if (item.kind === 'number' && item.value <= -120) {
                if (currentLine.length > 0 && !/\s$/.test(currentLine)) {
                  currentLine += ' ';
                }
              }
            }
          }
          operands.length = 0;
          break;
        }
        case "'": {
          flushLine();
          const arg = operands[operands.length - 1];
          if (arg?.kind === 'string') {
            currentLine += arg.value;
          }
          operands.length = 0;
          break;
        }
        case '"': {
          flushLine();
          const arg = operands[operands.length - 1];
          if (arg?.kind === 'string') {
            currentLine += arg.value;
          }
          operands.length = 0;
          break;
        }
        case 'T*': {
          flushLine();
          operands.length = 0;
          break;
        }
        case 'Td':
        case 'TD': {
          const ty = operands[operands.length - 1];
          const tx = operands[operands.length - 2];
          if (ty?.kind === 'number' && Math.abs(ty.value) > 0.5) {
            flushLine();
          } else if (
            tx?.kind === 'number' &&
            tx.value > 0 &&
            currentLine.length > 0 &&
            !/\s$/.test(currentLine)
          ) {
            currentLine += ' ';
          }
          operands.length = 0;
          break;
        }
        case 'Tm': {
          const ty = operands[operands.length - 1];
          if (ty?.kind === 'number') {
            if (lastTmY !== undefined && Math.abs(ty.value - lastTmY) > 1) {
              flushLine();
            }
            lastTmY = ty.value;
          }
          operands.length = 0;
          break;
        }
        default: {
          // Clear operand stack on non-name operators (names like /F1 remain operands for Tf)
          if (!tok.value.startsWith('/')) {
            operands.length = 0;
          } else {
            operands.push(tok);
          }
          break;
        }
      }
    }

    flushLine();
    match = btRegex.exec(content);
  }

  return chunks.join('\n');
}

export function extractPdfText(bytes: Uint8Array): ExtractedDocumentResult {
  const headerSlice = Buffer.from(
    bytes.buffer,
    bytes.byteOffset,
    Math.min(bytes.byteLength, 1024)
  ).toString('latin1');
  if (!headerSlice.includes('%PDF-')) {
    throw new Error('Invalid PDF file: missing %PDF- header.');
  }

  const latin1 = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('latin1');

  // Estimate page count via /Type /Page dictionaries or /Pages /Count N
  const pageMatches = latin1.match(/\/Type\s*\/Page\b(?!s)/g);
  let pageCount = pageMatches ? pageMatches.length : 0;
  if (pageCount === 0) {
    const countMatches = [...latin1.matchAll(/\/Type\s*\/Pages[\s\S]{0,200}?\/Count\s+(\d+)/g)];
    for (const cm of countMatches) {
      const n = Number.parseInt(cm[1] ?? '0', 10);
      if (n > pageCount) {
        pageCount = n;
      }
    }
  }

  const decompressedStreams: string[] = [];
  const cmap = new Map<string, string>();

  // Scan all `stream ... endstream` blocks with their preceding dictionary header
  const streamKeywordRegex = /\bstream(?:\r\n|\n|\r)/g;
  let streamMatch: RegExpExecArray | null = streamKeywordRegex.exec(latin1);
  while (streamMatch !== null) {
    const streamKeywordPos = streamMatch.index;
    const dataStart = streamKeywordPos + streamMatch[0].length;
    const endStreamPos = latin1.indexOf('endstream', dataStart);
    if (endStreamPos === -1) {
      break;
    }

    // Trim single trailing CR/LF before endstream
    let dataEnd = endStreamPos;
    if (dataEnd > dataStart && bytes[dataEnd - 1] === 0x0a) {
      dataEnd -= 1;
      if (dataEnd > dataStart && bytes[dataEnd - 1] === 0x0d) {
        dataEnd -= 1;
      }
    } else if (dataEnd > dataStart && bytes[dataEnd - 1] === 0x0d) {
      dataEnd -= 1;
    }

    const dictWindowStart = Math.max(0, streamKeywordPos - 1024);
    const dictSlice = latin1.slice(dictWindowStart, streamKeywordPos);
    const lastDictOpen = dictSlice.lastIndexOf('<<');
    const dictText = lastDictOpen >= 0 ? dictSlice.slice(lastDictOpen) : dictSlice;

    // Skip image XObjects and embedded font binaries
    const isBinaryAsset =
      /\/Subtype\s*\/(?:Image|Type1C|CIDFontType0C|OpenType)\b/.test(dictText) ||
      /\/Filter\s*(?:\[\s*)?\/(?:DCTDecode|JPXDecode|JBIG2Decode|CCITTFaxDecode)\b/.test(dictText);

    if (!isBinaryAsset && dataEnd > dataStart) {
      const rawSlice = bytes.subarray(dataStart, dataEnd);
      let decodedBytes: Uint8Array | undefined = rawSlice;

      const usesAsciiHex = /\/ASCIIHexDecode\b/.test(dictText);
      const usesFlate = /\/FlateDecode\b/.test(dictText);

      try {
        if (usesAsciiHex && decodedBytes) {
          decodedBytes = decodeAsciiHexStream(decodedBytes);
        }
        if (usesFlate && decodedBytes) {
          try {
            const inflated = inflateSync(decodedBytes, {
              maxOutputLength: MAX_PDF_INFLATED_STREAM_BYTES
            });
            decodedBytes = new Uint8Array(
              inflated.buffer,
              inflated.byteOffset,
              inflated.byteLength
            );
          } catch {
            // Fallback for producers omitting the 2-byte zlib wrapper
            const inflatedRaw = inflateRawSync(decodedBytes, {
              maxOutputLength: MAX_PDF_INFLATED_STREAM_BYTES
            });
            decodedBytes = new Uint8Array(
              inflatedRaw.buffer,
              inflatedRaw.byteOffset,
              inflatedRaw.byteLength
            );
          }
        }
      } catch {
        decodedBytes = undefined;
      }

      if (decodedBytes && decodedBytes.byteLength > 0) {
        const textStream = Buffer.from(
          decodedBytes.buffer,
          decodedBytes.byteOffset,
          decodedBytes.byteLength
        ).toString('latin1');
        if (textStream.includes('beginbfchar') || textStream.includes('beginbfrange')) {
          parseToUnicodeCMap(textStream, cmap);
        } else if (/\bBT\b/.test(textStream) && /\bET\b/.test(textStream)) {
          decompressedStreams.push(textStream);
        }
      }
    }

    streamKeywordRegex.lastIndex = endStreamPos + 'endstream'.length;
    streamMatch = streamKeywordRegex.exec(latin1);
  }

  const extractedSegments: string[] = [];
  for (const streamText of decompressedStreams) {
    const piece = extractTextFromPdfContentStream(streamText, cmap);
    if (piece.trim().length > 0) {
      extractedSegments.push(piece);
    }
  }

  const text = normalizeExtractedText(extractedSegments.join('\n\n'));
  const hasEncryptedFlag = /\/Encrypt\b/.test(latin1);

  if (text.length === 0) {
    return {
      text: '',
      format: 'pdf',
      ...(pageCount > 0 ? { pageCount } : {}),
      warning: hasEncryptedFlag
        ? 'This PDF appears to be encrypted and could not be extracted without a password.'
        : 'No selectable text could be extracted from this PDF (it may be a scanned image-only PDF).'
    };
  }

  return {
    text,
    format: 'pdf',
    ...(pageCount > 0 ? { pageCount } : {})
  };
}

// ---------------------------------------------------------------------------
// 3. Clean HTML Text & Heading Extractor
// ---------------------------------------------------------------------------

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
    .replace(/<\/(p|div|section|article|header|footer|main|aside|blockquote|pre|tr|ul|ol|dl|dt|dd)>/gi, '\n\n')
    .replace(/<\/(td|th)>/gi, ' | ')
    .replace(/<[^>]+>/g, '');

  const text = normalizeExtractedText(decodeXmlEntities(cleaned));
  return {
    text,
    format: 'html',
    ...(text.length === 0 ? { warning: 'HTML document contained no visible text content.' } : {})
  };
}

// ---------------------------------------------------------------------------
// 4. Unified Dispatcher
// ---------------------------------------------------------------------------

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
