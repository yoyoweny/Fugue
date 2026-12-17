import { inflateRawSync } from 'node:zlib';
import {
  decodeXmlEntities,
  normalizeExtractedText,
  type ExtractedDocumentResult
} from './types.js';

const MAX_INFLATED_PART_BYTES = 20 * 1024 * 1024;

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
  const tokenRegex =
    /<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|<w:tab(?:\s[^>]*)?\/>|<w:(?:br|cr)(?:\s[^>]*)?\/>/g;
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
