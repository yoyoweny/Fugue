import path from 'node:path';
import { CATASTROPHIC_COMMAND_REGEX } from './constants.js';
import {
  extractCommandPrefixFromTokens,
  hasRemoteDownloadPipedToInterpreter,
  parseShellSegments,
  stripSafeRedirectionsAndInspect,
  tokenizeSegment
} from './shell-parser.js';
import { classifySingleSegmentWithRecursion } from './shell-segment-classifier.js';
import type {
  ClassifyShellCommandOptions,
  SegmentClassification,
  SegmentClassificationContext,
  ShellCommandSafetyClassification
} from './types.js';

export { isHighRiskShellForDirectoryGrant } from './directory-grant-guard.js';

export function classifySingleSegment(
  rawSegment: string,
  context?: SegmentClassificationContext
): SegmentClassification {
  return classifySingleSegmentWithRecursion(
    rawSegment,
    classifyShellCommandSafetyInternal,
    context
  );
}

export function classifyShellCommandSafetyInternal(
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
