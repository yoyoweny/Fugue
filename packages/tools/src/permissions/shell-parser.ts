import {
  extractEmbeddedCommandsFromUnquotedLine,
  matchHeredocHeader,
  readBacktickSub,
  readBalancedParenSub
} from './shell-tokenizer.js';
import type { ParsedShellSegments, PendingHeredocSpec, SegmentOperator } from './types.js';

export { stripSafeRedirectionsAndInspect } from './shell-redirections.js';
export {
  extractCommandPrefixFromTokens,
  extractEmbeddedCommandsFromUnquotedLine,
  matchHeredocHeader,
  readBacktickSub,
  readBalancedParenSub,
  tokenizeSegment
} from './shell-tokenizer.js';

/**
 * Splits a shell command line into individual pipeline/chain segments while respecting
 * single quotes, double quotes, backslash escapes, balanced `$(...)` / backticks / `<(...)`,
 * and multiline POSIX stdin heredocs (`<<'EOF'`, `<<"EOF"`, `<<EOF`, `<<-'EOF'`).
 * Extracts embedded command substitutions for recursive host-redline auditing.
 */
export function parseShellSegments(command: string): ParsedShellSegments {
  const segments: string[] = [];
  const operators: SegmentOperator[] = [];
  const pendingHeredocs: PendingHeredocSpec[] = [];
  const embeddedCommands: string[] = [];
  let current = '';
  let quote: '\'' | '"' | null = null;
  let escaped = false;
  let hasCommandSubstitution = false;
  let hasMalformedConstruct = false;
  let hasBackgroundOperator = false;
  let hasMalformedHeredoc = false;

  const pushCurrent = (op?: SegmentOperator): void => {
    const trimmed = current.trim();
    if (trimmed.length > 0) {
      segments.push(trimmed);
      if (op !== undefined) {
        operators.push(op);
      }
    }
    current = '';
  };

  const consumePendingHeredocs = (afterNewlineIdx: number): number => {
    let cursor = afterNewlineIdx;
    while (pendingHeredocs.length > 0) {
      const hd = pendingHeredocs.shift()!;
      let matchedCloser = false;
      while (cursor <= command.length) {
        const nextNl = command.indexOf('\n', cursor);
        const rawLine = nextNl === -1 ? command.slice(cursor) : command.slice(cursor, nextNl);
        const cleanLine = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
        const candidateLine = hd.stripTabs ? cleanLine.replace(/^\t+/, '') : cleanLine;
        cursor = nextNl === -1 ? command.length + 1 : nextNl + 1;

        if (candidateLine === hd.delimiter) {
          matchedCloser = true;
          break;
        }
        if (!hd.quoted) {
          const extracted = extractEmbeddedCommandsFromUnquotedLine(cleanLine);
          if (extracted.commands.length > 0) {
            hasCommandSubstitution = true;
            embeddedCommands.push(...extracted.commands);
          }
          if (extracted.malformed) {
            hasCommandSubstitution = true;
            hasMalformedConstruct = true;
          }
        }
      }
      if (!matchedCloser) {
        hasMalformedHeredoc = true;
      }
    }
    return cursor;
  };

  for (let i = 0; i < command.length; i += 1) {
    const ch = command[i]!;
    const next = command[i + 1];

    if (escaped) {
      current += ch;
      escaped = false;
      continue;
    }

    if (quote === '\'') {
      current += ch;
      if (ch === '\'') {
        quote = null;
      }
      continue;
    }

    if (ch === '\\') {
      current += ch;
      escaped = true;
      continue;
    }

    // Parse balanced command substitution `$(...)` or backticks even inside double quotes
    if (ch === '$' && next === '(') {
      if (command[i + 2] === '(') {
        // Arithmetic expansion `$(( ... ))`
        const closeArith = command.indexOf('))', i + 3);
        if (closeArith !== -1) {
          current += command.slice(i, closeArith + 2);
          i = closeArith + 1;
          continue;
        }
      }
      hasCommandSubstitution = true;
      const sub = readBalancedParenSub(command, i + 1);
      if (sub) {
        embeddedCommands.push(sub.inner);
        current += command.slice(i, sub.endIdx + 1);
        i = sub.endIdx;
        continue;
      }
      hasMalformedConstruct = true;
      current += ch;
      continue;
    }

    if (ch === '`') {
      hasCommandSubstitution = true;
      const sub = readBacktickSub(command, i);
      if (sub) {
        embeddedCommands.push(sub.inner);
        current += command.slice(i, sub.endIdx + 1);
        i = sub.endIdx;
        continue;
      }
      hasMalformedConstruct = true;
      current += ch;
      continue;
    }

    if (quote === '"') {
      current += ch;
      if (ch === '"') {
        quote = null;
      }
      continue;
    }

    // Outside quotes
    if (ch === '\'' || ch === '"') {
      quote = ch;
      current += ch;
      continue;
    }

    // Detect multiline POSIX stdin heredoc header (`<<'EOF'`, `<<"EOF"`, `<<EOF`, `<<-'EOF'`)
    if (ch === '<' && next === '<') {
      const matched = matchHeredocHeader(command, i);
      if (matched) {
        pendingHeredocs.push(matched.spec);
        current += ' ';
        i = matched.endIdx - 1;
        continue;
      }
    }

    // Process substitution <( ... ) or >( ... )
    if ((ch === '<' || ch === '>') && next === '(') {
      hasCommandSubstitution = true;
      const sub = readBalancedParenSub(command, i + 1);
      if (sub) {
        embeddedCommands.push(sub.inner);
        current += command.slice(i, sub.endIdx + 1);
        i = sub.endIdx;
        continue;
      }
      hasMalformedConstruct = true;
      current += ch;
      continue;
    }

    if (ch === '&' && next === '&') {
      pushCurrent('&&');
      i += 1;
      continue;
    }
    if (ch === '|' && next === '|') {
      pushCurrent('||');
      i += 1;
      continue;
    }
    if (ch === ';') {
      pushCurrent(';');
      continue;
    }
    if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && next === '\n') {
        i += 1;
      }
      pushCurrent(';');
      if (pendingHeredocs.length > 0) {
        const nextPos = consumePendingHeredocs(i + 1);
        i = nextPos - 1;
      }
      continue;
    }
    if (ch === '|') {
      pushCurrent('|');
      continue;
    }
    if (ch === '&') {
      // Allow redirection forms `2>&1`, `>&2`, `&>` (handled later by redirection scanner),
      // while treating standalone background `&` as a segment boundary so `sleep 1 & echo hi` parses cleanly.
      const prev = i > 0 ? command[i - 1] : '';
      if (prev !== '>' && next !== '>') {
        hasBackgroundOperator = true;
        pushCurrent(';');
        continue;
      }
    }

    current += ch;
  }

  pushCurrent();

  if (pendingHeredocs.length > 0) {
    hasMalformedHeredoc = true;
  }

  // Keep operators strictly aligned with segment boundaries (`segments.length - 1`).
  while (operators.length > Math.max(0, segments.length - 1)) {
    operators.pop();
  }

  return {
    segments,
    operators,
    hasCommandSubstitution,
    embeddedCommands,
    hasMalformedConstruct,
    hasBackgroundOperator,
    hasMalformedHeredoc
  };
}

export function hasRemoteDownloadPipedToInterpreter(parsed: ParsedShellSegments): boolean {
  const INTERPRETER_BIN_RE =
    /^(?:(?:do|then|else|elif|if|while|until)\s+)*(?:[A-Za-z_][A-Za-z0-9_]*=\S*\s+)*(?:env\s+(?:[A-Za-z_][A-Za-z0-9_]*=\S*\s+)*)?(?:sh|bash|zsh|dash|ksh|fish|python3?|node)\b/i;
  const DOWNLOAD_BIN_RE =
    /^(?:(?:do|then|else|elif|if|while|until)\s+)*(?:[A-Za-z_][A-Za-z0-9_]*=\S*\s+)*(?:env\s+(?:[A-Za-z_][A-Za-z0-9_]*=\S*\s+)*)?(?:curl|wget)\b/i;

  for (let i = 0; i < parsed.segments.length; i += 1) {
    const seg = parsed.segments[i]!;
    if (!DOWNLOAD_BIN_RE.test(seg)) {
      continue;
    }
    // Walk contiguous `|` pipeline chain starting at segment i
    let cursor = i;
    while (cursor < parsed.operators.length && parsed.operators[cursor] === '|') {
      const downstream = parsed.segments[cursor + 1];
      if (downstream && INTERPRETER_BIN_RE.test(downstream)) {
        return true;
      }
      cursor += 1;
    }
  }
  return false;
}
