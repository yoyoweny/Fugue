import { createHash } from 'node:crypto';
import type { FenceMarker, LineEntry, RawSection, SectionBlock } from './types.js';

export function parseFenceOpening(line: string): FenceMarker | undefined {
  const match = /^\s{0,3}(`{3,}|~{3,})/.exec(line);
  if (!match) {
    return undefined;
  }
  const seq = match[1];
  if (!seq || seq.length < 3) {
    return undefined;
  }
  const ch = seq[0];
  if (ch !== '`' && ch !== '~') {
    return undefined;
  }
  // Backtick info strings cannot contain backticks in CommonMark
  if (ch === '`' && line.slice(match[0].length).includes('`')) {
    return undefined;
  }
  return { char: ch, length: seq.length, openingLine: line };
}

export function isFenceClosing(line: string, fence: FenceMarker): boolean {
  const trimmed = line.trim();
  if (trimmed.length < fence.length) {
    return false;
  }
  for (let i = 0; i < trimmed.length; i += 1) {
    if (trimmed[i] !== fence.char) {
      return false;
    }
  }
  return true;
}

function parseAtxHeading(line: string): { level: number; title: string } | undefined {
  const match = /^\s{0,3}(#{1,6})(?:\s+(.*?))?\s*#*\s*$/.exec(line);
  if (!match) {
    return undefined;
  }
  const hashes = match[1];
  if (!hashes) {
    return undefined;
  }
  const rawTitle = (match[2] ?? '').trim();
  if (rawTitle.length === 0) {
    return undefined;
  }
  return { level: hashes.length, title: rawTitle };
}

function isTableSeparatorLine(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.includes('-')) {
    return false;
  }
  // Standard GFM table delimiter row: | --- | :---: | ---: |
  return (
    /^\|?(?:\s*:?-{1,}:?\s*\|)+\s*:?-{1,}:?\s*\|?$/.test(trimmed) ||
    /^\|\s*:?-{3,}:?\s*\|$/.test(trimmed)
  );
}

function looksLikeTableRow(line: string): boolean {
  const trimmed = line.trim();
  return trimmed.length > 0 && trimmed.includes('|');
}

function makeSectionId(index: number, sectionPath: string): string {
  const hash = createHash('sha256').update(`${index}:${sectionPath}`).digest('hex').slice(0, 8);
  return `sec_${index}_${hash}`;
}

/**
 * Splits a Markdown document into an ordered flat list of hierarchical sections
 * while preserving exact 1-based line numbers and ignoring '#' comments inside code fences.
 */
export function parseMarkdownSections(content: string, defaultTitle: string): RawSection[] {
  const normalized = content.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  if (normalized.trim().length === 0) {
    return [];
  }

  const lines = normalized.split('\n');
  const rootTitle = defaultTitle.trim().length > 0 ? defaultTitle.trim() : 'Document';

  const headingStack: Array<{ level: number; title: string }> = [];
  const rawSections: RawSection[] = [];

  let activeFence: FenceMarker | undefined;
  let current: RawSection | undefined;

  const ensurePreambleSection = (firstLineNo: number): RawSection => {
    if (!current) {
      const idx = rawSections.length;
      current = {
        sectionId: makeSectionId(idx, rootTitle),
        sectionPath: rootTitle,
        heading: rootTitle,
        level: 0,
        bodyLines: [],
        startLine: firstLineNo,
        endLine: firstLineNo
      };
      rawSections.push(current);
    }
    return current;
  };

  for (let i = 0; i < lines.length; i += 1) {
    const lineNo = i + 1;
    const text = lines[i] ?? '';

    if (activeFence) {
      const sec = ensurePreambleSection(lineNo);
      sec.bodyLines.push({ lineNo, text });
      sec.endLine = lineNo;
      if (isFenceClosing(text, activeFence)) {
        activeFence = undefined;
      }
      continue;
    }

    const openedFence = parseFenceOpening(text);
    if (openedFence) {
      activeFence = openedFence;
      const sec = ensurePreambleSection(lineNo);
      sec.bodyLines.push({ lineNo, text });
      sec.endLine = lineNo;
      continue;
    }

    const heading = parseAtxHeading(text);
    if (heading) {
      while (headingStack.length > 0) {
        const top = headingStack[headingStack.length - 1];
        if (top && top.level >= heading.level) {
          headingStack.pop();
        } else {
          break;
        }
      }
      headingStack.push({ level: heading.level, title: heading.title });
      const sectionPath = headingStack.map((h) => h.title).join(' > ');
      const idx = rawSections.length;
      current = {
        sectionId: makeSectionId(idx, sectionPath),
        sectionPath,
        heading: heading.title,
        level: heading.level,
        headingLine: { lineNo, text },
        bodyLines: [],
        startLine: lineNo,
        endLine: lineNo
      };
      rawSections.push(current);
      continue;
    }

    if (!current && text.trim().length === 0) {
      continue;
    }

    const sec = ensurePreambleSection(lineNo);
    sec.bodyLines.push({ lineNo, text });
    sec.endLine = lineNo;
  }

  // Trim trailing blank lines from each section so line bounds stay tight
  const cleaned: RawSection[] = [];
  for (const sec of rawSections) {
    while (sec.bodyLines.length > 0) {
      const last = sec.bodyLines[sec.bodyLines.length - 1];
      if (last && last.text.trim().length === 0) {
        sec.bodyLines.pop();
      } else {
        break;
      }
    }
    while (sec.bodyLines.length > 0) {
      const first = sec.bodyLines[0];
      if (first && first.text.trim().length === 0) {
        sec.bodyLines.shift();
      } else {
        break;
      }
    }

    const hasBody = sec.bodyLines.length > 0;
    const lastBody = sec.bodyLines[sec.bodyLines.length - 1];
    if (sec.headingLine) {
      sec.startLine = sec.headingLine.lineNo;
      sec.endLine = lastBody ? lastBody.lineNo : sec.headingLine.lineNo;
    } else if (hasBody) {
      const firstBody = sec.bodyLines[0];
      sec.startLine = firstBody ? firstBody.lineNo : sec.startLine;
      sec.endLine = lastBody ? lastBody.lineNo : sec.endLine;
    }

    if (hasBody || sec.headingLine) {
      cleaned.push(sec);
    }
  }

  return cleaned;
}

export function parseSectionBlocks(bodyLines: readonly LineEntry[]): SectionBlock[] {
  const blocks: SectionBlock[] = [];
  let i = 0;

  while (i < bodyLines.length) {
    const entry = bodyLines[i];
    if (!entry) {
      i += 1;
      continue;
    }

    if (entry.text.trim().length === 0) {
      i += 1;
      continue;
    }

    // 1. Fenced code block
    const fence = parseFenceOpening(entry.text);
    if (fence) {
      const codeLines: LineEntry[] = [entry];
      i += 1;
      while (i < bodyLines.length) {
        const next = bodyLines[i];
        if (!next) {
          break;
        }
        codeLines.push(next);
        i += 1;
        if (isFenceClosing(next.text, fence)) {
          break;
        }
      }
      blocks.push({ kind: 'code', fence, lines: codeLines });
      continue;
    }

    // 2. Markdown table block (header + delimiter + rows)
    const nextEntry = bodyLines[i + 1];
    if (looksLikeTableRow(entry.text) && nextEntry && isTableSeparatorLine(nextEntry.text)) {
      const headerLine = entry;
      const separatorLine = nextEntry;
      const bodyRows: LineEntry[] = [];
      i += 2;
      while (i < bodyLines.length) {
        const row = bodyLines[i];
        if (!row || row.text.trim().length === 0 || !looksLikeTableRow(row.text)) {
          break;
        }
        bodyRows.push(row);
        i += 1;
      }
      blocks.push({ kind: 'table', headerLine, separatorLine, bodyRows });
      continue;
    }

    // 3. Prose / list paragraph block
    const proseLines: LineEntry[] = [];
    while (i < bodyLines.length) {
      const cur = bodyLines[i];
      if (!cur || cur.text.trim().length === 0) {
        break;
      }
      if (parseFenceOpening(cur.text)) {
        break;
      }
      const peek = bodyLines[i + 1];
      if (looksLikeTableRow(cur.text) && peek && isTableSeparatorLine(peek.text)) {
        break;
      }
      proseLines.push(cur);
      i += 1;
    }
    if (proseLines.length > 0) {
      blocks.push({ kind: 'prose', lines: proseLines });
    }
  }

  return blocks;
}
