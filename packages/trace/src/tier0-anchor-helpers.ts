import { randomBytes } from 'node:crypto';
import {
  lstat,
  mkdir,
  readlink,
  realpath,
  rename,
  rm,
  writeFile
} from 'node:fs/promises';
import path from 'node:path';

const MAX_SYMLINK_HOPS = 40;

export function assertSafePathSegment(value: string, label: string): string {
  const trimmed = value.trim();
  if (
    trimmed.length === 0 ||
    trimmed === '.' ||
    trimmed === '..' ||
    trimmed.includes('/') ||
    trimmed.includes('\\') ||
    trimmed.includes('\0')
  ) {
    throw new Error(`Invalid anchor path segment for ${label}: ${JSON.stringify(value)}`);
  }
  return trimmed;
}

export function isErrnoWithCode(err: unknown, codes: readonly string[]): boolean {
  if (typeof err !== 'object' || err === null || !('code' in err)) {
    return false;
  }
  const code = (err as { code?: unknown }).code;
  return typeof code === 'string' && codes.includes(code);
}

export function isEnoentError(err: unknown): boolean {
  return isErrnoWithCode(err, ['ENOENT']);
}

export function isInsideRoot(canonicalRoot: string, canonicalCandidate: string): boolean {
  const rel = path.relative(canonicalRoot, canonicalCandidate);
  return rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

export async function resolveCanonicalPath(candidate: string, hops = 0): Promise<string> {
  if (hops > MAX_SYMLINK_HOPS) {
    throw new Error(`Too many symbolic link levels while resolving path: ${candidate}`);
  }

  try {
    return await realpath(candidate);
  } catch (err) {
    if (!isErrnoWithCode(err, ['ENOENT', 'ENOTDIR'])) {
      throw err;
    }
  }

  const missingSegments: string[] = [];
  let current = candidate;

  while (true) {
    try {
      const linkStat = await lstat(current);
      if (linkStat.isSymbolicLink()) {
        const linkTarget = await readlink(current);
        const resolvedLink = path.resolve(path.dirname(current), linkTarget);
        const nextCandidate =
          missingSegments.length > 0
            ? path.resolve(resolvedLink, ...missingSegments)
            : resolvedLink;
        return resolveCanonicalPath(nextCandidate, hops + 1);
      }

      const realCurrent = await realpath(current);
      return missingSegments.length > 0
        ? path.resolve(realCurrent, ...missingSegments)
        : realCurrent;
    } catch (err) {
      if (!isErrnoWithCode(err, ['ENOENT', 'ENOTDIR'])) {
        throw err;
      }
    }

    const parent = path.dirname(current);
    if (parent === current) {
      throw new Error(`Could not locate an existing ancestor directory for path: ${candidate}`);
    }

    missingSegments.unshift(path.basename(current));
    current = parent;

    try {
      const realParent = await realpath(parent);
      return path.resolve(realParent, ...missingSegments);
    } catch (err) {
      if (!isErrnoWithCode(err, ['ENOENT', 'ENOTDIR'])) {
        throw err;
      }
    }
  }
}

export async function atomicWriteText(targetPath: string, content: string): Promise<void> {
  const parentDir = path.dirname(targetPath);
  await mkdir(parentDir, { recursive: true });

  const tempPath = `${targetPath}.${process.pid}.${Date.now()}.${randomBytes(4).toString('hex')}.tmp`;
  try {
    await writeFile(tempPath, content, 'utf8');
    await rename(tempPath, targetPath);
  } catch (err) {
    await rm(tempPath, { force: true }).catch(() => undefined);
    throw err;
  }
}

export async function atomicWriteJson(targetPath: string, payload: unknown): Promise<void> {
  await atomicWriteText(targetPath, `${JSON.stringify(payload, null, 2)}\n`);
}
