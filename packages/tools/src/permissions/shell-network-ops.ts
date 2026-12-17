import {
  isEffectiveCwdSafeForWorkspaceAuto,
  isPathWithinWorkspaceOrTemp
} from './workspace-paths.js';

export function classifyCurlOrWgetSegment(
  lowerBin: 'curl' | 'wget',
  restArgs: readonly string[],
  effectiveCwd: string | undefined,
  cwdOutsideAllowed: boolean,
  workspaceRoot: string | undefined,
  safeLoopVars?: ReadonlySet<string>
): { safeWorkspaceAuto: boolean; writesFiles: boolean; dangerous: boolean; reason: string } {
  let writesFiles = false;

  for (let i = 0; i < restArgs.length; i += 1) {
    const arg = restArgs[i]!;

    // Block arbitrary file uploads or secret file exfiltration (`@path`)
    if (
      arg === '-T' ||
      arg === '--upload-file' ||
      arg.startsWith('--upload-file=') ||
      arg === '--post-file' ||
      arg.startsWith('--post-file=')
    ) {
      return {
        safeWorkspaceAuto: false,
        writesFiles: false,
        dangerous: false,
        reason: `${lowerBin} file upload requires approval.`
      };
    }

    if (
      arg === '-F' ||
      arg === '--form' ||
      arg === '--form-string' ||
      arg === '-d' ||
      arg === '--data' ||
      arg === '--data-binary' ||
      arg === '--data-raw' ||
      arg === '--data-ascii' ||
      arg === '--data-urlencode'
    ) {
      const nextVal = restArgs[i + 1] ?? '';
      const atIdx = nextVal.indexOf('@');
      if (atIdx !== -1) {
        const uploadPath = nextVal.slice(atIdx + 1).split(';')[0] ?? '';
        if (!isPathWithinWorkspaceOrTemp(uploadPath, effectiveCwd, workspaceRoot)) {
          return {
            safeWorkspaceAuto: false,
            writesFiles: false,
            dangerous: true,
            reason: `${lowerBin} reading external file "${uploadPath}" requires approval.`
          };
        }
      }
      i += 1;
      continue;
    }

    if (
      arg.startsWith('--form=') ||
      arg.startsWith('--data=') ||
      arg.startsWith('--data-binary=') ||
      arg.startsWith('-d@') ||
      arg.startsWith('-F')
    ) {
      const atIdx = arg.indexOf('@');
      if (atIdx !== -1) {
        const uploadPath = arg.slice(atIdx + 1).split(';')[0] ?? '';
        if (!isPathWithinWorkspaceOrTemp(uploadPath, effectiveCwd, workspaceRoot)) {
          return {
            safeWorkspaceAuto: false,
            writesFiles: false,
            dangerous: true,
            reason: `${lowerBin} reading external file "${uploadPath}" requires approval.`
          };
        }
      }
    }

    // Validate output file destinations (`-o`, `--output`, `-O`, `--output-document`, `-P`)
    if (lowerBin === 'curl') {
      if (arg === '-o' || arg === '--output') {
        writesFiles = true;
        const target = restArgs[i + 1] ?? '';
        if (!isPathWithinWorkspaceOrTemp(target, effectiveCwd, workspaceRoot, safeLoopVars)) {
          return {
            safeWorkspaceAuto: false,
            writesFiles: true,
            dangerous: false,
            reason: `curl output path "${target}" is outside workspace/tmp.`
          };
        }
        i += 1;
        continue;
      }
      if (arg.startsWith('--output=')) {
        writesFiles = true;
        const target = arg.slice('--output='.length);
        if (!isPathWithinWorkspaceOrTemp(target, effectiveCwd, workspaceRoot, safeLoopVars)) {
          return {
            safeWorkspaceAuto: false,
            writesFiles: true,
            dangerous: false,
            reason: `curl output path "${target}" is outside workspace/tmp.`
          };
        }
        continue;
      }
      if (arg.startsWith('-o') && arg.length > 2) {
        writesFiles = true;
        const target = arg.slice(2);
        if (!isPathWithinWorkspaceOrTemp(target, effectiveCwd, workspaceRoot, safeLoopVars)) {
          return {
            safeWorkspaceAuto: false,
            writesFiles: true,
            dangerous: false,
            reason: `curl output path "${target}" is outside workspace/tmp.`
          };
        }
        continue;
      }
      if (arg === '-O' || arg === '--remote-name' || arg === '--remote-name-all') {
        writesFiles = true;
        if (cwdOutsideAllowed || !isEffectiveCwdSafeForWorkspaceAuto(effectiveCwd, workspaceRoot)) {
          return {
            safeWorkspaceAuto: false,
            writesFiles: true,
            dangerous: false,
            reason: 'curl -O outside workspace/tmp requires approval.'
          };
        }
      }
    } else {
      if (arg === '-O' || arg === '--output-document' || arg === '-P' || arg === '--directory-prefix') {
        const target = restArgs[i + 1] ?? '';
        if (target !== '-') {
          writesFiles = true;
          if (!isPathWithinWorkspaceOrTemp(target, effectiveCwd, workspaceRoot, safeLoopVars)) {
            return {
              safeWorkspaceAuto: false,
              writesFiles: true,
              dangerous: false,
              reason: `wget output path "${target}" is outside workspace/tmp.`
            };
          }
        }
        i += 1;
        continue;
      }
      if (arg.startsWith('--output-document=') || arg.startsWith('--directory-prefix=')) {
        const target = arg.slice(arg.indexOf('=') + 1);
        if (target !== '-') {
          writesFiles = true;
          if (!isPathWithinWorkspaceOrTemp(target, effectiveCwd, workspaceRoot, safeLoopVars)) {
            return {
              safeWorkspaceAuto: false,
              writesFiles: true,
              dangerous: false,
              reason: `wget output path "${target}" is outside workspace/tmp.`
            };
          }
        }
        continue;
      }
      if ((arg.startsWith('-O') || arg.startsWith('-P')) && arg.length > 2) {
        const target = arg.slice(2);
        if (target !== '-') {
          writesFiles = true;
          if (!isPathWithinWorkspaceOrTemp(target, effectiveCwd, workspaceRoot, safeLoopVars)) {
            return {
              safeWorkspaceAuto: false,
              writesFiles: true,
              dangerous: false,
              reason: `wget output path "${target}" is outside workspace/tmp.`
            };
          }
        }
        continue;
      }
    }
  }

  if (
    lowerBin === 'wget' &&
    !restArgs.some((a) => a === '-O' || a.startsWith('-O') || a.startsWith('--output-document'))
  ) {
    writesFiles = true;
  }

  if (cwdOutsideAllowed || !isEffectiveCwdSafeForWorkspaceAuto(effectiveCwd, workspaceRoot)) {
    return {
      safeWorkspaceAuto: false,
      writesFiles,
      dangerous: false,
      reason: `${lowerBin} invoked outside workspace/tmp requires approval.`
    };
  }

  return {
    safeWorkspaceAuto: true,
    writesFiles,
    dangerous: false,
    reason: `Workspace-scoped ${lowerBin} fetch command.`
  };
}
