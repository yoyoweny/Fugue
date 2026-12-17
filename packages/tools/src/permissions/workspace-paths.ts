import os from 'node:os';
import path from 'node:path';

export function isPathInsideRoot(candidateAbs: string, rootAbs: string): boolean {
  const normCandidate = path.resolve(candidateAbs);
  const normRoot = path.resolve(rootAbs);
  if (normCandidate === normRoot) {
    return true;
  }
  const prefix = normRoot.endsWith(path.sep) ? normRoot : `${normRoot}${path.sep}`;
  return normCandidate.startsWith(prefix);
}

export function getAllowedTempRoots(): string[] {
  const roots = new Set<string>(['/tmp', '/private/tmp']);
  const sysTmp = os.tmpdir();
  if (sysTmp && sysTmp.trim().length > 0) {
    roots.add(path.resolve(sysTmp));
  }
  return Array.from(roots);
}

export function isAbsolutePathInWorkspaceOrTemp(absPath: string, workspaceRoot?: string): boolean {
  const resolved = path.resolve(absPath);
  if (resolved === '/dev/null') {
    return true;
  }
  if (workspaceRoot && workspaceRoot.trim().length > 0) {
    if (isPathInsideRoot(resolved, workspaceRoot)) {
      return true;
    }
  }
  for (const tmpRoot of getAllowedTempRoots()) {
    if (isPathInsideRoot(resolved, tmpRoot)) {
      return true;
    }
  }
  return false;
}

export function isEffectiveCwdSafeForWorkspaceAuto(
  effectiveCwd: string | undefined,
  workspaceRoot: string | undefined
): boolean {
  if (effectiveCwd === undefined) {
    return true;
  }
  return isAbsolutePathInWorkspaceOrTemp(effectiveCwd, workspaceRoot);
}

export function isPathWithinWorkspaceOrTemp(
  rawPath: string,
  effectiveCwd: string | undefined,
  workspaceRoot: string | undefined,
  safeLoopVars?: ReadonlySet<string>
): boolean {
  const trimmed = rawPath.trim();
  if (!trimmed) {
    return false;
  }
  if (trimmed === '/dev/null') {
    return true;
  }
  // Never allow home directory expansion in target write paths.
  if (trimmed === '~' || trimmed.startsWith('~/') || trimmed.startsWith('~\\')) {
    return false;
  }
  if (trimmed === '$TMPDIR' || trimmed === '${TMPDIR}') {
    return true;
  }
  if (trimmed.startsWith('$TMPDIR/') || trimmed.startsWith('${TMPDIR}/')) {
    const sub = trimmed.replace(/^\$(?:TMPDIR|\{TMPDIR\})\//, '');
    if (sub.includes('$') || sub.split('/').includes('..')) {
      return false;
    }
    return true;
  }

  if (trimmed.includes('$')) {
    if (trimmed.startsWith('$HOME') || trimmed.startsWith('${HOME}')) {
      return false;
    }
    if (trimmed.split(/[\\/]/).includes('..')) {
      return false;
    }
    if (path.isAbsolute(trimmed)) {
      const firstDollarIdx = trimmed.indexOf('$');
      const beforeDollar = trimmed.slice(0, firstDollarIdx);
      const lastSlashIdx = beforeDollar.lastIndexOf('/');
      if (lastSlashIdx <= 0) {
        return false;
      }
      const literalParentDir = beforeDollar.slice(0, lastSlashIdx);
      if (!isAbsolutePathInWorkspaceOrTemp(literalParentDir, workspaceRoot)) {
        return false;
      }
    } else if (!isEffectiveCwdSafeForWorkspaceAuto(effectiveCwd, workspaceRoot)) {
      return false;
    }
    const varRefs: string[] = [];
    let scanIdx = 0;
    while (scanIdx < trimmed.length) {
      const dollarIdx = trimmed.indexOf('$', scanIdx);
      if (dollarIdx === -1) {
        break;
      }
      const rest = trimmed.slice(dollarIdx + 1);
      const braced = rest.match(/^\{([A-Za-z_][A-Za-z0-9_]*)\}/);
      if (braced?.[1]) {
        varRefs.push(braced[1]);
        scanIdx = dollarIdx + 1 + braced[0].length;
        continue;
      }
      const plain = rest.match(/^([A-Za-z_][A-Za-z0-9_]*)/);
      if (plain?.[1]) {
        varRefs.push(plain[1]);
        scanIdx = dollarIdx + 1 + plain[0].length;
        continue;
      }
      // Complex parameter expansion (e.g. `${VAR:-/etc}` or `$(...)`) -> fail closed
      return false;
    }
    if (varRefs.length === 0 || !safeLoopVars) {
      return false;
    }
    return varRefs.every((name) => safeLoopVars.has(name));
  }

  if (path.isAbsolute(trimmed)) {
    return isAbsolutePathInWorkspaceOrTemp(trimmed, workspaceRoot);
  }

  const baseDir =
    effectiveCwd ??
    (workspaceRoot && workspaceRoot.trim().length > 0 ? path.resolve(workspaceRoot) : undefined);
  if (baseDir !== undefined) {
    return isAbsolutePathInWorkspaceOrTemp(path.resolve(baseDir, trimmed), workspaceRoot);
  }

  const normalizedRel = path.posix.normalize(trimmed.replace(/\\/g, '/'));
  return (
    normalizedRel !== '..' &&
    !normalizedRel.startsWith('../') &&
    !path.posix.isAbsolute(normalizedRel)
  );
}

export function resolveNextCwd(
  cdArgs: readonly string[],
  currentCwd: string | undefined,
  workspaceRoot: string | undefined
): { nextCwd: string | undefined; outsideKnownRoots: boolean } {
  const targetArg = cdArgs.find((arg) => arg !== '--' && arg !== '-L' && arg !== '-P');
  if (!targetArg || targetArg === '~' || targetArg.startsWith('~/') || targetArg === '-') {
    // `cd` (to $HOME) or `cd -` leaves workspace/tmp scope.
    return { nextCwd: undefined, outsideKnownRoots: true };
  }
  if (targetArg === '$TMPDIR' || targetArg === '${TMPDIR}') {
    return { nextCwd: '/tmp', outsideKnownRoots: false };
  }
  if (targetArg.startsWith('$TMPDIR/') || targetArg.startsWith('${TMPDIR}/')) {
    const sub = targetArg.replace(/^\$(?:TMPDIR|\{TMPDIR\})\//, '');
    if (sub.includes('$') || sub.split('/').includes('..')) {
      return { nextCwd: undefined, outsideKnownRoots: true };
    }
    return { nextCwd: path.resolve('/tmp', sub), outsideKnownRoots: false };
  }
  if (targetArg.includes('$')) {
    return { nextCwd: undefined, outsideKnownRoots: true };
  }
  if (path.isAbsolute(targetArg)) {
    const resolved = path.resolve(targetArg);
    return {
      nextCwd: resolved,
      outsideKnownRoots: !isAbsolutePathInWorkspaceOrTemp(resolved, workspaceRoot)
    };
  }
  const base =
    currentCwd ??
    (workspaceRoot && workspaceRoot.trim().length > 0 ? path.resolve(workspaceRoot) : undefined);
  if (base !== undefined) {
    const resolved = path.resolve(base, targetArg);
    return {
      nextCwd: resolved,
      outsideKnownRoots: !isAbsolutePathInWorkspaceOrTemp(resolved, workspaceRoot)
    };
  }
  const norm = path.posix.normalize(targetArg.replace(/\\/g, '/'));
  const escapes = norm === '..' || norm.startsWith('../');
  return { nextCwd: undefined, outsideKnownRoots: escapes };
}

export function hasKnownContainmentAnchor(
  effectiveCwd: string | undefined,
  workspaceRoot: string | undefined
): boolean {
  return (
    (workspaceRoot !== undefined && workspaceRoot.trim().length > 0) ||
    (effectiveCwd !== undefined && isAbsolutePathInWorkspaceOrTemp(effectiveCwd, workspaceRoot))
  );
}

export function isProtectedRootPath(absPath: string, workspaceRoot?: string): boolean {
  const resolved = path.resolve(absPath);
  if (resolved === path.parse(resolved).root || resolved === '/') {
    return true;
  }
  if (workspaceRoot && workspaceRoot.trim().length > 0 && resolved === path.resolve(workspaceRoot)) {
    return true;
  }
  for (const tmpRoot of getAllowedTempRoots()) {
    if (resolved === path.resolve(tmpRoot)) {
      return true;
    }
  }
  return false;
}

export function isStrictWorkspaceOrTempTarget(
  rawPath: string,
  effectiveCwd: string | undefined,
  cwdOutsideAllowed: boolean,
  workspaceRoot: string | undefined,
  safeLoopVars?: ReadonlySet<string>,
  options?: { disallowRootItself?: boolean }
): boolean {
  const trimmed = rawPath.trim();
  if (!trimmed) {
    return false;
  }
  if (trimmed === '/dev/null') {
    return !options?.disallowRootItself;
  }
  if (
    trimmed === '~' ||
    trimmed.startsWith('~/') ||
    trimmed.startsWith('~\\') ||
    trimmed.startsWith('$HOME') ||
    trimmed.startsWith('${HOME}')
  ) {
    return false;
  }

  const isExplicitTempVar =
    trimmed === '$TMPDIR' ||
    trimmed === '${TMPDIR}' ||
    trimmed.startsWith('$TMPDIR/') ||
    trimmed.startsWith('${TMPDIR}/');

  if (path.isAbsolute(trimmed) || isExplicitTempVar) {
    if (!isPathWithinWorkspaceOrTemp(trimmed, effectiveCwd, workspaceRoot, safeLoopVars)) {
      return false;
    }
    if (options?.disallowRootItself) {
      if (trimmed === '$TMPDIR' || trimmed === '${TMPDIR}') {
        return false;
      }
      if (path.isAbsolute(trimmed) && isProtectedRootPath(trimmed, workspaceRoot)) {
        return false;
      }
    }
    return true;
  }

  // Relative path: require safe CWD AND a known containment anchor (workspaceRoot or /tmp cwd).
  if (cwdOutsideAllowed || !hasKnownContainmentAnchor(effectiveCwd, workspaceRoot)) {
    return false;
  }
  if (!isPathWithinWorkspaceOrTemp(trimmed, effectiveCwd, workspaceRoot, safeLoopVars)) {
    return false;
  }
  if (options?.disallowRootItself && !trimmed.includes('$')) {
    const baseDir =
      effectiveCwd ??
      (workspaceRoot && workspaceRoot.trim().length > 0 ? path.resolve(workspaceRoot) : undefined);
    if (baseDir !== undefined && isProtectedRootPath(path.resolve(baseDir, trimmed), workspaceRoot)) {
      return false;
    }
  }
  return true;
}

export function isSafeForLoopWord(
  word: string,
  effectiveCwd: string | undefined,
  workspaceRoot: string | undefined,
  safeLoopVars?: ReadonlySet<string>
): boolean {
  if (
    !word ||
    word.includes('..') ||
    word.startsWith('~') ||
    word.startsWith('$HOME') ||
    word.startsWith('${HOME}')
  ) {
    return false;
  }
  if (!word.includes('/') && !word.includes('\\') && !word.includes('$')) {
    return true;
  }
  return isPathWithinWorkspaceOrTemp(word, effectiveCwd, workspaceRoot, safeLoopVars);
}
