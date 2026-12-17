import os from 'node:os';
import path from 'node:path';
import {
  BARE_CONTROL_FLOW_KEYWORDS,
  COMPOUND_LEADING_KEYWORDS
} from './constants.js';
import {
  parseShellSegments,
  stripSafeRedirectionsAndInspect,
  tokenizeSegment
} from './shell-parser.js';

const FILE_ARG_BINARIES: ReadonlySet<string> = new Set([
  'mkdir',
  'touch',
  'cp',
  'mv',
  'tee',
  'ln',
  'cat',
  'head',
  'tail'
]);

export function resolveCandidateTargetPath(rawPath: string, baseDir: string): string | null {
  if (rawPath.includes('\0')) {
    return null;
  }
  const trimmed = rawPath.trim();
  if (trimmed.length === 0) {
    return null;
  }
  if (trimmed === '~') {
    return path.resolve(os.homedir());
  }
  if (trimmed.startsWith('~/') || trimmed.startsWith('~\\')) {
    return path.resolve(os.homedir(), trimmed.slice(2));
  }
  if (path.isAbsolute(trimmed)) {
    return path.resolve(trimmed);
  }
  if (baseDir.trim().length === 0) {
    return null;
  }
  return path.resolve(baseDir, trimmed);
}

function extractShellSegmentPathArgs(
  effectiveBin: string,
  restArgs: readonly string[]
): { paths: string[]; unresolvable: boolean } {
  const paths: string[] = [];
  let afterDoubleDash = false;

  for (let i = 0; i < restArgs.length; i += 1) {
    const arg = restArgs[i]!;
    if (!afterDoubleDash && arg === '--') {
      afterDoubleDash = true;
      continue;
    }
    if (!afterDoubleDash && arg.startsWith('-')) {
      if (
        (effectiveBin === 'git' && (arg === '-m' || arg === '--message')) ||
        (effectiveBin === 'mkdir' && (arg === '-m' || arg === '--mode')) ||
        (effectiveBin === 'touch' && (arg === '-t' || arg === '-d' || arg === '--date')) ||
        ((effectiveBin === 'cp' || effectiveBin === 'mv' || effectiveBin === 'ln') &&
          (arg === '-S' || arg === '--suffix')) ||
        ((effectiveBin === 'python' || effectiveBin === 'python3' || effectiveBin === 'node') &&
          (arg === '-c' || arg === '-e' || arg === '--eval')) ||
        (effectiveBin === 'sed' && (arg === '-e' || arg === '--expression'))
      ) {
        i += 1;
        continue;
      }

      if (
        arg === '-o' ||
        arg === '--output' ||
        arg === '-O' ||
        arg === '--output-document' ||
        arg === '-P' ||
        arg === '--directory-prefix' ||
        arg === '-C' ||
        arg === '--directory' ||
        arg === '-t' ||
        arg === '--target-directory' ||
        ((effectiveBin === 'tar' || effectiveBin === 'sed') && (arg === '-f' || arg === '--file'))
      ) {
        const nextVal = restArgs[i + 1];
        if (nextVal && nextVal !== '-') {
          if (nextVal.includes('$')) {
            return { paths: [], unresolvable: true };
          }
          paths.push(nextVal);
        }
        i += 1;
        continue;
      }

      const eqMatch = arg.match(
        /^--(?:output|output-document|directory-prefix|directory|target-directory|file)=(.+)$/
      );
      if (eqMatch?.[1] && eqMatch[1] !== '-') {
        if (eqMatch[1].includes('$')) {
          return { paths: [], unresolvable: true };
        }
        paths.push(eqMatch[1]);
        continue;
      }
      if (
        (effectiveBin === 'curl' && arg.startsWith('-o') && arg.length > 2) ||
        (effectiveBin === 'wget' &&
          (arg.startsWith('-O') || arg.startsWith('-P')) &&
          arg.length > 2)
      ) {
        const embedded = arg.slice(2);
        if (embedded !== '-') {
          if (embedded.includes('$')) {
            return { paths: [], unresolvable: true };
          }
          paths.push(embedded);
        }
      }
      continue;
    }

    if (/^https?:\/\//i.test(arg)) {
      continue;
    }
    if (
      arg.includes('$') &&
      (arg.includes('/') ||
        arg.includes('\\') ||
        arg.startsWith('$HOME') ||
        arg.startsWith('${HOME}'))
    ) {
      return { paths: [], unresolvable: true };
    }
    if (
      FILE_ARG_BINARIES.has(effectiveBin) ||
      arg === '..' ||
      arg.startsWith('/') ||
      arg.startsWith('~') ||
      arg.startsWith('../') ||
      arg.startsWith('./') ||
      arg.includes('/../') ||
      arg.endsWith('/..')
    ) {
      if (arg.includes('$')) {
        return { paths: [], unresolvable: true };
      }
      paths.push(arg);
    }
  }

  return { paths, unresolvable: false };
}

export function extractShellTargetPaths(
  args: Record<string, unknown>,
  workspaceRoot: string
): string[] {
  const rawCwd = args['cwd'] ?? args['workingDirectory'];
  let initialCwd: string | undefined;
  if (rawCwd !== undefined) {
    if (typeof rawCwd !== 'string' || rawCwd.trim().length === 0 || rawCwd.includes('\0')) {
      return [];
    }
    const resolved = resolveCandidateTargetPath(rawCwd, workspaceRoot);
    if (!resolved) {
      return [];
    }
    initialCwd = resolved;
  } else if (workspaceRoot.trim().length > 0) {
    initialCwd = path.resolve(workspaceRoot);
  }

  const rawCommand = typeof args['command'] === 'string' ? args['command'].trim() : '';
  if (!rawCommand) {
    return initialCwd ? [initialCwd] : [];
  }

  const parsed = parseShellSegments(rawCommand);
  if (
    parsed.hasMalformedHeredoc ||
    parsed.hasMalformedConstruct ||
    parsed.hasCommandSubstitution ||
    parsed.segments.length === 0
  ) {
    return [];
  }

  let currentCwd = initialCwd;
  const targets: string[] = [];
  const seen = new Set<string>();
  const addTarget = (resolved: string): void => {
    if (!seen.has(resolved)) {
      seen.add(resolved);
      targets.push(resolved);
    }
  };

  for (const seg of parsed.segments) {
    const redir = stripSafeRedirectionsAndInspect(seg);
    if (redir.hasHeredocOrMalformedRedirection) {
      return [];
    }
    for (const redirTarget of redir.outputRedirectionTargets) {
      if (redirTarget === '/dev/null') {
        continue;
      }
      if (redirTarget.includes('$')) {
        return [];
      }
      const resolved = resolveCandidateTargetPath(redirTarget, currentCwd ?? '');
      if (!resolved) {
        return [];
      }
      addTarget(resolved);
    }

    const tokens = tokenizeSegment(redir.cleaned);
    if (tokens.length === 0) {
      continue;
    }
    if (tokens.length === 1 && BARE_CONTROL_FLOW_KEYWORDS.has(tokens[0]!.toLowerCase())) {
      continue;
    }

    let idx = 0;
    while (
      idx < tokens.length &&
      COMPOUND_LEADING_KEYWORDS.has(tokens[idx]!.toLowerCase()) &&
      idx + 1 < tokens.length
    ) {
      idx += 1;
    }
    if (tokens[idx]?.toLowerCase() === 'for') {
      continue;
    }
    while (idx < tokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[idx]!)) {
      idx += 1;
    }
    while (idx < tokens.length) {
      const wrapper = tokens[idx]?.toLowerCase();
      if (wrapper === 'env') {
        const afterEnv = tokens.slice(idx + 1);
        const nonAssignIdx = afterEnv.findIndex(
          (t) => !t.startsWith('-') && !/^[A-Za-z_][A-Za-z0-9_]*=/.test(t)
        );
        if (nonAssignIdx === -1) {
          idx = tokens.length;
          break;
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

    const bin = tokens[idx];
    if (!bin) {
      continue;
    }
    const lowerBin = bin.toLowerCase();
    const effectiveBin = lowerBin.startsWith('/') ? path.posix.basename(lowerBin) : lowerBin;
    const restArgs = tokens.slice(idx + 1);

    if (effectiveBin === 'cd') {
      const cdTarget = restArgs.find((a) => a !== '--' && a !== '-L' && a !== '-P');
      if (!cdTarget || cdTarget === '-' || cdTarget.includes('$')) {
        return [];
      }
      const resolved = resolveCandidateTargetPath(cdTarget, currentCwd ?? '');
      if (!resolved) {
        return [];
      }
      currentCwd = resolved;
      addTarget(resolved);
      continue;
    }

    if (!currentCwd) {
      return [];
    }
    addTarget(currentCwd);

    const extracted = extractShellSegmentPathArgs(effectiveBin, restArgs);
    if (extracted.unresolvable) {
      return [];
    }
    for (const p of extracted.paths) {
      const resolved = resolveCandidateTargetPath(p, currentCwd);
      if (!resolved) {
        return [];
      }
      addTarget(resolved);
    }
  }

  return targets;
}
