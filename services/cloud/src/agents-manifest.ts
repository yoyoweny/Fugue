import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type {
  AcpAgentInstallSource,
  AcpOfficialConfigRelPaths,
  AcpPresetId,
  AcpRemoteManifest,
  AcpRemoteManifestEntry
} from '@fugue/protocol';
import { appendVaryHeader, maybeCompressJsonResponse } from './http-compression.js';

export const AGENTS_MANIFEST_CACHE_CONTROL = 'public, max-age=300';
export const AGENTS_MANIFEST_MAX_BYTES = 5 * 1024;
export const BUILTIN_MANIFEST_UPDATED_AT = '2026-04-15T00:00:00.000Z';

const REQUIRED_PRESET_IDS: readonly AcpPresetId[] = ['claude-code', 'codex', 'gemini', 'opencode', 'dsh'];
const PRESET_ID_SET: ReadonlySet<string> = new Set(REQUIRED_PRESET_IDS);
const GITHUB_ASSET_KEYS = new Set(['darwin-arm64', 'darwin-x64', 'win32-x64', 'linux-x64']);

export interface ResolvedAgentsManifest {
  manifest: AcpRemoteManifest;
  jsonBuffer: Buffer;
  etag: string;
  source: 'builtin' | 'override';
}

export const BUILTIN_AGENTS_MANIFEST: AcpRemoteManifest = {
  schemaVersion: 1,
  updatedAt: BUILTIN_MANIFEST_UPDATED_AT,
  entries: [
    {
      id: 'claude-code', displayName: 'Claude Code', description: 'Anthropic Claude Code local agent.',
      installSource: {
        kind: 'npm',
        packages: ['@anthropic-ai/claude-code', '@zed-industries/claude-code-acp'],
        primaryPackage: '@anthropic-ai/claude-code',
        binName: 'claude',
        acpPackage: '@zed-industries/claude-code-acp',
        acpBinName: 'claude-code-acp'
      },
      command: 'claude', args: ['--acp'],
      fallbackLaunchers: [{ command: 'claude-code-acp', args: [] }],
      authHint: 'claude login',
      officialConfigRelPaths: { posix: ['.claude', '.claude.json'], win32: ['.claude', '.claude.json'] }
    },
    {
      id: 'codex', displayName: 'Codex', description: 'OpenAI Codex local agent.',
      installSource: { kind: 'npm', packages: ['@openai/codex'], primaryPackage: '@openai/codex', binName: 'codex' },
      command: 'codex', args: ['--acp'], authHint: 'codex login',
      officialConfigRelPaths: { posix: ['.codex'], win32: ['.codex'] }
    },
    {
      id: 'gemini', displayName: 'Gemini', description: 'Google Gemini CLI local agent.',
      installSource: { kind: 'npm', packages: ['@google/gemini-cli'], primaryPackage: '@google/gemini-cli', binName: 'gemini' },
      command: 'gemini', args: ['--experimental-acp'],
      fallbackLaunchers: [{ command: 'gemini', args: ['--acp'] }],
      authHint: 'gemini auth',
      officialConfigRelPaths: { posix: ['.gemini'], win32: ['.gemini'] }
    },
    {
      id: 'opencode', displayName: 'OpenCode', description: 'OpenCode local agent.',
      installSource: { kind: 'npm', packages: ['opencode-ai'], primaryPackage: 'opencode-ai', binName: 'opencode' },
      command: 'opencode', args: ['acp'], authHint: 'opencode auth login',
      officialConfigRelPaths: {
        posix: ['.config/opencode', '.local/share/opencode', '.local/state/opencode', '.cache/opencode'],
        win32: ['AppData/Roaming/opencode', 'AppData/Local/opencode']
      }
    },
    {
      id: 'dsh', displayName: 'DSH', description: 'DSH local agent.',
      installSource: { kind: 'external_only' },
      command: 'dsh', args: ['--profile', 'acp'], authHint: 'dsh login',
      officialConfigRelPaths: { posix: ['.dsh'], win32: ['.dsh'] }
    }
  ]
};

const isPlainObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isNonEmptyStr = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0;
const isStrArray = (v: unknown): v is string[] => Array.isArray(v) && v.every((s) => typeof s === 'string');
const isSafeRelPath = (p: unknown): p is string =>
  isNonEmptyStr(p) && !p.includes('\0') && !p.startsWith('/') && !p.startsWith('\\') &&
  !/^[a-zA-Z]:/.test(p) && !p.split(/[/\\]/).some((seg) => seg === '..');
const isSafeRelPathList = (v: unknown): v is string[] => Array.isArray(v) && v.every(isSafeRelPath);

function readOptStrings<const K extends string>(obj: Record<string, unknown>, keys: readonly K[]): Partial<Record<K, string>> | null {
  const out: Partial<Record<K, string>> = {};
  for (const key of keys) {
    if (obj[key] === undefined) continue;
    if (!isNonEmptyStr(obj[key])) return null;
    out[key] = obj[key];
  }
  return out;
}

function parseConfigRelPaths(raw: unknown): AcpOfficialConfigRelPaths | undefined | null {
  if (raw === undefined) return undefined;
  if (isSafeRelPathList(raw)) return [...raw];
  if (!isPlainObject(raw) || (raw.posix === undefined && raw.win32 === undefined)) return null;
  if ((raw.posix !== undefined && !isSafeRelPathList(raw.posix)) || (raw.win32 !== undefined && !isSafeRelPathList(raw.win32))) return null;
  return { ...(raw.posix ? { posix: [...raw.posix] } : {}), ...(raw.win32 ? { win32: [...raw.win32] } : {}) };
}

function parseInstallSource(raw: unknown): AcpAgentInstallSource | null {
  if (!isPlainObject(raw)) return null;
  if (raw.kind === 'npm') {
    if (!Array.isArray(raw.packages) || raw.packages.length === 0 || !raw.packages.every(isNonEmptyStr)) return null;
    if (!isNonEmptyStr(raw.primaryPackage) || !isNonEmptyStr(raw.binName)) return null;
    const opt = readOptStrings(raw, ['acpPackage', 'acpBinName']);
    return opt ? { kind: 'npm', packages: [...raw.packages], primaryPackage: raw.primaryPackage, binName: raw.binName, ...opt } : null;
  }
  if (raw.kind === 'github_release') {
    if (!isNonEmptyStr(raw.repo) || !isNonEmptyStr(raw.binName)) return null;
    const outAssets: NonNullable<Extract<AcpAgentInstallSource, { kind: 'github_release' }>['assets']> = {};
    if (raw.assets !== undefined) {
      if (!isPlainObject(raw.assets)) return null;
      for (const [k, val] of Object.entries(raw.assets)) {
        if (!GITHUB_ASSET_KEYS.has(k) || !isPlainObject(val) || !isNonEmptyStr(val.pattern)) return null;
        const opt = readOptStrings(val, ['sha256']);
        if (!opt) return null;
        outAssets[k as keyof typeof outAssets] = { pattern: val.pattern, ...opt };
      }
    }
    return { kind: 'github_release', repo: raw.repo, binName: raw.binName, ...(raw.assets !== undefined ? { assets: outAssets } : {}) };
  }
  if (raw.kind === 'external_only') {
    const opt = readOptStrings(raw, ['docsUrl']);
    return opt ? { kind: 'external_only', ...opt } : null;
  }
  return null;
}

function parseManifestEntry(raw: unknown): AcpRemoteManifestEntry | null {
  if (!isPlainObject(raw) || !isNonEmptyStr(raw.id) || !PRESET_ID_SET.has(raw.id) || !isNonEmptyStr(raw.displayName)) return null;
  const installSource = parseInstallSource(raw.installSource);
  const officialConfigRelPaths = parseConfigRelPaths(raw.officialConfigRelPaths);
  const opt = readOptStrings(raw, ['description', 'command', 'authHint', 'minNodeVersion', 'minCompatibleVersion']);
  if (!installSource || officialConfigRelPaths === null || !opt || (raw.args !== undefined && !isStrArray(raw.args))) return null;
  let fallbackLaunchers: Array<{ command: string; args: string[] }> | undefined;
  if (raw.fallbackLaunchers !== undefined) {
    if (!Array.isArray(raw.fallbackLaunchers)) return null;
    fallbackLaunchers = [];
    for (const fb of raw.fallbackLaunchers) {
      if (!isPlainObject(fb) || !isNonEmptyStr(fb.command) || !isStrArray(fb.args)) return null;
      fallbackLaunchers.push({ command: fb.command, args: [...fb.args] });
    }
  }
  return {
    id: raw.id as AcpPresetId, displayName: raw.displayName, ...opt,
    ...(raw.args !== undefined ? { args: [...raw.args] } : {}),
    ...(fallbackLaunchers !== undefined ? { fallbackLaunchers } : {}),
    installSource, ...(officialConfigRelPaths !== undefined ? { officialConfigRelPaths } : {})
  };
}

/** Validates an external `AcpRemoteManifest` JSON payload and enforces the `< 5 KB` ceiling. */
export function parseAndValidateAgentsManifest(raw: unknown): AcpRemoteManifest | null {
  if (!isPlainObject(raw) || raw.schemaVersion !== 1 || !isNonEmptyStr(raw.updatedAt) || !Number.isFinite(Date.parse(raw.updatedAt))) return null;
  if (!Array.isArray(raw.entries) || raw.entries.length !== REQUIRED_PRESET_IDS.length) return null;
  const entries: AcpRemoteManifestEntry[] = [];
  const seenIds = new Set<string>();
  for (const item of raw.entries) {
    const parsed = parseManifestEntry(item);
    if (!parsed || seenIds.has(parsed.id)) return null;
    seenIds.add(parsed.id);
    entries.push(parsed);
  }
  const manifest: AcpRemoteManifest = { schemaVersion: 1, updatedAt: raw.updatedAt, entries };
  return Buffer.byteLength(JSON.stringify(manifest), 'utf8') < AGENTS_MANIFEST_MAX_BYTES ? manifest : null;
}

function createSnapshot(manifest: AcpRemoteManifest, source: 'builtin' | 'override'): ResolvedAgentsManifest {
  const jsonBuffer = Buffer.from(JSON.stringify(manifest), 'utf8');
  return { manifest, jsonBuffer, etag: `"${createHash('sha256').update(jsonBuffer).digest('hex').slice(0, 32)}"`, source };
}

const BUILTIN_SNAPSHOT = createSnapshot(BUILTIN_AGENTS_MANIFEST, 'builtin');
let cachedOverride: { path: string; rawText: string; snapshot: ResolvedAgentsManifest | null } | null = null;
let lastWarningKey: string | null = null;

function fallbackWithWarning(key: string, message: string, preserveInvalidRaw?: { path: string; rawText: string }): ResolvedAgentsManifest {
  cachedOverride = preserveInvalidRaw ? { ...preserveInvalidRaw, snapshot: null } : null;
  if (lastWarningKey !== key) { lastWarningKey = key; console.warn(`[fugue-cloud] ${message}`); }
  return BUILTIN_SNAPSHOT;
}

/** Resolves the active ACP manifest, hot-reloading `FUGUE_AGENTS_MANIFEST_PATH` with safe built-in fallback. */
export function resolveAgentsManifest(overridePath?: string): ResolvedAgentsManifest {
  const trimmed = overridePath?.trim();
  if (!trimmed) { lastWarningKey = null; return BUILTIN_SNAPSHOT; }
  let rawText: string;
  try {
    const stat = statSync(trimmed);
    if (!stat.isFile() || stat.size > AGENTS_MANIFEST_MAX_BYTES * 4) {
      return fallbackWithWarning(`stat:${trimmed}`, `Invalid FUGUE_AGENTS_MANIFEST_PATH (${trimmed}); using built-in manifest`);
    }
    rawText = readFileSync(trimmed, 'utf8');
  } catch {
    return fallbackWithWarning(`read:${trimmed}`, `Cannot read FUGUE_AGENTS_MANIFEST_PATH (${trimmed}); using built-in manifest`);
  }
  if (cachedOverride?.path === trimmed && cachedOverride.rawText === rawText) return cachedOverride.snapshot ?? BUILTIN_SNAPSHOT;
  try {
    const parsed = parseAndValidateAgentsManifest(JSON.parse(rawText));
    if (!parsed) return fallbackWithWarning(`schema:${trimmed}`, `Schema/size check failed for ${trimmed}; using built-in manifest`, { path: trimmed, rawText });
    const snapshot = createSnapshot(parsed, 'override');
    cachedOverride = { path: trimmed, rawText, snapshot };
    lastWarningKey = null;
    return snapshot;
  } catch {
    return fallbackWithWarning(`json:${trimmed}`, `Invalid JSON in FUGUE_AGENTS_MANIFEST_PATH (${trimmed}); using built-in manifest`, { path: trimmed, rawText });
  }
}

function etagMatches(header: string | string[] | undefined, currentEtag: string): boolean {
  if (!header) return false;
  const stripWeak = (tag: string) => (tag.startsWith('W/') ? tag.slice(2).trim() : tag);
  const target = stripWeak(currentEtag);
  return (Array.isArray(header) ? header.join(',') : header).split(',').some((part) => {
    const token = part.trim();
    return token === '*' || (token.length > 0 && stripWeak(token) === target);
  });
}

/** Handles `GET /v1/agents/manifest` with ETag revalidation, `max-age=300` caching, and gzip compression. */
export function handleGetAgentsManifest(
  ctx: { config: { agentsManifestPath?: string }; applySecurityHeaders: (req: IncomingMessage, res: ServerResponse) => void },
  req: IncomingMessage,
  res: ServerResponse
): void {
  ctx.applySecurityHeaders(req, res);
  const snapshot = resolveAgentsManifest(ctx.config.agentsManifestPath);
  res.setHeader('ETag', snapshot.etag);
  res.setHeader('Cache-Control', AGENTS_MANIFEST_CACHE_CONTROL);
  appendVaryHeader(res, 'Accept-Encoding');
  if (etagMatches(req.headers['if-none-match'], snapshot.etag)) { res.statusCode = 304; res.end(); return; }
  res.statusCode = 200;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(maybeCompressJsonResponse(req, res, snapshot.jsonBuffer));
}
