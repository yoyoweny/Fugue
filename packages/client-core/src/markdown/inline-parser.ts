import { prettifyLatexMath } from './math-prettify.js';
import type { InlineSpan } from './types.js';

export function flattenInlineSpans(spans: readonly InlineSpan[]): string {
  let out = '';
  for (const span of spans) {
    out += span.text;
  }
  return out;
}

export function pushTextSpan(spans: InlineSpan[], text: string): void {
  if (!text) return;
  const last = spans[spans.length - 1];
  if (last && last.type === 'text') {
    last.text += text;
  } else {
    spans.push({ type: 'text', text });
  }
}

function isAsciiWordChar(ch: string | undefined): boolean {
  if (!ch) return false;
  return (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || (ch >= '0' && ch <= '9');
}

function findBalancedLinkTarget(
  src: string,
  openParenIdx: number
): { url: string; nextIndex: number } | null {
  if (src[openParenIdx] !== '(') return null;
  let depth = 1;
  let i = openParenIdx + 1;
  while (i < src.length) {
    const ch = src[i];
    if (ch === '\\') {
      i += 2;
      continue;
    }
    if (ch === '(') {
      depth += 1;
    } else if (ch === ')') {
      depth -= 1;
      if (depth === 0) {
        const rawInner = src.slice(openParenIdx + 1, i).trim();
        const titleSplit = /^(\S+)(?:\s+["'(].*["')])?$/.exec(rawInner);
        const url = (titleSplit?.[1] ?? rawInner).trim();
        return { url, nextIndex: i + 1 };
      }
    } else if (ch === '\n') {
      return null;
    }
    i += 1;
  }
  return null;
}

function findClosingBracket(src: string, openBracketIdx: number): number {
  let depth = 1;
  let i = openBracketIdx + 1;
  while (i < src.length) {
    const ch = src[i];
    if (ch === '\\') {
      i += 2;
      continue;
    }
    if (ch === '`') {
      const closeTick = src.indexOf('`', i + 1);
      if (closeTick > i) {
        i = closeTick + 1;
        continue;
      }
    }
    if (ch === '[') {
      depth += 1;
    } else if (ch === ']') {
      depth -= 1;
      if (depth === 0) return i;
    }
    i += 1;
  }
  return -1;
}

function findInlineMathDollarEnd(src: string, openDollarIdx: number): number {
  const afterOpen = src[openDollarIdx + 1];
  if (!afterOpen || afterOpen === '$' || afterOpen === ' ' || afterOpen === '\t' || afterOpen === '\n') {
    return -1;
  }
  let i = openDollarIdx + 1;
  while (i < src.length) {
    const ch = src[i];
    if (ch === '\\') {
      i += 2;
      continue;
    }
    if (ch === '\n' || ch === '`') {
      return -1;
    }
    if (ch === '$') {
      const beforeClose = src[i - 1];
      const afterClose = src[i + 1];
      if (beforeClose === ' ' || beforeClose === '\t') {
        return -1;
      }
      if (afterClose && afterClose >= '0' && afterClose <= '9') {
        return -1;
      }
      const expr = src.slice(openDollarIdx + 1, i);
      if (/^\d+(?:[.,]\d+)*$/.test(expr)) {
        return -1;
      }
      return i;
    }
    i += 1;
  }
  return -1;
}

/**
 * Parses inline Markdown spans: `text`, `bold`, `italic`, `strikethrough`, `code`, `link`, `math_inline`.
 */
export function parseInlineMarkdown(source: string): InlineSpan[] {
  const spans: InlineSpan[] = [];
  const len = source.length;
  let i = 0;

  while (i < len) {
    const ch = source[i] ?? '';

    if (ch === '\\') {
      const next = source[i + 1];
      if (next === '(') {
        const closeMath = source.indexOf('\\)', i + 2);
        if (closeMath > i + 2) {
          const expression = source.slice(i + 2, closeMath).trim();
          if (expression) {
            spans.push({ type: 'math_inline', expression, text: prettifyLatexMath(expression) });
            i = closeMath + 2;
            continue;
          }
        }
      }
      if (next !== undefined && '\\`*_{}[]()#+-.!|~$'.includes(next)) {
        pushTextSpan(spans, next);
        i += 2;
        continue;
      }
      pushTextSpan(spans, '\\');
      i += 1;
      continue;
    }

    if (ch === '`') {
      let tickCount = 1;
      while (i + tickCount < len && source[i + tickCount] === '`') {
        tickCount += 1;
      }
      const fence = '`'.repeat(tickCount);
      const closeIdx = source.indexOf(fence, i + tickCount);
      if (closeIdx >= 0) {
        let rawCode = source.slice(i + tickCount, closeIdx);
        if (
          rawCode.length >= 2 &&
          rawCode.startsWith(' ') &&
          rawCode.endsWith(' ') &&
          rawCode.trim().length > 0
        ) {
          rawCode = rawCode.slice(1, -1);
        }
        spans.push({ type: 'code', text: rawCode });
        i = closeIdx + tickCount;
        continue;
      }
      pushTextSpan(spans, fence);
      i += tickCount;
      continue;
    }

    if (ch === '$' && source[i + 1] !== '$' && !isAsciiWordChar(source[i - 1])) {
      const closeDollar = findInlineMathDollarEnd(source, i);
      if (closeDollar > i + 1) {
        const expression = source.slice(i + 1, closeDollar).trim();
        spans.push({ type: 'math_inline', expression, text: prettifyLatexMath(expression) });
        i = closeDollar + 1;
        continue;
      }
    }

    if (ch === '[' || (ch === '!' && source[i + 1] === '[')) {
      const bracketStart = ch === '!' ? i + 1 : i;
      const closeBracket = findClosingBracket(source, bracketStart);
      if (closeBracket > bracketStart && source[closeBracket + 1] === '(') {
        const target = findBalancedLinkTarget(source, closeBracket + 1);
        if (target && target.url) {
          const rawLabel = source.slice(bracketStart + 1, closeBracket);
          const children = parseInlineMarkdown(rawLabel || target.url);
          const text = flattenInlineSpans(children) || target.url;
          spans.push({ type: 'link', text, url: target.url, children });
          i = target.nextIndex;
          continue;
        }
      }
    }

    if (ch === '~' && source[i + 1] === '~' && source[i + 2] !== '~') {
      const closeStrike = source.indexOf('~~', i + 2);
      if (closeStrike > i + 2) {
        const children = parseInlineMarkdown(source.slice(i + 2, closeStrike));
        spans.push({ type: 'strikethrough', text: flattenInlineSpans(children), children });
        i = closeStrike + 2;
        continue;
      }
    }

    if (
      (ch === '*' && source[i + 1] === '*') ||
      (ch === '_' && source[i + 1] === '_' && !isAsciiWordChar(source[i - 1]))
    ) {
      const marker = ch === '*' ? '**' : '__';
      let searchFrom = i + 2;
      let closeBold = -1;
      while (searchFrom < len) {
        const candidate = source.indexOf(marker, searchFrom);
        if (candidate < 0) break;
        if (source[candidate - 1] !== '\\' && (marker === '**' || !isAsciiWordChar(source[candidate + 2]))) {
          closeBold = candidate;
          break;
        }
        searchFrom = candidate + 2;
      }
      if (closeBold > i + 2) {
        const children = parseInlineMarkdown(source.slice(i + 2, closeBold));
        spans.push({ type: 'bold', text: flattenInlineSpans(children), children });
        i = closeBold + 2;
        continue;
      }
    }

    if (
      (ch === '*' && source[i + 1] !== '*' && source[i + 1] !== ' ') ||
      (ch === '_' && source[i + 1] !== '_' && source[i + 1] !== ' ' && !isAsciiWordChar(source[i - 1]))
    ) {
      const marker = ch;
      let j = i + 1;
      let closeItalic = -1;
      while (j < len) {
        const c = source[j];
        if (c === '\\') {
          j += 2;
          continue;
        }
        if (c === '`') {
          const closeTick = source.indexOf('`', j + 1);
          if (closeTick > j) {
            j = closeTick + 1;
            continue;
          }
        }
        if (c === marker && source[j - 1] !== ' ' && source[j + 1] !== marker) {
          if (marker === '*' || !isAsciiWordChar(source[j + 1])) {
            closeItalic = j;
            break;
          }
        }
        j += 1;
      }
      if (closeItalic > i + 1) {
        const children = parseInlineMarkdown(source.slice(i + 1, closeItalic));
        spans.push({ type: 'italic', text: flattenInlineSpans(children), children });
        i = closeItalic + 1;
        continue;
      }
    }

    pushTextSpan(spans, ch);
    i += 1;
  }

  return spans;
}
