import { readBacktickSub, readBalancedParenSub } from './shell-tokenizer.js';
import type { RedirectionScanResult } from './types.js';

/**
 * Strips safe stderr-to-/dev/null or stderr-to-stdout redirections (`2>/dev/null`,
 * `2> /dev/null`, `2>&1`) outside quotes, extracts all other output redirection target
 * paths for workspace containment inspection, and flags heredocs or malformed redirections.
 */
export function stripSafeRedirectionsAndInspect(segment: string): RedirectionScanResult {
  let out = '';
  let quote: '\'' | '"' | null = null;
  let escaped = false;
  let hasUnsafeRedirection = false;
  let hasHeredocOrMalformedRedirection = false;
  const outputRedirectionTargets: string[] = [];

  const readRedirectionTarget = (startIdx: number): { target: string; endIdx: number } => {
    let j = startIdx;
    while (j < segment.length && /\s/.test(segment[j]!)) {
      j += 1;
    }
    let target = '';
    let targetQuote: '\'' | '"' | null = null;
    let targetEscaped = false;
    while (j < segment.length) {
      const c = segment[j]!;
      if (targetEscaped) {
        target += c;
        targetEscaped = false;
        j += 1;
        continue;
      }
      if (targetQuote === '\'') {
        if (c === '\'') {
          targetQuote = null;
        } else {
          target += c;
        }
        j += 1;
        continue;
      }
      if (c === '\\') {
        targetEscaped = true;
        j += 1;
        continue;
      }
      if (targetQuote === '"') {
        if (c === '"') {
          targetQuote = null;
        } else {
          target += c;
        }
        j += 1;
        continue;
      }
      if (c === '\'' || c === '"') {
        targetQuote = c;
        j += 1;
        continue;
      }
      if (/\s/.test(c) || c === '>' || c === '<') {
        break;
      }
      target += c;
      j += 1;
    }
    return { target, endIdx: j };
  };

  for (let i = 0; i < segment.length; i += 1) {
    const ch = segment[i]!;

    if (escaped) {
      out += ch;
      escaped = false;
      continue;
    }

    if (quote === '\'') {
      out += ch;
      if (ch === '\'') {
        quote = null;
      }
      continue;
    }

    if (ch === '\\') {
      out += ch;
      escaped = true;
      continue;
    }

    if (quote === '"') {
      out += ch;
      if (ch === '"') {
        quote = null;
      }
      continue;
    }

    if (ch === '\'' || ch === '"') {
      quote = ch;
      out += ch;
      continue;
    }

    if (ch === '$' && segment[i + 1] === '(') {
      const sub = readBalancedParenSub(segment, i + 1);
      if (sub) {
        out += segment.slice(i, sub.endIdx + 1);
        i = sub.endIdx;
        continue;
      }
    }

    if (ch === '`') {
      const sub = readBacktickSub(segment, i);
      if (sub) {
        out += segment.slice(i, sub.endIdx + 1);
        i = sub.endIdx;
        continue;
      }
    }

    // Outside quotes: check specifically for safe `2>/dev/null`, `2> /dev/null`, or `2>&1`
    const rest = segment.slice(i);
    const prevBoundary = i === 0 || /\s/.test(segment[i - 1]!);
    if (prevBoundary) {
      const safeDevNull = rest.match(/^2>\s*\/dev\/null(?=\s|$)/);
      if (safeDevNull) {
        i += safeDevNull[0].length - 1;
        continue;
      }
      const safeErrToOut = rest.match(/^2>&1(?=\s|$)/);
      if (safeErrToOut) {
        i += safeErrToOut[0].length - 1;
        continue;
      }

      // Match fd-prefixed or `&>` output redirections (`1>`, `1>>`, `2>`, `2>>`, `&>`, `&>>`)
      const fdOutMatch = rest.match(/^(?:[0-9]+|&)>{1,2}(?!&)/);
      if (fdOutMatch) {
        hasUnsafeRedirection = true;
        const { target, endIdx } = readRedirectionTarget(i + fdOutMatch[0].length);
        if (target.length > 0) {
          outputRedirectionTargets.push(target);
        } else {
          hasHeredocOrMalformedRedirection = true;
        }
        out += ' ';
        i = endIdx - 1;
        continue;
      }
    }

    if (ch === '<' && segment[i + 1] === '<') {
      hasUnsafeRedirection = true;
      hasHeredocOrMalformedRedirection = true;
      out += ch;
      continue;
    }

    if (ch === '>') {
      hasUnsafeRedirection = true;
      // Handle `>&2` / `>&1`
      if (segment[i + 1] === '&' && (segment[i + 2] === '1' || segment[i + 2] === '2')) {
        out += ' ';
        i += 2;
        continue;
      }
      const opLen = segment[i + 1] === '>' ? 2 : 1;
      const { target, endIdx } = readRedirectionTarget(i + opLen);
      if (target.length > 0) {
        outputRedirectionTargets.push(target);
      } else {
        hasHeredocOrMalformedRedirection = true;
      }
      out += ' ';
      i = endIdx - 1;
      continue;
    }

    out += ch;
  }

  return {
    cleaned: out.trim(),
    hasUnsafeRedirection,
    outputRedirectionTargets,
    hasHeredocOrMalformedRedirection
  };
}
