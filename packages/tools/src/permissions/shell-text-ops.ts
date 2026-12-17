import path from 'node:path';
import { FIND_MUTATING_FLAGS } from './constants.js';
import type { RecursiveShellClassifier } from './types.js';
import {
  isAbsolutePathInWorkspaceOrTemp,
  isEffectiveCwdSafeForWorkspaceAuto,
  isPathWithinWorkspaceOrTemp,
  isStrictWorkspaceOrTempTarget
} from './workspace-paths.js';

export function isAwkScriptReadOnly(args: readonly string[]): boolean {
  let expectProgram = false;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]!;
    const lower = arg.toLowerCase();
    // GNU awk `-i inplace` / `--include inplace` modifies files in place
    if (lower === '-i' || lower.startsWith('-i') || lower === '--include' || lower.startsWith('--include=')) {
      return false;
    }
    if (arg === '-f' || arg === '--file') {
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

/**
 * Evaluates BSD (`sed -i '' expr file`) and GNU (`sed -i expr file`, `sed -i.bak -e expr file`)
 * in-place `sed` invocations for strict workspace/tmp containment.
 */
export function classifyInPlaceSedSegment(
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

  const hasAnchor =
    (workspaceRoot !== undefined && workspaceRoot.trim().length > 0) ||
    (effectiveCwd !== undefined && isAbsolutePathInWorkspaceOrTemp(effectiveCwd, workspaceRoot));

  const allContained = [...targetFiles, ...scriptFiles].every((filePath) => {
    if (!hasAnchor && !path.isAbsolute(filePath)) {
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

export function classifySortSegment(
  restArgs: readonly string[],
  effectiveCwd: string | undefined,
  cwdOutsideAllowed: boolean,
  workspaceRoot: string | undefined,
  safeLoopVars?: ReadonlySet<string>
): {
  safeReadOnly: boolean;
  safeWorkspaceAuto: boolean;
  writesWorkspaceFiles?: boolean;
  dangerous: boolean;
  reason: string;
} {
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
    return {
      safeReadOnly: false,
      safeWorkspaceAuto: safeTarget,
      writesWorkspaceFiles: true,
      dangerous: false,
      reason: safeTarget
        ? 'sort writing output inside workspace/tmp.'
        : 'sort with -o/--output writes files outside workspace/tmp.'
    };
  }
  return {
    safeReadOnly: true,
    safeWorkspaceAuto: true,
    dangerous: false,
    reason: 'Read-only sort command.'
  };
}

export function classifyFindSegment(
  restArgs: readonly string[],
  effectiveCwd: string | undefined,
  cwdOutsideAllowed: boolean,
  workspaceRoot: string | undefined,
  safeLoopVars: ReadonlySet<string> | undefined,
  depth: number,
  recursiveClassify: RecursiveShellClassifier
): {
  safeReadOnly: boolean;
  safeWorkspaceAuto: boolean;
  writesWorkspaceFiles?: boolean;
  dangerous: boolean;
  reason: string;
} {
  const hasMutatingFlag = restArgs.some((arg) => FIND_MUTATING_FLAGS.has(arg.toLowerCase()));
  if (!hasMutatingFlag) {
    return {
      safeReadOnly: true,
      safeWorkspaceAuto: true,
      dangerous: false,
      reason: 'Read-only find command.'
    };
  }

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
    return {
      safeReadOnly: false,
      safeWorkspaceAuto: false,
      writesWorkspaceFiles: true,
      dangerous: true,
      reason: 'find with mutating flags targeting paths outside workspace/tmp requires approval.'
    };
  }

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
        return {
          safeReadOnly: false,
          safeWorkspaceAuto: false,
          writesWorkspaceFiles: true,
          dangerous: true,
          reason: `find ${lowerArg} target "${outFile}" resolves outside workspace/tmp.`
        };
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
        return {
          safeReadOnly: false,
          safeWorkspaceAuto: false,
          writesWorkspaceFiles: true,
          dangerous: true,
          reason: 'find -exec command requires explicit approval.'
        };
      }
      const innerCheck = recursiveClassify(execTokens.join(' '), {
        workspaceRoot,
        depth: depth + 1,
        effectiveCwd,
        cwdOutsideAllowed
      });
      if (!innerCheck.safeWorkspaceAuto || innerCheck.dangerous) {
        return {
          safeReadOnly: false,
          safeWorkspaceAuto: false,
          writesWorkspaceFiles: true,
          dangerous: innerCheck.dangerous,
          reason: innerCheck.reason
        };
      }
      i = j;
    }
  }

  return {
    safeReadOnly: false,
    safeWorkspaceAuto: true,
    writesWorkspaceFiles: true,
    dangerous: false,
    reason: 'Workspace-scoped find cleanup inside workspace/tmp.'
  };
}
