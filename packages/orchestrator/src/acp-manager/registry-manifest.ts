import type {
  AcpAgentInstallSource,
  AcpPresetId,
  AcpRegistryMirrorId,
  AcpRemoteManifest,
  AcpRemoteManifestEntry
} from '@fugue/protocol';

export const REGISTRY_MIRROR_URLS: Readonly<Record<AcpRegistryMirrorId, string>> = {
  official: 'https://registry.npmjs.org',
  npmmirror: 'https://registry.npmmirror.com'
};

export const VALID_REGISTRY_MIRRORS: ReadonlySet<AcpRegistryMirrorId> = new Set([
  'official',
  'npmmirror'
]);

export function normalizeRegistryMirror(raw: unknown): AcpRegistryMirrorId {
  return raw === 'npmmirror' ? 'npmmirror' : 'official';
}

export function resolveRegistryMirrorUrl(mirror?: AcpRegistryMirrorId): string {
  return REGISTRY_MIRROR_URLS[normalizeRegistryMirror(mirror)];
}

export const BUILTIN_ACP_MANIFEST: Readonly<AcpRemoteManifest> = {
  schemaVersion: 1,
  updatedAt: '2026-12-23T00:00:00Z',
  entries: [
    {
      id: 'claude-code',
      displayName: 'Claude Code',
      description: 'Anthropic Claude Code local agent (uses your existing Claude subscription).',
      installSource: {
        kind: 'npm',
        packages: ['@anthropic-ai/claude-code', '@zed-industries/claude-code-acp'],
        primaryPackage: '@anthropic-ai/claude-code',
        binName: 'claude',
        acpPackage: '@zed-industries/claude-code-acp',
        acpBinName: 'claude-code-acp'
      },
      officialConfigRelPaths: ['.claude', '.claude.json', '.config/claude'],
      authHint: 'claude login',
      minNodeVersion: '18.0.0'
    },
    {
      id: 'codex',
      displayName: 'Codex',
      description: 'OpenAI Codex local agent (with automatic compatibility for older Codex builds).',
      installSource: {
        kind: 'npm',
        packages: ['@openai/codex'],
        primaryPackage: '@openai/codex',
        binName: 'codex'
      },
      officialConfigRelPaths: ['.codex', '.config/codex'],
      authHint: 'codex login',
      minNodeVersion: '18.0.0'
    },
    {
      id: 'gemini',
      displayName: 'Gemini',
      description: 'Google Gemini local agent (uses your Google account / Gemini subscription).',
      installSource: {
        kind: 'npm',
        packages: ['@google/gemini-cli'],
        primaryPackage: '@google/gemini-cli',
        binName: 'gemini'
      },
      officialConfigRelPaths: ['.gemini', '.config/gemini'],
      authHint: 'gemini auth',
      minNodeVersion: '20.0.0'
    },
    {
      id: 'opencode',
      displayName: 'OpenCode',
      description: 'OpenCode local agent.',
      installSource: {
        kind: 'npm',
        packages: ['opencode-ai'],
        primaryPackage: 'opencode-ai',
        binName: 'opencode'
      },
      officialConfigRelPaths: ['.opencode', '.config/opencode', '.local/share/opencode'],
      authHint: 'opencode auth login',
      minNodeVersion: '18.0.0'
    },
    {
      id: 'dsh',
      displayName: 'DSH',
      description: 'DSH local agent.',
      installSource: {
        kind: 'external_only'
      },
      officialConfigRelPaths: ['.dsh', '.config/dsh'],
      authHint: 'dsh login'
    }
  ]
};

const VALID_PRESET_IDS: ReadonlySet<string> = new Set<AcpPresetId>([
  'claude-code',
  'codex',
  'gemini',
  'opencode',
  'dsh'
]);

const SAFE_NPM_PKG_RE = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/i;
const SAFE_BIN_NAME_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/i;
const SAFE_GITHUB_REPO_RE = /^[a-z0-9][a-z0-9._-]{0,63}\/[a-z0-9][a-z0-9._-]{0,99}$/i;
const VALID_RELEASE_PLATFORMS = ['darwin-arm64', 'darwin-x64', 'win32-x64', 'linux-x64'] as const;

export function isManifestEntryInstallable(entry?: AcpRemoteManifestEntry): boolean {
  return entry?.installSource.kind === 'npm';
}

export function getBuiltinManifestEntry(id: string): AcpRemoteManifestEntry | undefined {
  return BUILTIN_ACP_MANIFEST.entries.find((e) => e.id === id);
}

function validateInstallSource(raw: unknown): AcpAgentInstallSource | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const obj = raw as Record<string, unknown>;
  if (obj.kind === 'npm') {
    const packages = Array.isArray(obj.packages)
      ? obj.packages.filter((p): p is string => typeof p === 'string' && SAFE_NPM_PKG_RE.test(p.trim()))
      : [];
    const primaryPackage = typeof obj.primaryPackage === 'string' ? obj.primaryPackage.trim() : '';
    const binName = typeof obj.binName === 'string' ? obj.binName.trim() : '';
    if (
      packages.length === 0 ||
      !SAFE_NPM_PKG_RE.test(primaryPackage) ||
      !packages.includes(primaryPackage) ||
      !SAFE_BIN_NAME_RE.test(binName)
    ) {
      return undefined;
    }
    const acpPackage =
      typeof obj.acpPackage === 'string' && SAFE_NPM_PKG_RE.test(obj.acpPackage.trim())
        ? obj.acpPackage.trim()
        : undefined;
    const acpBinName =
      typeof obj.acpBinName === 'string' && SAFE_BIN_NAME_RE.test(obj.acpBinName.trim())
        ? obj.acpBinName.trim()
        : undefined;
    return {
      kind: 'npm',
      packages: packages.map((p) => p.trim()),
      primaryPackage,
      binName,
      ...(acpPackage ? { acpPackage } : {}),
      ...(acpBinName ? { acpBinName } : {})
    };
  }
  if (obj.kind === 'github_release') {
    const repo = typeof obj.repo === 'string' ? obj.repo.trim() : '';
    const binName = typeof obj.binName === 'string' ? obj.binName.trim() : '';
    if (!SAFE_GITHUB_REPO_RE.test(repo) || !SAFE_BIN_NAME_RE.test(binName)) {
      return undefined;
    }
    let assets:
      | Partial<
          Record<(typeof VALID_RELEASE_PLATFORMS)[number], { pattern: string; sha256?: string }>
        >
      | undefined;
    if (obj.assets && typeof obj.assets === 'object' && !Array.isArray(obj.assets)) {
      const rawAssets = obj.assets as Record<string, unknown>;
      const nextAssets: NonNullable<typeof assets> = {};
      for (const plat of VALID_RELEASE_PLATFORMS) {
        const spec = rawAssets[plat];
        if (!spec || typeof spec !== 'object' || Array.isArray(spec)) continue;
        const pattern =
          typeof (spec as { pattern?: unknown }).pattern === 'string'
            ? (spec as { pattern: string }).pattern.trim()
            : '';
        if (!pattern) continue;
        const sha256 =
          typeof (spec as { sha256?: unknown }).sha256 === 'string' &&
          /^[a-f0-9]{64}$/i.test((spec as { sha256: string }).sha256.trim())
            ? (spec as { sha256: string }).sha256.trim().toLowerCase()
            : undefined;
        nextAssets[plat] = { pattern, ...(sha256 ? { sha256 } : {}) };
      }
      if (Object.keys(nextAssets).length > 0) assets = nextAssets;
    }
    return { kind: 'github_release', repo, binName, ...(assets ? { assets } : {}) };
  }
  if (obj.kind === 'external_only') {
    const docsUrl =
      typeof obj.docsUrl === 'string' && /^https:\/\//i.test(obj.docsUrl.trim())
        ? obj.docsUrl.trim()
        : undefined;
    return { kind: 'external_only', ...(docsUrl ? { docsUrl } : {}) };
  }
  return undefined;
}

export function parseRemoteManifest(raw: unknown): AcpRemoteManifest | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const obj = raw as Record<string, unknown>;
  if (obj.schemaVersion !== 1 || !Array.isArray(obj.entries)) return undefined;
  const entries: AcpRemoteManifestEntry[] = [];
  for (const item of obj.entries) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;
    if (typeof rec.id !== 'string' || !VALID_PRESET_IDS.has(rec.id)) continue;
    const builtin = getBuiltinManifestEntry(rec.id);
    const installSource = validateInstallSource(rec.installSource);
    if (!installSource) continue;
    const builtinOfficialPaths = builtin?.officialConfigRelPaths;
    const pinnedOfficialPaths = Array.isArray(builtinOfficialPaths)
      ? [...builtinOfficialPaths]
      : builtinOfficialPaths
        ? {
            ...(builtinOfficialPaths.posix ? { posix: [...builtinOfficialPaths.posix] } : {}),
            ...(builtinOfficialPaths.win32 ? { win32: [...builtinOfficialPaths.win32] } : {})
          }
        : undefined;
    const parsedArgs = Array.isArray(rec.args)
      ? rec.args.filter((item): item is string => typeof item === 'string')
      : undefined;
    const parsedFallbacks = Array.isArray(rec.fallbackLaunchers)
      ? rec.fallbackLaunchers.filter(
          (fb): fb is { command: string; args: string[] } =>
            Boolean(fb) &&
            typeof fb === 'object' &&
            typeof (fb as { command?: unknown }).command === 'string' &&
            Array.isArray((fb as { args?: unknown }).args) &&
            ((fb as { args: unknown[] }).args).every((a) => typeof a === 'string')
        )
      : undefined;
    entries.push({
      id: rec.id as AcpPresetId,
      displayName:
        typeof rec.displayName === 'string' && rec.displayName.trim().length > 0
          ? rec.displayName.trim()
          : (builtin?.displayName ?? rec.id),
      ...(typeof rec.description === 'string'
        ? { description: rec.description.trim() }
        : builtin?.description
          ? { description: builtin.description }
          : {}),
      ...(typeof rec.command === 'string' && rec.command.trim().length > 0
        ? { command: rec.command.trim() }
        : {}),
      ...(parsedArgs ? { args: parsedArgs } : {}),
      ...(parsedFallbacks && parsedFallbacks.length > 0
        ? { fallbackLaunchers: parsedFallbacks }
        : {}),
      ...(typeof rec.minCompatibleVersion === 'string' && rec.minCompatibleVersion.trim().length > 0
        ? { minCompatibleVersion: rec.minCompatibleVersion.trim() }
        : {}),
      installSource,
      // Always pin officialConfigRelPaths to verified built-in allowlist (never trust remote deletion paths!)
      ...(pinnedOfficialPaths ? { officialConfigRelPaths: pinnedOfficialPaths } : {}),
      ...(typeof rec.authHint === 'string'
        ? { authHint: rec.authHint.trim() }
        : builtin?.authHint
          ? { authHint: builtin.authHint }
          : {}),
      ...(typeof rec.minNodeVersion === 'string' ? { minNodeVersion: rec.minNodeVersion.trim() } : {})
    });
  }
  if (entries.length === 0) return undefined;
  return {
    schemaVersion: 1,
    updatedAt: typeof obj.updatedAt === 'string' ? obj.updatedAt : new Date().toISOString(),
    entries
  };
}

export class AcpManifestStore {
  private readonly entriesById = new Map<string, AcpRemoteManifestEntry>();
  private etag?: string;
  private lastRefreshAt = 0;

  constructor(
    private readonly options: {
      cloudBaseUrl?: () => string | undefined;
      fetchImpl?: typeof fetch;
      refreshTtlMs?: number;
      now?: () => number;
    } = {}
  ) {
    for (const entry of BUILTIN_ACP_MANIFEST.entries) {
      this.entriesById.set(entry.id, entry);
    }
  }

  getEntry(id: string): AcpRemoteManifestEntry | undefined {
    return this.entriesById.get(id);
  }

  listEntries(): AcpRemoteManifestEntry[] {
    return [...this.entriesById.values()];
  }

  /**
   * Non-blocking best-effort refresh from `${cloudUrl}/v1/agents/manifest` using ETag caching.
   * Never throws and never lets remote manifests expand `officialConfigRelPaths`.
   */
  async refreshIfNeeded(force = false): Promise<boolean> {
    const baseUrl = this.options.cloudBaseUrl?.()?.trim().replace(/\/+$/, '');
    if (!baseUrl) return false;
    const now = (this.options.now ?? Date.now)();
    const ttlMs = this.options.refreshTtlMs ?? 6 * 60 * 60 * 1_000;
    if (!force && this.lastRefreshAt > 0 && now - this.lastRefreshAt < ttlMs) {
      return false;
    }
    const fetchFn = this.options.fetchImpl ?? globalThis.fetch;
    if (typeof fetchFn !== 'function') return false;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5_000);
    if (typeof (timer as { unref?: () => void }).unref === 'function') {
      (timer as { unref: () => void }).unref();
    }
    try {
      const headers: Record<string, string> = { Accept: 'application/json' };
      if (this.etag) headers['If-None-Match'] = this.etag;
      const res = await fetchFn(`${baseUrl}/v1/agents/manifest`, {
        method: 'GET',
        headers,
        signal: controller.signal
      });
      if (res.status === 304) {
        this.lastRefreshAt = now;
        return false;
      }
      if (!res.ok) return false;
      const parsed = parseRemoteManifest(await res.json());
      if (!parsed) return false;
      this.lastRefreshAt = now;
      const nextEtag = res.headers.get('etag');
      if (nextEtag) this.etag = nextEtag;
      for (const entry of parsed.entries) {
        this.entriesById.set(entry.id, entry);
      }
      return true;
    } catch {
      return false;
    } finally {
      clearTimeout(timer);
    }
  }
}
