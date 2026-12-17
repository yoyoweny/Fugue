import path from 'node:path';
import {
  HOST_PRIVILEGE_OR_OS_CONTROL_BINARIES,
  LOCAL_HOST_PACKAGE_MANAGER_BINARIES,
  PACKAGE_MANAGER_BINARIES,
  PURE_READONLY_COMMANDS,
  SHELL_INTERPRETER_BINARIES,
  WORKSPACE_AUTO_FILE_CREATION_BINARIES
} from './constants.js';
import {
  classifyAwkSegment,
  classifyBrewSegment,
  classifySedSegment,
  classifyShellInterpreterSegment,
  classifyVersionCheckSegment
} from './shell-builtin-ops.js';
import {
  classifyStrictFileMutationSegment,
  classifyWorkspaceFileCreationSegment
} from './shell-file-mutations.js';
import { classifyGitSegment } from './shell-git.js';
import { classifyCurlOrWgetSegment } from './shell-network-ops.js';
import {
  extractCommandPrefixFromTokens,
  stripSafeRedirectionsAndInspect,
  tokenizeSegment
} from './shell-parser.js';
import {
  applySegmentRedirections,
  resolveSegmentPreamble
} from './shell-segment-preamble.js';
import {
  classifyScpOrRsyncSegment,
  classifyTarSegment,
  isBlockedPackageManagerCommand
} from './shell-sync-archive.js';
import {
  classifyFindSegment,
  classifySortSegment
} from './shell-text-ops.js';
import type {
  RecursiveShellClassifier,
  SegmentClassification,
  SegmentClassificationContext
} from './types.js';
import {
  isEffectiveCwdSafeForWorkspaceAuto,
  isPathWithinWorkspaceOrTemp,
  resolveNextCwd
} from './workspace-paths.js';

export function classifySingleSegmentWithRecursion(
  rawSegment: string,
  recursiveClassify: RecursiveShellClassifier,
  context?: SegmentClassificationContext
): SegmentClassification {
  const effectiveCwd = context?.effectiveCwd;
  const cwdOutsideAllowed = context?.cwdOutsideAllowed ?? false;
  const workspaceRoot = context?.workspaceRoot;
  const safeLoopVars = context?.safeLoopVars;
  const depth = context?.depth ?? 0;

  const redir = stripSafeRedirectionsAndInspect(rawSegment);
  const tokens = tokenizeSegment(redir.cleaned);

  const preamble = resolveSegmentPreamble(
    tokens,
    redir,
    effectiveCwd,
    cwdOutsideAllowed,
    workspaceRoot,
    safeLoopVars
  );
  if (preamble.earlyResult !== undefined) {
    return preamble.earlyResult;
  }

  const idx = preamble.binIdx;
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
  const effectiveBin = lowerBin.startsWith('/') ? path.posix.basename(lowerBin) : lowerBin;
  const restArgs = tokens.slice(idx + 1);
  const effectivePrefix =
    extractCommandPrefixFromTokens(tokens.slice(idx)) ?? preamble.fallbackPrefix;

  const redirectionsAllInWorkspace =
    !redir.hasHeredocOrMalformedRedirection &&
    redir.outputRedirectionTargets.every((t) =>
      isPathWithinWorkspaceOrTemp(t, effectiveCwd, workspaceRoot, safeLoopVars)
    );

  const finalize = (base: Parameters<typeof applySegmentRedirections>[3]): SegmentClassification =>
    applySegmentRedirections(redir, redirectionsAllInWorkspace, effectivePrefix, base);

  if (HOST_PRIVILEGE_OR_OS_CONTROL_BINARIES.has(effectiveBin)) {
    return finalize({
      safeReadOnly: false,
      safeWorkspaceAuto: false,
      dangerous: true,
      reason: `Host privilege or OS control command "${effectiveBin}" requires explicit approval.`
    });
  }

  if (LOCAL_HOST_PACKAGE_MANAGER_BINARIES.has(effectiveBin)) {
    return finalize({
      safeReadOnly: false,
      safeWorkspaceAuto: false,
      dangerous: false,
      reason: `Local host package manager "${effectiveBin}" requires explicit approval.`
    });
  }

  if (effectiveBin === 'brew') {
    return finalize(classifyBrewSegment(restArgs));
  }

  if (effectiveBin === 'eval' || effectiveBin === 'exec') {
    return finalize({
      safeReadOnly: false,
      safeWorkspaceAuto: false,
      dangerous: true,
      reason: `Shell builtin "${effectiveBin}" requires explicit approval.`
    });
  }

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
    return finalize({
      safeReadOnly: false,
      safeWorkspaceAuto: strictRes.safeWorkspaceAuto,
      writesWorkspaceFiles: strictRes.writesFiles,
      dangerous: strictRes.dangerous,
      reason: strictRes.reason
    });
  }

  if (effectiveBin === 'scp' || effectiveBin === 'rsync') {
    const transferRes = classifyScpOrRsyncSegment(
      effectiveBin,
      restArgs,
      effectiveCwd,
      cwdOutsideAllowed,
      workspaceRoot,
      safeLoopVars
    );
    return finalize({
      safeReadOnly: false,
      safeWorkspaceAuto: transferRes.safeWorkspaceAuto,
      writesWorkspaceFiles: transferRes.writesFiles,
      dangerous: transferRes.dangerous,
      reason: transferRes.reason
    });
  }

  if (effectiveBin === 'ssh') {
    return finalize({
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
    return finalize({
      safeReadOnly: false,
      safeWorkspaceAuto: tarRes.safeWorkspaceAuto,
      writesWorkspaceFiles: tarRes.writesFiles,
      dangerous: tarRes.dangerous,
      reason: tarRes.reason
    });
  }

  if (effectiveBin === 'cd') {
    const cdResolution = resolveNextCwd(restArgs, effectiveCwd, workspaceRoot);
    return finalize({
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
    return finalize({
      safeReadOnly: true,
      safeWorkspaceAuto: true,
      dangerous: false,
      reason: `Read-only command "${effectiveBin}".`
    });
  }

  if (effectiveBin === 'sort') {
    return finalize(
      classifySortSegment(restArgs, effectiveCwd, cwdOutsideAllowed, workspaceRoot, safeLoopVars)
    );
  }

  if (effectiveBin === 'find') {
    return finalize(
      classifyFindSegment(
        restArgs,
        effectiveCwd,
        cwdOutsideAllowed,
        workspaceRoot,
        safeLoopVars,
        depth,
        recursiveClassify
      )
    );
  }

  if (effectiveBin === 'sed') {
    return finalize(
      classifySedSegment(restArgs, effectiveCwd, cwdOutsideAllowed, workspaceRoot, safeLoopVars)
    );
  }

  if (effectiveBin === 'awk') {
    return finalize(classifyAwkSegment(restArgs, cwdOutsideAllowed));
  }

  if (effectiveBin === 'git') {
    return finalize(
      classifyGitSegment(restArgs, effectiveCwd, cwdOutsideAllowed, workspaceRoot, safeLoopVars)
    );
  }

  const versionResult = classifyVersionCheckSegment(effectiveBin, restArgs);
  if (versionResult !== undefined) {
    return finalize(versionResult);
  }

  if (PACKAGE_MANAGER_BINARIES.has(effectiveBin)) {
    const blockedPmReason = isBlockedPackageManagerCommand(effectiveBin, restArgs);
    if (blockedPmReason !== null) {
      return finalize({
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
    return finalize({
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
    return finalize({
      safeReadOnly: false,
      safeWorkspaceAuto: fileRes.safeWorkspaceAuto,
      writesWorkspaceFiles: true,
      dangerous: false,
      reason: fileRes.reason
    });
  }

  if (SHELL_INTERPRETER_BINARIES.has(effectiveBin)) {
    return finalize(
      classifyShellInterpreterSegment(
        effectiveBin,
        restArgs,
        effectiveCwd,
        cwdOutsideAllowed,
        workspaceRoot,
        depth,
        recursiveClassify
      )
    );
  }

  if (cwdOutsideAllowed || !isEffectiveCwdSafeForWorkspaceAuto(effectiveCwd, workspaceRoot)) {
    return finalize({
      safeReadOnly: false,
      safeWorkspaceAuto: false,
      dangerous: false,
      reason: `Command "${effectiveBin}" invoked outside workspace/tmp requires approval.`
    });
  }

  return finalize({
    safeReadOnly: false,
    safeWorkspaceAuto: true,
    dangerous: false,
    reason: `Workspace-scoped command "${effectiveBin}".`
  });
}
