import {
  BREW_READONLY_SUBCOMMANDS,
  VERSION_CHECK_COMMANDS
} from './constants.js';
import { classifyInPlaceSedSegment, isAwkScriptReadOnly } from './shell-text-ops.js';
import type { RecursiveShellClassifier } from './types.js';
import { isEffectiveCwdSafeForWorkspaceAuto } from './workspace-paths.js';

export interface BaseSegmentResult {
  safeReadOnly: boolean;
  safeWorkspaceAuto: boolean;
  writesWorkspaceFiles?: boolean;
  dangerous: boolean;
  reason: string;
  prefix?: string;
}

export function classifyBrewSegment(restArgs: readonly string[]): BaseSegmentResult {
  const brewSub = restArgs
    .find(
      (a) =>
        !a.startsWith('-') ||
        a === '--version' ||
        a === '-v' ||
        a === '--prefix' ||
        a === '--cellar' ||
        a === '--repository'
    )
    ?.toLowerCase();
  const isReadOnlyBrew = brewSub !== undefined && BREW_READONLY_SUBCOMMANDS.has(brewSub);
  return {
    safeReadOnly: isReadOnlyBrew,
    safeWorkspaceAuto: isReadOnlyBrew,
    dangerous: false,
    reason: isReadOnlyBrew
      ? `Read-only brew ${brewSub} inspection.`
      : `Local Homebrew mutation ("${brewSub ? `brew ${brewSub}` : 'brew'}") requires explicit approval.`
  };
}

export function classifySedSegment(
  restArgs: readonly string[],
  effectiveCwd: string | undefined,
  cwdOutsideAllowed: boolean,
  workspaceRoot: string | undefined,
  safeLoopVars?: ReadonlySet<string>
): BaseSegmentResult {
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
    return {
      safeReadOnly: false,
      safeWorkspaceAuto: sedRes.safeWorkspaceAuto,
      writesWorkspaceFiles: true,
      dangerous: sedRes.dangerous,
      reason: sedRes.reason
    };
  }
  return {
    safeReadOnly: true,
    safeWorkspaceAuto: true,
    dangerous: false,
    reason: 'Read-only sed stream inspection.'
  };
}

export function classifyAwkSegment(
  restArgs: readonly string[],
  cwdOutsideAllowed: boolean
): BaseSegmentResult {
  const readOnlyAwk = isAwkScriptReadOnly(restArgs);
  return {
    safeReadOnly: readOnlyAwk,
    safeWorkspaceAuto: readOnlyAwk || !cwdOutsideAllowed,
    writesWorkspaceFiles: !readOnlyAwk,
    dangerous: false,
    reason: readOnlyAwk
      ? 'Read-only awk text inspection.'
      : cwdOutsideAllowed
        ? 'awk invoked outside workspace/tmp requires approval.'
        : 'Workspace-scoped awk processing.'
  };
}

export function classifyVersionCheckSegment(
  effectiveBin: string,
  restArgs: readonly string[]
): BaseSegmentResult | undefined {
  if (!VERSION_CHECK_COMMANDS.has(effectiveBin)) {
    return undefined;
  }
  const isVersionOnly =
    restArgs.length === 1 &&
    (restArgs[0] === '-v' ||
      restArgs[0] === '-V' ||
      restArgs[0] === '--version' ||
      restArgs[0] === 'version');
  if (!isVersionOnly) {
    return undefined;
  }
  return {
    safeReadOnly: true,
    safeWorkspaceAuto: true,
    dangerous: false,
    reason: `Read-only ${effectiveBin} version check.`
  };
}

export function classifyShellInterpreterSegment(
  effectiveBin: string,
  restArgs: readonly string[],
  effectiveCwd: string | undefined,
  cwdOutsideAllowed: boolean,
  workspaceRoot: string | undefined,
  depth: number,
  recursiveClassify: RecursiveShellClassifier
): BaseSegmentResult {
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
      return {
        safeReadOnly: false,
        safeWorkspaceAuto: false,
        dangerous: false,
        reason: `Nested ${effectiveBin} -c depth exceeded; requires approval.`
      };
    }
    const innerCheck = recursiveClassify(inlineCmd, {
      workspaceRoot,
      depth: depth + 1,
      effectiveCwd,
      cwdOutsideAllowed
    });
    return {
      safeReadOnly: false,
      safeWorkspaceAuto: innerCheck.safeWorkspaceAuto && !innerCheck.dangerous,
      writesWorkspaceFiles: innerCheck.writesWorkspaceFiles ?? false,
      dangerous: innerCheck.dangerous,
      reason: innerCheck.safeWorkspaceAuto
        ? `Workspace-scoped ${effectiveBin} -c command.`
        : innerCheck.reason
    };
  }
  if (cwdOutsideAllowed || !isEffectiveCwdSafeForWorkspaceAuto(effectiveCwd, workspaceRoot)) {
    return {
      safeReadOnly: false,
      safeWorkspaceAuto: false,
      dangerous: false,
      reason: `Command "${effectiveBin}" invoked outside workspace/tmp requires approval.`
    };
  }
  return {
    safeReadOnly: false,
    safeWorkspaceAuto: true,
    dangerous: false,
    reason: `Workspace-scoped ${effectiveBin} script execution.`
  };
}
