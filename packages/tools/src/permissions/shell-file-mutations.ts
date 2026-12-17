import {
  hasKnownContainmentAnchor,
  isEffectiveCwdSafeForWorkspaceAuto,
  isPathWithinWorkspaceOrTemp,
  isStrictWorkspaceOrTempTarget
} from './workspace-paths.js';

export function classifyWorkspaceFileCreationSegment(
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
      if (
        (lowerBin === 'mkdir' && (arg === '-m' || arg === '--mode')) ||
        (lowerBin === 'touch' && (arg === '-t' || arg === '-d' || arg === '--date')) ||
        ((lowerBin === 'cp' || lowerBin === 'mv') && (arg === '-S' || arg === '--suffix'))
      ) {
        i += 1;
        continue;
      }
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

export function classifyStrictFileMutationSegment(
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
