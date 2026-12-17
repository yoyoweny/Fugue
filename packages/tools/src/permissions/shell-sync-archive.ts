import {
  PACKAGE_MANAGER_BINARIES,
  PACKAGE_MANAGER_BLOCKED_SUBCOMMANDS
} from './constants.js';
import {
  isPathWithinWorkspaceOrTemp,
  isStrictWorkspaceOrTempTarget
} from './workspace-paths.js';

export function isBlockedPackageManagerCommand(
  lowerBin: string,
  restArgs: readonly string[]
): string | null {
  if (!PACKAGE_MANAGER_BINARIES.has(lowerBin)) {
    return null;
  }

  const firstSub = restArgs.find((arg) => !arg.startsWith('-'))?.toLowerCase();
  if (firstSub && PACKAGE_MANAGER_BLOCKED_SUBCOMMANDS.has(firstSub)) {
    return `${lowerBin} ${firstSub} publishes or mutates remote registry state.`;
  }

  if (lowerBin === 'yarn' && firstSub === 'global') {
    return 'yarn global mutates system-wide packages.';
  }

  // Global installs (`npm i -g`, `npm install --global`, `pnpm add -g`, `bun add -g`, etc.)
  const hasGlobalFlag = restArgs.some(
    (arg) => arg === '-g' || arg === '--global' || arg === '--location=global'
  );
  if (hasGlobalFlag) {
    return `${lowerBin} with -g/--global mutates global host packages.`;
  }

  return null;
}

export function isRemoteHostSpec(token: string): boolean {
  if (/^(?:rsync|ssh):\/\//i.test(token)) {
    return true;
  }
  // Windows drive letter (not a remote host)
  if (/^[A-Za-z]:[\\/]/.test(token)) {
    return false;
  }
  // `user@host:path`, `[::1]:path`, or `host:path` (no leading `/` or `.` or `~` before `:`)
  return /^[^/\s.~$][^/\s]*:/.test(token);
}

export function classifyScpOrRsyncSegment(
  lowerBin: 'scp' | 'rsync',
  restArgs: readonly string[],
  effectiveCwd: string | undefined,
  cwdOutsideAllowed: boolean,
  workspaceRoot: string | undefined,
  safeLoopVars?: ReadonlySet<string>
): { safeWorkspaceAuto: boolean; writesFiles: boolean; dangerous: boolean; reason: string } {
  const scpValueFlags = new Set(['-c', '-F', '-i', '-J', '-l', '-o', '-P', '-S', '-D']);
  const rsyncValueFlags = new Set([
    '-e',
    '--rsh',
    '--exclude',
    '--include',
    '--exclude-from',
    '--include-from',
    '--filter',
    '-f',
    '--bwlimit',
    '--port',
    '--chmod',
    '--chown',
    '--compare-dest',
    '--copy-dest',
    '--link-dest',
    '--backup-dir',
    '--suffix',
    '--temp-dir',
    '-T',
    '--timeout',
    '--contimeout',
    '--max-size',
    '--min-size',
    '--modify-window',
    '--out-format',
    '--log-file',
    '--password-file',
    '--rsync-path',
    '--address',
    '--sockopts',
    '--block-size',
    '--compress-level',
    '--skip-compress',
    '-M'
  ]);
  const valueFlags = lowerBin === 'scp' ? scpValueFlags : rsyncValueFlags;

  const localPaths: string[] = [];
  let afterDoubleDash = false;
  for (let i = 0; i < restArgs.length; i += 1) {
    const arg = restArgs[i]!;
    if (!afterDoubleDash && arg === '--') {
      afterDoubleDash = true;
      continue;
    }
    if (!afterDoubleDash && arg.startsWith('-')) {
      if (valueFlags.has(arg)) {
        i += 1;
      }
      continue;
    }
    if (!isRemoteHostSpec(arg)) {
      localPaths.push(arg);
    }
  }

  for (const localPath of localPaths) {
    if (
      !isStrictWorkspaceOrTempTarget(
        localPath,
        effectiveCwd,
        cwdOutsideAllowed,
        workspaceRoot,
        safeLoopVars
      )
    ) {
      return {
        safeWorkspaceAuto: false,
        writesFiles: false,
        dangerous: true,
        reason: `${lowerBin} local path "${localPath}" resolves outside workspace/tmp.`
      };
    }
  }

  return {
    safeWorkspaceAuto: true,
    writesFiles: false,
    dangerous: false,
    reason: `Workspace-scoped remote transfer (${lowerBin}).`
  };
}

export function classifyTarSegment(
  restArgs: readonly string[],
  effectiveCwd: string | undefined,
  cwdOutsideAllowed: boolean,
  workspaceRoot: string | undefined,
  safeLoopVars?: ReadonlySet<string>
): { safeWorkspaceAuto: boolean; writesFiles: boolean; dangerous: boolean; reason: string } {
  let isCreate = false;
  let isExtract = false;
  let archiveFile: string | undefined;
  let targetDir: string | undefined;

  for (let i = 0; i < restArgs.length; i += 1) {
    const arg = restArgs[i]!;
    if (arg === '--') {
      break;
    }
    if (i === 0 && !arg.startsWith('-') && /^[A-Za-z]+$/.test(arg)) {
      if (arg.includes('c')) isCreate = true;
      if (arg.includes('x')) isExtract = true;
      if (arg.includes('f')) {
        archiveFile = restArgs[i + 1];
        i += 1;
      }
      continue;
    }
    if (arg === '-c' || arg === '--create') {
      isCreate = true;
      continue;
    }
    if (arg === '-x' || arg === '--extract' || arg === '--get') {
      isExtract = true;
      continue;
    }
    if (arg === '-f' || arg === '--file') {
      archiveFile = restArgs[i + 1];
      i += 1;
      continue;
    }
    if (arg.startsWith('--file=')) {
      archiveFile = arg.slice('--file='.length);
      continue;
    }
    if (arg === '-C' || arg === '--directory') {
      targetDir = restArgs[i + 1];
      i += 1;
      continue;
    }
    if (arg.startsWith('--directory=')) {
      targetDir = arg.slice('--directory='.length);
      continue;
    }
    if (arg.startsWith('-') && !arg.startsWith('--')) {
      if (arg.includes('c')) isCreate = true;
      if (arg.includes('x')) isExtract = true;
      if (arg.endsWith('f')) {
        archiveFile = restArgs[i + 1];
        i += 1;
      }
    }
  }

  if (
    targetDir !== undefined &&
    !isStrictWorkspaceOrTempTarget(targetDir, effectiveCwd, cwdOutsideAllowed, workspaceRoot, safeLoopVars)
  ) {
    return {
      safeWorkspaceAuto: false,
      writesFiles: isExtract,
      dangerous: false,
      reason: `tar -C target "${targetDir}" resolves outside workspace/tmp.`
    };
  }

  if (
    isCreate &&
    archiveFile !== undefined &&
    archiveFile !== '-' &&
    !isStrictWorkspaceOrTempTarget(archiveFile, effectiveCwd, cwdOutsideAllowed, workspaceRoot, safeLoopVars)
  ) {
    return {
      safeWorkspaceAuto: false,
      writesFiles: true,
      dangerous: false,
      reason: `tar output archive "${archiveFile}" resolves outside workspace/tmp.`
    };
  }

  if (isExtract && targetDir === undefined && cwdOutsideAllowed) {
    return {
      safeWorkspaceAuto: false,
      writesFiles: true,
      dangerous: false,
      reason: 'tar extract outside workspace/tmp requires approval.'
    };
  }

  if (
    cwdOutsideAllowed &&
    !targetDir &&
    !(archiveFile && isPathWithinWorkspaceOrTemp(archiveFile, effectiveCwd, workspaceRoot, safeLoopVars))
  ) {
    return {
      safeWorkspaceAuto: false,
      writesFiles: isCreate || isExtract,
      dangerous: false,
      reason: 'tar invoked outside workspace/tmp requires approval.'
    };
  }

  const writesLocalFiles = isExtract || (isCreate && archiveFile !== undefined && archiveFile !== '-');
  return {
    safeWorkspaceAuto: true,
    writesFiles: writesLocalFiles,
    dangerous: false,
    reason: 'Workspace-scoped tar archive command.'
  };
}
