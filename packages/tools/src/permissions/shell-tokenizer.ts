import { SUBCOMMAND_PREFIX_BINARIES } from './constants.js';
import type { PendingHeredocSpec } from './types.js';

/**
 * Matches a POSIX heredoc header right after `<<` (`-? [ \t]* ('DELIM' | "DELIM" | \DELIM | DELIM)`).
 */
export function matchHeredocHeader(
  command: string,
  startIdx: number
): { spec: PendingHeredocSpec; endIdx: number } | null {
  // Reject here-strings `<<<`
  if (command[startIdx + 2] === '<') {
    return null;
  }
  let j = startIdx + 2;
  let stripTabs = false;
  if (command[j] === '-') {
    stripTabs = true;
    j += 1;
  }
  while (j < command.length && (command[j] === ' ' || command[j] === '\t')) {
    j += 1;
  }
  if (j >= command.length) {
    return null;
  }

  const first = command[j]!;
  if (first === '\'' || first === '"') {
    const closeIdx = command.indexOf(first, j + 1);
    if (closeIdx === -1) {
      return null;
    }
    const delim = command.slice(j + 1, closeIdx);
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(delim)) {
      return null;
    }
    return {
      spec: { delimiter: delim, stripTabs, quoted: true },
      endIdx: closeIdx + 1
    };
  }

  let quoted = false;
  if (first === '\\') {
    quoted = true;
    j += 1;
  }
  const rest = command.slice(j);
  const identMatch = rest.match(/^[A-Za-z_][A-Za-z0-9_]*/);
  if (!identMatch) {
    return null;
  }
  return {
    spec: { delimiter: identMatch[0], stripTabs, quoted },
    endIdx: j + identMatch[0].length
  };
}

export function readBalancedParenSub(
  source: string,
  openParenIdx: number
): { inner: string; endIdx: number } | null {
  let depth = 1;
  let quote: '\'' | '"' | null = null;
  let escaped = false;

  for (let i = openParenIdx + 1; i < source.length; i += 1) {
    const ch = source[i]!;
    if (escaped) {
      escaped = false;
      continue;
    }
    if (quote === '\'') {
      if (ch === '\'') {
        quote = null;
      }
      continue;
    }
    if (ch === '\\') {
      escaped = true;
      continue;
    }
    if (quote === '"') {
      if (ch === '"') {
        quote = null;
      }
      continue;
    }
    if (ch === '\'' || ch === '"') {
      quote = ch;
      continue;
    }
    if (ch === '(') {
      depth += 1;
    } else if (ch === ')') {
      depth -= 1;
      if (depth === 0) {
        return {
          inner: source.slice(openParenIdx + 1, i),
          endIdx: i
        };
      }
    }
  }
  return null;
}

export function readBacktickSub(
  source: string,
  openTickIdx: number
): { inner: string; endIdx: number } | null {
  let escaped = false;
  for (let i = openTickIdx + 1; i < source.length; i += 1) {
    const ch = source[i]!;
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === '\\') {
      escaped = true;
      continue;
    }
    if (ch === '`') {
      return {
        inner: source.slice(openTickIdx + 1, i),
        endIdx: i
      };
    }
  }
  return null;
}

export function extractEmbeddedCommandsFromUnquotedLine(
  line: string
): { commands: string[]; malformed: boolean } {
  const commands: string[] = [];
  let malformed = false;
  let escaped = false;

  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i]!;
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === '\\') {
      escaped = true;
      continue;
    }
    if (ch === '$' && line[i + 1] === '(') {
      if (line[i + 2] === '(') {
        // Arithmetic expansion `$(( ... ))` — skip safely
        const closeArith = line.indexOf('))', i + 3);
        if (closeArith !== -1) {
          i = closeArith + 1;
          continue;
        }
      }
      const sub = readBalancedParenSub(line, i + 1);
      if (sub) {
        commands.push(sub.inner);
        i = sub.endIdx;
      } else {
        malformed = true;
        break;
      }
      continue;
    }
    if (ch === '`') {
      const sub = readBacktickSub(line, i);
      if (sub) {
        commands.push(sub.inner);
        i = sub.endIdx;
      } else {
        malformed = true;
        break;
      }
    }
  }

  return { commands, malformed };
}

export function tokenizeSegment(segment: string): string[] {
  const tokens: string[] = [];
  let current = '';
  let quote: '\'' | '"' | null = null;
  let escaped = false;
  let hasToken = false;

  for (let i = 0; i < segment.length; i += 1) {
    const ch = segment[i]!;

    if (escaped) {
      current += ch;
      escaped = false;
      hasToken = true;
      continue;
    }

    if (quote === '\'') {
      if (ch === '\'') {
        quote = null;
      } else {
        current += ch;
      }
      hasToken = true;
      continue;
    }

    if (ch === '\\') {
      escaped = true;
      hasToken = true;
      continue;
    }

    if (ch === '$' && segment[i + 1] === '(') {
      const sub = readBalancedParenSub(segment, i + 1);
      if (sub) {
        current += segment.slice(i, sub.endIdx + 1);
        hasToken = true;
        i = sub.endIdx;
        continue;
      }
    }

    if (ch === '`') {
      const sub = readBacktickSub(segment, i);
      if (sub) {
        current += segment.slice(i, sub.endIdx + 1);
        hasToken = true;
        i = sub.endIdx;
        continue;
      }
    }

    if (quote === '"') {
      if (ch === '"') {
        quote = null;
      } else {
        current += ch;
      }
      hasToken = true;
      continue;
    }

    if (ch === '\'' || ch === '"') {
      quote = ch;
      hasToken = true;
      continue;
    }

    if (/\s/.test(ch)) {
      if (hasToken) {
        tokens.push(current);
        current = '';
        hasToken = false;
      }
      continue;
    }

    current += ch;
    hasToken = true;
  }

  if (hasToken) {
    tokens.push(current);
  }

  return tokens;
}

export function extractCommandPrefixFromTokens(tokens: readonly string[]): string | undefined {
  let idx = 0;
  // Skip leading env assignments (KEY=value)
  while (idx < tokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[idx]!)) {
    idx += 1;
  }
  const binary = tokens[idx];
  if (!binary) {
    return undefined;
  }
  const normalizedBin = binary.toLowerCase();
  if (SUBCOMMAND_PREFIX_BINARIES.has(normalizedBin)) {
    const next = tokens[idx + 1];
    if (next && !next.startsWith('-')) {
      return `${normalizedBin} ${next.toLowerCase()}`;
    }
  }
  return normalizedBin;
}
