import {
  GIT_LOCAL_WORKSPACE_AUTO_SUBCOMMANDS,
  GIT_READONLY_SUBCOMMANDS
} from './constants.js';
import {
  isEffectiveCwdSafeForWorkspaceAuto,
  isPathWithinWorkspaceOrTemp
} from './workspace-paths.js';

export function classifyGitSegment(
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
  prefix: string;
} {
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
      return {
        safeReadOnly: true,
        safeWorkspaceAuto: true,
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
    return {
      safeReadOnly: false,
      safeWorkspaceAuto: false,
      dangerous: false,
      reason: 'Incomplete git command.',
      prefix: 'git'
    };
  }

  if (GIT_READONLY_SUBCOMMANDS.has(sub)) {
    return {
      safeReadOnly: true,
      safeWorkspaceAuto: true,
      dangerous: false,
      reason: `Read-only git ${sub} command.`,
      prefix: gitPrefix
    };
  }

  // Redline 4: Irreversible remote publish & destructive worktree wipes ALWAYS ask in auto.
  if (sub === 'push') {
    return {
      safeReadOnly: false,
      safeWorkspaceAuto: false,
      dangerous: true,
      reason: 'git push modifies remote repository state and requires explicit approval.',
      prefix: gitPrefix
    };
  }

  if (sub === 'clean') {
    return {
      safeReadOnly: false,
      safeWorkspaceAuto: false,
      dangerous: true,
      reason: 'git clean permanently deletes untracked files and requires explicit approval.',
      prefix: gitPrefix
    };
  }

  if (sub === 'reset') {
    const isHardReset = subArgs.some((a) => a === '--hard' || a === '--merge');
    if (isHardReset) {
      return {
        safeReadOnly: false,
        safeWorkspaceAuto: false,
        dangerous: true,
        reason: 'git reset --hard discards uncommitted work and requires explicit approval.',
        prefix: gitPrefix
      };
    }
    const inWorkspace =
      !gitDirOverrideOutside &&
      !cwdOutsideAllowed &&
      isEffectiveCwdSafeForWorkspaceAuto(effectiveCwd, workspaceRoot);
    return {
      safeReadOnly: false,
      safeWorkspaceAuto: inWorkspace,
      writesWorkspaceFiles: true,
      dangerous: false,
      reason: inWorkspace
        ? 'Workspace-scoped non-hard git reset.'
        : 'git reset outside workspace requires approval.',
      prefix: gitPrefix
    };
  }

  if (sub === 'stash') {
    const isReadOnlyStashList = subArgs[0]?.toLowerCase() === 'list';
    const inWorkspace =
      !gitDirOverrideOutside &&
      !cwdOutsideAllowed &&
      isEffectiveCwdSafeForWorkspaceAuto(effectiveCwd, workspaceRoot);
    return {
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
    const inWorkspace =
      !gitDirOverrideOutside &&
      !cwdOutsideAllowed &&
      isEffectiveCwdSafeForWorkspaceAuto(effectiveCwd, workspaceRoot);
    return {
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
    const inWorkspace =
      !gitDirOverrideOutside &&
      !cwdOutsideAllowed &&
      isEffectiveCwdSafeForWorkspaceAuto(effectiveCwd, workspaceRoot);
    return {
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
    };
  }

  if (sub === 'remote') {
    const isReadOnlyRemote =
      subArgs.length === 0 ||
      (subArgs.length === 1 && (subArgs[0] === '-v' || subArgs[0] === '--verbose')) ||
      subArgs[0] === 'show' ||
      subArgs[0] === 'get-url';
    return {
      safeReadOnly: isReadOnlyRemote,
      safeWorkspaceAuto: isReadOnlyRemote,
      dangerous: false,
      reason: isReadOnlyRemote
        ? 'Read-only git remote inspection.'
        : 'git remote mutation requires approval.',
      prefix: gitPrefix
    };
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
    return {
      safeReadOnly: false,
      safeWorkspaceAuto: inWorkspace,
      writesWorkspaceFiles: true,
      dangerous: false,
      reason: inWorkspace
        ? `Workspace-scoped local git ${sub} operation.`
        : `git ${sub} targeting outside workspace requires approval.`,
      prefix: gitPrefix
    };
  }

  return {
    safeReadOnly: false,
    safeWorkspaceAuto: false,
    dangerous: false,
    reason: `git ${sub} requires approval.`,
    prefix: gitPrefix
  };
}
