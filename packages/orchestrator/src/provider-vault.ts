import { randomUUID } from 'node:crypto';
import { readFileSync, realpathSync } from 'node:fs';
import { chmod, mkdir, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  inferProviderAccountId,
  type ModelProfile,
  type ProviderCredentialStatus,
  type ProviderFamily,
  type ProviderSetCredentialRpcParams
} from '@fugue/protocol';
import { ApiKeyAuth } from '@fugue/providers';
import { OrchestratorValidationError } from './orchestrator.js';

export interface LocalProviderVaultOptions {
  /** Private daemon storage, independent of the current project or worktree. */
  dataDir: string;
  filePath?: string;
  env?: Readonly<Record<string, string | undefined>>;
}

export interface ResolvedProviderAuth {
  auth: ApiKeyAuth;
  baseUrl?: string;
  source: 'vault' | 'env';
}

interface Credential {
  apiKey: string;
  baseUrl?: string;
}

interface AccountCredential extends Credential {
  provider: ProviderFamily;
}

interface VaultData {
  families: Partial<Record<ProviderFamily, Credential>>;
  accounts: Record<string, AccountCredential>;
}

const PROVIDERS: readonly ProviderFamily[] = ['openai-compat', 'anthropic', 'gemini'];
const CANONICAL_ACCOUNTS: ReadonlyArray<{ providerId: string; provider: ProviderFamily }> = [
  { providerId: 'openai', provider: 'openai-compat' },
  { providerId: 'deepseek', provider: 'openai-compat' },
  { providerId: 'anthropic', provider: 'anthropic' },
  { providerId: 'gemini', provider: 'gemini' },
  { providerId: 'custom', provider: 'openai-compat' }
];
const DIALECT_KEYS: Partial<Record<ModelProfile['dialect'], string>> = {
  'deepseek-reasoning': 'DEEPSEEK_API_KEY',
  'qwen-compatible': 'DASHSCOPE_API_KEY',
  'glm-compatible': 'ZHIPU_API_KEY',
  'minimax-compatible': 'MINIMAX_API_KEY'
};

export function requireProvider(value: unknown): ProviderFamily {
  const provider = PROVIDERS.find((name) => name === value);
  if (!provider) {
    throw new OrchestratorValidationError('Unsupported provider family.');
  }
  return provider;
}

export function normalizeProviderId(value: unknown): string | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  if (typeof value !== 'string') {
    throw new OrchestratorValidationError('providerId must be a string.');
  }
  const trimmed = value.trim().toLowerCase();
  if (trimmed.length === 0) {
    return undefined;
  }
  if (!/^[a-z0-9][a-z0-9._-]{0,63}$/.test(trimmed)) {
    throw new OrchestratorValidationError(
      'providerId must contain only lowercase letters, numbers, ".", "_" or "-".'
    );
  }
  return trimmed;
}

function validateCredential(value: unknown): Credential {
  if (
    !value ||
    typeof value !== 'object' ||
    !('apiKey' in value) ||
    typeof value.apiKey !== 'string' ||
    !value.apiKey.trim() ||
    /[\r\n]/.test(value.apiKey)
  ) {
    throw new OrchestratorValidationError('A non-empty API key is required.');
  }
  const apiKey = value.apiKey.trim();
  if (!('baseUrl' in value) || value.baseUrl === undefined) {
    return { apiKey };
  }
  const baseUrl = typeof value.baseUrl === 'string' ? value.baseUrl.trim() : '';
  // The URL is public status metadata. Never reflect embedded credentials in it.
  let url: URL | undefined;
  try {
    url = new URL(baseUrl);
  } catch {
    url = undefined;
  }
  if (
    !url ||
    !/^https?:\/\//i.test(baseUrl) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    baseUrl.includes(apiKey)
  ) {
    throw new OrchestratorValidationError(
      'Expected an HTTP(S) base URL without credentials, query or fragment.'
    );
  }
  return { apiKey, baseUrl };
}

function maskHint(key: string): string {
  return key.length <= 8 ? '***' : `${key.startsWith('sk-') ? 'sk-' : ''}***${key.slice(-4)}`;
}

// Resolve existing ancestors even when a new vault directory has not been created yet.
function canonicalDirectory(directory: string): string {
  const target = path.resolve(directory);
  let current = target;
  while (true) {
    try {
      return path.resolve(realpathSync(current), path.relative(current, target));
    } catch (err) {
      const parent = path.dirname(current);
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT' || parent === current) throw err;
      current = parent;
    }
  }
}

function loadVaultData(filePath: string): VaultData {
  let contents: string;
  try {
    contents = readFileSync(filePath, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      return { families: {}, accounts: {} };
    }
    throw err;
  }

  // JSON parser errors can contain excerpts of the secret. Fail closed without echoing them.
  try {
    const parsed: unknown = JSON.parse(contents);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error();
    }
    const families: VaultData['families'] = {};
    const accounts: VaultData['accounts'] = {};
    for (const [key, entry] of Object.entries(parsed)) {
      if (key === 'accounts') {
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
          throw new Error();
        }
        for (const [rawAccountId, accountEntry] of Object.entries(
          entry as Record<string, unknown>
        )) {
          const accountId = normalizeProviderId(rawAccountId);
          if (!accountId || !accountEntry || typeof accountEntry !== 'object') {
            throw new Error();
          }
          const rec = accountEntry as Record<string, unknown>;
          const provider = requireProvider(rec.provider ?? 'openai-compat');
          const cred = validateCredential(rec);
          accounts[accountId] = { provider, ...cred };
        }
        continue;
      }
      families[requireProvider(key)] = validateCredential(entry);
    }
    return { families, accounts };
  } catch {
    throw new OrchestratorValidationError('Invalid provider credentials file.');
  }
}

function serializeVaultData(data: VaultData): string {
  const raw: Record<string, unknown> = {};
  for (const provider of PROVIDERS) {
    if (data.families[provider]) {
      raw[provider] = data.families[provider];
    }
  }
  if (Object.keys(data.accounts).length > 0) {
    raw.accounts = data.accounts;
  }
  return JSON.stringify(raw);
}

function parseHostname(rawUrl?: string): string | undefined {
  if (!rawUrl?.trim()) {
    return undefined;
  }
  try {
    return new URL(rawUrl.trim()).hostname.toLowerCase();
  } catch {
    return undefined;
  }
}

function legacyOpenAiCompatMatchesAccount(
  legacy: Credential | undefined,
  accountId: string,
  modelBaseUrl?: string
): boolean {
  if (!legacy) {
    return false;
  }
  const legacyHost = parseHostname(legacy.baseUrl);
  const modelHost = parseHostname(modelBaseUrl);

  if (accountId === 'deepseek') {
    // NEVER send DeepSeek models to api.openai.com using a legacy OpenAI key!
    return Boolean(legacyHost && legacyHost.includes('deepseek'));
  }
  if (accountId === 'openai') {
    if (!legacyHost || legacyHost.includes('openai.com')) {
      return true;
    }
    // Preserve compatibility with tests or OpenAI proxies targeting a custom base URL when the model is openai-standard.
    return !legacyHost.includes('deepseek');
  }
  if (accountId === 'custom') {
    if (modelHost && legacyHost && modelHost === legacyHost) {
      return true;
    }
    return Boolean(legacyHost && !legacyHost.includes('openai.com') && !legacyHost.includes('deepseek'));
  }
  return Boolean(modelHost && legacyHost && modelHost === legacyHost);
}

export class LocalProviderVault {
  private readonly filePath: string;
  private readonly env: NonNullable<LocalProviderVaultOptions['env']>;
  private vault: VaultData;
  private pending: Promise<void> = Promise.resolve();

  constructor(options: LocalProviderVaultOptions) {
    if (!options.dataDir.trim()) {
      throw new OrchestratorValidationError('Provider vault requires a daemon data directory.');
    }
    this.filePath = path.resolve(options.dataDir, options.filePath ?? 'provider-credentials.json');
    this.env = options.env ?? process.env;
    this.vault = loadVaultData(this.filePath);
  }

  /** Guard both project registration and credential writes for existing projects. */
  assertOutsideWorkspace(workspaceRoot: string): void {
    const directory = canonicalDirectory(path.dirname(this.filePath));
    const relative = path.relative(canonicalDirectory(workspaceRoot), directory);
    if (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative)) {
      throw new OrchestratorValidationError(
        'Choose a workspace outside the provider vault location.'
      );
    }
  }

  listStatuses(): ProviderCredentialStatus[] {
    return PROVIDERS.map((provider) => this.status(provider));
  }

  /**
   * Returns per-account credential statuses keeping OpenAI, DeepSeek, Anthropic, Gemini,
   * Custom, and any additional named provider accounts strictly isolated.
   */
  listAccountStatuses(): ProviderCredentialStatus[] {
    const seen = new Set<string>();
    const out: ProviderCredentialStatus[] = [];

    for (const preset of CANONICAL_ACCOUNTS) {
      seen.add(preset.providerId);
      out.push(this.accountStatus(preset.providerId, preset.provider));
    }

    for (const [accountId, entry] of Object.entries(this.vault.accounts)) {
      if (seen.has(accountId)) {
        continue;
      }
      seen.add(accountId);
      out.push(this.accountStatus(accountId, entry.provider));
    }

    return out;
  }

  async setCredential(params: ProviderSetCredentialRpcParams): Promise<ProviderCredentialStatus> {
    const provider = requireProvider(params.provider);
    const providerId = normalizeProviderId(params.providerId);
    const credential = validateCredential(params);
    await this.update(provider, providerId, credential);
    if (providerId) {
      return this.accountStatus(providerId, provider);
    }
    return this.status(provider);
  }

  async clearCredential(
    provider: ProviderFamily,
    providerId?: string
  ): Promise<{ ok: true; provider: ProviderFamily; providerId?: string }> {
    const verifiedProvider = requireProvider(provider);
    const normalizedId = normalizeProviderId(providerId);
    await this.update(verifiedProvider, normalizedId, undefined);
    return {
      ok: true,
      provider: verifiedProvider,
      ...(normalizedId ? { providerId: normalizedId } : {})
    };
  }

  resolveAuth(provider: ProviderFamily, providerId?: string): ResolvedProviderAuth | undefined {
    const verifiedProvider = requireProvider(provider);
    const normalizedId = normalizeProviderId(providerId);
    if (normalizedId) {
      return this.resolveForAccount(verifiedProvider, normalizedId);
    }
    return this.resolve(verifiedProvider);
  }

  /**
   * Server-side internal credential resolver for outbound provider calls (e.g. `provider.fetchModels`).
   * Never expose the returned `apiKey` over JSON-RPC or event logs.
   */
  resolveRawCredential(
    provider: ProviderFamily,
    providerId?: string
  ): { apiKey: string; baseUrl?: string; source: 'vault' | 'env' } | undefined {
    const verified = requireProvider(provider);
    const normalizedId = normalizeProviderId(providerId);

    if (normalizedId) {
      const saved = this.lookupAccountVaultEntry(verified, normalizedId);
      if (saved) {
        return {
          apiKey: saved.apiKey,
          source: 'vault',
          ...(saved.baseUrl ? { baseUrl: saved.baseUrl } : {})
        };
      }
      const envKey = this.envKeyForAccount(verified, normalizedId);
      if (envKey) {
        return { apiKey: envKey, source: 'env' };
      }
      return undefined;
    }

    const saved = this.vault.families[verified];
    const apiKey = saved?.apiKey ?? this.envKey(verified);
    if (!apiKey) {
      return undefined;
    }
    return {
      apiKey,
      source: saved ? 'vault' : 'env',
      ...(saved?.baseUrl ? { baseUrl: saved.baseUrl } : {})
    };
  }

  resolveAuthForModel(model: ModelProfile): ResolvedProviderAuth | undefined {
    const provider = requireProvider(model.provider);
    const accountId = inferProviderAccountId({
      provider,
      providerId: model.providerId,
      dialect: model.dialect,
      baseUrl: model.baseUrl,
      modelId: model.id
    });

    const explicitAccount = this.resolveForAccount(provider, accountId, model.baseUrl, model.dialect);
    if (explicitAccount) {
      return explicitAccount;
    }
    return undefined;
  }

  private lookupAccountVaultEntry(
    provider: ProviderFamily,
    accountId: string,
    modelBaseUrl?: string
  ): Credential | undefined {
    if (provider === 'anthropic' || provider === 'gemini') {
      return this.vault.accounts[accountId] ?? this.vault.families[provider];
    }
    const direct = this.vault.accounts[accountId];
    if (direct) {
      return direct;
    }
    const legacy = this.vault.families['openai-compat'];
    if (legacyOpenAiCompatMatchesAccount(legacy, accountId, modelBaseUrl)) {
      return legacy;
    }
    return undefined;
  }

  private envKeyForAccount(
    provider: ProviderFamily,
    accountId: string,
    dialect?: ModelProfile['dialect']
  ): string | undefined {
    if (provider === 'anthropic') return this.envKey('anthropic');
    if (provider === 'gemini') return this.envKey('gemini');
    if (accountId === 'deepseek') {
      return this.env.DEEPSEEK_API_KEY?.trim() || undefined;
    }
    if (accountId === 'openai') {
      return this.env.OPENAI_API_KEY?.trim() || this.env.FUGUE_API_KEY?.trim() || undefined;
    }
    if (dialect) {
      const specific = DIALECT_KEYS[dialect];
      if (specific && this.env[specific]?.trim()) {
        return this.env[specific]?.trim();
      }
    }
    return this.env.FUGUE_API_KEY?.trim() || undefined;
  }

  private envKey(provider: ProviderFamily, dialect?: ModelProfile['dialect']): string | undefined {
    const env = this.env;
    if (provider === 'anthropic') return env.ANTHROPIC_API_KEY?.trim();
    if (provider === 'gemini') return env.GEMINI_API_KEY?.trim() || env.GOOGLE_API_KEY?.trim();

    // Only family-level lookups scan all dialects. Models retain the daemon's OpenAI fallback.
    const specific = dialect ? DIALECT_KEYS[dialect] : undefined;
    const names = dialect
      ? [...(specific ? [specific] : []), 'OPENAI_API_KEY']
      : ['OPENAI_API_KEY', ...Object.values(DIALECT_KEYS)];
    for (const name of names) {
      if (!name) continue;
      const key = env[name]?.trim();
      if (key) return key;
    }
    return env.FUGUE_API_KEY?.trim();
  }

  private status(provider: ProviderFamily): ProviderCredentialStatus {
    const saved = this.vault.families[provider];
    const key = saved?.apiKey ?? this.envKey(provider);
    if (!key) return { provider, configured: false, source: 'none' };
    return {
      provider,
      configured: true,
      source: saved ? 'vault' : 'env',
      maskedHint: maskHint(key),
      ...(saved?.baseUrl ? { baseUrl: saved.baseUrl } : {})
    };
  }

  private accountStatus(accountId: string, provider: ProviderFamily): ProviderCredentialStatus {
    const saved = this.lookupAccountVaultEntry(provider, accountId);
    const key = saved?.apiKey ?? this.envKeyForAccount(provider, accountId);
    if (!key) {
      return {
        provider,
        providerId: accountId,
        configured: false,
        source: 'none'
      };
    }
    return {
      provider,
      providerId: accountId,
      configured: true,
      source: saved ? 'vault' : 'env',
      maskedHint: maskHint(key),
      ...(saved?.baseUrl ? { baseUrl: saved.baseUrl } : {})
    };
  }

  private resolve(
    provider: ProviderFamily,
    dialect?: ModelProfile['dialect']
  ): ResolvedProviderAuth | undefined {
    const saved = this.vault.families[provider];
    const key = saved?.apiKey ?? this.envKey(provider, dialect);
    if (!key) return undefined;
    const headerName =
      provider === 'anthropic'
        ? 'x-api-key'
        : provider === 'gemini'
          ? 'x-goog-api-key'
          : 'Authorization';
    return {
      auth: new ApiKeyAuth(key, { headerName }),
      source: saved ? 'vault' : 'env',
      ...(saved?.baseUrl ? { baseUrl: saved.baseUrl } : {})
    };
  }

  private resolveForAccount(
    provider: ProviderFamily,
    accountId: string,
    modelBaseUrl?: string,
    dialect?: ModelProfile['dialect']
  ): ResolvedProviderAuth | undefined {
    const saved = this.lookupAccountVaultEntry(provider, accountId, modelBaseUrl);
    const key = saved?.apiKey ?? this.envKeyForAccount(provider, accountId, dialect);
    if (!key) {
      return undefined;
    }
    const headerName =
      provider === 'anthropic'
        ? 'x-api-key'
        : provider === 'gemini'
          ? 'x-goog-api-key'
          : 'Authorization';
    return {
      auth: new ApiKeyAuth(key, { headerName }),
      source: saved ? 'vault' : 'env',
      ...(saved?.baseUrl ? { baseUrl: saved.baseUrl } : {})
    };
  }

  private update(
    provider: ProviderFamily,
    providerId: string | undefined,
    credential: Credential | undefined
  ): Promise<void> {
    // Serialize read/modify/write across concurrent RPCs, including recovery after a failed write.
    const write = this.pending.then(async () => {
      const next: VaultData = {
        families: { ...this.vault.families },
        accounts: { ...this.vault.accounts }
      };

      if (providerId && provider === 'openai-compat') {
        if (credential) {
          next.accounts[providerId] = { provider, ...credential };
        } else {
          delete next.accounts[providerId];
          // If clearing a preset that previously lived in the legacy family slot, clear legacy too.
          if (legacyOpenAiCompatMatchesAccount(next.families['openai-compat'], providerId)) {
            delete next.families['openai-compat'];
          }
        }
      } else {
        if (credential) {
          next.families[provider] = credential;
          if (providerId && providerId !== provider) {
            next.accounts[providerId] = { provider, ...credential };
          }
        } else {
          delete next.families[provider];
          if (providerId) {
            delete next.accounts[providerId];
          }
        }
      }

      await mkdir(path.dirname(this.filePath), { recursive: true, mode: 0o700 });
      const temp = `${this.filePath}.${randomUUID()}.tmp`;
      try {
        await writeFile(temp, serializeVaultData(next), { mode: 0o600, flag: 'wx' });
        await chmod(temp, 0o600);
        await rename(temp, this.filePath);
        this.vault = next;
        await chmod(this.filePath, 0o600);
      } finally {
        await rm(temp, { force: true });
      }
    });
    this.pending = write.catch(() => {});
    return write;
  }
}
