import os from 'node:os';
import path from 'node:path';
import type {
  ExecutionPermissionPolicy,
  PermissionTier
} from '@fugue/protocol';

export interface ShellCommandSafetyClassification {
  safeReadOnly: boolean;
  /**
   * True when every segment is either read-only inspection or a non-destructive
   * workspace-scoped development command safe for `智能自动` (`policy.mode === 'auto'`).
   */
  safeWorkspaceAuto: boolean;
  /** True when `safeWorkspaceAuto` relies on workspace/temp file writes (redirections, `mkdir`/`touch`/`cp`/`mv`). */
  writesWorkspaceFiles?: boolean;
  dangerous: boolean;
  reason: string;
  commandPrefix?: string;
}

export interface ClassifyShellCommandOptions {
  /** Workspace root used to enforce strict workspace/tmp containment for `safeWorkspaceAuto`. */
  workspaceRoot?: string;
}

export interface EvaluateToolPermissionInput {
  toolName: string;
  defaultPermission: PermissionTier;
  isReadOnly: boolean;
  args: Record<string, unknown>;
  policy: ExecutionPermissionPolicy;
  sessionAllowRules?: ReadonlySet<string>;
  /** Optional workspace root forwarded from ToolExecutionContext for workspace-scoped auto allowlist checks. */
  workspaceRoot?: string;
}

export interface ToolPermissionEvaluation {
  decision: 'allow' | 'ask' | 'deny';
  reason: string;
  ruleKey: string;
  /** All non-readonly command rule keys in a multi-segment shell chain (for `rememberForSession`). */
  ruleKeys?: string[];
}

const PURE_READONLY_COMMANDS: ReadonlySet<string> = new Set([
  'cd',
  'ls',
  'pwd',
  'cat',
  'head',
  'tail',
  'wc',
  'tree',
  'rg',
  'grep',
  'egrep',
  'fgrep',
  'stat',
  'file',
  'which',
  'echo',
  'printf',
  'uname',
  'whoami',
  'dirname',
  'basename',
  'realpath',
  'readlink',
  'date',
  'id',
  'hostname',
  'tr',
  'cut',
  'uniq',
  'diff',
  'comm',
  'nl',
  'fold',
  'column',
  'jq',
  'true',
  'false',
  'du',
  'df',
  'printenv',
  'ps',
  'shasum',
  'sha256sum',
  'md5',
  'base64',
  'xxd',
  'hexdump',
  'strings',
  'test',
  '[',
  '[['
]);

const VERSION_CHECK_COMMANDS: ReadonlySet<string> = new Set([
  'node',
  'python',
  'python3',
  'pnpm',
  'npm',
  'yarn',
  'cargo',
  'rustc',
  'go',
  'tsc',
  'uv',
  'bun',
  'deno',
  'java',
  'javac',
  'ruby',
  'php',
  'swift',
  'clang',
  'gcc',
  'cmake',
  'docker',
  'kubectl'
]);

const WORKSPACE_AUTO_FILE_CREATION_BINARIES: ReadonlySet<string> = new Set([
  'mkdir',
  'touch',
  'cp',
  'mv'
]);

const PACKAGE_MANAGER_BINARIES: ReadonlySet<string> = new Set([
  'npm',
  'pnpm',
  'yarn',
  'bun',
  'cargo',
  'uv'
]);

const PACKAGE_MANAGER_BLOCKED_SUBCOMMANDS: ReadonlySet<string> = new Set([
  'publish',
  'unpublish',
  'deprecate',
  'login',
  'logout',
  'adduser',
  'owner',
  'access',
  'token',
  'yank'
]);

const GIT_READONLY_SUBCOMMANDS: ReadonlySet<string> = new Set([
  'status',
  'log',
  'diff',
  'show',
  'rev-parse',
  'ls-files',
  'ls-tree',
  'cat-file',
  'describe',
  'shortlog',
  'blame',
  'reflog',
  'merge-base',
  'diff-tree',
  'rev-list'
]);

const GIT_LOCAL_WORKSPACE_AUTO_SUBCOMMANDS: ReadonlySet<string> = new Set([
  'add',
  'commit',
  'branch',
  'checkout',
  'switch',
  'stash',
  'merge',
  'rebase',
  'fetch',
  'pull',
  'tag',
  'cherry-pick',
  'revert',
  'am',
  'apply',
  'restore',
  'init'
]);

const HOST_PRIVILEGE_OR_OS_CONTROL_BINARIES: ReadonlySet<string> = new Set([
  'sudo',
  'su',
  'doas',
  'shutdown',
  'reboot',
  'halt',
  'poweroff',
  'launchctl',
  'systemctl',
  'chown',
  'chgrp',
  'diskutil',
  'csrutil',
  'spctl',
  'security',
  'mkfs',
  'dd'
]);

const LOCAL_HOST_PACKAGE_MANAGER_BINARIES: ReadonlySet<string> = new Set([
  'apt',
  'apt-get',
  'yum',
  'dnf',
  'pacman'
]);

const BREW_READONLY_SUBCOMMANDS: ReadonlySet<string> = new Set([
  'list',
  'ls',
  'info',
  'search',
  'deps',
  'uses',
  'leaves',
  'outdated',
  'config',
  'doctor',
  '--version',
  '-v',
  '--prefix',
  '--cellar',
  '--repository'
]);

const SHELL_INTERPRETER_BINARIES: ReadonlySet<string> = new Set([
  'sh',
  'bash',
  'zsh',
  'dash',
  'ksh',
  'fish'
]);

const SUBCOMMAND_PREFIX_BINARIES: ReadonlySet<string> = new Set([
  'git',
  'pnpm',
  'npm',
  'yarn',
  'cargo',
  'docker',
  'kubectl',
  'uv',
  'bun',
  'go',
  'gh',
  'brew'
]);

const FIND_MUTATING_FLAGS: ReadonlySet<string> = new Set([
  '-exec',
  '-execdir',
  '-ok',
  '-okdir',
  '-delete',
  '-fprint',
  '-fprint0',
  '-fprintf',
  '-fls'
]);

const CATASTROPHIC_COMMAND_REGEX =
  /\brm\s+-[^\n;|&]*r[^\n;|&]*f[^\n;|&]*\s+(?:\/(?:\s|$|\*|[;|&])|~(?:\/|\s|$|[;|&]))|\brm\s+-[^\n;|&]*f[^\n;|&]*r[^\n;|&]*\s+(?:\/(?:\s|$|\*|[;|&])|~(?:\/|\s|$|[;|&]))|\bmkfs(?:\.[a-z0-9]+)?\b|\bdd\s+if=|:\(\)\s*\{.*:\|:&\s*\}\s*;:/i;

type SegmentOperator = '|' | '&&' | '||' | ';';

interface ParsedShellSegments {
  segments: string[];
  /** Operator immediately following `segments[i]` (`operators.length === Math.max(0, segments.length - 1)`). */
  operators: SegmentOperator[];
  /** True when the command uses `$(...)`, backticks, `<(...)`, `>(...)`, or unquoted heredoc command substitution. */
  hasCommandSubstitution: boolean;
  /** Extracted inner commands from `$(...)`, backticks, `<(...)`, `>(...)`, and unquoted heredocs for recursive redline auditing. */
  embeddedCommands: string[];
  /** True when a `$(...)`, backtick, or process substitution construct is unterminated/malformed. */
  hasMalformedConstruct: boolean;
  hasBackgroundOperator: boolean;
  hasMalformedHeredoc: boolean;
}

interface PendingHeredocSpec {
  delimiter: string;
  stripTabs: boolean;
  quoted: boolean;
}

/**
 * Matches a POSIX heredoc header right after `<<` (`-? [ \t]* ('DELIM' | "DELIM" | \DELIM | DELIM)`).
 */
function matchHeredocHeader(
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

function readBalancedParenSub(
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

function readBacktickSub(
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

function extractEmbeddedCommandsFromUnquotedLine(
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

/**
 * Splits a shell command line into individual pipeline/chain segments while respecting
 * single quotes, double quotes, backslash escapes, balanced `$(...)` / backticks / `<(...)`,
 * and multiline POSIX stdin heredocs (`<<'EOF'`, `<<"EOF"`, `<<EOF`, `<<-'EOF'`).
 * Extracts embedded command substitutions for recursive host-redline auditing.
 */
function parseShellSegments(command: string): ParsedShellSegments {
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

interface RedirectionScanResult {
  cleaned: string;
  hasUnsafeRedirection: boolean;
  outputRedirectionTargets: string[];
  hasHeredocOrMalformedRedirection: boolean;
}

/**
 * Strips safe stderr-to-/dev/null or stderr-to-stdout redirections (`2>/dev/null`,
 * `2> /dev/null`, `2>&1`) outside quotes, extracts all other output redirection target
 * paths for workspace containment inspection, and flags heredocs or malformed redirections.
 */
function stripSafeRedirectionsAndInspect(segment: string): RedirectionScanResult {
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

function tokenizeSegment(segment: string): string[] {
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

function extractCommandPrefixFromTokens(tokens: readonly string[]): string | undefined {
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

function isPathInsideRoot(candidateAbs: string, rootAbs: string): boolean {
  const normCandidate = path.resolve(candidateAbs);
  const normRoot = path.resolve(rootAbs);
  if (normCandidate === normRoot) {
    return true;
  }
  const prefix = normRoot.endsWith(path.sep) ? normRoot : `${normRoot}${path.sep}`;
  return normCandidate.startsWith(prefix);
}

function getAllowedTempRoots(): string[] {
  const roots = new Set<string>(['/tmp', '/private/tmp']);
  const sysTmp = os.tmpdir();
  if (sysTmp && sysTmp.trim().length > 0) {
    roots.add(path.resolve(sysTmp));
  }
  return Array.from(roots);
}

function isAbsolutePathInWorkspaceOrTemp(absPath: string, workspaceRoot?: string): boolean {
  const resolved = path.resolve(absPath);
  if (resolved === '/dev/null') {
    return true;
  }
  if (workspaceRoot && workspaceRoot.trim().length > 0) {
    if (isPathInsideRoot(resolved, workspaceRoot)) {
      return true;
    }
  }
  for (const tmpRoot of getAllowedTempRoots()) {
    if (isPathInsideRoot(resolved, tmpRoot)) {
      return true;
    }
  }
  return false;
}

function isPathWithinWorkspaceOrTemp(
  rawPath: string,
  effectiveCwd: string | undefined,
  workspaceRoot: string | undefined,
  safeLoopVars?: ReadonlySet<string>
): boolean {
  const trimmed = rawPath.trim();
  if (!trimmed) {
    return false;
  }
  if (trimmed === '/dev/null') {
    return true;
  }
  // Never allow home directory expansion in target write paths.
  if (trimmed === '~' || trimmed.startsWith('~/') || trimmed.startsWith('~\\')) {
    return false;
  }
  if (trimmed === '$TMPDIR' || trimmed === '${TMPDIR}') {
    return true;
  }
  if (trimmed.startsWith('$TMPDIR/') || trimmed.startsWith('${TMPDIR}/')) {
    const sub = trimmed.replace(/^\$(?:TMPDIR|\{TMPDIR\})\//, '');
    if (sub.includes('$') || sub.split('/').includes('..')) {
      return false;
    }
    return true;
  }

  if (trimmed.includes('$')) {
    // Allow paths containing declared safe scalar/loop variables (e.g. `fk${n}.json`, `"$f"`, `/tmp/release_${TS}.tar.gz`)
    // ONLY when:
    // - No `$HOME`/`${HOME}` and no `..` traversal anywhere;
    // - If absolute, the literal directory prefix strictly before the first `$` resolves inside workspaceRoot or /tmp;
    // - If relative, `effectiveCwd` is already verified inside workspaceRoot or /tmp;
    // - Every `$...` reference is a simple variable name present in `safeLoopVars`.
    if (trimmed.startsWith('$HOME') || trimmed.startsWith('${HOME}')) {
      return false;
    }
    if (trimmed.split(/[\\/]/).includes('..')) {
      return false;
    }
    if (path.isAbsolute(trimmed)) {
      const firstDollarIdx = trimmed.indexOf('$');
      const beforeDollar = trimmed.slice(0, firstDollarIdx);
      const lastSlashIdx = beforeDollar.lastIndexOf('/');
      if (lastSlashIdx <= 0) {
        return false;
      }
      const literalParentDir = beforeDollar.slice(0, lastSlashIdx);
      if (!isAbsolutePathInWorkspaceOrTemp(literalParentDir, workspaceRoot)) {
        return false;
      }
    } else if (!isEffectiveCwdSafeForWorkspaceAuto(effectiveCwd, workspaceRoot)) {
      return false;
    }
    // Every `$...` reference must be a simple variable name present in `safeLoopVars`.
    const varRefs: string[] = [];
    let scanIdx = 0;
    while (scanIdx < trimmed.length) {
      const dollarIdx = trimmed.indexOf('$', scanIdx);
      if (dollarIdx === -1) {
        break;
      }
      const rest = trimmed.slice(dollarIdx + 1);
      const braced = rest.match(/^\{([A-Za-z_][A-Za-z0-9_]*)\}/);
      if (braced?.[1]) {
        varRefs.push(braced[1]);
        scanIdx = dollarIdx + 1 + braced[0].length;
        continue;
      }
      const plain = rest.match(/^([A-Za-z_][A-Za-z0-9_]*)/);
      if (plain?.[1]) {
        varRefs.push(plain[1]);
        scanIdx = dollarIdx + 1 + plain[0].length;
        continue;
      }
      // Complex parameter expansion (e.g. `${VAR:-/etc}` or `$(...)`) -> fail closed
      return false;
    }
    if (varRefs.length === 0 || !safeLoopVars) {
      return false;
    }
    return varRefs.every((name) => safeLoopVars.has(name));
  }

  if (path.isAbsolute(trimmed)) {
    return isAbsolutePathInWorkspaceOrTemp(trimmed, workspaceRoot);
  }

  // Relative path: resolve against tracked effectiveCwd or workspaceRoot when known.
  const baseDir =
    effectiveCwd ??
    (workspaceRoot && workspaceRoot.trim().length > 0 ? path.resolve(workspaceRoot) : undefined);
  if (baseDir !== undefined) {
    return isAbsolutePathInWorkspaceOrTemp(path.resolve(baseDir, trimmed), workspaceRoot);
  }

  // No workspaceRoot provided: allow strictly relative paths that do not traverse upward.
  const normalizedRel = path.posix.normalize(trimmed.replace(/\\/g, '/'));
  return (
    normalizedRel !== '..' &&
    !normalizedRel.startsWith('../') &&
    !path.posix.isAbsolute(normalizedRel)
  );
}

function isEffectiveCwdSafeForWorkspaceAuto(
  effectiveCwd: string | undefined,
  workspaceRoot: string | undefined
): boolean {
  if (effectiveCwd === undefined) {
    return true;
  }
  return isAbsolutePathInWorkspaceOrTemp(effectiveCwd, workspaceRoot);
}

function resolveNextCwd(
  cdArgs: readonly string[],
  currentCwd: string | undefined,
  workspaceRoot: string | undefined
): { nextCwd: string | undefined; outsideKnownRoots: boolean } {
  const targetArg = cdArgs.find((arg) => arg !== '--' && arg !== '-L' && arg !== '-P');
  if (!targetArg || targetArg === '~' || targetArg.startsWith('~/') || targetArg === '-') {
    // `cd` (to $HOME) or `cd -` leaves workspace/tmp scope.
    return { nextCwd: undefined, outsideKnownRoots: true };
  }
  if (targetArg === '$TMPDIR' || targetArg === '${TMPDIR}') {
    return { nextCwd: '/tmp', outsideKnownRoots: false };
  }
  if (targetArg.startsWith('$TMPDIR/') || targetArg.startsWith('${TMPDIR}/')) {
    const sub = targetArg.replace(/^\$(?:TMPDIR|\{TMPDIR\})\//, '');
    if (sub.includes('$') || sub.split('/').includes('..')) {
      return { nextCwd: undefined, outsideKnownRoots: true };
    }
    return { nextCwd: path.resolve('/tmp', sub), outsideKnownRoots: false };
  }
  if (targetArg.includes('$')) {
    return { nextCwd: undefined, outsideKnownRoots: true };
  }
  if (path.isAbsolute(targetArg)) {
    const resolved = path.resolve(targetArg);
    return {
      nextCwd: resolved,
      outsideKnownRoots: !isAbsolutePathInWorkspaceOrTemp(resolved, workspaceRoot)
    };
  }
  const base =
    currentCwd ?? (workspaceRoot && workspaceRoot.trim().length > 0 ? path.resolve(workspaceRoot) : undefined);
  if (base !== undefined) {
    const resolved = path.resolve(base, targetArg);
    return {
      nextCwd: resolved,
      outsideKnownRoots: !isAbsolutePathInWorkspaceOrTemp(resolved, workspaceRoot)
    };
  }
  const norm = path.posix.normalize(targetArg.replace(/\\/g, '/'));
  const escapes = norm === '..' || norm.startsWith('../');
  return { nextCwd: undefined, outsideKnownRoots: escapes };
}

function isAwkScriptReadOnly(args: readonly string[]): boolean {
  let expectProgram = false;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]!;
    const lower = arg.toLowerCase();
    // GNU awk `-i inplace` / `--include inplace` modifies files in place
    if (lower === '-i' || lower.startsWith('-i') || lower === '--include' || lower.startsWith('--include=')) {
      return false;
    }
    if (arg === '-f' || arg === '--file') {
      // External awk script file cannot be statically audited for write redirections.
      return false;
    }
    if (arg === '-v' || arg === '-F') {
      i += 1;
      continue;
    }
    if (arg === '-e') {
      expectProgram = true;
      continue;
    }
    if (!expectProgram && arg.startsWith('-')) {
      continue;
    }
    expectProgram = false;
    // Check program text for file redirection (`>`, `>>`), `system(...)`, or pipe commands (`| getline`, `print ... |`).
    if (
      /(?:^|[^<>=!])>{1,2}\s*["'\w$/~.]/.test(arg) ||
      /\bsystem\s*\(/i.test(arg) ||
      /\|\s*getline\b/i.test(arg) ||
      /\b(?:print|printf)\b[^;]*\|/i.test(arg)
    ) {
      return false;
    }
  }
  return true;
}

function classifyCurlOrWgetSegment(
  lowerBin: 'curl' | 'wget',
  restArgs: readonly string[],
  effectiveCwd: string | undefined,
  cwdOutsideAllowed: boolean,
  workspaceRoot: string | undefined,
  safeLoopVars?: ReadonlySet<string>
): { safeWorkspaceAuto: boolean; writesFiles: boolean; dangerous: boolean; reason: string } {
  let writesFiles = false;

  for (let i = 0; i < restArgs.length; i += 1) {
    const arg = restArgs[i]!;

    // Block arbitrary file uploads or secret file exfiltration (`@path`)
    if (
      arg === '-T' ||
      arg === '--upload-file' ||
      arg.startsWith('--upload-file=') ||
      arg === '--post-file' ||
      arg.startsWith('--post-file=')
    ) {
      return {
        safeWorkspaceAuto: false,
        writesFiles: false,
        dangerous: false,
        reason: `${lowerBin} file upload requires approval.`
      };
    }

    if (
      arg === '-F' ||
      arg === '--form' ||
      arg === '--form-string' ||
      arg === '-d' ||
      arg === '--data' ||
      arg === '--data-binary' ||
      arg === '--data-raw' ||
      arg === '--data-ascii' ||
      arg === '--data-urlencode'
    ) {
      const nextVal = restArgs[i + 1] ?? '';
      const atIdx = nextVal.indexOf('@');
      if (atIdx !== -1) {
        const uploadPath = nextVal.slice(atIdx + 1).split(';')[0] ?? '';
        if (!isPathWithinWorkspaceOrTemp(uploadPath, effectiveCwd, workspaceRoot)) {
          return {
            safeWorkspaceAuto: false,
            writesFiles: false,
            dangerous: true,
            reason: `${lowerBin} reading external file "${uploadPath}" requires approval.`
          };
        }
      }
      i += 1;
      continue;
    }

    if (
      arg.startsWith('--form=') ||
      arg.startsWith('--data=') ||
      arg.startsWith('--data-binary=') ||
      arg.startsWith('-d@') ||
      arg.startsWith('-F')
    ) {
      const atIdx = arg.indexOf('@');
      if (atIdx !== -1) {
        const uploadPath = arg.slice(atIdx + 1).split(';')[0] ?? '';
        if (!isPathWithinWorkspaceOrTemp(uploadPath, effectiveCwd, workspaceRoot)) {
          return {
            safeWorkspaceAuto: false,
            writesFiles: false,
            dangerous: true,
            reason: `${lowerBin} reading external file "${uploadPath}" requires approval.`
          };
        }
      }
    }

    // Validate output file destinations (`-o`, `--output`, `-O`, `--output-document`, `-P`)
    if (lowerBin === 'curl') {
      if (arg === '-o' || arg === '--output') {
        writesFiles = true;
        const target = restArgs[i + 1] ?? '';
        if (!isPathWithinWorkspaceOrTemp(target, effectiveCwd, workspaceRoot, safeLoopVars)) {
          return {
            safeWorkspaceAuto: false,
            writesFiles: true,
            dangerous: false,
            reason: `curl output path "${target}" is outside workspace/tmp.`
          };
        }
        i += 1;
        continue;
      }
      if (arg.startsWith('--output=')) {
        writesFiles = true;
        const target = arg.slice('--output='.length);
        if (!isPathWithinWorkspaceOrTemp(target, effectiveCwd, workspaceRoot, safeLoopVars)) {
          return {
            safeWorkspaceAuto: false,
            writesFiles: true,
            dangerous: false,
            reason: `curl output path "${target}" is outside workspace/tmp.`
          };
        }
        continue;
      }
      if (arg.startsWith('-o') && arg.length > 2) {
        writesFiles = true;
        const target = arg.slice(2);
        if (!isPathWithinWorkspaceOrTemp(target, effectiveCwd, workspaceRoot, safeLoopVars)) {
          return {
            safeWorkspaceAuto: false,
            writesFiles: true,
            dangerous: false,
            reason: `curl output path "${target}" is outside workspace/tmp.`
          };
        }
        continue;
      }
      if (arg === '-O' || arg === '--remote-name' || arg === '--remote-name-all') {
        writesFiles = true;
        if (cwdOutsideAllowed || !isEffectiveCwdSafeForWorkspaceAuto(effectiveCwd, workspaceRoot)) {
          return {
            safeWorkspaceAuto: false,
            writesFiles: true,
            dangerous: false,
            reason: 'curl -O outside workspace/tmp requires approval.'
          };
        }
      }
    } else {
      // wget writes to cwd by default unless `-O -` / `-qO-`
      if (arg === '-O' || arg === '--output-document' || arg === '-P' || arg === '--directory-prefix') {
        const target = restArgs[i + 1] ?? '';
        if (target !== '-') {
          writesFiles = true;
          if (!isPathWithinWorkspaceOrTemp(target, effectiveCwd, workspaceRoot, safeLoopVars)) {
            return {
              safeWorkspaceAuto: false,
              writesFiles: true,
              dangerous: false,
              reason: `wget output path "${target}" is outside workspace/tmp.`
            };
          }
        }
        i += 1;
        continue;
      }
      if (arg.startsWith('--output-document=') || arg.startsWith('--directory-prefix=')) {
        const target = arg.slice(arg.indexOf('=') + 1);
        if (target !== '-') {
          writesFiles = true;
          if (!isPathWithinWorkspaceOrTemp(target, effectiveCwd, workspaceRoot, safeLoopVars)) {
            return {
              safeWorkspaceAuto: false,
              writesFiles: true,
              dangerous: false,
              reason: `wget output path "${target}" is outside workspace/tmp.`
            };
          }
        }
        continue;
      }
      if ((arg.startsWith('-O') || arg.startsWith('-P')) && arg.length > 2) {
        const target = arg.slice(2);
        if (target !== '-') {
          writesFiles = true;
          if (!isPathWithinWorkspaceOrTemp(target, effectiveCwd, workspaceRoot, safeLoopVars)) {
            return {
              safeWorkspaceAuto: false,
              writesFiles: true,
              dangerous: false,
              reason: `wget output path "${target}" is outside workspace/tmp.`
            };
          }
        }
        continue;
      }
    }
  }

  if (lowerBin === 'wget' && !restArgs.some((a) => a === '-O' || a.startsWith('-O') || a.startsWith('--output-document'))) {
    writesFiles = true;
  }

  if (cwdOutsideAllowed || !isEffectiveCwdSafeForWorkspaceAuto(effectiveCwd, workspaceRoot)) {
    return {
      safeWorkspaceAuto: false,
      writesFiles,
      dangerous: false,
      reason: `${lowerBin} invoked outside workspace/tmp requires approval.`
    };
  }

  return {
    safeWorkspaceAuto: true,
    writesFiles,
    dangerous: false,
    reason: `Workspace-scoped ${lowerBin} fetch command.`
  };
}

function classifyWorkspaceFileCreationSegment(
  lowerBin: string,
  restArgs: readonly string[],
  effectiveCwd: string | undefined,
  cwdOutsideAllowed: boolean,
  workspaceRoot: string | undefined,
  safeLoopVars?: ReadonlySet<string>
): { safeWorkspaceAuto: boolean; reason: string } {
  if (cwdOutsideAllowed || !isEffectiveCwdSafeForWorkspaceAuto(effectiveCwd, workspaceRoot)) {
    return {
      safeWorkspaceAuto: false,
      reason: `${lowerBin} outside workspace/tmp requires approval.`
    };
  }

  const pathArgs: string[] = [];
  let afterDoubleDash = false;
  for (let i = 0; i < restArgs.length; i += 1) {
    const arg = restArgs[i]!;
    if (!afterDoubleDash && arg === '--') {
      afterDoubleDash = true;
      continue;
    }
    if (!afterDoubleDash && arg.startsWith('-')) {
      // Flags taking a non-path value (`mkdir -m 755`, `touch -t 202601010000`, `touch -d ...`)
      if (
        (lowerBin === 'mkdir' && (arg === '-m' || arg === '--mode')) ||
        (lowerBin === 'touch' && (arg === '-t' || arg === '-d' || arg === '--date')) ||
        ((lowerBin === 'cp' || lowerBin === 'mv') && (arg === '-S' || arg === '--suffix'))
      ) {
        i += 1;
        continue;
      }
      // Flags taking a target directory path (`cp -t dir`, `mv -t dir`, `touch -r ref`)
      if (arg === '-t' || arg === '--target-directory' || (lowerBin === 'touch' && arg === '-r')) {
        const nextPath = restArgs[i + 1];
        if (!nextPath) {
          return { safeWorkspaceAuto: false, reason: `${lowerBin} missing path argument.` };
        }
        pathArgs.push(nextPath);
        i += 1;
        continue;
      }
      if (arg.startsWith('--target-directory=')) {
        pathArgs.push(arg.slice('--target-directory='.length));
        continue;
      }
      continue;
    }
    pathArgs.push(arg);
  }

  if (pathArgs.length === 0) {
    return {
      safeWorkspaceAuto: false,
      reason: `${lowerBin} without explicit path arguments requires approval.`
    };
  }

  for (const target of pathArgs) {
    if (!isPathWithinWorkspaceOrTemp(target, effectiveCwd, workspaceRoot, safeLoopVars)) {
      return {
        safeWorkspaceAuto: false,
        reason: `${lowerBin} target "${target}" resolves outside workspace/tmp.`
      };
    }
  }

  return {
    safeWorkspaceAuto: true,
    reason: `Workspace-scoped ${lowerBin} operation inside workspace/tmp.`
  };
}

function isBlockedPackageManagerCommand(lowerBin: string, restArgs: readonly string[]): string | null {
  if (!PACKAGE_MANAGER_BINARIES.has(lowerBin)) {
    return null;
  }

  const firstSub = restArgs.find((arg) => !arg.startsWith('-'))?.toLowerCase();
  if (firstSub && PACKAGE_MANAGER_BLOCKED_SUBCOMMANDS.has(firstSub)) {
    return `${lowerBin} ${firstSub} publishes or mutates remote registry state.`;
  }

  if (lowerBin === 'yarn' && firstSub === 'global') {
    return 'yarn global mutates system-wide packages.';
  }

  // Global installs (`npm i -g`, `npm install --global`, `pnpm add -g`, `bun add -g`, etc.)
  const hasGlobalFlag = restArgs.some(
    (arg) => arg === '-g' || arg === '--global' || arg === '--location=global'
  );
  if (hasGlobalFlag) {
    return `${lowerBin} with -g/--global mutates global host packages.`;
  }

  return null;
}

/**
 * Evaluates BSD (`sed -i '' expr file`) and GNU (`sed -i expr file`, `sed -i.bak -e expr file`)
 * in-place `sed` invocations for strict workspace/tmp containment.
 * Requires an explicit `workspaceRoot` (or explicit `/tmp` target) and at least one target file,
 * with every target file and `-f` script file resolving inside `workspaceRoot` or `/tmp`.
 */
function classifyInPlaceSedSegment(
  restArgs: readonly string[],
  effectiveCwd: string | undefined,
  cwdOutsideAllowed: boolean,
  workspaceRoot: string | undefined,
  safeLoopVars?: ReadonlySet<string>
): { safeWorkspaceAuto: boolean; dangerous: boolean; reason: string } {
  if (cwdOutsideAllowed || !isEffectiveCwdSafeForWorkspaceAuto(effectiveCwd, workspaceRoot)) {
    return {
      safeWorkspaceAuto: false,
      dangerous: true,
      reason: 'sed -i invoked outside workspace/tmp modifies files in place.'
    };
  }

  let hasExplicitScript = false;
  const scriptFiles: string[] = [];
  const positionals: string[] = [];
  let afterDoubleDash = false;

  for (let i = 0; i < restArgs.length; i += 1) {
    const arg = restArgs[i]!;
    if (!afterDoubleDash && arg === '--') {
      afterDoubleDash = true;
      continue;
    }
    if (!afterDoubleDash && arg.startsWith('-') && arg.length > 1) {
      if (arg === '-i' || /^-[a-zA-Z]*i$/.test(arg)) {
        // BSD `sed -i '' expr file` or `sed -i .bak expr file`: consume separate backup suffix
        // only when next arg is empty string `''` or a short extension token (e.g. `.bak`),
        // leaving GNU `sed -i 's/a/b/' file` script intact.
        const nextArg = restArgs[i + 1];
        if (
          nextArg !== undefined &&
          (nextArg === '' || (/^\.[A-Za-z0-9_-]{1,12}$/.test(nextArg) && !nextArg.includes('/')))
        ) {
          i += 1;
        }
        continue;
      }
      if (arg.startsWith('-i') || arg === '--in-place' || arg.startsWith('--in-place=')) {
        continue;
      }
      if (arg === '-e' || arg === '--expression') {
        hasExplicitScript = true;
        i += 1;
        continue;
      }
      if (arg.startsWith('-e') || arg.startsWith('--expression=')) {
        hasExplicitScript = true;
        continue;
      }
      if (arg === '-f' || arg === '--file') {
        hasExplicitScript = true;
        const sf = restArgs[i + 1];
        if (!sf) {
          return {
            safeWorkspaceAuto: false,
            dangerous: true,
            reason: 'sed -i -f missing script file path.'
          };
        }
        scriptFiles.push(sf);
        i += 1;
        continue;
      }
      if (arg.startsWith('--file=')) {
        hasExplicitScript = true;
        scriptFiles.push(arg.slice('--file='.length));
        continue;
      }
      continue;
    }
    positionals.push(arg);
  }

  const targetFiles = hasExplicitScript ? positionals : positionals.slice(1);
  if (targetFiles.length === 0) {
    return {
      safeWorkspaceAuto: false,
      dangerous: true,
      reason: 'sed -i without explicit target files modifies files in place.'
    };
  }

  const hasKnownContainmentAnchor =
    (workspaceRoot !== undefined && workspaceRoot.trim().length > 0) ||
    (effectiveCwd !== undefined && isAbsolutePathInWorkspaceOrTemp(effectiveCwd, workspaceRoot));

  const allContained = [...targetFiles, ...scriptFiles].every((filePath) => {
    if (!hasKnownContainmentAnchor && !path.isAbsolute(filePath)) {
      // Without an active workspaceRoot/tmp cwd, treat bare relative `sed -i` as uncontained.
      return false;
    }
    return isPathWithinWorkspaceOrTemp(filePath, effectiveCwd, workspaceRoot, safeLoopVars);
  });

  if (!allContained) {
    return {
      safeWorkspaceAuto: false,
      dangerous: true,
      reason: 'sed -i modifies files outside workspace/tmp.'
    };
  }

  return {
    safeWorkspaceAuto: true,
    dangerous: false,
    reason: 'Workspace-scoped sed -i in-place edit inside workspace/tmp.'
  };
}

const COMPOUND_LEADING_KEYWORDS: ReadonlySet<string> = new Set([
  'do',
  'then',
  'else',
  'elif',
  'if',
  'while',
  'until'
]);

const BARE_CONTROL_FLOW_KEYWORDS: ReadonlySet<string> = new Set([
  'do',
  'then',
  'else',
  'done',
  'fi'
]);

function isSafeForLoopWord(
  word: string,
  effectiveCwd: string | undefined,
  workspaceRoot: string | undefined,
  safeLoopVars?: ReadonlySet<string>
): boolean {
  if (!word || word.includes('..') || word.startsWith('~') || word.startsWith('$HOME') || word.startsWith('${HOME}')) {
    return false;
  }
  if (!word.includes('/') && !word.includes('\\') && !word.includes('$')) {
    // Simple scalar token (e.g. `02`, `03`, `04`, `foo.txt`)
    return true;
  }
  return isPathWithinWorkspaceOrTemp(word, effectiveCwd, workspaceRoot, safeLoopVars);
}

interface SegmentClassification {
  safeReadOnly: boolean;
  safeWorkspaceAuto: boolean;
  writesWorkspaceFiles: boolean;
  dangerous: boolean;
  reason: string;
  prefix?: string;
  nextCwd?: string;
  nextCwdOutsideAllowed?: boolean;
  declaredSafeLoopVar?: string;
}

function hasKnownContainmentAnchor(
  effectiveCwd: string | undefined,
  workspaceRoot: string | undefined
): boolean {
  return (
    (workspaceRoot !== undefined && workspaceRoot.trim().length > 0) ||
    (effectiveCwd !== undefined && isAbsolutePathInWorkspaceOrTemp(effectiveCwd, workspaceRoot))
  );
}

function isProtectedRootPath(absPath: string, workspaceRoot?: string): boolean {
  const resolved = path.resolve(absPath);
  if (resolved === path.parse(resolved).root || resolved === '/') {
    return true;
  }
  if (workspaceRoot && workspaceRoot.trim().length > 0 && resolved === path.resolve(workspaceRoot)) {
    return true;
  }
  for (const tmpRoot of getAllowedTempRoots()) {
    if (resolved === path.resolve(tmpRoot)) {
      return true;
    }
  }
  return false;
}

function isStrictWorkspaceOrTempTarget(
  rawPath: string,
  effectiveCwd: string | undefined,
  cwdOutsideAllowed: boolean,
  workspaceRoot: string | undefined,
  safeLoopVars?: ReadonlySet<string>,
  options?: { disallowRootItself?: boolean }
): boolean {
  const trimmed = rawPath.trim();
  if (!trimmed) {
    return false;
  }
  if (trimmed === '/dev/null') {
    return !options?.disallowRootItself;
  }
  if (
    trimmed === '~' ||
    trimmed.startsWith('~/') ||
    trimmed.startsWith('~\\') ||
    trimmed.startsWith('$HOME') ||
    trimmed.startsWith('${HOME}')
  ) {
    return false;
  }

  const isExplicitTempVar =
    trimmed === '$TMPDIR' ||
    trimmed === '${TMPDIR}' ||
    trimmed.startsWith('$TMPDIR/') ||
    trimmed.startsWith('${TMPDIR}/');

  if (path.isAbsolute(trimmed) || isExplicitTempVar) {
    if (!isPathWithinWorkspaceOrTemp(trimmed, effectiveCwd, workspaceRoot, safeLoopVars)) {
      return false;
    }
    if (options?.disallowRootItself) {
      if (trimmed === '$TMPDIR' || trimmed === '${TMPDIR}') {
        return false;
      }
      if (path.isAbsolute(trimmed) && isProtectedRootPath(trimmed, workspaceRoot)) {
        return false;
      }
    }
    return true;
  }

  // Relative path: require safe CWD AND a known containment anchor (workspaceRoot or /tmp cwd).
  if (cwdOutsideAllowed || !hasKnownContainmentAnchor(effectiveCwd, workspaceRoot)) {
    return false;
  }
  if (!isPathWithinWorkspaceOrTemp(trimmed, effectiveCwd, workspaceRoot, safeLoopVars)) {
    return false;
  }
  if (options?.disallowRootItself && !trimmed.includes('$')) {
    const baseDir =
      effectiveCwd ??
      (workspaceRoot && workspaceRoot.trim().length > 0 ? path.resolve(workspaceRoot) : undefined);
    if (baseDir !== undefined && isProtectedRootPath(path.resolve(baseDir, trimmed), workspaceRoot)) {
      return false;
    }
  }
  return true;
}

function classifyStrictFileMutationSegment(
  lowerBin: 'rm' | 'rmdir' | 'unlink' | 'truncate' | 'chmod' | 'ln' | 'tee',
  restArgs: readonly string[],
  effectiveCwd: string | undefined,
  cwdOutsideAllowed: boolean,
  workspaceRoot: string | undefined,
  safeLoopVars?: ReadonlySet<string>
): { safeWorkspaceAuto: boolean; writesFiles: boolean; dangerous: boolean; reason: string } {
  const disallowRootItself = lowerBin === 'rm' || lowerBin === 'rmdir' || lowerBin === 'unlink';
  const targetPaths: string[] = [];
  let afterDoubleDash = false;

  if (lowerBin === 'chmod') {
    let sawMode = false;
    let sawReference = false;
    const chmodKnownFlags = new Set([
      '-R',
      '-v',
      '-f',
      '-c',
      '-h',
      '-H',
      '-L',
      '-P',
      '--recursive',
      '--changes',
      '--silent',
      '--quiet',
      '--verbose',
      '--no-preserve-root',
      '--preserve-root'
    ]);
    for (let i = 0; i < restArgs.length; i += 1) {
      const arg = restArgs[i]!;
      if (!afterDoubleDash && arg === '--') {
        afterDoubleDash = true;
        continue;
      }
      if (!afterDoubleDash && !sawMode) {
        if (arg === '--reference') {
          sawReference = true;
          i += 1;
          continue;
        }
        if (arg.startsWith('--reference=')) {
          sawReference = true;
          continue;
        }
        if (chmodKnownFlags.has(arg) || /^-[RvfchHLP]+$/.test(arg)) {
          continue;
        }
        if (!sawReference) {
          sawMode = true;
          continue;
        }
      }
      targetPaths.push(arg);
    }
  } else if (lowerBin === 'truncate') {
    for (let i = 0; i < restArgs.length; i += 1) {
      const arg = restArgs[i]!;
      if (!afterDoubleDash && arg === '--') {
        afterDoubleDash = true;
        continue;
      }
      if (!afterDoubleDash && arg.startsWith('-')) {
        if (arg === '-s' || arg === '--size' || arg === '-r' || arg === '--reference') {
          i += 1;
        }
        continue;
      }
      targetPaths.push(arg);
    }
  } else if (lowerBin === 'ln') {
    let explicitTargetDir: string | undefined;
    const positionals: string[] = [];
    for (let i = 0; i < restArgs.length; i += 1) {
      const arg = restArgs[i]!;
      if (!afterDoubleDash && arg === '--') {
        afterDoubleDash = true;
        continue;
      }
      if (!afterDoubleDash && arg.startsWith('-')) {
        if (arg === '-t' || arg === '--target-directory') {
          explicitTargetDir = restArgs[i + 1] ?? '';
          i += 1;
          continue;
        }
        if (arg.startsWith('--target-directory=')) {
          explicitTargetDir = arg.slice('--target-directory='.length);
          continue;
        }
        if (arg === '-S' || arg === '--suffix') {
          i += 1;
        }
        continue;
      }
      positionals.push(arg);
    }
    if (explicitTargetDir !== undefined) {
      targetPaths.push(explicitTargetDir);
    } else if (positionals.length >= 2) {
      targetPaths.push(positionals[positionals.length - 1]!);
    } else if (positionals.length === 1) {
      if (cwdOutsideAllowed || !hasKnownContainmentAnchor(effectiveCwd, workspaceRoot)) {
        return {
          safeWorkspaceAuto: false,
          writesFiles: true,
          dangerous: false,
          reason: 'ln creating link in uncontained CWD requires approval.'
        };
      }
      return {
        safeWorkspaceAuto: true,
        writesFiles: true,
        dangerous: false,
        reason: 'Workspace-scoped ln inside workspace/tmp.'
      };
    }
  } else if (lowerBin === 'tee') {
    for (let i = 0; i < restArgs.length; i += 1) {
      const arg = restArgs[i]!;
      if (!afterDoubleDash && arg === '--') {
        afterDoubleDash = true;
        continue;
      }
      if (!afterDoubleDash && arg.startsWith('-') && arg.length > 1) {
        continue;
      }
      if (arg !== '-') {
        targetPaths.push(arg);
      }
    }
    if (targetPaths.length === 0) {
      return {
        safeWorkspaceAuto: !cwdOutsideAllowed,
        writesFiles: false,
        dangerous: false,
        reason: 'tee writing only to stdout.'
      };
    }
  } else {
    // rm / rmdir / unlink
    for (let i = 0; i < restArgs.length; i += 1) {
      const arg = restArgs[i]!;
      if (!afterDoubleDash && arg === '--') {
        afterDoubleDash = true;
        continue;
      }
      if (!afterDoubleDash && arg.startsWith('-')) {
        continue;
      }
      targetPaths.push(arg);
    }
  }

  if (targetPaths.length === 0) {
    return {
      safeWorkspaceAuto: false,
      writesFiles: true,
      dangerous: disallowRootItself,
      reason: `${lowerBin} without explicit target paths requires approval.`
    };
  }

  for (const target of targetPaths) {
    if (
      !isStrictWorkspaceOrTempTarget(
        target,
        effectiveCwd,
        cwdOutsideAllowed,
        workspaceRoot,
        safeLoopVars,
        { disallowRootItself }
      )
    ) {
      return {
        safeWorkspaceAuto: false,
        writesFiles: true,
        dangerous: disallowRootItself,
        reason: `${lowerBin} target "${target}" resolves outside workspace/tmp.`
      };
    }
  }

  return {
    safeWorkspaceAuto: true,
    writesFiles: true,
    dangerous: false,
    reason: `Workspace-scoped ${lowerBin} strictly inside workspace/tmp.`
  };
}

function isRemoteHostSpec(token: string): boolean {
  if (/^(?:rsync|ssh):\/\//i.test(token)) {
    return true;
  }
  // Windows drive letter (not a remote host)
  if (/^[A-Za-z]:[\\/]/.test(token)) {
    return false;
  }
  // `user@host:path`, `[::1]:path`, or `host:path` (no leading `/` or `.` or `~` before `:`)
  return /^[^/\s.~$][^/\s]*:/.test(token);
}

function classifyScpOrRsyncSegment(
  lowerBin: 'scp' | 'rsync',
  restArgs: readonly string[],
  effectiveCwd: string | undefined,
  cwdOutsideAllowed: boolean,
  workspaceRoot: string | undefined,
  safeLoopVars?: ReadonlySet<string>
): { safeWorkspaceAuto: boolean; writesFiles: boolean; dangerous: boolean; reason: string } {
  const scpValueFlags = new Set(['-c', '-F', '-i', '-J', '-l', '-o', '-P', '-S', '-D']);
  const rsyncValueFlags = new Set([
    '-e',
    '--rsh',
    '--exclude',
    '--include',
    '--exclude-from',
    '--include-from',
    '--filter',
    '-f',
    '--bwlimit',
    '--port',
    '--chmod',
    '--chown',
    '--compare-dest',
    '--copy-dest',
    '--link-dest',
    '--backup-dir',
    '--suffix',
    '--temp-dir',
    '-T',
    '--timeout',
    '--contimeout',
    '--max-size',
    '--min-size',
    '--modify-window',
    '--out-format',
    '--log-file',
    '--password-file',
    '--rsync-path',
    '--address',
    '--sockopts',
    '--block-size',
    '--compress-level',
    '--skip-compress',
    '-M'
  ]);
  const valueFlags = lowerBin === 'scp' ? scpValueFlags : rsyncValueFlags;

  const localPaths: string[] = [];
  let afterDoubleDash = false;
  for (let i = 0; i < restArgs.length; i += 1) {
    const arg = restArgs[i]!;
    if (!afterDoubleDash && arg === '--') {
      afterDoubleDash = true;
      continue;
    }
    if (!afterDoubleDash && arg.startsWith('-')) {
      if (valueFlags.has(arg)) {
        i += 1;
      }
      continue;
    }
    if (!isRemoteHostSpec(arg)) {
      localPaths.push(arg);
    }
  }

  for (const localPath of localPaths) {
    if (
      !isStrictWorkspaceOrTempTarget(
        localPath,
        effectiveCwd,
        cwdOutsideAllowed,
        workspaceRoot,
        safeLoopVars
      )
    ) {
      return {
        safeWorkspaceAuto: false,
        writesFiles: false,
        dangerous: true,
        reason: `${lowerBin} local path "${localPath}" resolves outside workspace/tmp.`
      };
    }
  }

  return {
    safeWorkspaceAuto: true,
    writesFiles: false,
    dangerous: false,
    reason: `Workspace-scoped remote transfer (${lowerBin}).`
  };
}

function classifyTarSegment(
  restArgs: readonly string[],
  effectiveCwd: string | undefined,
  cwdOutsideAllowed: boolean,
  workspaceRoot: string | undefined,
  safeLoopVars?: ReadonlySet<string>
): { safeWorkspaceAuto: boolean; writesFiles: boolean; dangerous: boolean; reason: string } {
  let isCreate = false;
  let isExtract = false;
  let archiveFile: string | undefined;
  let targetDir: string | undefined;

  for (let i = 0; i < restArgs.length; i += 1) {
    const arg = restArgs[i]!;
    if (arg === '--') {
      break;
    }
    if (i === 0 && !arg.startsWith('-') && /^[A-Za-z]+$/.test(arg)) {
      // BSD-style bundled option cluster (e.g. `tar czf - .`, `tar xzf archive.tar.gz`)
      if (arg.includes('c')) isCreate = true;
      if (arg.includes('x')) isExtract = true;
      if (arg.includes('f')) {
        archiveFile = restArgs[i + 1];
        i += 1;
      }
      continue;
    }
    if (arg === '-c' || arg === '--create') {
      isCreate = true;
      continue;
    }
    if (arg === '-x' || arg === '--extract' || arg === '--get') {
      isExtract = true;
      continue;
    }
    if (arg === '-f' || arg === '--file') {
      archiveFile = restArgs[i + 1];
      i += 1;
      continue;
    }
    if (arg.startsWith('--file=')) {
      archiveFile = arg.slice('--file='.length);
      continue;
    }
    if (arg === '-C' || arg === '--directory') {
      targetDir = restArgs[i + 1];
      i += 1;
      continue;
    }
    if (arg.startsWith('--directory=')) {
      targetDir = arg.slice('--directory='.length);
      continue;
    }
    if (arg.startsWith('-') && !arg.startsWith('--')) {
      if (arg.includes('c')) isCreate = true;
      if (arg.includes('x')) isExtract = true;
      if (arg.endsWith('f')) {
        archiveFile = restArgs[i + 1];
        i += 1;
      }
    }
  }

  if (
    targetDir !== undefined &&
    !isStrictWorkspaceOrTempTarget(targetDir, effectiveCwd, cwdOutsideAllowed, workspaceRoot, safeLoopVars)
  ) {
    return {
      safeWorkspaceAuto: false,
      writesFiles: isExtract,
      dangerous: false,
      reason: `tar -C target "${targetDir}" resolves outside workspace/tmp.`
    };
  }

  if (
    isCreate &&
    archiveFile !== undefined &&
    archiveFile !== '-' &&
    !isStrictWorkspaceOrTempTarget(archiveFile, effectiveCwd, cwdOutsideAllowed, workspaceRoot, safeLoopVars)
  ) {
    return {
      safeWorkspaceAuto: false,
      writesFiles: true,
      dangerous: false,
      reason: `tar output archive "${archiveFile}" resolves outside workspace/tmp.`
    };
  }

  if (isExtract && targetDir === undefined && cwdOutsideAllowed) {
    return {
      safeWorkspaceAuto: false,
      writesFiles: true,
      dangerous: false,
      reason: 'tar extract outside workspace/tmp requires approval.'
    };
  }

  if (cwdOutsideAllowed && !targetDir && !(archiveFile && isPathWithinWorkspaceOrTemp(archiveFile, effectiveCwd, workspaceRoot, safeLoopVars))) {
    return {
      safeWorkspaceAuto: false,
      writesFiles: isCreate || isExtract,
      dangerous: false,
      reason: 'tar invoked outside workspace/tmp requires approval.'
    };
  }

  const writesLocalFiles = isExtract || (isCreate && archiveFile !== undefined && archiveFile !== '-');
  return {
    safeWorkspaceAuto: true,
    writesFiles: writesLocalFiles,
    dangerous: false,
    reason: 'Workspace-scoped tar archive command.'
  };
}

function classifySingleSegment(
  rawSegment: string,
  context?: {
    effectiveCwd?: string;
    cwdOutsideAllowed?: boolean;
    workspaceRoot?: string;
    safeLoopVars?: ReadonlySet<string>;
    depth?: number;
  }
): SegmentClassification {
  const effectiveCwd = context?.effectiveCwd;
  const cwdOutsideAllowed = context?.cwdOutsideAllowed ?? false;
  const workspaceRoot = context?.workspaceRoot;
  const safeLoopVars = context?.safeLoopVars;
  const depth = context?.depth ?? 0;

  const redir = stripSafeRedirectionsAndInspect(rawSegment);
  const tokens = tokenizeSegment(redir.cleaned);

  // Strip leading POSIX compound control-flow keywords (`do`, `then`, `else`, `elif`, `if`, `while`, `until`)
  let idx = 0;
  if (tokens.length === 1 && BARE_CONTROL_FLOW_KEYWORDS.has(tokens[0]!.toLowerCase())) {
    const keyword = tokens[0]!.toLowerCase();
    const redirAllowed =
      !redir.hasHeredocOrMalformedRedirection &&
      redir.outputRedirectionTargets.every((t) =>
        isPathWithinWorkspaceOrTemp(t, effectiveCwd, workspaceRoot, safeLoopVars)
      );
    return {
      safeReadOnly: !redir.hasUnsafeRedirection,
      safeWorkspaceAuto: !redir.hasUnsafeRedirection || redirAllowed,
      writesWorkspaceFiles: redir.outputRedirectionTargets.length > 0,
      dangerous: false,
      reason: redir.hasUnsafeRedirection
        ? redirAllowed
          ? `Control-flow closer "${keyword}" redirected inside workspace/tmp.`
          : 'Output redirection targets outside workspace/tmp.'
        : `POSIX control-flow keyword "${keyword}".`,
      prefix: keyword
    };
  }

  while (
    idx < tokens.length &&
    COMPOUND_LEADING_KEYWORDS.has(tokens[idx]!.toLowerCase()) &&
    idx + 1 < tokens.length
  ) {
    idx += 1;
  }

  // Handle pure `for <ident> in <words...>` header
  if (tokens[idx]?.toLowerCase() === 'for') {
    const loopVar = tokens[idx + 1];
    const validIdent = loopVar !== undefined && /^[A-Za-z_][A-Za-z0-9_]*$/.test(loopVar);
    const hasValidIn = tokens.length === idx + 2 || tokens[idx + 2]?.toLowerCase() === 'in';
    const redirAllowed =
      !redir.hasHeredocOrMalformedRedirection &&
      redir.outputRedirectionTargets.every((t) =>
        isPathWithinWorkspaceOrTemp(t, effectiveCwd, workspaceRoot, safeLoopVars)
      );
    if (validIdent && hasValidIn) {
      const loopWords = tokens.slice(idx + 3);
      const allWordsSafe =
        !cwdOutsideAllowed &&
        loopWords.length > 0 &&
        loopWords.every((w) => isSafeForLoopWord(w, effectiveCwd, workspaceRoot, safeLoopVars));
      return {
        safeReadOnly: !redir.hasUnsafeRedirection,
        safeWorkspaceAuto: !redir.hasUnsafeRedirection || redirAllowed,
        writesWorkspaceFiles: redir.outputRedirectionTargets.length > 0,
        dangerous: false,
        reason: `POSIX for-loop header (${loopVar}).`,
        prefix: 'for',
        ...(allWordsSafe ? { declaredSafeLoopVar: loopVar } : {})
      };
    }
    return {
      safeReadOnly: false,
      safeWorkspaceAuto: false,
      writesWorkspaceFiles: redir.outputRedirectionTargets.length > 0,
      dangerous: false,
      reason: 'Malformed or non-standard for-loop header.',
      prefix: 'for'
    };
  }

  const prefix = extractCommandPrefixFromTokens(tokens.slice(idx));

  // Strip leading simple KEY=value env assignments
  const assignStartIdx = idx;
  while (idx < tokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[idx]!)) {
    idx += 1;
  }

  // Pure variable assignment segment (e.g. `TS=$(date +%s)` or `FOO=bar`)
  if (idx > assignStartIdx && idx === tokens.length) {
    const redirAllowed =
      !redir.hasHeredocOrMalformedRedirection &&
      redir.outputRedirectionTargets.every((t) =>
        isPathWithinWorkspaceOrTemp(t, effectiveCwd, workspaceRoot, safeLoopVars)
      );
    let declaredSafeVar: string | undefined;
    if (idx === assignStartIdx + 1) {
      const assignTok = tokens[assignStartIdx]!;
      const eqIdx = assignTok.indexOf('=');
      if (eqIdx > 0) {
        const varName = assignTok.slice(0, eqIdx);
        const rhs = assignTok.slice(eqIdx + 1);
        const isSafeScalar =
          rhs.length > 0 &&
          !rhs.includes('/') &&
          !rhs.includes('\\') &&
          !rhs.includes('..') &&
          !rhs.includes('~') &&
          !rhs.includes('$');
        const isSafeTimestampOrIdSub =
          /^\$\(\s*(?:date|whoami|hostname|uname|git\s+rev-parse\s+--short)\b[^)]*\)$/.test(rhs);
        if (isSafeScalar || isSafeTimestampOrIdSub) {
          declaredSafeVar = varName;
        }
      }
    }
    return {
      safeReadOnly: false,
      safeWorkspaceAuto: !cwdOutsideAllowed && (!redir.hasUnsafeRedirection || redirAllowed),
      writesWorkspaceFiles: redir.outputRedirectionTargets.length > 0,
      dangerous: false,
      reason: 'Shell variable assignment.',
      ...(declaredSafeVar !== undefined ? { declaredSafeLoopVar: declaredSafeVar } : {})
    };
  }

  // Unwrap `env [KEY=value ...] <cmd>` and `nohup <cmd>` wrappers cleanly
  while (idx < tokens.length) {
    const wrapper = tokens[idx]?.toLowerCase();
    if (wrapper === 'env') {
      const afterEnv = tokens.slice(idx + 1);
      const nonAssignIdx = afterEnv.findIndex(
        (t) => !t.startsWith('-') && !/^[A-Za-z_][A-Za-z0-9_]*=/.test(t)
      );
      if (nonAssignIdx === -1) {
        // Bare `env` / `env -0` prints environment -> read-only
        const redirAllowed =
          !redir.hasHeredocOrMalformedRedirection &&
          redir.outputRedirectionTargets.every((t) =>
            isPathWithinWorkspaceOrTemp(t, effectiveCwd, workspaceRoot, safeLoopVars)
          );
        return {
          safeReadOnly: !redir.hasUnsafeRedirection,
          safeWorkspaceAuto: !redir.hasUnsafeRedirection || redirAllowed,
          writesWorkspaceFiles: redir.outputRedirectionTargets.length > 0,
          dangerous: false,
          reason: redir.hasUnsafeRedirection
            ? redirAllowed
              ? 'Read-only env command redirected into workspace/tmp.'
              : 'Output redirection targets outside workspace/tmp.'
            : 'Read-only env inspection.',
          prefix: 'env'
        };
      }
      idx += 1 + nonAssignIdx;
      continue;
    }
    if (wrapper === 'nohup' && idx + 1 < tokens.length) {
      idx += 1;
      continue;
    }
    break;
  }

  const bin = tokens[idx];
  if (!bin) {
    return {
      safeReadOnly: false,
      safeWorkspaceAuto: false,
      writesWorkspaceFiles: redir.outputRedirectionTargets.length > 0,
      dangerous: false,
      reason: 'Empty or variable-only command segment.'
    };
  }

  const lowerBin = bin.toLowerCase();
  // Normalize absolute binary paths (e.g. `/usr/bin/sudo`, `/bin/rm`) to their basename for redline checks.
  const effectiveBin = lowerBin.startsWith('/') ? path.posix.basename(lowerBin) : lowerBin;
  const restArgs = tokens.slice(idx + 1);
  const effectivePrefix = extractCommandPrefixFromTokens(tokens.slice(idx)) ?? prefix;

  const redirectionsAllInWorkspace =
    !redir.hasHeredocOrMalformedRedirection &&
    redir.outputRedirectionTargets.every((t) =>
      isPathWithinWorkspaceOrTemp(t, effectiveCwd, workspaceRoot, safeLoopVars)
    );

  // Helper to apply redirection containment consistently on top of a base classification.
  const finalizeWithRedirections = (base: {
    safeReadOnly: boolean;
    safeWorkspaceAuto: boolean;
    writesWorkspaceFiles?: boolean;
    dangerous: boolean;
    reason: string;
    prefix?: string;
    nextCwd?: string;
    nextCwdOutsideAllowed?: boolean;
  }): SegmentClassification => {
    const resolvedPrefix = base.prefix ?? effectivePrefix;
    if (!redir.hasUnsafeRedirection) {
      return {
        safeReadOnly: base.safeReadOnly,
        safeWorkspaceAuto: base.safeWorkspaceAuto,
        writesWorkspaceFiles: base.writesWorkspaceFiles ?? false,
        dangerous: base.dangerous,
        reason: base.reason,
        ...(resolvedPrefix !== undefined ? { prefix: resolvedPrefix } : {}),
        ...(base.nextCwd !== undefined ? { nextCwd: base.nextCwd } : {}),
        ...(base.nextCwdOutsideAllowed !== undefined
          ? { nextCwdOutsideAllowed: base.nextCwdOutsideAllowed }
          : {})
      };
    }

    if (base.dangerous || !base.safeWorkspaceAuto || !redirectionsAllInWorkspace) {
      return {
        safeReadOnly: false,
        safeWorkspaceAuto: false,
        writesWorkspaceFiles: true,
        dangerous: base.dangerous,
        reason: !redirectionsAllInWorkspace
          ? 'Contains heredoc or output redirection outside workspace/tmp.'
          : base.reason,
        ...(resolvedPrefix !== undefined ? { prefix: resolvedPrefix } : {})
      };
    }

    return {
      safeReadOnly: false,
      safeWorkspaceAuto: true,
      writesWorkspaceFiles: true,
      dangerous: false,
      reason: 'Command output redirected safely inside workspace/tmp.',
      ...(resolvedPrefix !== undefined ? { prefix: resolvedPrefix } : {})
    };
  };

  // Redline 2: Host privilege escalation & OS service/power control ALWAYS require explicit approval.
  if (HOST_PRIVILEGE_OR_OS_CONTROL_BINARIES.has(effectiveBin)) {
    return finalizeWithRedirections({
      safeReadOnly: false,
      safeWorkspaceAuto: false,
      dangerous: true,
      reason: `Host privilege or OS control command "${effectiveBin}" requires explicit approval.`
    });
  }

  // Redline 3 (Host package managers): local apt/yum/dnf/pacman & mutating brew require explicit approval.
  if (LOCAL_HOST_PACKAGE_MANAGER_BINARIES.has(effectiveBin)) {
    return finalizeWithRedirections({
      safeReadOnly: false,
      safeWorkspaceAuto: false,
      dangerous: false,
      reason: `Local host package manager "${effectiveBin}" requires explicit approval.`
    });
  }

  if (effectiveBin === 'brew') {
    const brewSub = restArgs.find((a) => !a.startsWith('-') || a === '--version' || a === '-v' || a === '--prefix' || a === '--cellar' || a === '--repository')?.toLowerCase();
    const isReadOnlyBrew = brewSub !== undefined && BREW_READONLY_SUBCOMMANDS.has(brewSub);
    return finalizeWithRedirections({
      safeReadOnly: isReadOnlyBrew,
      safeWorkspaceAuto: isReadOnlyBrew,
      dangerous: false,
      reason: isReadOnlyBrew
        ? `Read-only brew ${brewSub} inspection.`
        : `Local Homebrew mutation ("${brewSub ? `brew ${brewSub}` : 'brew'}") requires explicit approval.`
    });
  }

  if (effectiveBin === 'eval' || effectiveBin === 'exec') {
    return finalizeWithRedirections({
      safeReadOnly: false,
      safeWorkspaceAuto: false,
      dangerous: true,
      reason: `Shell builtin "${effectiveBin}" requires explicit approval.`
    });
  }

  // Redline 3 (Strict file cleanup / mode / link / tee mutations): auto-allowed ONLY when every target
  // resolves strictly inside workspaceRoot or /tmp.
  if (
    effectiveBin === 'rm' ||
    effectiveBin === 'rmdir' ||
    effectiveBin === 'unlink' ||
    effectiveBin === 'truncate' ||
    effectiveBin === 'chmod' ||
    effectiveBin === 'ln' ||
    effectiveBin === 'tee'
  ) {
    const strictRes = classifyStrictFileMutationSegment(
      effectiveBin,
      restArgs,
      effectiveCwd,
      cwdOutsideAllowed,
      workspaceRoot,
      safeLoopVars
    );
    return finalizeWithRedirections({
      safeReadOnly: false,
      safeWorkspaceAuto: strictRes.safeWorkspaceAuto,
      writesWorkspaceFiles: strictRes.writesFiles,
      dangerous: strictRes.dangerous,
      reason: strictRes.reason
    });
  }

  // Remote dev transfer (`scp`, `rsync`): allow remote sync while ensuring all LOCAL paths
  // stay strictly inside workspaceRoot or /tmp (preventing exfiltration of ~/.ssh or /etc).
  if (effectiveBin === 'scp' || effectiveBin === 'rsync') {
    const transferRes = classifyScpOrRsyncSegment(
      effectiveBin,
      restArgs,
      effectiveCwd,
      cwdOutsideAllowed,
      workspaceRoot,
      safeLoopVars
    );
    return finalizeWithRedirections({
      safeReadOnly: false,
      safeWorkspaceAuto: transferRes.safeWorkspaceAuto,
      writesWorkspaceFiles: transferRes.writesFiles,
      dangerous: transferRes.dangerous,
      reason: transferRes.reason
    });
  }

  if (effectiveBin === 'ssh') {
    return finalizeWithRedirections({
      safeReadOnly: false,
      safeWorkspaceAuto: true,
      writesWorkspaceFiles: false,
      dangerous: false,
      reason: 'Remote SSH command execution.'
    });
  }

  if (effectiveBin === 'tar') {
    const tarRes = classifyTarSegment(
      restArgs,
      effectiveCwd,
      cwdOutsideAllowed,
      workspaceRoot,
      safeLoopVars
    );
    return finalizeWithRedirections({
      safeReadOnly: false,
      safeWorkspaceAuto: tarRes.safeWorkspaceAuto,
      writesWorkspaceFiles: tarRes.writesFiles,
      dangerous: tarRes.dangerous,
      reason: tarRes.reason
    });
  }

  if (effectiveBin === 'cd') {
    const cdResolution = resolveNextCwd(restArgs, effectiveCwd, workspaceRoot);
    return finalizeWithRedirections({
      safeReadOnly: true,
      safeWorkspaceAuto: true,
      dangerous: false,
      reason: 'Read-only directory change (cd).',
      prefix: 'cd',
      nextCwd: cdResolution.nextCwd,
      nextCwdOutsideAllowed: cdResolution.outsideKnownRoots
    });
  }

  if (PURE_READONLY_COMMANDS.has(effectiveBin)) {
    return finalizeWithRedirections({
      safeReadOnly: true,
      safeWorkspaceAuto: true,
      dangerous: false,
      reason: `Read-only command "${effectiveBin}".`
    });
  }

  if (effectiveBin === 'sort') {
    let outputTarget: string | undefined;
    for (let i = 0; i < restArgs.length; i += 1) {
      const arg = restArgs[i]!;
      if (arg === '-o' || arg === '--output') {
        outputTarget = restArgs[i + 1] ?? '';
        break;
      }
      if (arg.startsWith('--output=')) {
        outputTarget = arg.slice('--output='.length);
        break;
      }
      if (arg.startsWith('-o') && arg.length > 2) {
        outputTarget = arg.slice(2);
        break;
      }
    }
    if (outputTarget !== undefined) {
      const safeTarget = isStrictWorkspaceOrTempTarget(
        outputTarget,
        effectiveCwd,
        cwdOutsideAllowed,
        workspaceRoot,
        safeLoopVars
      );
      return finalizeWithRedirections({
        safeReadOnly: false,
        safeWorkspaceAuto: safeTarget,
        writesWorkspaceFiles: true,
        dangerous: false,
        reason: safeTarget
          ? 'sort writing output inside workspace/tmp.'
          : 'sort with -o/--output writes files outside workspace/tmp.'
      });
    }
    return finalizeWithRedirections({
      safeReadOnly: true,
      safeWorkspaceAuto: true,
      dangerous: false,
      reason: 'Read-only sort command.'
    });
  }

  if (effectiveBin === 'find') {
    const hasMutatingFlag = restArgs.some((arg) => FIND_MUTATING_FLAGS.has(arg.toLowerCase()));
    if (!hasMutatingFlag) {
      return finalizeWithRedirections({
        safeReadOnly: true,
        safeWorkspaceAuto: true,
        dangerous: false,
        reason: 'Read-only find command.'
      });
    }

    // Collect search roots before the first predicate/flag
    const searchRoots: string[] = [];
    for (const arg of restArgs) {
      if (arg.startsWith('-') || arg === '(' || arg === '!' || arg === ',') {
        break;
      }
      searchRoots.push(arg);
    }
    if (searchRoots.length === 0) {
      searchRoots.push('.');
    }

    const allRootsContained = searchRoots.every((root) =>
      isStrictWorkspaceOrTempTarget(
        root,
        effectiveCwd,
        cwdOutsideAllowed,
        workspaceRoot,
        safeLoopVars
      )
    );
    if (!allRootsContained) {
      return finalizeWithRedirections({
        safeReadOnly: false,
        safeWorkspaceAuto: false,
        writesWorkspaceFiles: true,
        dangerous: true,
        reason: 'find with mutating flags targeting paths outside workspace/tmp requires approval.'
      });
    }

    // Validate `-fprint*` output paths and `-exec*` inner commands
    for (let i = 0; i < restArgs.length; i += 1) {
      const lowerArg = restArgs[i]!.toLowerCase();
      if (
        lowerArg === '-fprint' ||
        lowerArg === '-fprint0' ||
        lowerArg === '-fprintf' ||
        lowerArg === '-fls'
      ) {
        const outFile = restArgs[i + 1] ?? '';
        if (
          !isStrictWorkspaceOrTempTarget(
            outFile,
            effectiveCwd,
            cwdOutsideAllowed,
            workspaceRoot,
            safeLoopVars
          )
        ) {
          return finalizeWithRedirections({
            safeReadOnly: false,
            safeWorkspaceAuto: false,
            writesWorkspaceFiles: true,
            dangerous: true,
            reason: `find ${lowerArg} target "${outFile}" resolves outside workspace/tmp.`
          });
        }
        i += 1;
        continue;
      }
      if (
        lowerArg === '-exec' ||
        lowerArg === '-execdir' ||
        lowerArg === '-ok' ||
        lowerArg === '-okdir'
      ) {
        const execTokens: string[] = [];
        let j = i + 1;
        while (j < restArgs.length && restArgs[j] !== ';' && restArgs[j] !== '+') {
          const tok = restArgs[j]!;
          execTokens.push(tok === '{}' ? '__find_target__' : tok);
          j += 1;
        }
        if (execTokens.length === 0 || depth >= 3) {
          return finalizeWithRedirections({
            safeReadOnly: false,
            safeWorkspaceAuto: false,
            writesWorkspaceFiles: true,
            dangerous: true,
            reason: 'find -exec command requires explicit approval.'
          });
        }
        const innerCheck = classifyShellCommandSafetyInternal(execTokens.join(' '), {
          workspaceRoot,
          depth: depth + 1,
          effectiveCwd,
          cwdOutsideAllowed
        });
        if (!innerCheck.safeWorkspaceAuto || innerCheck.dangerous) {
          return finalizeWithRedirections({
            safeReadOnly: false,
            safeWorkspaceAuto: false,
            writesWorkspaceFiles: true,
            dangerous: innerCheck.dangerous,
            reason: innerCheck.reason
          });
        }
        i = j;
      }
    }

    return finalizeWithRedirections({
      safeReadOnly: false,
      safeWorkspaceAuto: true,
      writesWorkspaceFiles: true,
      dangerous: false,
      reason: 'Workspace-scoped find cleanup inside workspace/tmp.'
    });
  }

  if (effectiveBin === 'sed') {
    const inPlace = restArgs.some(
      (arg) =>
        arg === '-i' ||
        /^-[a-zA-Z]*i/.test(arg) ||
        arg === '--in-place' ||
        arg.startsWith('--in-place=')
    );
    if (inPlace) {
      const sedRes = classifyInPlaceSedSegment(
        restArgs,
        effectiveCwd,
        cwdOutsideAllowed,
        workspaceRoot,
        safeLoopVars
      );
      return finalizeWithRedirections({
        safeReadOnly: false,
        safeWorkspaceAuto: sedRes.safeWorkspaceAuto,
        writesWorkspaceFiles: true,
        dangerous: sedRes.dangerous,
        reason: sedRes.reason
      });
    }
    return finalizeWithRedirections({
      safeReadOnly: true,
      safeWorkspaceAuto: true,
      dangerous: false,
      reason: 'Read-only sed stream inspection.'
    });
  }

  if (effectiveBin === 'awk') {
    const readOnlyAwk = isAwkScriptReadOnly(restArgs);
    return finalizeWithRedirections({
      safeReadOnly: readOnlyAwk,
      safeWorkspaceAuto: readOnlyAwk || !cwdOutsideAllowed,
      writesWorkspaceFiles: !readOnlyAwk,
      dangerous: false,
      reason: readOnlyAwk
        ? 'Read-only awk text inspection.'
        : cwdOutsideAllowed
          ? 'awk invoked outside workspace/tmp requires approval.'
          : 'Workspace-scoped awk processing.'
    });
  }

  if (effectiveBin === 'git') {
    let subIdx = 0;
    let gitDirOverrideOutside = false;
    while (subIdx < restArgs.length) {
      const arg = restArgs[subIdx]!;
      if (arg === '--no-pager') {
        subIdx += 1;
        continue;
      }
      if (arg === '-C') {
        const dirArg = restArgs[subIdx + 1];
        if (!dirArg || !isPathWithinWorkspaceOrTemp(dirArg, effectiveCwd, workspaceRoot)) {
          gitDirOverrideOutside = true;
        }
        subIdx += 2;
        continue;
      }
      if (arg === '--version' || arg === '-v') {
        return finalizeWithRedirections({
          safeReadOnly: true,
          safeWorkspaceAuto: true,
          dangerous: false,
          reason: 'Read-only git version check.',
          prefix: 'git'
        });
      }
      break;
    }

    const sub = restArgs[subIdx]?.toLowerCase();
    const subArgs = restArgs.slice(subIdx + 1);
    const gitPrefix = sub ? `git ${sub}` : 'git';

    if (!sub) {
      return finalizeWithRedirections({
        safeReadOnly: false,
        safeWorkspaceAuto: false,
        dangerous: false,
        reason: 'Incomplete git command.',
        prefix: 'git'
      });
    }

    if (GIT_READONLY_SUBCOMMANDS.has(sub)) {
      return finalizeWithRedirections({
        safeReadOnly: true,
        safeWorkspaceAuto: true,
        dangerous: false,
        reason: `Read-only git ${sub} command.`,
        prefix: gitPrefix
      });
    }

    // Redline 4: Irreversible remote publish & destructive worktree wipes ALWAYS ask in auto.
    if (sub === 'push') {
      return finalizeWithRedirections({
        safeReadOnly: false,
        safeWorkspaceAuto: false,
        dangerous: true,
        reason: 'git push modifies remote repository state and requires explicit approval.',
        prefix: gitPrefix
      });
    }

    if (sub === 'clean') {
      return finalizeWithRedirections({
        safeReadOnly: false,
        safeWorkspaceAuto: false,
        dangerous: true,
        reason: 'git clean permanently deletes untracked files and requires explicit approval.',
        prefix: gitPrefix
      });
    }

    if (sub === 'reset') {
      const isHardReset = subArgs.some((a) => a === '--hard' || a === '--merge');
      if (isHardReset) {
        return finalizeWithRedirections({
          safeReadOnly: false,
          safeWorkspaceAuto: false,
          dangerous: true,
          reason: 'git reset --hard discards uncommitted work and requires explicit approval.',
          prefix: gitPrefix
        });
      }
      const inWorkspace =
        !gitDirOverrideOutside &&
        !cwdOutsideAllowed &&
        isEffectiveCwdSafeForWorkspaceAuto(effectiveCwd, workspaceRoot);
      return finalizeWithRedirections({
        safeReadOnly: false,
        safeWorkspaceAuto: inWorkspace,
        writesWorkspaceFiles: true,
        dangerous: false,
        reason: inWorkspace
          ? 'Workspace-scoped non-hard git reset.'
          : 'git reset outside workspace requires approval.',
        prefix: gitPrefix
      });
    }

    if (sub === 'stash') {
      const isReadOnlyStashList = subArgs[0]?.toLowerCase() === 'list';
      const inWorkspace =
        !gitDirOverrideOutside &&
        !cwdOutsideAllowed &&
        isEffectiveCwdSafeForWorkspaceAuto(effectiveCwd, workspaceRoot);
      return finalizeWithRedirections({
        safeReadOnly: isReadOnlyStashList,
        safeWorkspaceAuto: isReadOnlyStashList || inWorkspace,
        writesWorkspaceFiles: !isReadOnlyStashList,
        dangerous: false,
        reason: isReadOnlyStashList
          ? 'Read-only git stash list inspection.'
          : inWorkspace
            ? 'Workspace-scoped local git stash operation.'
            : 'git stash outside workspace requires approval.',
        prefix: gitPrefix
      });
    }

    if (sub === 'branch') {
      const mutatingBranchFlags = new Set([
        '-d',
        '-D',
        '-m',
        '-M',
        '-c',
        '-C',
        '--delete',
        '--move',
        '--copy',
        '--set-upstream-to',
        '--unset-upstream',
        '-u',
        '-f',
        '--force'
      ]);
      const hasMutation = subArgs.some(
        (arg) =>
          mutatingBranchFlags.has(arg) ||
          arg.startsWith('--set-upstream-to=') ||
          (!arg.startsWith('-') && !subArgs.includes('--list') && !subArgs.includes('-l'))
      );
      const inWorkspace =
        !gitDirOverrideOutside &&
        !cwdOutsideAllowed &&
        isEffectiveCwdSafeForWorkspaceAuto(effectiveCwd, workspaceRoot);
      return finalizeWithRedirections({
        safeReadOnly: !hasMutation,
        safeWorkspaceAuto: !hasMutation || inWorkspace,
        writesWorkspaceFiles: hasMutation,
        dangerous: false,
        reason: hasMutation
          ? inWorkspace
            ? 'Workspace-scoped local git branch operation.'
            : 'git branch outside workspace requires approval.'
          : 'Read-only git branch listing.',
        prefix: gitPrefix
      });
    }

    if (sub === 'tag') {
      const isReadOnlyTag =
        subArgs.length === 0 ||
        subArgs.every(
          (arg) =>
            arg === '-l' ||
            arg === '--list' ||
            arg === '-n' ||
            arg.startsWith('--sort=') ||
            arg.startsWith('--contains')
        );
      const inWorkspace =
        !gitDirOverrideOutside &&
        !cwdOutsideAllowed &&
        isEffectiveCwdSafeForWorkspaceAuto(effectiveCwd, workspaceRoot);
      return finalizeWithRedirections({
        safeReadOnly: isReadOnlyTag,
        safeWorkspaceAuto: isReadOnlyTag || inWorkspace,
        writesWorkspaceFiles: !isReadOnlyTag,
        dangerous: false,
        reason: isReadOnlyTag
          ? 'Read-only git tag listing.'
          : inWorkspace
            ? 'Workspace-scoped local git tag operation.'
            : 'git tag outside workspace requires approval.',
        prefix: gitPrefix
      });
    }

    if (sub === 'remote') {
      const isReadOnlyRemote =
        subArgs.length === 0 ||
        (subArgs.length === 1 && (subArgs[0] === '-v' || subArgs[0] === '--verbose')) ||
        subArgs[0] === 'show' ||
        subArgs[0] === 'get-url';
      return finalizeWithRedirections({
        safeReadOnly: isReadOnlyRemote,
        safeWorkspaceAuto: isReadOnlyRemote,
        dangerous: false,
        reason: isReadOnlyRemote
          ? 'Read-only git remote inspection.'
          : 'git remote mutation requires approval.',
        prefix: gitPrefix
      });
    }

    if (GIT_LOCAL_WORKSPACE_AUTO_SUBCOMMANDS.has(sub)) {
      const addPathsValid =
        sub !== 'add' ||
        subArgs
          .filter((a) => !a.startsWith('-'))
          .every((p) => isPathWithinWorkspaceOrTemp(p, effectiveCwd, workspaceRoot, safeLoopVars));
      const inWorkspace =
        !gitDirOverrideOutside &&
        !cwdOutsideAllowed &&
        isEffectiveCwdSafeForWorkspaceAuto(effectiveCwd, workspaceRoot) &&
        addPathsValid;
      return finalizeWithRedirections({
        safeReadOnly: false,
        safeWorkspaceAuto: inWorkspace,
        writesWorkspaceFiles: true,
        dangerous: false,
        reason: inWorkspace
          ? `Workspace-scoped local git ${sub} operation.`
          : `git ${sub} targeting outside workspace requires approval.`,
        prefix: gitPrefix
      });
    }

    return finalizeWithRedirections({
      safeReadOnly: false,
      safeWorkspaceAuto: false,
      dangerous: false,
      reason: `git ${sub} requires approval.`,
      prefix: gitPrefix
    });
  }

  if (VERSION_CHECK_COMMANDS.has(effectiveBin)) {
    const isVersionOnly =
      restArgs.length === 1 &&
      (restArgs[0] === '-v' ||
        restArgs[0] === '-V' ||
        restArgs[0] === '--version' ||
        restArgs[0] === 'version');
    if (isVersionOnly) {
      return finalizeWithRedirections({
        safeReadOnly: true,
        safeWorkspaceAuto: true,
        dangerous: false,
        reason: `Read-only ${effectiveBin} version check.`
      });
    }
  }

  // Redline 3 & 4 for JS/Rust/Python package managers: block remote publish & -g/--global host installs.
  if (PACKAGE_MANAGER_BINARIES.has(effectiveBin)) {
    const blockedPmReason = isBlockedPackageManagerCommand(effectiveBin, restArgs);
    if (blockedPmReason !== null) {
      return finalizeWithRedirections({
        safeReadOnly: false,
        safeWorkspaceAuto: false,
        dangerous: true,
        reason: blockedPmReason
      });
    }
  }

  if (effectiveBin === 'curl' || effectiveBin === 'wget') {
    const httpRes = classifyCurlOrWgetSegment(
      effectiveBin,
      restArgs,
      effectiveCwd,
      cwdOutsideAllowed,
      workspaceRoot,
      safeLoopVars
    );
    return finalizeWithRedirections({
      safeReadOnly: false,
      safeWorkspaceAuto: httpRes.safeWorkspaceAuto,
      writesWorkspaceFiles: httpRes.writesFiles,
      dangerous: httpRes.dangerous,
      reason: httpRes.reason
    });
  }

  if (WORKSPACE_AUTO_FILE_CREATION_BINARIES.has(effectiveBin)) {
    const fileRes = classifyWorkspaceFileCreationSegment(
      effectiveBin,
      restArgs,
      effectiveCwd,
      cwdOutsideAllowed,
      workspaceRoot,
      safeLoopVars
    );
    return finalizeWithRedirections({
      safeReadOnly: false,
      safeWorkspaceAuto: fileRes.safeWorkspaceAuto,
      writesWorkspaceFiles: true,
      dangerous: false,
      reason: fileRes.reason
    });
  }

  // Shell interpreters (`sh`, `bash`, `zsh`, etc.): recursively audit `-c` inline strings for the 4 host redlines.
  if (SHELL_INTERPRETER_BINARIES.has(effectiveBin)) {
    let inlineCmd: string | undefined;
    for (let i = 0; i < restArgs.length; i += 1) {
      const arg = restArgs[i]!;
      if (arg === '--') {
        break;
      }
      if (arg === '-c' || /^-[a-zA-Z]*c$/.test(arg)) {
        inlineCmd = restArgs[i + 1];
        break;
      }
    }
    if (inlineCmd !== undefined) {
      if (depth >= 3) {
        return finalizeWithRedirections({
          safeReadOnly: false,
          safeWorkspaceAuto: false,
          dangerous: false,
          reason: `Nested ${effectiveBin} -c depth exceeded; requires approval.`
        });
      }
      const innerCheck = classifyShellCommandSafetyInternal(inlineCmd, {
        workspaceRoot,
        depth: depth + 1,
        effectiveCwd,
        cwdOutsideAllowed
      });
      return finalizeWithRedirections({
        safeReadOnly: false,
        safeWorkspaceAuto: innerCheck.safeWorkspaceAuto && !innerCheck.dangerous,
        writesWorkspaceFiles: innerCheck.writesWorkspaceFiles ?? false,
        dangerous: innerCheck.dangerous,
        reason: innerCheck.safeWorkspaceAuto
          ? `Workspace-scoped ${effectiveBin} -c command.`
          : innerCheck.reason
      });
    }
    if (cwdOutsideAllowed || !isEffectiveCwdSafeForWorkspaceAuto(effectiveCwd, workspaceRoot)) {
      return finalizeWithRedirections({
        safeReadOnly: false,
        safeWorkspaceAuto: false,
        dangerous: false,
        reason: `Command "${effectiveBin}" invoked outside workspace/tmp requires approval.`
      });
    }
    return finalizeWithRedirections({
      safeReadOnly: false,
      safeWorkspaceAuto: true,
      dangerous: false,
      reason: `Workspace-scoped ${effectiveBin} script execution.`
    });
  }

  // Default Risk-Based Smart-Auto fallback: allow everyday developer, build, archive, scripting,
  // and network-inspection binaries when running inside workspace/tmp (still asks in `ask` mode!).
  if (cwdOutsideAllowed || !isEffectiveCwdSafeForWorkspaceAuto(effectiveCwd, workspaceRoot)) {
    return finalizeWithRedirections({
      safeReadOnly: false,
      safeWorkspaceAuto: false,
      dangerous: false,
      reason: `Command "${effectiveBin}" invoked outside workspace/tmp requires approval.`
    });
  }

  return finalizeWithRedirections({
    safeReadOnly: false,
    safeWorkspaceAuto: true,
    dangerous: false,
    reason: `Workspace-scoped command "${effectiveBin}".`
  });
}

function hasRemoteDownloadPipedToInterpreter(parsed: ParsedShellSegments): boolean {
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

function classifyShellCommandSafetyInternal(
  command: string,
  internal: {
    workspaceRoot?: string;
    depth: number;
    effectiveCwd?: string;
    cwdOutsideAllowed?: boolean;
  }
): ShellCommandSafetyClassification {
  const trimmed = command.trim();
  if (!trimmed) {
    return {
      safeReadOnly: false,
      safeWorkspaceAuto: false,
      dangerous: false,
      reason: 'Empty shell command.'
    };
  }

  const parsed = parseShellSegments(trimmed);
  const firstSegmentTokens = parsed.segments[0]
    ? tokenizeSegment(stripSafeRedirectionsAndInspect(parsed.segments[0]).cleaned)
    : [];
  const commandPrefix = extractCommandPrefixFromTokens(firstSegmentTokens);

  if (CATASTROPHIC_COMMAND_REGEX.test(trimmed)) {
    return {
      safeReadOnly: false,
      safeWorkspaceAuto: false,
      dangerous: true,
      reason: 'Command matches a catastrophic system modification pattern.',
      ...(commandPrefix !== undefined ? { commandPrefix } : {})
    };
  }

  // Detect curl/wget piped directly into a shell or script interpreter (`curl ... | sh`)
  if (hasRemoteDownloadPipedToInterpreter(parsed)) {
    return {
      safeReadOnly: false,
      safeWorkspaceAuto: false,
      dangerous: true,
      reason: 'Piping remote download directly into an interpreter is dangerous.',
      ...(commandPrefix !== undefined ? { commandPrefix } : {})
    };
  }

  if (parsed.hasMalformedHeredoc) {
    return {
      safeReadOnly: false,
      safeWorkspaceAuto: false,
      dangerous: false,
      reason: 'Unterminated or malformed heredoc requires approval.',
      ...(commandPrefix !== undefined ? { commandPrefix } : {})
    };
  }

  if (parsed.hasMalformedConstruct) {
    return {
      safeReadOnly: false,
      safeWorkspaceAuto: false,
      dangerous: false,
      reason: 'Unterminated command or process substitution requires approval.',
      ...(commandPrefix !== undefined ? { commandPrefix } : {})
    };
  }

  if (parsed.segments.length === 0) {
    return {
      safeReadOnly: false,
      safeWorkspaceAuto: false,
      dangerous: false,
      reason: 'No executable command segments found.'
    };
  }

  const workspaceRoot = internal.workspaceRoot;
  let effectiveCwd: string | undefined =
    internal.effectiveCwd ??
    (workspaceRoot && workspaceRoot.trim().length > 0 ? path.resolve(workspaceRoot) : undefined);
  let cwdOutsideAllowed = internal.cwdOutsideAllowed ?? false;
  const safeLoopVars = new Set<string>();

  let anyDangerous = false;
  let anyWritesWorkspaceFiles = false;
  let firstNonReadOnlyReason: string | undefined;
  let firstNonAutoReason: string | undefined;

  // Command substitution (`$(...)`, backticks, `<(...)`, unquoted heredoc `$(...)`) and background `&`
  // are never strictly `safeReadOnly` (`ask` mode still asks), while `auto` mode audits embedded
  // commands recursively against the 4 host redlines!
  if (parsed.hasCommandSubstitution) {
    firstNonReadOnlyReason = 'Contains command or process substitution.';
    for (const embedded of parsed.embeddedCommands) {
      if (internal.depth >= 3) {
        firstNonAutoReason = firstNonAutoReason ?? 'Nested command substitution depth exceeded.';
        break;
      }
      const subCheck = classifyShellCommandSafetyInternal(embedded, {
        workspaceRoot,
        depth: internal.depth + 1,
        effectiveCwd,
        cwdOutsideAllowed
      });
      if (subCheck.dangerous) {
        anyDangerous = true;
      }
      if (subCheck.writesWorkspaceFiles) {
        anyWritesWorkspaceFiles = true;
      }
      if (!subCheck.safeWorkspaceAuto && firstNonAutoReason === undefined) {
        firstNonAutoReason = subCheck.reason;
      }
    }
  }

  if (parsed.hasBackgroundOperator && firstNonReadOnlyReason === undefined) {
    firstNonReadOnlyReason = 'Background execution (&) is not read-only.';
  }

  for (const seg of parsed.segments) {
    const res = classifySingleSegment(seg, {
      effectiveCwd,
      cwdOutsideAllowed,
      workspaceRoot,
      safeLoopVars,
      depth: internal.depth
    });
    if (res.nextCwd !== undefined || res.nextCwdOutsideAllowed !== undefined) {
      effectiveCwd = res.nextCwd;
      cwdOutsideAllowed = res.nextCwdOutsideAllowed ?? false;
    }
    if (res.declaredSafeLoopVar !== undefined) {
      safeLoopVars.add(res.declaredSafeLoopVar);
    }
    if (res.dangerous) {
      anyDangerous = true;
    }
    if (res.writesWorkspaceFiles) {
      anyWritesWorkspaceFiles = true;
    }
    if (!res.safeReadOnly && firstNonReadOnlyReason === undefined) {
      firstNonReadOnlyReason = res.reason;
    }
    if (!res.safeWorkspaceAuto && firstNonAutoReason === undefined) {
      firstNonAutoReason = res.reason;
    }
  }

  if (firstNonReadOnlyReason === undefined && !anyDangerous) {
    return {
      safeReadOnly: true,
      safeWorkspaceAuto: true,
      writesWorkspaceFiles: false,
      dangerous: false,
      reason: 'Read-only inspection command.',
      ...(commandPrefix !== undefined ? { commandPrefix } : {})
    };
  }

  if (firstNonAutoReason === undefined && !anyDangerous) {
    return {
      safeReadOnly: false,
      safeWorkspaceAuto: true,
      writesWorkspaceFiles: anyWritesWorkspaceFiles,
      dangerous: false,
      reason: 'Workspace-scoped command safe under risk-based smart-auto guardrails.',
      ...(commandPrefix !== undefined ? { commandPrefix } : {})
    };
  }

  return {
    safeReadOnly: false,
    safeWorkspaceAuto: false,
    writesWorkspaceFiles: anyWritesWorkspaceFiles,
    dangerous: anyDangerous,
    reason: firstNonAutoReason ?? firstNonReadOnlyReason ?? 'Shell command requires approval.',
    ...(commandPrefix !== undefined ? { commandPrefix } : {})
  };
}

/**
 * Classifies whether a shell command line is strictly read-only, safe for workspace-scoped
 * `智能自动` (`safeWorkspaceAuto`), dangerous, or requires explicit approval.
 * In `auto` mode, enforces 4 genuine host-risk redlines (catastrophic destruction, privilege/OS
 * control, out-of-workspace/tmp host mutations or exfiltration, and irreversible remote publish /
 * remote pipe-to-shell) while keeping `safeReadOnly` strict for `ask` mode.
 */
export function classifyShellCommandSafety(
  command: string,
  options?: ClassifyShellCommandOptions
): ShellCommandSafetyClassification {
  return classifyShellCommandSafetyInternal(command, {
    workspaceRoot: options?.workspaceRoot,
    depth: 0
  });
}

function matchesPrefixAtBoundary(segment: string, prefix: string): boolean {
  const normSeg = segment.trim().replace(/\s+/g, ' ').toLowerCase();
  const normPrefix = prefix.trim().replace(/\s+/g, ' ').toLowerCase();
  if (!normPrefix) {
    return false;
  }
  return normSeg === normPrefix || normSeg.startsWith(`${normPrefix} `);
}

function matchesRootPathBoundary(normCommand: string, normPattern: string): boolean {
  let searchFrom = 0;
  while (searchFrom < normCommand.length) {
    const idx = normCommand.indexOf(normPattern, searchFrom);
    if (idx === -1) {
      return false;
    }
    const nextChar = normCommand[idx + normPattern.length];
    if (
      nextChar === undefined ||
      nextChar === ' ' ||
      nextChar === '*' ||
      nextChar === ';' ||
      nextChar === '&' ||
      nextChar === '|' ||
      nextChar === ')' ||
      nextChar === '\'' ||
      nextChar === '"'
    ) {
      return true;
    }
    searchFrom = idx + 1;
  }
  return false;
}

function matchesDeniedPattern(command: string, patterns: readonly string[]): string | undefined {
  const normCommand = command.replace(/\s+/g, ' ').toLowerCase();
  for (const rawPattern of patterns) {
    const trimmed = rawPattern.trim();
    if (!trimmed) {
      continue;
    }
    const normPattern = trimmed.replace(/\s+/g, ' ').toLowerCase();
    // Preserve trailing space semantics for prefixes like "sudo "
    const rawLower = rawPattern.toLowerCase();
    if (rawLower.endsWith(' ')) {
      if (normCommand.includes(`${normPattern} `) || normCommand === normPattern) {
        return rawPattern;
      }
    } else if (normPattern.endsWith(' /')) {
      // Do not falsely match root-path patterns like "rm -rf /" against safe subpaths like "rm -rf /tmp/cache"
      if (matchesRootPathBoundary(normCommand, normPattern)) {
        return rawPattern;
      }
    } else if (normCommand.includes(normPattern)) {
      return rawPattern;
    }
  }
  return undefined;
}

/**
 * Returns deduplicated session rule keys for all non-read-only segments in a tool call
 * (skipping read-only segments like `cd`, `ls`, `echo`, `wc`, `sed -n` so `rememberForSession`
 * records `run_shell:python3` instead of `run_shell:cd`).
 */
export function buildToolPermissionRuleKeys(
  toolName: string,
  args: Record<string, unknown>
): string[] {
  if (toolName !== 'run_shell') {
    return [toolName];
  }

  const rawCommand = typeof args['command'] === 'string' ? args['command'].trim() : '';
  if (!rawCommand) {
    return ['run_shell'];
  }

  const parsed = parseShellSegments(rawCommand);
  const nonReadOnlyKeys: string[] = [];
  const seen = new Set<string>();
  let firstPrefix: string | undefined;

  for (const seg of parsed.segments) {
    const segCheck = classifySingleSegment(seg);
    if (firstPrefix === undefined && segCheck.prefix !== undefined) {
      firstPrefix = segCheck.prefix;
    }
    if (!segCheck.safeReadOnly && segCheck.prefix !== undefined) {
      const key = `run_shell:${segCheck.prefix}`;
      if (!seen.has(key)) {
        seen.add(key);
        nonReadOnlyKeys.push(key);
      }
    }
  }

  if (nonReadOnlyKeys.length > 0) {
    return nonReadOnlyKeys;
  }
  if (firstPrefix !== undefined) {
    return [`run_shell:${firstPrefix}`];
  }
  return ['run_shell'];
}

export function buildToolPermissionRuleKey(
  toolName: string,
  args: Record<string, unknown>
): string {
  const keys = buildToolPermissionRuleKeys(toolName, args);
  return keys[0] ?? toolName;
}

function hasEmbeddedHardBlockedCommand(
  parsed: ParsedShellSegments,
  deniedPatterns: readonly string[],
  depth = 0
): boolean {
  if (depth >= 3) {
    return false;
  }
  for (const embedded of parsed.embeddedCommands) {
    if (CATASTROPHIC_COMMAND_REGEX.test(embedded)) {
      return true;
    }
    if (matchesDeniedPattern(embedded, deniedPatterns) !== undefined) {
      return true;
    }
    const subParsed = parseShellSegments(embedded);
    if (hasRemoteDownloadPipedToInterpreter(subParsed)) {
      return true;
    }
    if (hasEmbeddedHardBlockedCommand(subParsed, deniedPatterns, depth + 1)) {
      return true;
    }
  }
  return false;
}

/**
 * Evaluates whether a tool invocation should be automatically allowed, require user approval,
 * or be denied under the active `ExecutionPermissionPolicy` and optional session allow rules.
 */
export function evaluateToolPermission(
  input: EvaluateToolPermissionInput
): ToolPermissionEvaluation {
  const {
    toolName,
    defaultPermission,
    isReadOnly,
    args,
    policy,
    sessionAllowRules,
    workspaceRoot
  } = input;
  const ruleKeys = buildToolPermissionRuleKeys(toolName, args);
  const ruleKey = ruleKeys[0] ?? toolName;

  if (defaultPermission === 'deny') {
    return {
      decision: 'deny',
      reason: `Tool "${toolName}" is denied by tool definition.`,
      ruleKey,
      ruleKeys
    };
  }

  const rawCommand =
    toolName === 'run_shell' && typeof args['command'] === 'string'
      ? args['command'].trim()
      : '';

  // Redline 1 & deniedCommandPatterns ALWAYS win — NEVER silently auto-allowed or bypassed!
  if (toolName === 'run_shell' && rawCommand.length > 0) {
    if (CATASTROPHIC_COMMAND_REGEX.test(rawCommand)) {
      return {
        decision: 'deny',
        reason: 'Blocked catastrophic shell command.',
        ruleKey,
        ruleKeys
      };
    }
    const matchedDenied = matchesDeniedPattern(rawCommand, policy.deniedCommandPatterns);
    if (matchedDenied !== undefined) {
      return {
        decision: 'ask',
        reason: `Shell command matches denied pattern "${matchedDenied}" and requires explicit approval.`,
        ruleKey,
        ruleKeys
      };
    }
  }

  // Read-only / auto-allow tools never prompt.
  if (isReadOnly || defaultPermission === 'auto_allow') {
    return {
      decision: 'allow',
      reason: 'Read-only or auto-allowed tool.',
      ruleKey,
      ruleKeys
    };
  }

  // Full-auto mode permits everything except catastrophic/denied patterns (checked above).
  if (policy.mode === 'full_auto') {
    return {
      decision: 'allow',
      reason: 'Allowed by full_auto permission mode.',
      ruleKey,
      ruleKeys
    };
  }

  const shellSafety =
    toolName === 'run_shell' && rawCommand.length > 0
      ? classifyShellCommandSafety(rawCommand, { workspaceRoot })
      : undefined;

  // Strictly read-only inspection shell commands auto-allow in BOTH `ask` and `auto` when enabled.
  if (
    toolName === 'run_shell' &&
    shellSafety !== undefined &&
    policy.allowSafeReadOnlyShell &&
    shellSafety.safeReadOnly &&
    !shellSafety.dangerous
  ) {
    return {
      decision: 'allow',
      reason: shellSafety.reason,
      ruleKey,
      ruleKeys
    };
  }

  // Check session-scoped user approvals ("本会话始终允许").
  // ONLY catastrophic commands, deniedCommandPatterns (checked above), and curl/wget|sh bypass sessionAllowRules.
  if (sessionAllowRules && sessionAllowRules.size > 0) {
    if (toolName === 'run_shell' && rawCommand.length > 0) {
      const parsed = parseShellSegments(rawCommand);
      const hardBlocked =
        parsed.hasMalformedHeredoc ||
        parsed.hasMalformedConstruct ||
        parsed.segments.length === 0 ||
        hasRemoteDownloadPipedToInterpreter(parsed) ||
        hasEmbeddedHardBlockedCommand(parsed, policy.deniedCommandPatterns);

      if (!hardBlocked) {
        let sessionAllowsAllSegments = sessionAllowRules.has('run_shell');
        if (!sessionAllowsAllSegments) {
          let effectiveCwd: string | undefined =
            workspaceRoot && workspaceRoot.trim().length > 0
              ? path.resolve(workspaceRoot)
              : undefined;
          let cwdOutsideAllowed = false;
          const safeLoopVars = new Set<string>();

          sessionAllowsAllSegments = parsed.segments.every((seg) => {
            const segCheck = classifySingleSegment(seg, {
              effectiveCwd,
              cwdOutsideAllowed,
              workspaceRoot,
              safeLoopVars
            });
            if (segCheck.nextCwd !== undefined || segCheck.nextCwdOutsideAllowed !== undefined) {
              effectiveCwd = segCheck.nextCwd;
              cwdOutsideAllowed = segCheck.nextCwdOutsideAllowed ?? false;
            }
            if (segCheck.declaredSafeLoopVar !== undefined) {
              safeLoopVars.add(segCheck.declaredSafeLoopVar);
            }
            // Check whether segment is explicitly remembered via sessionAllowRules
            if (segCheck.prefix !== undefined && sessionAllowRules.has(`run_shell:${segCheck.prefix}`)) {
              return true;
            }
            // Otherwise segment must already be auto-allowed under the active mode
            if (policy.allowSafeReadOnlyShell && segCheck.safeReadOnly && !segCheck.dangerous) {
              return true;
            }
            if (
              policy.mode === 'auto' &&
              segCheck.safeWorkspaceAuto &&
              !segCheck.dangerous &&
              (!segCheck.writesWorkspaceFiles || policy.workspaceWritePolicy === 'auto')
            ) {
              return true;
            }
            return false;
          });
        }

        if (sessionAllowsAllSegments) {
          return {
            decision: 'allow',
            reason: `Allowed by session rule "${ruleKey}".`,
            ruleKey,
            ruleKeys
          };
        }
      }
    } else if (sessionAllowRules.has(ruleKey) || sessionAllowRules.has(toolName)) {
      return {
        decision: 'allow',
        reason: `Allowed by session rule "${ruleKey}".`,
        ruleKey,
        ruleKeys
      };
    }
  }

  if (policy.mode === 'ask') {
    return {
      decision: 'ask',
      reason: 'Approval required by ask permission mode.',
      ruleKey,
      ruleKeys
    };
  }

  // Smart auto mode (`policy.mode === 'auto'`)
  if (toolName === 'edit_file' || toolName === 'write_file') {
    if (policy.workspaceWritePolicy === 'auto') {
      return {
        decision: 'allow',
        reason: 'Workspace file edits are auto-allowed by policy.',
        ruleKey,
        ruleKeys
      };
    }
    return {
      decision: 'ask',
      reason: 'Workspace file edits require approval by policy.',
      ruleKey,
      ruleKeys
    };
  }

  if (toolName === 'run_shell') {
    const safety = shellSafety ?? classifyShellCommandSafety(rawCommand, { workspaceRoot });

    if (
      safety.safeWorkspaceAuto &&
      !safety.dangerous &&
      (!safety.writesWorkspaceFiles || policy.workspaceWritePolicy === 'auto')
    ) {
      return {
        decision: 'allow',
        reason: safety.reason,
        ruleKey,
        ruleKeys
      };
    }

    if (
      rawCommand.length > 0 &&
      !safety.dangerous &&
      policy.allowedCommandPrefixes.length > 0
    ) {
      const parsed = parseShellSegments(rawCommand);
      if (
        !parsed.hasMalformedHeredoc &&
        !parsed.hasMalformedConstruct &&
        !hasRemoteDownloadPipedToInterpreter(parsed) &&
        parsed.segments.length > 0
      ) {
        let effectiveCwd: string | undefined =
          workspaceRoot && workspaceRoot.trim().length > 0
            ? path.resolve(workspaceRoot)
            : undefined;
        let cwdOutsideAllowed = false;
        const safeLoopVars = new Set<string>();

        const allSegmentsPermitted = parsed.segments.every((seg) => {
          const segCheck = classifySingleSegment(seg, {
            effectiveCwd,
            cwdOutsideAllowed,
            workspaceRoot,
            safeLoopVars
          });
          if (segCheck.nextCwd !== undefined || segCheck.nextCwdOutsideAllowed !== undefined) {
            effectiveCwd = segCheck.nextCwd;
            cwdOutsideAllowed = segCheck.nextCwdOutsideAllowed ?? false;
          }
          if (segCheck.declaredSafeLoopVar !== undefined) {
            safeLoopVars.add(segCheck.declaredSafeLoopVar);
          }
          if (segCheck.dangerous) {
            return false;
          }
          if (policy.allowSafeReadOnlyShell && segCheck.safeReadOnly) {
            return true;
          }
          if (
            segCheck.safeWorkspaceAuto &&
            (!segCheck.writesWorkspaceFiles || policy.workspaceWritePolicy === 'auto')
          ) {
            return true;
          }
          const redir = stripSafeRedirectionsAndInspect(seg);
          if (redir.hasUnsafeRedirection) {
            return false;
          }
          return policy.allowedCommandPrefixes.some((prefix) =>
            matchesPrefixAtBoundary(redir.cleaned, prefix)
          );
        });

        if (allSegmentsPermitted) {
          return {
            decision: 'allow',
            reason: 'Matched configured allowed command prefix.',
            ruleKey,
            ruleKeys
          };
        }
      }
    }

    return {
      decision: 'ask',
      reason: safety.reason,
      ruleKey,
      ruleKeys
    };
  }

  return {
    decision: 'ask',
    reason: `Mutating tool "${toolName}" requires approval.`,
    ruleKey,
    ruleKeys
  };
}
