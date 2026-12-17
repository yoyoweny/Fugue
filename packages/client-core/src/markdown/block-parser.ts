import {
  isFenceClose,
  isSpecialBlockStart,
  isTableStartAt,
  isThematicBreakLine,
  matchFenceOpen,
  matchListLine
} from './block-helpers.js';
import { flattenInlineSpans, parseInlineMarkdown, pushTextSpan } from './inline-parser.js';
import { parseListBlock, parseTableBlock } from './list-table-parser.js';
import { prettifyLatexMath } from './math-prettify.js';
import type { InlineSpan, MarkdownBlockNode } from './types.js';

/**
 * Parses a full or live-streaming Markdown document into a flat-list friendly AST.
 */
export function parseMarkdownAst(markdown: string): MarkdownBlockNode[] {
  if (!markdown) return [];
  const normalized = markdown.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  if (!normalized.trim()) return [];

  const lines = normalized.split('\n');
  const blocks: MarkdownBlockNode[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i] ?? '';
    const trimmed = line.trim();

    if (!trimmed) {
      i += 1;
      continue;
    }

    const fence = matchFenceOpen(line);
    if (fence) {
      i += 1;
      const codeLines: string[] = [];
      while (i < lines.length) {
        const cur = lines[i] ?? '';
        if (isFenceClose(cur, fence.fenceChar, fence.fenceLen)) {
          i += 1;
          break;
        }
        codeLines.push(cur);
        i += 1;
      }
      blocks.push({
        type: 'code_block',
        language: fence.language,
        code: codeLines.join('\n'),
        lineCount: codeLines.length
      });
      continue;
    }

    if (trimmed.startsWith('$$') || trimmed.startsWith('\\[')) {
      const openSeq = trimmed.startsWith('$$') ? '$$' : '\\[';
      const closeSeq = openSeq === '$$' ? '$$' : '\\]';
      if (
        trimmed.length >= openSeq.length + closeSeq.length &&
        trimmed.endsWith(closeSeq) &&
        trimmed !== openSeq
      ) {
        const expression = trimmed.slice(openSeq.length, -closeSeq.length).trim();
        blocks.push({ type: 'math_block', expression, prettified: prettifyLatexMath(expression) });
        i += 1;
        continue;
      }
      const mathLines: string[] = [];
      const firstLineRemainder = trimmed.slice(openSeq.length).trim();
      if (firstLineRemainder) mathLines.push(firstLineRemainder);
      i += 1;
      while (i < lines.length) {
        const cur = lines[i] ?? '';
        const curTrim = cur.trim();
        if (curTrim === closeSeq) {
          i += 1;
          break;
        }
        if (curTrim.endsWith(closeSeq)) {
          const beforeClose = curTrim.slice(0, -closeSeq.length).trim();
          if (beforeClose) mathLines.push(beforeClose);
          i += 1;
          break;
        }
        mathLines.push(cur);
        i += 1;
      }
      const expression = mathLines.join('\n').trim();
      blocks.push({ type: 'math_block', expression, prettified: prettifyLatexMath(expression) });
      continue;
    }

    const headingMatch = /^ {0,3}(#{1,6})(?:\s+(.*?))?\s*$/.exec(line);
    if (headingMatch) {
      const hashes = headingMatch[1] ?? '#';
      const rawLevel = Math.min(6, Math.max(1, hashes.length)) as 1 | 2 | 3 | 4 | 5 | 6;
      const level: 1 | 2 | 3 = rawLevel === 1 ? 1 : rawLevel === 2 ? 2 : 3;
      const rawHeadingText = (headingMatch[2] ?? '').replace(/\s+#+\s*$/, '').trim();
      const spans = parseInlineMarkdown(rawHeadingText);
      blocks.push({ type: 'heading', level, rawLevel, spans, text: flattenInlineSpans(spans) });
      i += 1;
      continue;
    }

    if (isThematicBreakLine(line)) {
      blocks.push({ type: 'thematic_break' });
      i += 1;
      continue;
    }

    if (isTableStartAt(lines, i)) {
      const { node, nextIndex } = parseTableBlock(lines, i);
      blocks.push(node);
      i = nextIndex;
      continue;
    }

    if (/^ {0,3}>/.test(line)) {
      const quoteRawLines: string[] = [];
      while (i < lines.length) {
        const qMatch = /^ {0,3}>\s?(.*)$/.exec(lines[i] ?? '');
        if (!qMatch) break;
        quoteRawLines.push(qMatch[1] ?? '');
        i += 1;
      }
      const parsedLines = quoteRawLines.map((ql) => parseInlineMarkdown(ql));
      const combinedSpans: InlineSpan[] = [];
      parsedLines.forEach((lineSpans, idx) => {
        if (idx > 0) pushTextSpan(combinedSpans, '\n');
        for (const sp of lineSpans) {
          if (sp.type === 'text') pushTextSpan(combinedSpans, sp.text);
          else combinedSpans.push(sp);
        }
      });
      blocks.push({
        type: 'blockquote',
        lines: parsedLines,
        spans: combinedSpans,
        text: flattenInlineSpans(combinedSpans)
      });
      continue;
    }

    if (matchListLine(line)) {
      const { node, nextIndex } = parseListBlock(lines, i);
      blocks.push(node);
      i = nextIndex;
      continue;
    }

    const paraLines: string[] = [trimmed];
    i += 1;
    while (i < lines.length && !isSpecialBlockStart(lines, i)) {
      const nextLine = (lines[i] ?? '').trim();
      if (!nextLine) break;
      paraLines.push(nextLine);
      i += 1;
    }
    const spans = parseInlineMarkdown(paraLines.join('\n'));
    blocks.push({ type: 'paragraph', spans, text: flattenInlineSpans(spans) });
  }

  return blocks;
}
