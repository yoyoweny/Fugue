import path from 'node:path';
import {
  BARE_CONTROL_FLOW_KEYWORDS,
  BREW_READONLY_SUBCOMMANDS,
  CATASTROPHIC_COMMAND_REGEX,
  COMPOUND_LEADING_KEYWORDS,
  DIRECTORY_GRANT_BLOCKED_BINARIES,
  FIND_MUTATING_FLAGS,
  PACKAGE_MANAGER_BINARIES,
  SHELL_INTERPRETER_BINARIES
} from './constants.js';
import {
  hasRemoteDownloadPipedToInterpreter,
  parseShellSegments,
  stripSafeRedirectionsAndInspect,
  tokenizeSegment
} from './shell-parser.js';
import { isBlockedPackageManagerCommand } from './shell-sync-archive.js';

/**
 * Returns true if a shell command performs destructive, privileged, remote-mutating,
 * or opaque execution that MUST NEVER be auto-allowed by a session directory grant.
 */
export function isHighRiskShellForDirectoryGrant(command: string): boolean {
  const trimmed = command.trim();
  if (!trimmed || CATASTROPHIC_COMMAND_REGEX.test(trimmed)) {
    return true;
  }

  const parsed = parseShellSegments(trimmed);
  if (
    parsed.hasMalformedHeredoc ||
    parsed.hasMalformedConstruct ||
    parsed.hasCommandSubstitution ||
    parsed.hasBackgroundOperator ||
    parsed.segments.length === 0 ||
    hasRemoteDownloadPipedToInterpreter(parsed)
  ) {
    return true;
  }

  for (const seg of parsed.segments) {
    const redir = stripSafeRedirectionsAndInspect(seg);
    if (redir.hasHeredocOrMalformedRedirection) {
      return true;
    }
    const tokens = tokenizeSegment(redir.cleaned);
    if (tokens.length === 0) {
      continue;
    }
    if (tokens.length === 1 && BARE_CONTROL_FLOW_KEYWORDS.has(tokens[0]!.toLowerCase())) {
      continue;
    }

    let idx = 0;
    while (
      idx < tokens.length &&
      COMPOUND_LEADING_KEYWORDS.has(tokens[idx]!.toLowerCase()) &&
      idx + 1 < tokens.length
    ) {
      idx += 1;
    }
    if (tokens[idx]?.toLowerCase() === 'for') {
      continue;
    }
    while (idx < tokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[idx]!)) {
      idx += 1;
    }
    while (idx < tokens.length) {
      const wrapper = tokens[idx]?.toLowerCase();
      if (wrapper === 'env') {
        const afterEnv = tokens.slice(idx + 1);
        const nonAssignIdx = afterEnv.findIndex(
          (t) => !t.startsWith('-') && !/^[A-Za-z_][A-Za-z0-9_]*=/.test(t)
        );
        if (nonAssignIdx === -1) {
          idx = tokens.length;
          break;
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
      continue;
    }
    const lowerBin = bin.toLowerCase();
    const effectiveBin = lowerBin.startsWith('/') ? path.posix.basename(lowerBin) : lowerBin;
    const restArgs = tokens.slice(idx + 1);

    if (
      DIRECTORY_GRANT_BLOCKED_BINARIES.has(effectiveBin) ||
      SHELL_INTERPRETER_BINARIES.has(effectiveBin)
    ) {
      return true;
    }

    if (effectiveBin === 'brew') {
      const brewSub = restArgs
        .find((a) => !a.startsWith('-') || a === '--version' || a === '-v')
        ?.toLowerCase();
      if (!brewSub || !BREW_READONLY_SUBCOMMANDS.has(brewSub)) {
        return true;
      }
    }

    if (effectiveBin === 'git') {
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
        break;
      }
      const sub = restArgs[subIdx]?.toLowerCase();
      const subArgs = restArgs.slice(subIdx + 1);
      if (
        !sub ||
        sub.startsWith('-') ||
        sub === 'push' ||
        sub === 'clean' ||
        sub === 'remote' ||
        (sub === 'reset' && subArgs.some((a) => a === '--hard' || a === '--merge'))
      ) {
        return true;
      }
    }

    if (
      effectiveBin === 'find' &&
      restArgs.some((arg) => FIND_MUTATING_FLAGS.has(arg.toLowerCase()))
    ) {
      return true;
    }

    if (
      PACKAGE_MANAGER_BINARIES.has(effectiveBin) &&
      isBlockedPackageManagerCommand(effectiveBin, restArgs) !== null
    ) {
      return true;
    }

    if (
      (effectiveBin === 'curl' || effectiveBin === 'wget') &&
      restArgs.some(
        (arg) =>
          arg === '-T' ||
          arg === '--upload-file' ||
          arg.startsWith('--upload-file=') ||
          arg === '--post-file' ||
          arg.startsWith('--post-file=') ||
          arg.includes('@')
      )
    ) {
      return true;
    }
  }

  return false;
}
