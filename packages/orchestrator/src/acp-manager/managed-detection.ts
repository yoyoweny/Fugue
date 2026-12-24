import * as fsSync from 'node:fs';
import * as os from 'node:os';
import path from 'node:path';
import { discoverAcpBinary, getAcpPresetSpec } from '@fugue/bridges';
import type {
  AcpAgentInstallState,
  AcpRegistryMirrorId,
  AcpRemoteManifestEntry
} from '@fugue/protocol';
import {
  computePathSizeBytesAsync,
  resolveSafeRemovableConfigPaths
} from './path-safety.js';
import { isManifestEntryInstallable } from './registry-manifest.js';

export const MANAGED_AGENTS_DIR_NAME = 'managed-agents';
export const MANAGED_RECEIPT_FILENAME = '.fugue-managed.json';
const MAX_RECEIPT_BYTES = 16_384;

const managedDirSizeCache = new Map<string, { receiptUpdatedAt: number; sizeBytes: number }>();
const inFlightSizeReads = new Map<string, Promise<number>>();

function getCachedManagedDirSize(managedDir: string, receiptUpdatedAt: number): number | undefined {
  const cached = managedDirSizeCache.get(managedDir);
  return cached && cached.receiptUpdatedAt === receiptUpdatedAt ? cached.sizeBytes : undefined;
}

export async function resolveManagedDirSizeBytesAsync(
  managedDir: string,
  receiptUpdatedAt: number
): Promise<number> {
  const cached = getCachedManagedDirSize(managedDir, receiptUpdatedAt);
  if (cached !== undefined) return cached;
  const cacheKey = `${managedDir}::${receiptUpdatedAt}`;
  let pending = inFlightSizeReads.get(cacheKey);
  if (!pending) {
    pending = computePathSizeBytesAsync(managedDir)
      .then((sizeBytes) => {
        managedDirSizeCache.set(managedDir, { receiptUpdatedAt, sizeBytes });
        return sizeBytes;
      })
      .finally(() => {
        inFlightSizeReads.delete(cacheKey);
      });
    inFlightSizeReads.set(cacheKey, pending);
  }
  return pending;
}

export function invalidateManagedDirSizeCache(managedDir: string): void {
  managedDirSizeCache.delete(managedDir);
}

export interface ManagedAgentReceipt {
  schemaVersion: 1;
  id: string;
  primaryPackage: string;
  packages: string[];
  version: string;
  binName: string;
  acpPackage?: string;
  acpBinName?: string;
  installedAt: number;
  updatedAt: number;
  registryMirror: AcpRegistryMirrorId;
}

export interface DetectedAgentInstallInfo {
  installState: Extract<AcpAgentInstallState, 'not_installed' | 'installed_managed' | 'installed_external'>;
  installable: boolean;
  installedVersion?: string;
  managedDir?: string;
  managedSizeBytes?: number;
  resolvedBinaryPath?: string;
  externalBinaryPath?: string;
  resolvedAcpBinaryPath?: string;
  resolvedJsEntrypoint?: string;
  resolvedAcpJsEntrypoint?: string;
  removableConfigPaths: string[];
}

export function getManagedAgentsRootDir(dataDir: string): string {
  return path.join(path.resolve(dataDir), MANAGED_AGENTS_DIR_NAME);
}

export function getManagedAgentDir(dataDir: string, agentId: string): string {
  return path.join(getManagedAgentsRootDir(dataDir), agentId);
}

export function readManagedAgentReceipt(
  dataDir: string,
  agentId: string
): ManagedAgentReceipt | undefined {
  const receiptPath = path.join(getManagedAgentDir(dataDir, agentId), MANAGED_RECEIPT_FILENAME);
  try {
    const st = fsSync.statSync(receiptPath);
    if (!st.isFile() || st.size <= 0 || st.size > MAX_RECEIPT_BYTES) return undefined;
    const raw = JSON.parse(fsSync.readFileSync(receiptPath, 'utf8')) as Partial<ManagedAgentReceipt>;
    if (
      raw.schemaVersion !== 1 ||
      typeof raw.id !== 'string' ||
      typeof raw.primaryPackage !== 'string' ||
      typeof raw.version !== 'string' ||
      typeof raw.binName !== 'string'
    ) {
      return undefined;
    }
    return {
      schemaVersion: 1,
      id: raw.id,
      primaryPackage: raw.primaryPackage,
      packages: Array.isArray(raw.packages)
        ? raw.packages.filter((p): p is string => typeof p === 'string')
        : [raw.primaryPackage],
      version: raw.version,
      binName: raw.binName,
      ...(typeof raw.acpPackage === 'string' ? { acpPackage: raw.acpPackage } : {}),
      ...(typeof raw.acpBinName === 'string' ? { acpBinName: raw.acpBinName } : {}),
      installedAt: typeof raw.installedAt === 'number' ? raw.installedAt : Date.now(),
      updatedAt: typeof raw.updatedAt === 'number' ? raw.updatedAt : Date.now(),
      registryMirror: raw.registryMirror === 'npmmirror' ? 'npmmirror' : 'official'
    };
  } catch {
    return undefined;
  }
}

export function readInstalledNpmPackageMeta(
  managedDir: string,
  packageName: string
): { version?: string; binMap: Record<string, string> } {
  const pkgDir = path.join(managedDir, 'node_modules', ...packageName.split('/'));
  const pkgJsonPath = path.join(pkgDir, 'package.json');
  try {
    const parsed = JSON.parse(fsSync.readFileSync(pkgJsonPath, 'utf8')) as {
      name?: string;
      version?: string;
      bin?: string | Record<string, string>;
    };
    const binMap: Record<string, string> = {};
    if (typeof parsed.bin === 'string') {
      const defaultKey = (parsed.name ?? packageName).split('/').pop() ?? packageName;
      binMap[defaultKey] = path.resolve(pkgDir, parsed.bin);
    } else if (parsed.bin && typeof parsed.bin === 'object') {
      for (const [k, v] of Object.entries(parsed.bin)) {
        if (typeof v === 'string' && v.trim().length > 0) {
          binMap[k] = path.resolve(pkgDir, v);
        }
      }
    }
    return {
      ...(typeof parsed.version === 'string' && parsed.version.trim().length > 0
        ? { version: parsed.version.trim() }
        : {}),
      binMap
    };
  } catch {
    return { binMap: {} };
  }
}

export function resolveManagedBinPath(
  managedDir: string,
  binName: string,
  platform: NodeJS.Platform = process.platform
): string | undefined {
  const binDir = path.join(managedDir, 'node_modules', '.bin');
  const candidates =
    platform === 'win32'
      ? [`${binName}.cmd`, `${binName}.exe`, `${binName}.bat`, binName]
      : [binName];
  for (const candidate of candidates) {
    const full = path.join(binDir, candidate);
    try {
      const st = fsSync.statSync(full);
      if (st.isFile()) {
        return full;
      }
    } catch {
      // Try next candidate
    }
  }
  return undefined;
}

export function resolveManagedJsEntrypoint(
  managedDir: string,
  packageName: string,
  binName: string
): string | undefined {
  const meta = readInstalledNpmPackageMeta(managedDir, packageName);
  const direct = meta.binMap[binName] ?? Object.values(meta.binMap)[0];
  if (!direct) return undefined;
  try {
    const st = fsSync.statSync(direct);
    if (st.isFile() && /\.(?:c?m?js)$/i.test(direct)) {
      return direct;
    }
  } catch {
    // Missing entrypoint
  }
  return undefined;
}

function tryReadExternalPackageVersion(binaryPath: string): string | undefined {
  try {
    const real = fsSync.realpathSync(binaryPath);
    let cursor = path.dirname(real);
    for (let depth = 0; depth < 4; depth += 1) {
      const pkgJson = path.join(cursor, 'package.json');
      if (fsSync.existsSync(pkgJson)) {
        const parsed = JSON.parse(fsSync.readFileSync(pkgJson, 'utf8')) as { version?: string };
        if (typeof parsed.version === 'string' && parsed.version.trim().length > 0) {
          return parsed.version.trim();
        }
      }
      const parent = path.dirname(cursor);
      if (parent === cursor) break;
      cursor = parent;
    }
  } catch {
    // Ignore non-Node / uninspectable external binaries
  }
  return undefined;
}

function detectExternalCoexistingBinary(params: {
  command: string;
  managedDir: string;
  env?: NodeJS.ProcessEnv;
  homeDir: string;
  platform: NodeJS.Platform;
}): string | undefined {
  const found = discoverAcpBinary(params.command, {
    ...(params.env !== undefined ? { env: params.env } : {}),
    homeDir: params.homeDir,
    platform: params.platform
  });
  if (!found) return undefined;
  const rel = path.relative(path.resolve(params.managedDir), path.resolve(found));
  if (!rel || (!rel.startsWith('..') && !path.isAbsolute(rel))) {
    return undefined;
  }
  return found;
}

function hasCustomPresetCommandOverride(id: string, command: string): boolean {
  const preset = getAcpPresetSpec(id);
  return Boolean(preset && command.trim() !== preset.command);
}

/**
 * Zero-exec passive detection (< 5 ms, ZERO subprocesses, ZERO sync recursive `node_modules` walks):
 * 1. When NOT overridden with a custom command, checks `<dataDir>/managed-agents/<id>` -> `installed_managed`
 * 2. Else checks PATH & well-known CLI install dirs via pure `fs.stat`/`fs.access` -> `installed_external`
 * 3. Else -> `not_installed`
 */
export function detectAgentInstallState(params: {
  id: string;
  command: string;
  dataDir?: string;
  manifestEntry?: AcpRemoteManifestEntry;
  env?: NodeJS.ProcessEnv;
  homeDir?: string;
  platform?: NodeJS.Platform;
}): DetectedAgentInstallInfo {
  const platform = params.platform ?? process.platform;
  const homeDir = params.homeDir ?? os.homedir();
  const installable = isManifestEntryInstallable(params.manifestEntry);
  const removableConfigPaths = resolveSafeRemovableConfigPaths({
    presetId: params.id,
    ...(params.manifestEntry?.officialConfigRelPaths
      ? { relPaths: params.manifestEntry.officialConfigRelPaths }
      : {}),
    homeDir,
    platform
  });

  if (params.dataDir && !hasCustomPresetCommandOverride(params.id, params.command)) {
    const receipt = readManagedAgentReceipt(params.dataDir, params.id);
    if (receipt) {
      const managedDir = getManagedAgentDir(params.dataDir, params.id);
      const binPath = resolveManagedBinPath(managedDir, receipt.binName, platform);
      const jsEntry = resolveManagedJsEntrypoint(managedDir, receipt.primaryPackage, receipt.binName);
      if (binPath || jsEntry) {
        const acpBinPath = receipt.acpBinName
          ? resolveManagedBinPath(managedDir, receipt.acpBinName, platform)
          : undefined;
        const acpJsEntry =
          receipt.acpPackage && receipt.acpBinName
            ? resolveManagedJsEntrypoint(managedDir, receipt.acpPackage, receipt.acpBinName)
            : undefined;
        const pkgVersion = readInstalledNpmPackageMeta(managedDir, receipt.primaryPackage).version;
        const cachedSize = getCachedManagedDirSize(managedDir, receipt.updatedAt);
        if (cachedSize === undefined) {
          void resolveManagedDirSizeBytesAsync(managedDir, receipt.updatedAt).catch(() => undefined);
        }
        const externalBinaryPath = detectExternalCoexistingBinary({
          command: params.command,
          managedDir,
          ...(params.env !== undefined ? { env: params.env } : {}),
          homeDir,
          platform
        });
        return {
          installState: 'installed_managed',
          installable,
          installedVersion: pkgVersion ?? receipt.version,
          managedDir,
          ...(cachedSize !== undefined ? { managedSizeBytes: cachedSize } : {}),
          resolvedBinaryPath: binPath ?? jsEntry,
          ...(externalBinaryPath !== undefined ? { externalBinaryPath } : {}),
          ...(acpBinPath ? { resolvedAcpBinaryPath: acpBinPath } : {}),
          ...(jsEntry ? { resolvedJsEntrypoint: jsEntry } : {}),
          ...(acpJsEntry ? { resolvedAcpJsEntrypoint: acpJsEntry } : {}),
          removableConfigPaths
        };
      }
    }
  }

  const externalBin = discoverAcpBinary(params.command, {
    ...(params.env !== undefined ? { env: params.env } : {}),
    homeDir,
    platform
  });
  if (externalBin) {
    const extVersion = tryReadExternalPackageVersion(externalBin);
    return {
      installState: 'installed_external',
      installable,
      ...(extVersion ? { installedVersion: extVersion } : {}),
      resolvedBinaryPath: externalBin,
      removableConfigPaths
    };
  }

  return {
    installState: 'not_installed',
    installable,
    removableConfigPaths
  };
}

/**
 * Async variant that awaits non-blocking disk footprint computation (`computePathSizeBytesAsync`)
 * without ever stalling the Node event loop on 10,000+ file `node_modules` directories.
 */
export async function detectAgentInstallStateAsync(params: {
  id: string;
  command: string;
  dataDir?: string;
  manifestEntry?: AcpRemoteManifestEntry;
  env?: NodeJS.ProcessEnv;
  homeDir?: string;
  platform?: NodeJS.Platform;
}): Promise<DetectedAgentInstallInfo> {
  const detected = detectAgentInstallState(params);
  if (
    detected.installState === 'installed_managed' &&
    detected.managedDir &&
    detected.managedSizeBytes === undefined &&
    params.dataDir
  ) {
    const receipt = readManagedAgentReceipt(params.dataDir, params.id);
    const managedSizeBytes = await resolveManagedDirSizeBytesAsync(
      detected.managedDir,
      receipt?.updatedAt ?? 0
    );
    return { ...detected, managedSizeBytes };
  }
  return detected;
}
