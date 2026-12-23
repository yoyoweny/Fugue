import type { AcpRegistryMirrorId, AcpRemoteManifestEntry } from '@fugue/protocol';
import { resolveRegistryMirrorUrl } from './registry-manifest.js';

const DEFAULT_UPDATE_CACHE_TTL_MS = 60 * 60 * 1_000;
const DEFAULT_REGISTRY_FETCH_TIMEOUT_MS = 8_000;

interface ParsedSemver {
  major: number;
  minor: number;
  patch: number;
  prerelease: string[];
}

function parseSemver(raw: string | undefined): ParsedSemver | undefined {
  if (!raw) return undefined;
  const clean = raw.trim().replace(/^v/i, '');
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(clean);
  if (!match) return undefined;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] ? match[4].split('.') : []
  };
}

/**
 * Standard SemVer 2.0 comparison (`> 0` iff `a` is strictly newer than `b`).
 */
export function compareSemver(a: string | undefined, b: string | undefined): number {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) return 0;
  if (pa.major !== pb.major) return pa.major - pb.major;
  if (pa.minor !== pb.minor) return pa.minor - pb.minor;
  if (pa.patch !== pb.patch) return pa.patch - pb.patch;
  if (pa.prerelease.length === 0 && pb.prerelease.length === 0) return 0;
  if (pa.prerelease.length === 0) return 1;
  if (pb.prerelease.length === 0) return -1;
  const len = Math.max(pa.prerelease.length, pb.prerelease.length);
  for (let i = 0; i < len; i += 1) {
    const ia = pa.prerelease[i];
    const ib = pb.prerelease[i];
    if (ia === undefined) return -1;
    if (ib === undefined) return 1;
    const na = /^\d+$/.test(ia) ? Number(ia) : undefined;
    const nb = /^\d+$/.test(ib) ? Number(ib) : undefined;
    if (na !== undefined && nb !== undefined) {
      if (na !== nb) return na - nb;
    } else if (na !== undefined) {
      return -1;
    } else if (nb !== undefined) {
      return 1;
    } else if (ia !== ib) {
      return ia < ib ? -1 : 1;
    }
  }
  return 0;
}

export function isNewerVersion(latest: string | undefined, installed: string | undefined): boolean {
  return compareSemver(latest, installed) > 0;
}

export interface AgentUpdateCheckEntry {
  latestVersion?: string;
  updateAvailable: boolean;
  checkedAt: number;
}

export class AcpUpdateChecker {
  private readonly cache = new Map<string, { version: string; fetchedAt: number }>();

  constructor(
    private readonly options: {
      fetchImpl?: typeof fetch;
      resolveRegistryUrl?: (mirror: AcpRegistryMirrorId) => string;
      cacheTtlMs?: number;
      timeoutMs?: number;
      now?: () => number;
    } = {}
  ) {}

  private getRegistryUrl(mirror: AcpRegistryMirrorId): string {
    return (this.options.resolveRegistryUrl ?? resolveRegistryMirrorUrl)(mirror).replace(/\/+$/, '');
  }

  async fetchLatestPackageVersion(params: {
    packageName: string;
    mirror: AcpRegistryMirrorId;
    forceRefresh?: boolean;
  }): Promise<string | undefined> {
    const registryUrl = this.getRegistryUrl(params.mirror);
    const cacheKey = `${registryUrl}::${params.packageName}`;
    const now = (this.options.now ?? Date.now)();
    const ttlMs = this.options.cacheTtlMs ?? DEFAULT_UPDATE_CACHE_TTL_MS;
    const cached = this.cache.get(cacheKey);
    if (!params.forceRefresh && cached && now - cached.fetchedAt < ttlMs) {
      return cached.version;
    }

    const fetchFn = this.options.fetchImpl ?? globalThis.fetch;
    if (typeof fetchFn !== 'function') return cached?.version;

    const controller = new AbortController();
    const timer = setTimeout(
      () => controller.abort(),
      this.options.timeoutMs ?? DEFAULT_REGISTRY_FETCH_TIMEOUT_MS
    );
    if (typeof (timer as { unref?: () => void }).unref === 'function') {
      (timer as { unref: () => void }).unref();
    }
    try {
      const encodedPkg = encodeURIComponent(params.packageName);
      const res = await fetchFn(`${registryUrl}/${encodedPkg}/latest`, {
        method: 'GET',
        headers: { Accept: 'application/json' },
        signal: controller.signal
      });
      if (!res.ok) return cached?.version;
      const body = (await res.json()) as { version?: unknown };
      if (typeof body.version === 'string' && body.version.trim().length > 0) {
        const version = body.version.trim();
        this.cache.set(cacheKey, { version, fetchedAt: now });
        return version;
      }
      return cached?.version;
    } catch {
      return cached?.version;
    } finally {
      clearTimeout(timer);
    }
  }

  getCachedLatestVersion(packageName: string, mirror: AcpRegistryMirrorId): string | undefined {
    const cacheKey = `${this.getRegistryUrl(mirror)}::${packageName}`;
    return this.cache.get(cacheKey)?.version;
  }

  async checkEntries(params: {
    entries: readonly AcpRemoteManifestEntry[];
    installedVersionsById: ReadonlyMap<string, string>;
    mirror: AcpRegistryMirrorId;
    forceRefresh?: boolean;
  }): Promise<Map<string, AgentUpdateCheckEntry>> {
    const now = (this.options.now ?? Date.now)();
    const out = new Map<string, AgentUpdateCheckEntry>();
    await Promise.all(
      params.entries.map(async (entry) => {
        if (entry.installSource.kind !== 'npm') {
          out.set(entry.id, { updateAvailable: false, checkedAt: now });
          return;
        }
        const latestVersion = await this.fetchLatestPackageVersion({
          packageName: entry.installSource.primaryPackage,
          mirror: params.mirror,
          ...(params.forceRefresh !== undefined ? { forceRefresh: params.forceRefresh } : {})
        });
        const installedVersion = params.installedVersionsById.get(entry.id);
        out.set(entry.id, {
          ...(latestVersion !== undefined ? { latestVersion } : {}),
          updateAvailable:
            latestVersion !== undefined &&
            installedVersion !== undefined &&
            isNewerVersion(latestVersion, installedVersion),
          checkedAt: now
        });
      })
    );
    return out;
  }
}
