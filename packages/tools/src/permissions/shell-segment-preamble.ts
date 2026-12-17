import {
  BARE_CONTROL_FLOW_KEYWORDS,
  COMPOUND_LEADING_KEYWORDS
} from './constants.js';
import { extractCommandPrefixFromTokens } from './shell-parser.js';
import type { RedirectionScanResult, SegmentClassification } from './types.js';
import { isPathWithinWorkspaceOrTemp, isSafeForLoopWord } from './workspace-paths.js';

export interface PreambleResolution {
  /** Early classification when segment is a bare keyword, for-loop, assignment, bare env, or empty. */
  earlyResult?: SegmentClassification;
  /** Index of the effective executable binary token in `tokens`. */
  binIdx: number;
  /** Fallback prefix extracted before unwrapping env/nohup. */
  fallbackPrefix?: string;
}

export function resolveSegmentPreamble(
  tokens: readonly string[],
  redir: RedirectionScanResult,
  effectiveCwd: string | undefined,
  cwdOutsideAllowed: boolean,
  workspaceRoot: string | undefined,
  safeLoopVars?: ReadonlySet<string>
): PreambleResolution {
  let idx = 0;

  if (tokens.length === 1 && BARE_CONTROL_FLOW_KEYWORDS.has(tokens[0]!.toLowerCase())) {
    const keyword = tokens[0]!.toLowerCase();
    const redirAllowed =
      !redir.hasHeredocOrMalformedRedirection &&
      redir.outputRedirectionTargets.every((t) =>
        isPathWithinWorkspaceOrTemp(t, effectiveCwd, workspaceRoot, safeLoopVars)
      );
    return {
      binIdx: 0,
      earlyResult: {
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
      }
    };
  }

  while (
    idx < tokens.length &&
    COMPOUND_LEADING_KEYWORDS.has(tokens[idx]!.toLowerCase()) &&
    idx + 1 < tokens.length
  ) {
    idx += 1;
  }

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
        binIdx: idx,
        earlyResult: {
          safeReadOnly: !redir.hasUnsafeRedirection,
          safeWorkspaceAuto: !redir.hasUnsafeRedirection || redirAllowed,
          writesWorkspaceFiles: redir.outputRedirectionTargets.length > 0,
          dangerous: false,
          reason: `POSIX for-loop header (${loopVar}).`,
          prefix: 'for',
          ...(allWordsSafe ? { declaredSafeLoopVar: loopVar } : {})
        }
      };
    }
    return {
      binIdx: idx,
      earlyResult: {
        safeReadOnly: false,
        safeWorkspaceAuto: false,
        writesWorkspaceFiles: redir.outputRedirectionTargets.length > 0,
        dangerous: false,
        reason: 'Malformed or non-standard for-loop header.',
        prefix: 'for'
      }
    };
  }

  const fallbackPrefix = extractCommandPrefixFromTokens(tokens.slice(idx));

  // Strip leading simple KEY=value env assignments
  const assignStartIdx = idx;
  while (idx < tokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[idx]!)) {
    idx += 1;
  }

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
      binIdx: idx,
      earlyResult: {
        safeReadOnly: false,
        safeWorkspaceAuto: !cwdOutsideAllowed && (!redir.hasUnsafeRedirection || redirAllowed),
        writesWorkspaceFiles: redir.outputRedirectionTargets.length > 0,
        dangerous: false,
        reason: 'Shell variable assignment.',
        ...(declaredSafeVar !== undefined ? { declaredSafeLoopVar: declaredSafeVar } : {})
      }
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
        const redirAllowed =
          !redir.hasHeredocOrMalformedRedirection &&
          redir.outputRedirectionTargets.every((t) =>
            isPathWithinWorkspaceOrTemp(t, effectiveCwd, workspaceRoot, safeLoopVars)
          );
        return {
          binIdx: idx,
          earlyResult: {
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
          }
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

  return {
    binIdx: idx,
    ...(fallbackPrefix !== undefined ? { fallbackPrefix } : {})
  };
}

export function applySegmentRedirections(
  redir: RedirectionScanResult,
  redirectionsAllInWorkspace: boolean,
  effectivePrefix: string | undefined,
  base: {
    safeReadOnly: boolean;
    safeWorkspaceAuto: boolean;
    writesWorkspaceFiles?: boolean;
    dangerous: boolean;
    reason: string;
    prefix?: string;
    nextCwd?: string;
    nextCwdOutsideAllowed?: boolean;
  }
): SegmentClassification {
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
}
