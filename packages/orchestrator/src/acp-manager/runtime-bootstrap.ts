import { createHash } from 'node:crypto';
import * as fsSync from 'node:fs';
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';
import { discoverAcpBinary } from '@fugue/bridges';
import type { AcpRegistryMirrorId } from '@fugue/protocol';
import { resolveRegistryMirrorUrl } from './registry-manifest.js';

export const MANAGED_RUNTIME_DIR_NAME = 'managed-runtime';
const MAX_UNCOMPRESSED_TAR_BYTES = 256 * 1024 * 1024;
const TAR_BLOCK_SIZE = 512;
const NPM_METADATA_TIMEOUT_MS = 20_000;
const NPM_TARBALL_TIMEOUT_MS = 120_000;

export interface ResolvedNpmRuntime {
  kind: 'system' | 'managed';
  command: string;
  prefixArgs: string[];
  env: NodeJS.ProcessEnv;
  runtimeBinDir?: string;
}

export interface EnsureNpmRuntimeOptions {
  dataDir: string;
  mirror: AcpRegistryMirrorId;
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  execPath?: string;
  isElectron?: boolean;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
  resolveRegistryUrl?: (mirror: AcpRegistryMirrorId) => string;
  forceManagedRuntime?: boolean;
  onLog?: (line: string) => void;
}

function readTarString(buf: Buffer, offset: number, length: number): string {
  const slice = buf.subarray(offset, offset + length);
  const nul = slice.indexOf(0);
  return slice.subarray(0, nul === -1 ? slice.length : nul).toString('utf8');
}

function parseTarOctal(buf: Buffer, offset: number, length: number): number {
  const raw = readTarString(buf, offset, length).trim();
  if (!raw) return 0;
  if ((buf[offset] ?? 0) & 0x80) {
    // GNU base-256 size encoding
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
  const text = payload.toString('utf8');
  let cursor = 0;
  while (cursor < text.length) {
    const spaceIdx = text.indexOf(' ', cursor);
    if (spaceIdx === -1) break;
    const len = Number.parseInt(text.slice(cursor, spaceIdx), 10);
    if (!Number.isFinite(len) || len <= 0) break;
    const record = text.slice(spaceIdx + 1, cursor + len).replace(/\n$/, '');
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

/**
 * Pure-JS safe POSIX ustar / PAX / GNU `.tar.gz` extractor using only Node built-in `zlib`.
 * Rejects path traversal, absolute paths, NUL bytes, and never materializes symlinks or hardlinks.
 */
export function extractTarGzSafe(tgzBuffer: Buffer, targetDir: string): { fileCount: number } {
  const tar = gunzipSync(tgzBuffer, { maxOutputLength: MAX_UNCOMPRESSED_TAR_BYTES });
  const resolvedRoot = path.resolve(targetDir);
  fsSync.mkdirSync(resolvedRoot, { recursive: true });

  let offset = 0;
  let fileCount = 0;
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
      // Skip global PAX headers, hardlinks, and symlinks for defense-in-depth
      continue;
    }

    const destPath = resolveSafeTarEntryPath(resolvedRoot, rawName);
    if (!destPath) {
      throw new Error(`Refusing unsafe tar entry path: "${rawName}".`);
    }

    if (typeFlag === '5') {
      fsSync.mkdirSync(destPath, { recursive: true });
      continue;
    }
    if (typeFlag === '0' || typeFlag === '\0') {
      fsSync.mkdirSync(path.dirname(destPath), { recursive: true });
      fsSync.writeFileSync(destPath, payload);
      if (process.platform !== 'win32' && (mode & 0o111) !== 0) {
        fsSync.chmodSync(destPath, 0o755);
      }
      fileCount += 1;
    }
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

export function prependPathEnv(
  env: NodeJS.ProcessEnv,
  dir: string,
  platform: NodeJS.Platform = process.platform
): NodeJS.ProcessEnv {
  const next: NodeJS.ProcessEnv = { ...env };
  const sep = platform === 'win32' ? ';' : ':';
  const existingKey =
    Object.keys(next).find((k) => k.toLowerCase() === 'path') ?? (platform === 'win32' ? 'Path' : 'PATH');
  const existingVal = next[existingKey] ?? '';
  const parts = existingVal.split(sep).filter((p) => p.length > 0);
  if (!parts.includes(dir)) {
    next[existingKey] = existingVal ? `${dir}${sep}${existingVal}` : dir;
  }
  return next;
}

/**
 * Ensures a portable `node` shim exists under `<dataDir>/managed-runtime/bin/` invoking the
 * bundled Electron / Node executable with `ELECTRON_RUN_AS_NODE=1`, enabling npm & JS-based ACP
 * agents to run on PCs with zero system Node.js installed.
 */
export function ensurePortableNodeShimDir(
  dataDir: string,
  options: { execPath?: string; platform?: NodeJS.Platform } = {}
): string {
  const platform = options.platform ?? process.platform;
  const execPath = options.execPath ?? process.execPath;
  const binDir = path.join(path.resolve(dataDir), MANAGED_RUNTIME_DIR_NAME, 'bin');
  fsSync.mkdirSync(binDir, { recursive: true });

  if (platform === 'win32') {
    const escapedExec = execPath.replace(/"/g, '');
    const cmdPath = path.join(binDir, 'node.cmd');
    const script = `@echo off\r\nsetlocal\r\nset ELECTRON_RUN_AS_NODE=1\r\n"${escapedExec}" %*\r\n`;
    fsSync.writeFileSync(cmdPath, script, 'utf8');
  } else {
    const escapedExec = execPath.replace(/'/g, `'\\''`);
    const shimPath = path.join(binDir, 'node');
    const script = `#!/bin/sh\nELECTRON_RUN_AS_NODE=1 exec '${escapedExec}' "$@"\n`;
    fsSync.writeFileSync(shimPath, script, { encoding: 'utf8', mode: 0o755 });
    fsSync.chmodSync(shimPath, 0o755);
  }
  return binDir;
}

/**
 * Ensures a portable `npm` shim exists under `<dataDir>/managed-runtime/bin/` invoking the
 * bundled Electron / Node executable with `ELECTRON_RUN_AS_NODE=1` and `npm-cli.js`, so package
 * `postinstall` hooks calling `spawnSync('npm', ...)` succeed on zero-npm machines too.
 */
export function ensurePortableNpmShim(
  dataDir: string,
  npmCliJs: string,
  options: { execPath?: string; platform?: NodeJS.Platform } = {}
): string {
  const platform = options.platform ?? process.platform;
  const execPath = options.execPath ?? process.execPath;
  const binDir = path.join(path.resolve(dataDir), MANAGED_RUNTIME_DIR_NAME, 'bin');
  fsSync.mkdirSync(binDir, { recursive: true });

  if (platform === 'win32') {
    const escapedExec = execPath.replace(/"/g, '');
    const escapedCli = npmCliJs.replace(/"/g, '');
    const cmdPath = path.join(binDir, 'npm.cmd');
    const script = `@echo off\r\nsetlocal\r\nset ELECTRON_RUN_AS_NODE=1\r\n"${escapedExec}" "${escapedCli}" %*\r\n`;
    fsSync.writeFileSync(cmdPath, script, 'utf8');
  } else {
    const escapedExec = execPath.replace(/'/g, `'\\''`);
    const escapedCli = npmCliJs.replace(/'/g, `'\\''`);
    const shimPath = path.join(binDir, 'npm');
    const script = `#!/bin/sh\nELECTRON_RUN_AS_NODE=1 exec '${escapedExec}' '${escapedCli}' "$@"\n`;
    fsSync.writeFileSync(shimPath, script, { encoding: 'utf8', mode: 0o755 });
    fsSync.chmodSync(shimPath, 0o755);
  }
  return binDir;
}

async function fetchWithTimeout(
  fetchFn: typeof fetch,
  url: string,
  timeoutMs: number,
  outerSignal?: AbortSignal
): Promise<Response> {
  const controller = new AbortController();
  const onOuterAbort = () => controller.abort(outerSignal?.reason);
  if (outerSignal) {
    if (outerSignal.aborted) {
      controller.abort(outerSignal.reason);
    } else {
      outerSignal.addEventListener('abort', onOuterAbort, { once: true });
    }
  }
  const timer = setTimeout(() => controller.abort(new Error(`Request timed out after ${timeoutMs}ms`)), timeoutMs);
  if (typeof (timer as { unref?: () => void }).unref === 'function') {
    (timer as { unref: () => void }).unref();
  }
  try {
    return await fetchFn(url, { method: 'GET', signal: controller.signal });
  } finally {
    clearTimeout(timer);
    outerSignal?.removeEventListener('abort', onOuterAbort);
  }
}

export async function ensureNpmRuntime(
  options: EnsureNpmRuntimeOptions
): Promise<ResolvedNpmRuntime> {
  const platform = options.platform ?? process.platform;
  const baseEnv: NodeJS.ProcessEnv = { ...(options.env ?? process.env) };
  const execPath = options.execPath ?? process.execPath;

  const systemNode = options.forceManagedRuntime
    ? undefined
    : discoverAcpBinary('node', { env: baseEnv, platform });
  const systemNpm = options.forceManagedRuntime
    ? undefined
    : discoverAcpBinary('npm', { env: baseEnv, platform });

  if (systemNode && systemNpm) {
    return {
      kind: 'system',
      command: systemNpm,
      prefixArgs: [],
      env: baseEnv
    };
  }

  let runtimeBinDir: string | undefined;
  let childEnv = baseEnv;
  if (!systemNode) {
    runtimeBinDir = ensurePortableNodeShimDir(options.dataDir, { execPath, platform });
    childEnv = prependPathEnv(childEnv, runtimeBinDir, platform);
    options.onLog?.('Using Fugue built-in runtime shim (no system Node.js required).');
  }

  const runtimeRoot = path.join(path.resolve(options.dataDir), MANAGED_RUNTIME_DIR_NAME);
  const managedNpmDir = path.join(runtimeRoot, 'npm');
  const npmCliJs = path.join(managedNpmDir, 'package', 'bin', 'npm-cli.js');

  if (!fsSync.existsSync(npmCliJs)) {
    const fetchFn = options.fetchImpl ?? globalThis.fetch;
    if (typeof fetchFn !== 'function') {
      throw new Error('Global fetch is unavailable; cannot bootstrap portable npm runtime.');
    }
    const registryUrl = (options.resolveRegistryUrl ?? resolveRegistryMirrorUrl)(options.mirror).replace(
      /\/+$/,
      ''
    );
    options.onLog?.(`Bootstrapping portable package manager from ${registryUrl}...`);
    const metaRes = await fetchWithTimeout(
      fetchFn,
      `${registryUrl}/npm/latest`,
      NPM_METADATA_TIMEOUT_MS,
      options.signal
    );
    if (!metaRes.ok) {
      throw new Error(`Failed to fetch npm runtime metadata (HTTP ${metaRes.status}).`);
    }
    const meta = (await metaRes.json()) as {
      version?: string;
      dist?: { tarball?: string; integrity?: string; shasum?: string };
    };
    const tarballUrl = meta.dist?.tarball?.trim();
    if (!tarballUrl || !/^https?:\/\//i.test(tarballUrl)) {
      throw new Error('Registry response missing valid npm tarball URL.');
    }

    const tgzRes = await fetchWithTimeout(fetchFn, tarballUrl, NPM_TARBALL_TIMEOUT_MS, options.signal);
    if (!tgzRes.ok) {
      throw new Error(`Failed to download portable npm tarball (HTTP ${tgzRes.status}).`);
    }
    const tgzBuf = Buffer.from(await tgzRes.arrayBuffer());
    verifyTarballIntegrity(tgzBuf, {
      ...(meta.dist?.integrity ? { integrity: meta.dist.integrity } : {}),
      ...(meta.dist?.shasum ? { shasum: meta.dist.shasum } : {})
    });

    await mkdir(runtimeRoot, { recursive: true });
    const stagingDir = path.join(
      runtimeRoot,
      `.npm-staging-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
    );
    try {
      extractTarGzSafe(tgzBuf, stagingDir);
      const stagedCli = path.join(stagingDir, 'package', 'bin', 'npm-cli.js');
      if (!fsSync.existsSync(stagedCli)) {
        throw new Error('Extracted portable npm archive is missing bin/npm-cli.js.');
      }
      await writeFile(
        path.join(stagingDir, '.fugue-runtime.json'),
        JSON.stringify({ schemaVersion: 1, version: meta.version ?? 'unknown', installedAt: Date.now() }),
        'utf8'
      );
      if (fsSync.existsSync(managedNpmDir)) {
        await rm(managedNpmDir, { recursive: true, force: true });
      }
      await rename(stagingDir, managedNpmDir);
      options.onLog?.(`Portable package manager ready (npm ${meta.version ?? 'latest'}).`);
    } catch (err) {
      await rm(stagingDir, { recursive: true, force: true }).catch(() => undefined);
      throw err;
    }
  }

  const npmShimDir = ensurePortableNpmShim(options.dataDir, npmCliJs, { execPath, platform });
  runtimeBinDir = runtimeBinDir ?? npmShimDir;
  childEnv = prependPathEnv(childEnv, npmShimDir, platform);

  return {
    kind: 'managed',
    command: execPath,
    prefixArgs: [npmCliJs],
    env: {
      ...childEnv,
      ELECTRON_RUN_AS_NODE: '1'
    },
    ...(runtimeBinDir ? { runtimeBinDir } : {})
  };
}
