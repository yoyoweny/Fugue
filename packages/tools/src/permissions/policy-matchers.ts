import path from 'node:path';
import type { ExecutionPermissionPolicy } from '@fugue/protocol';
import { CATASTROPHIC_COMMAND_REGEX } from './constants.js';
import { classifySingleSegment } from './risk-classifier.js';
import {
  hasRemoteDownloadPipedToInterpreter,
  parseShellSegments,
  stripSafeRedirectionsAndInspect
} from './shell-parser.js';
import type { ParsedShellSegments } from './types.js';

export function matchesPrefixAtBoundary(segment: string, prefix: string): boolean {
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

export function matchesDeniedPattern(
  command: string,
  patterns: readonly string[]
): string | undefined {
  const normCommand = command.replace(/\s+/g, ' ').toLowerCase();
  for (const rawPattern of patterns) {
    const trimmed = rawPattern.trim();
    if (!trimmed) {
      continue;
    }
    const normPattern = trimmed.replace(/\s+/g, ' ').toLowerCase();
    const rawLower = rawPattern.toLowerCase();
    if (rawLower.endsWith(' ')) {
      if (normCommand.includes(`${normPattern} `) || normCommand === normPattern) {
        return rawPattern;
      }
    } else if (normPattern.endsWith(' /')) {
      if (matchesRootPathBoundary(normCommand, normPattern)) {
        return rawPattern;
      }
    } else if (normCommand.includes(normPattern)) {
      return rawPattern;
    }
  }
  return undefined;
}

export function hasEmbeddedHardBlockedCommand(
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

export function areShellSegmentsAllowedBySessionRules(params: {
  rawCommand: string;
  policy: ExecutionPermissionPolicy;
  sessionAllowRules: ReadonlySet<string>;
  workspaceRoot: string | undefined;
}): boolean {
  const { rawCommand, policy, sessionAllowRules, workspaceRoot } = params;
  const parsed = parseShellSegments(rawCommand);
  const hardBlocked =
    parsed.hasMalformedHeredoc ||
    parsed.hasMalformedConstruct ||
    parsed.segments.length === 0 ||
    hasRemoteDownloadPipedToInterpreter(parsed) ||
    hasEmbeddedHardBlockedCommand(parsed, policy.deniedCommandPatterns);

  if (hardBlocked) {
    return false;
  }
  if (sessionAllowRules.has('run_shell')) {
    return true;
  }

  let effectiveCwd: string | undefined =
    workspaceRoot && workspaceRoot.trim().length > 0 ? path.resolve(workspaceRoot) : undefined;
  let cwdOutsideAllowed = false;
  const safeLoopVars = new Set<string>();

  return parsed.segments.every((seg) => {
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
    if (segCheck.prefix !== undefined && sessionAllowRules.has(`run_shell:${segCheck.prefix}`)) {
      return true;
    }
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

export function areShellSegmentsAllowedByPrefixes(params: {
  rawCommand: string;
  policy: ExecutionPermissionPolicy;
  workspaceRoot: string | undefined;
}): boolean {
  const { rawCommand, policy, workspaceRoot } = params;
  const parsed = parseShellSegments(rawCommand);
  if (
    parsed.hasMalformedHeredoc ||
    parsed.hasMalformedConstruct ||
    hasRemoteDownloadPipedToInterpreter(parsed) ||
    parsed.segments.length === 0
  ) {
    return false;
  }

  let effectiveCwd: string | undefined =
    workspaceRoot && workspaceRoot.trim().length > 0 ? path.resolve(workspaceRoot) : undefined;
  let cwdOutsideAllowed = false;
  const safeLoopVars = new Set<string>();

  return parsed.segments.every((seg) => {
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
}
