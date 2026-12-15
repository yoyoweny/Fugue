import type {
  ExecutionPermissionPolicy,
  PermissionTier
} from '@fugue/protocol';

export interface ShellCommandSafetyClassification {
  safeReadOnly: boolean;
  dangerous: boolean;
  reason: string;
  commandPrefix?: string;
}

export interface EvaluateToolPermissionInput {
  toolName: string;
  defaultPermission: PermissionTier;
  isReadOnly: boolean;
  args: Record<string, unknown>;
  policy: ExecutionPermissionPolicy;
  sessionAllowRules?: ReadonlySet<string>;
}

export interface ToolPermissionEvaluation {
  decision: 'allow' | 'ask' | 'deny';
  reason: string;
  ruleKey: string;
}

const PURE_READONLY_COMMANDS: ReadonlySet<string> = new Set([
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
  'false'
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

const GIT_DANGEROUS_SUBCOMMANDS: ReadonlySet<string> = new Set([
  'push',
  'reset',
  'clean',
  'commit',
  'checkout',
  'rebase',
  'merge',
  'cherry-pick',
  'revert',
  'am',
  'apply'
]);

const ALWAYS_MUTATING_OR_DANGEROUS_BINARIES: ReadonlySet<string> = new Set([
  'rm',
  'rmdir',
  'mv',
  'cp',
  'chmod',
  'chown',
  'chgrp',
  'kill',
  'pkill',
  'killall',
  'sudo',
  'su',
  'doas',
  'mkfs',
  'dd',
  'shutdown',
  'reboot',
  'halt',
  'poweroff',
  'tee',
  'eval',
  'exec',
  'xargs',
  'install',
  'ln',
  'mkdir',
  'touch',
  'truncate'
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
  'gh'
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

interface ParsedShellSegments {
  segments: string[];
  hasDangerousConstruct: boolean;
  dangerReason?: string;
  hasBackgroundOperator: boolean;
}

/**
 * Splits a shell command line into individual pipeline/chain segments while respecting
 * single quotes, double quotes, and backslash escapes. Detects command substitution and
 * process substitution outside single quotes.
 */
function parseShellSegments(command: string): ParsedShellSegments {
  const segments: string[] = [];
  let current = '';
  let quote: '\'' | '"' | null = null;
  let escaped = false;
  let hasDangerousConstruct = false;
  let dangerReason: string | undefined;
  let hasBackgroundOperator = false;

  const pushCurrent = (): void => {
    const trimmed = current.trim();
    if (trimmed.length > 0) {
      segments.push(trimmed);
    }
    current = '';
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

    // Detect command substitution `$(` or backticks even inside double quotes
    if ((ch === '$' && next === '(') || ch === '`') {
      hasDangerousConstruct = true;
      dangerReason = 'Contains command substitution.';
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

    // Process substitution <( or >(
    if ((ch === '<' || ch === '>') && next === '(') {
      hasDangerousConstruct = true;
      dangerReason = 'Contains process substitution.';
    }

    if (ch === '&' && next === '&') {
      pushCurrent();
      i += 1;
      continue;
    }
    if (ch === '|' && next === '|') {
      pushCurrent();
      i += 1;
      continue;
    }
    if (ch === ';' || ch === '\n' || ch === '\r') {
      pushCurrent();
      continue;
    }
    if (ch === '|') {
      pushCurrent();
      continue;
    }
    if (ch === '&') {
      // Allow redirection forms `2>&1`, `>&2`, `&>` (handled later by redirection scanner),
      // while flagging standalone background `&`.
      const prev = i > 0 ? command[i - 1] : '';
      if (prev !== '>' && next !== '>') {
        hasBackgroundOperator = true;
      }
    }

    current += ch;
  }

  pushCurrent();

  return {
    segments,
    hasDangerousConstruct,
    ...(dangerReason !== undefined ? { dangerReason } : {}),
    hasBackgroundOperator
  };
}

/**
 * Strips explicitly safe stderr-to-/dev/null or stderr-to-stdout redirections (`2>/dev/null`,
 * `2> /dev/null`, `2>&1`) outside quotes, and checks whether any remaining redirection exists.
 */
function stripSafeRedirectionsAndInspect(segment: string): {
  cleaned: string;
  hasUnsafeRedirection: boolean;
} {
  let out = '';
  let quote: '\'' | '"' | null = null;
  let escaped = false;
  let hasUnsafeRedirection = false;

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
    }

    if (ch === '>' || (ch === '<' && segment[i + 1] === '<')) {
      hasUnsafeRedirection = true;
      out += ch;
      continue;
    }

    out += ch;
  }

  return { cleaned: out.trim(), hasUnsafeRedirection };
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

function classifySingleSegment(rawSegment: string): {
  safeReadOnly: boolean;
  dangerous: boolean;
  reason: string;
  prefix?: string;
} {
  const { cleaned, hasUnsafeRedirection } = stripSafeRedirectionsAndInspect(rawSegment);
  const tokens = tokenizeSegment(cleaned);
  const prefix = extractCommandPrefixFromTokens(tokens);

  if (hasUnsafeRedirection) {
    return {
      safeReadOnly: false,
      dangerous: false,
      reason: 'Contains output redirection or heredoc.',
      ...(prefix !== undefined ? { prefix } : {})
    };
  }

  // Strip leading simple KEY=value env assignments
  let idx = 0;
  while (idx < tokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[idx]!)) {
    idx += 1;
  }

  const bin = tokens[idx];
  if (!bin) {
    return {
      safeReadOnly: false,
      dangerous: false,
      reason: 'Empty or variable-only command segment.'
    };
  }

  const lowerBin = bin.toLowerCase();
  const restArgs = tokens.slice(idx + 1);

  if (ALWAYS_MUTATING_OR_DANGEROUS_BINARIES.has(lowerBin)) {
    const isDestructive =
      lowerBin === 'rm' ||
      lowerBin === 'sudo' ||
      lowerBin === 'su' ||
      lowerBin === 'doas' ||
      lowerBin === 'mkfs' ||
      lowerBin === 'dd' ||
      lowerBin === 'chmod' ||
      lowerBin === 'chown' ||
      lowerBin === 'kill' ||
      lowerBin === 'pkill' ||
      lowerBin === 'killall' ||
      lowerBin === 'shutdown' ||
      lowerBin === 'reboot' ||
      lowerBin === 'eval' ||
      lowerBin === 'exec';
    return {
      safeReadOnly: false,
      dangerous: isDestructive,
      reason: `Command "${lowerBin}" can modify or control system state.`,
      ...(prefix !== undefined ? { prefix } : {})
    };
  }

  if (PURE_READONLY_COMMANDS.has(lowerBin)) {
    return {
      safeReadOnly: true,
      dangerous: false,
      reason: `Read-only command "${lowerBin}".`,
      ...(prefix !== undefined ? { prefix } : {})
    };
  }

  if (lowerBin === 'sort') {
    const writesOutput = restArgs.some(
      (arg) => arg === '-o' || arg.startsWith('-o') || arg === '--output' || arg.startsWith('--output=')
    );
    return writesOutput
      ? {
          safeReadOnly: false,
          dangerous: false,
          reason: 'sort with -o/--output writes files.',
          ...(prefix !== undefined ? { prefix } : {})
        }
      : {
          safeReadOnly: true,
          dangerous: false,
          reason: 'Read-only sort command.',
          ...(prefix !== undefined ? { prefix } : {})
        };
  }

  if (lowerBin === 'find') {
    const hasMutatingFlag = restArgs.some((arg) => FIND_MUTATING_FLAGS.has(arg.toLowerCase()));
    if (hasMutatingFlag) {
      return {
        safeReadOnly: false,
        dangerous: true,
        reason: 'find with -exec/-delete can mutate or delete files.',
        ...(prefix !== undefined ? { prefix } : {})
      };
    }
    return {
      safeReadOnly: true,
      dangerous: false,
      reason: 'Read-only find command.',
      ...(prefix !== undefined ? { prefix } : {})
    };
  }

  if (lowerBin === 'sed') {
    const inPlace = restArgs.some(
      (arg) => arg === '-i' || arg.startsWith('-i') || arg === '--in-place' || arg.startsWith('--in-place=')
    );
    return {
      safeReadOnly: false,
      dangerous: inPlace,
      reason: inPlace ? 'sed -i modifies files in place.' : 'sed requires approval.',
      ...(prefix !== undefined ? { prefix } : {})
    };
  }

  if (lowerBin === 'git') {
    // Allow ONLY safe read-only pre-subcommand options (`-C <dir>`, `--no-pager`, `--git-dir=...` not needed)
    let subIdx = 0;
    while (subIdx < restArgs.length) {
      const arg = restArgs[subIdx]!;
      if (arg === '--no-pager') {
        subIdx += 1;
        continue;
      }
      if (arg === '-C') {
        subIdx += 2;
        continue;
      }
      if (arg === '--version' || arg === '-v') {
        return {
          safeReadOnly: true,
          dangerous: false,
          reason: 'Read-only git version check.',
          prefix: 'git'
        };
      }
      break;
    }

    const sub = restArgs[subIdx]?.toLowerCase();
    const subArgs = restArgs.slice(subIdx + 1);
    const gitPrefix = sub ? `git ${sub}` : 'git';

    if (!sub) {
      return { safeReadOnly: false, dangerous: false, reason: 'Incomplete git command.', prefix: 'git' };
    }

    if (GIT_READONLY_SUBCOMMANDS.has(sub)) {
      return {
        safeReadOnly: true,
        dangerous: false,
        reason: `Read-only git ${sub} command.`,
        prefix: gitPrefix
      };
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
      return hasMutation
        ? {
            safeReadOnly: false,
            dangerous: false,
            reason: 'git branch mutation requires approval.',
            prefix: gitPrefix
          }
        : {
            safeReadOnly: true,
            dangerous: false,
            reason: 'Read-only git branch listing.',
            prefix: gitPrefix
          };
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
      return isReadOnlyTag
        ? {
            safeReadOnly: true,
            dangerous: false,
            reason: 'Read-only git tag listing.',
            prefix: gitPrefix
          }
        : {
            safeReadOnly: false,
            dangerous: false,
            reason: 'git tag mutation requires approval.',
            prefix: gitPrefix
          };
    }

    if (sub === 'remote') {
      const isReadOnlyRemote =
        subArgs.length === 0 ||
        (subArgs.length === 1 && (subArgs[0] === '-v' || subArgs[0] === '--verbose')) ||
        subArgs[0] === 'show' ||
        subArgs[0] === 'get-url';
      return isReadOnlyRemote
        ? {
            safeReadOnly: true,
            dangerous: false,
            reason: 'Read-only git remote inspection.',
            prefix: gitPrefix
          }
        : {
            safeReadOnly: false,
            dangerous: false,
            reason: 'git remote mutation requires approval.',
            prefix: gitPrefix
          };
    }

    if (GIT_DANGEROUS_SUBCOMMANDS.has(sub)) {
      const isHighRisk =
        sub === 'push' ||
        sub === 'reset' ||
        sub === 'clean' ||
        (sub === 'checkout' && subArgs.includes('--'));
      return {
        safeReadOnly: false,
        dangerous: isHighRisk,
        reason: `git ${sub} modifies repository or remote state.`,
        prefix: gitPrefix
      };
    }

    return {
      safeReadOnly: false,
      dangerous: false,
      reason: `git ${sub} requires approval.`,
      prefix: gitPrefix
    };
  }

  if (VERSION_CHECK_COMMANDS.has(lowerBin)) {
    const isVersionOnly =
      restArgs.length === 1 &&
      (restArgs[0] === '-v' ||
        restArgs[0] === '-V' ||
        restArgs[0] === '--version' ||
        restArgs[0] === 'version');
    if (isVersionOnly) {
      return {
        safeReadOnly: true,
        dangerous: false,
        reason: `Read-only ${lowerBin} version check.`,
        ...(prefix !== undefined ? { prefix } : {})
      };
    }
  }

  return {
    safeReadOnly: false,
    dangerous: false,
    reason: `Command "${lowerBin}" is not in the read-only inspection allowlist.`,
    ...(prefix !== undefined ? { prefix } : {})
  };
}

/**
 * Classifies whether a shell command line is strictly read-only, dangerous, or requires approval.
 * Handles multi-segment chains (`&&`, `||`, `;`, `|`) and permits `2>/dev/null` stderr suppression
 * while rejecting all other redirections, subshells, and mutating commands.
 */
export function classifyShellCommandSafety(command: string): ShellCommandSafetyClassification {
  const trimmed = command.trim();
  if (!trimmed) {
    return {
      safeReadOnly: false,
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
      dangerous: true,
      reason: 'Command matches a catastrophic system modification pattern.',
      ...(commandPrefix !== undefined ? { commandPrefix } : {})
    };
  }

  // Detect curl/wget piped directly into a shell interpreter
  if (
    parsed.segments.length >= 2 &&
    parsed.segments.some((seg) => /^(?:curl|wget)\b/i.test(seg)) &&
    parsed.segments.some((seg) => /^(?:sh|bash|zsh|dash|ksh|fish|python3?|node)\b/i.test(seg))
  ) {
    return {
      safeReadOnly: false,
      dangerous: true,
      reason: 'Piping remote download directly into an interpreter is dangerous.',
      ...(commandPrefix !== undefined ? { commandPrefix } : {})
    };
  }

  if (parsed.hasDangerousConstruct) {
    return {
      safeReadOnly: false,
      dangerous: true,
      reason: parsed.dangerReason ?? 'Contains unsafe shell expansion.',
      ...(commandPrefix !== undefined ? { commandPrefix } : {})
    };
  }

  if (parsed.hasBackgroundOperator) {
    return {
      safeReadOnly: false,
      dangerous: false,
      reason: 'Background execution (&) requires approval.',
      ...(commandPrefix !== undefined ? { commandPrefix } : {})
    };
  }

  if (parsed.segments.length === 0) {
    return {
      safeReadOnly: false,
      dangerous: false,
      reason: 'No executable command segments found.'
    };
  }

  let anyDangerous = false;
  let firstNonSafeReason: string | undefined;

  for (const seg of parsed.segments) {
    const res = classifySingleSegment(seg);
    if (res.dangerous) {
      anyDangerous = true;
    }
    if (!res.safeReadOnly && firstNonSafeReason === undefined) {
      firstNonSafeReason = res.reason;
    }
  }

  if (firstNonSafeReason === undefined && !anyDangerous) {
    return {
      safeReadOnly: true,
      dangerous: false,
      reason: 'Read-only inspection command.',
      ...(commandPrefix !== undefined ? { commandPrefix } : {})
    };
  }

  return {
    safeReadOnly: false,
    dangerous: anyDangerous,
    reason: firstNonSafeReason ?? 'Shell command requires approval.',
    ...(commandPrefix !== undefined ? { commandPrefix } : {})
  };
}

function matchesPrefixAtBoundary(segment: string, prefix: string): boolean {
  const normSeg = segment.trim().replace(/\s+/g, ' ').toLowerCase();
  const normPrefix = prefix.trim().replace(/\s+/g, ' ').toLowerCase();
  if (!normPrefix) {
    return false;
  }
  return normSeg === normPrefix || normSeg.startsWith(`${normPrefix} `);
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
    } else if (normCommand.includes(normPattern)) {
      return rawPattern;
    }
  }
  return undefined;
}

export function buildToolPermissionRuleKey(
  toolName: string,
  args: Record<string, unknown>
): string {
  if (toolName === 'run_shell') {
    const rawCommand = typeof args['command'] === 'string' ? args['command'].trim() : '';
    if (rawCommand) {
      const parsed = parseShellSegments(rawCommand);
      let firstPrefix: string | undefined;
      for (const seg of parsed.segments) {
        const segCheck = classifySingleSegment(seg);
        if (firstPrefix === undefined && segCheck.prefix !== undefined) {
          firstPrefix = segCheck.prefix;
        }
        if (!segCheck.safeReadOnly && segCheck.prefix !== undefined) {
          return `run_shell:${segCheck.prefix}`;
        }
      }
      if (firstPrefix !== undefined) {
        return `run_shell:${firstPrefix}`;
      }
    }
    return 'run_shell';
  }
  return toolName;
}

/**
 * Evaluates whether a tool invocation should be automatically allowed, require user approval,
 * or be denied under the active `ExecutionPermissionPolicy` and optional session allow rules.
 */
export function evaluateToolPermission(
  input: EvaluateToolPermissionInput
): ToolPermissionEvaluation {
  const { toolName, defaultPermission, isReadOnly, args, policy, sessionAllowRules } = input;
  const ruleKey = buildToolPermissionRuleKey(toolName, args);

  if (defaultPermission === 'deny') {
    return {
      decision: 'deny',
      reason: `Tool "${toolName}" is denied by tool definition.`,
      ruleKey
    };
  }

  const rawCommand =
    toolName === 'run_shell' && typeof args['command'] === 'string'
      ? args['command'].trim()
      : '';

  // Always check deniedCommandPatterns first — NEVER silently auto-allow a denied pattern!
  if (toolName === 'run_shell' && rawCommand.length > 0) {
    const matchedDenied = matchesDeniedPattern(rawCommand, policy.deniedCommandPatterns);
    if (matchedDenied !== undefined) {
      if (CATASTROPHIC_COMMAND_REGEX.test(rawCommand)) {
        return {
          decision: 'deny',
          reason: `Blocked catastrophic shell command matching denied pattern "${matchedDenied}".`,
          ruleKey
        };
      }
      return {
        decision: 'ask',
        reason: `Shell command matches denied pattern "${matchedDenied}" and requires explicit approval.`,
        ruleKey
      };
    }
  }

  // Read-only / auto-allow tools never prompt.
  if (isReadOnly || defaultPermission === 'auto_allow') {
    return {
      decision: 'allow',
      reason: 'Read-only or auto-allowed tool.',
      ruleKey
    };
  }

  // Full-auto mode permits everything except denied patterns (checked above).
  if (policy.mode === 'full_auto') {
    return {
      decision: 'allow',
      reason: 'Allowed by full_auto permission mode.',
      ruleKey
    };
  }

  // Check session-scoped user approvals ("Always allow for this session").
  if (sessionAllowRules) {
    if (toolName === 'run_shell') {
      const safety = classifyShellCommandSafety(rawCommand);
      const parsed = parseShellSegments(rawCommand);
      const sessionAllowsAllSegments =
        rawCommand.length > 0 &&
        !safety.dangerous &&
        !parsed.hasDangerousConstruct &&
        !parsed.hasBackgroundOperator &&
        parsed.segments.length > 0 &&
        (sessionAllowRules.has('run_shell') ||
          parsed.segments.every((seg) => {
            const segCheck = classifySingleSegment(seg);
            if (segCheck.dangerous) {
              return false;
            }
            if (segCheck.safeReadOnly) {
              return true;
            }
            const { hasUnsafeRedirection } = stripSafeRedirectionsAndInspect(seg);
            if (hasUnsafeRedirection) {
              return false;
            }
            return segCheck.prefix !== undefined && sessionAllowRules.has(`run_shell:${segCheck.prefix}`);
          }));
      if (sessionAllowsAllSegments) {
        return {
          decision: 'allow',
          reason: `Allowed by session rule "${ruleKey}".`,
          ruleKey
        };
      }
    } else if (sessionAllowRules.has(ruleKey) || sessionAllowRules.has(toolName)) {
      return {
        decision: 'allow',
        reason: `Allowed by session rule "${ruleKey}".`,
        ruleKey
      };
    }
  }

  if (policy.mode === 'ask') {
    return {
      decision: 'ask',
      reason: 'Approval required by ask permission mode.',
      ruleKey
    };
  }

  // Smart auto mode (`policy.mode === 'auto'`)
  if (toolName === 'edit_file' || toolName === 'write_file') {
    if (policy.workspaceWritePolicy === 'auto') {
      return {
        decision: 'allow',
        reason: 'Workspace file edits are auto-allowed by policy.',
        ruleKey
      };
    }
    return {
      decision: 'ask',
      reason: 'Workspace file edits require approval by policy.',
      ruleKey
    };
  }

  if (toolName === 'run_shell') {
    const safety = classifyShellCommandSafety(rawCommand);
    if (policy.allowSafeReadOnlyShell && safety.safeReadOnly && !safety.dangerous) {
      return {
        decision: 'allow',
        reason: safety.reason,
        ruleKey
      };
    }

    if (
      rawCommand.length > 0 &&
      !safety.dangerous &&
      policy.allowedCommandPrefixes.length > 0
    ) {
      const parsed = parseShellSegments(rawCommand);
      if (
        !parsed.hasDangerousConstruct &&
        !parsed.hasBackgroundOperator &&
        parsed.segments.length > 0
      ) {
        const allSegmentsPermitted = parsed.segments.every((seg) => {
          const segCheck = classifySingleSegment(seg);
          if (segCheck.dangerous) {
            return false;
          }
          if (policy.allowSafeReadOnlyShell && segCheck.safeReadOnly) {
            return true;
          }
          const { cleaned, hasUnsafeRedirection } = stripSafeRedirectionsAndInspect(seg);
          if (hasUnsafeRedirection) {
            return false;
          }
          return policy.allowedCommandPrefixes.some((prefix) =>
            matchesPrefixAtBoundary(cleaned, prefix)
          );
        });

        if (allSegmentsPermitted) {
          return {
            decision: 'allow',
            reason: 'Matched configured allowed command prefix.',
            ruleKey
          };
        }
      }
    }

    return {
      decision: 'ask',
      reason: safety.reason,
      ruleKey
    };
  }

  return {
    decision: 'ask',
    reason: `Mutating tool "${toolName}" requires approval.`,
    ruleKey
  };
}
