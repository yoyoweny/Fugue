import { createHash } from 'node:crypto';
import * as fsSync from 'node:fs';
import { chmod, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { gunzip, gunzipSync } from 'node:zlib';

const gunzipAsync = promisify(gunzip);
const MAX_UNCOMPRESSED_TAR_BYTES = 256 * 1024 * 1024;
const TAR_BLOCK_SIZE = 512;

function readTarString(buf: Buffer, offset: number, length: number): string {
  const slice = buf.subarray(offset, offset + length);
  const nul = slice.indexOf(0);
  return slice.subarray(0, nul === -1 ? slice.length : nul).toString('utf8');
}

function parseTarOctal(buf: Buffer, offset: number, length: number): number {
  const raw = readTarString(buf, offset, length).trim();
  if (!raw) return 0;
  if ((buf[offset] ?? 0) & 0x80) {
    let acc = 0;
    for (let i = 1; i < length; i += 1) {
      acc = acc * 256 + (buf[offset + i] ?? 0);
    }
    return acc;
  }
  const parsed = Number.parseInt(raw, 8);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
}

function parsePaxPath(payload: Buffer): string | undefined {
  let cursor = 0;
  while (cursor < payload.length) {
    const spaceIdx = payload.indexOf(0x20, cursor);
    if (spaceIdx === -1) break;
    const len = Number.parseInt(payload.subarray(cursor, spaceIdx).toString('ascii'), 10);
    if (!Number.isFinite(len) || len <= spaceIdx - cursor + 1 || cursor + len > payload.length) {
      break;
    }
    let end = cursor + len;
    if (end > spaceIdx + 1 && payload[end - 1] === 0x0a) end -= 1;
    const record = payload.subarray(spaceIdx + 1, end).toString('utf8');
    if (record.startsWith('path=')) {
      return record.slice('path='.length);
    }
    cursor += len;
  }
  return undefined;
}

function resolveSafeTarEntryPath(targetRoot: string, rawName: string): string | undefined {
  const cleaned = rawName.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '');
  if (!cleaned || cleaned === '.' || cleaned.includes('\0') || cleaned.startsWith('/')) {
    return undefined;
  }
  if (/^[a-zA-Z]:/.test(cleaned)) {
    return undefined;
  }
  const segments = cleaned.split('/');
  if (segments.some((seg) => seg === '' || seg === '.' || seg === '..')) {
    return undefined;
  }
  const absTarget = path.resolve(targetRoot, ...segments);
  const rel = path.relative(targetRoot, absTarget);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
    return undefined;
  }
  return absTarget;
}

interface ParsedTarEntry {
  kind: 'dir' | 'file';
  destPath: string;
  mode: number;
  payload?: Buffer;
}

function parseSafeTarEntries(tar: Buffer, resolvedRoot: string): ParsedTarEntry[] {
  const entries: ParsedTarEntry[] = [];
  let offset = 0;
  let nextLongPath: string | undefined;

  while (offset + TAR_BLOCK_SIZE <= tar.length) {
    const header = tar.subarray(offset, offset + TAR_BLOCK_SIZE);
    let allZero = true;
    for (let i = 0; i < TAR_BLOCK_SIZE; i += 1) {
      if (header[i] !== 0) {
        allZero = false;
        break;
      }
    }
    if (allZero) break;

    const namePart = readTarString(header, 0, 100);
    const mode = parseTarOctal(header, 100, 8);
    const size = parseTarOctal(header, 124, 12);
    const typeFlag = String.fromCharCode(header[156] ?? 0);
    const prefixPart = readTarString(header, 345, 155);
    const rawName = nextLongPath ?? (prefixPart ? `${prefixPart}/${namePart}` : namePart);
    nextLongPath = undefined;

    const dataStart = offset + TAR_BLOCK_SIZE;
    const dataEnd = dataStart + size;
    if (dataEnd > tar.length) {
      throw new Error('Corrupt tar archive: entry exceeds buffer length.');
    }
    const payload = tar.subarray(dataStart, dataEnd);
    const paddedBlocks = Math.ceil(size / TAR_BLOCK_SIZE) * TAR_BLOCK_SIZE;
    offset = dataStart + paddedBlocks;

    if (typeFlag === 'L') {
      nextLongPath = payload.toString('utf8').replace(/\0+$/, '');
      continue;
    }
    if (typeFlag === 'x') {
      nextLongPath = parsePaxPath(payload);
      continue;
    }
    if (typeFlag === 'g' || typeFlag === '1' || typeFlag === '2') {
      continue;
    }

    const normalizedRoot = rawName.replace(/\\/g, '/').replace(/\/+$/, '');
    if (
      typeFlag === '5' &&
      !rawName.includes('\0') &&
      !rawName.startsWith('/') &&
      !rawName.startsWith('\\') &&
      (normalizedRoot === '.' || normalizedRoot === '')
    ) {
      continue;
    }
    const destPath = resolveSafeTarEntryPath(resolvedRoot, rawName);
    if (!destPath) {
      throw new Error(`Refusing unsafe tar entry path: "${rawName}".`);
    }
    if (typeFlag === '5') {
      entries.push({ kind: 'dir', destPath, mode });
    } else if (typeFlag === '0' || typeFlag === '\0') {
      entries.push({ kind: 'file', destPath, mode, payload });
    }
  }
  return entries;
}

/**
 * Pure-JS safe POSIX ustar / PAX / GNU `.tar.gz` extractor (sync variant kept for callers/tests).
 * Rejects path traversal, absolute paths, NUL bytes, and never materializes symlinks or hardlinks.
 */
export function extractTarGzSafe(tgzBuffer: Buffer, targetDir: string): { fileCount: number } {
  const tar = gunzipSync(tgzBuffer, { maxOutputLength: MAX_UNCOMPRESSED_TAR_BYTES });
  const resolvedRoot = path.resolve(targetDir);
  fsSync.mkdirSync(resolvedRoot, { recursive: true });
  const entries = parseSafeTarEntries(tar, resolvedRoot);
  let fileCount = 0;
  for (const entry of entries) {
    if (entry.kind === 'dir') {
      fsSync.mkdirSync(entry.destPath, { recursive: true });
    } else {
      fsSync.mkdirSync(path.dirname(entry.destPath), { recursive: true });
      fsSync.writeFileSync(entry.destPath, entry.payload!);
      if (process.platform !== 'win32' && (entry.mode & 0o111) !== 0) {
        fsSync.chmodSync(entry.destPath, 0o755);
      }
      fileCount += 1;
    }
  }
  return { fileCount };
}

/**
 * Non-blocking async safe `.tar.gz` extractor using libuv `zlib.gunzip` + `fs/promises`,
 * preventing thousands of extracted npm files from stalling the daemon event loop.
 */
export async function extractTarGzSafeAsync(
  tgzBuffer: Buffer,
  targetDir: string
): Promise<{ fileCount: number }> {
  const tar = await gunzipAsync(tgzBuffer, { maxOutputLength: MAX_UNCOMPRESSED_TAR_BYTES });
  const resolvedRoot = path.resolve(targetDir);
  await mkdir(resolvedRoot, { recursive: true });
  const entries = parseSafeTarEntries(tar, resolvedRoot);
  const createdDirs = new Set<string>([resolvedRoot]);
  let fileCount = 0;
  for (const entry of entries) {
    if (entry.kind === 'dir') {
      if (!createdDirs.has(entry.destPath)) {
        await mkdir(entry.destPath, { recursive: true });
        createdDirs.add(entry.destPath);
      }
      continue;
    }
    const parent = path.dirname(entry.destPath);
    if (!createdDirs.has(parent)) {
      await mkdir(parent, { recursive: true });
      createdDirs.add(parent);
    }
    await writeFile(entry.destPath, entry.payload!);
    if (process.platform !== 'win32' && (entry.mode & 0o111) !== 0) {
      await chmod(entry.destPath, 0o755);
    }
    fileCount += 1;
  }
  return { fileCount };
}

/**
 * Verifies a downloaded registry tarball against its SRI `integrity` (`sha512-...`/`sha256-...`)
 * or legacy SHA-1 `shasum`. Rejects unverified or tampered archives before extraction.
 */
export function verifyTarballIntegrity(
  buffer: Buffer,
  expected: { integrity?: string; shasum?: string }
): void {
  const integrity = expected.integrity?.trim();
  if (integrity) {
    const match = /^(sha512|sha384|sha256)-([A-Za-z0-9+/=]+)$/.exec(integrity);
    if (!match) {
      throw new Error(`Unsupported npm tarball integrity format: "${integrity}".`);
    }
    const algo = match[1]!;
    const expectedDigest = match[2]!;
    const actualDigest = createHash(algo).update(buffer).digest('base64');
    if (actualDigest !== expectedDigest) {
      throw new Error(`Tarball integrity mismatch (${algo}): expected ${expectedDigest}, got ${actualDigest}.`);
    }
    return;
  }

  const shasum = expected.shasum?.trim().toLowerCase();
  if (shasum) {
    if (!/^[a-f0-9]{40}$/.test(shasum)) {
      throw new Error(`Invalid npm tarball shasum format: "${shasum}".`);
    }
    const actualSha1 = createHash('sha1').update(buffer).digest('hex');
    if (actualSha1 !== shasum) {
      throw new Error(`Tarball shasum mismatch: expected ${shasum}, got ${actualSha1}.`);
    }
    return;
  }

  throw new Error('Registry response missing tarball integrity and shasum metadata.');
}
