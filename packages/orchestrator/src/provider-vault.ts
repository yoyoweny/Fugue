import { randomUUID } from 'node:crypto';
import { chmodSync, readFileSync, realpathSync, renameSync } from 'node:fs';
import { chmod, mkdir, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  inferProviderAccountId,
  type CredentialVerificationStatus,
  type ModelProfile,
  type ProviderCredentialStatus,
  type ProviderFamily,
  type ProviderSetCredentialRpcParams
} from '@fugue/protocol';
import {
  ApiKeyAuth,
  normalizeGeminiBaseUrl,
  normalizeOpenAICompatBaseUrl,
  redactKeyFragments
} from '@fugue/providers';
import { OrchestratorValidationError } from './orchestrator.js';

export interface LocalProviderVaultOptions {
  /** Private daemon storage, independent of the current project or worktree. */
  dataDir: string;
  filePath?: string;
  env?: Readonly<Record<string, string | undefined>>;
}

export interface SetCredentialOptions {
  verificationStatus?: CredentialVerificationStatus;
}

export interface ResolvedProviderAuth {
  auth: ApiKeyAuth;
  baseUrl?: string;
  source: 'vault' | 'env';
}

interface Credential {
  apiKey: string;
  baseUrl?: string;
  verificationStatus?: CredentialVerificationStatus;
  verifiedAt?: number;
  lastError?: string;
  isLegacy?: boolean;
}

interface AccountCredential extends Credential {
  provider: ProviderFamily;
}

interface VaultData {
  families: Partial<Record<ProviderFamily, Credential>>;
  accounts: Record<string, AccountCredential>;
}

const VALID_VERIFICATION_STATUSES = new Set<CredentialVerificationStatus>([
  'verified',
  'unverified',
  'invalid'
]);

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

function normalizeAnthropicBaseUrl(rawUrl: string): string {
  let trimmed = rawUrl.trim().replace(/\/+$/, '');
  if (/\/v1\/messages$/i.test(trimmed)) {
    trimmed = trimmed.slice(0, -'/v1/messages'.length).replace(/\/+$/, '');
  } else if (/\/models$/i.test(trimmed)) {
    trimmed = trimmed.slice(0, -'/models'.length).replace(/\/+$/, '');
  }
  return trimmed;
}

function validateAndNormalizeBaseUrl(
  rawBaseUrl: unknown,
  provider: ProviderFamily,
  apiKey?: string
): string | undefined {
  if (rawBaseUrl === undefined) {
    return undefined;
  }
  if (typeof rawBaseUrl !== 'string') {
    throw new OrchestratorValidationError(
      'Expected an HTTP(S) base URL without credentials, query or fragment.'
    );
  }
  const trimmed = rawBaseUrl.trim();
  if (trimmed.length === 0) {
    return undefined;
  }
  // The URL is public status metadata. Never reflect embedded credentials in it.
  let url: URL | undefined;
  try {
    url = new URL(trimmed);
  } catch {
    url = undefined;
  }
  if (
    !url ||
    !/^https?:\/\//i.test(trimmed) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    (apiKey && apiKey.length > 0 && trimmed.includes(apiKey))
  ) {
    throw new OrchestratorValidationError(
      'Expected an HTTP(S) base URL without credentials, query or fragment.'
    );
  }
  if (provider === 'openai-compat') {
    return normalizeOpenAICompatBaseUrl(trimmed);
  }
  if (provider === 'gemini') {
    return normalizeGeminiBaseUrl(trimmed);
  }
  return normalizeAnthropicBaseUrl(trimmed);
}

function sanitizeLastError(value: unknown): string | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }
  const cleaned = redactKeyFragments(value).trim().slice(0, 300);
  return cleaned.length > 0 ? cleaned : undefined;
}

function validateCredential(
  value: unknown,
  provider: ProviderFamily,
  preserveMetadata = false
): Credential {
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
  const rec = value as Record<string, unknown>;
  const baseUrl = validateAndNormalizeBaseUrl(rec.baseUrl, provider, apiKey);

  const credential: Credential = {
    apiKey,
    ...(baseUrl !== undefined ? { baseUrl } : {})
  };

  if (preserveMetadata) {
    if (
      typeof rec.verificationStatus === 'string' &&
      VALID_VERIFICATION_STATUSES.has(rec.verificationStatus as CredentialVerificationStatus)
    ) {
      credential.verificationStatus = rec.verificationStatus as CredentialVerificationStatus;
    }
    if (typeof rec.verifiedAt === 'number' && Number.isFinite(rec.verifiedAt) && rec.verifiedAt > 0) {
      credential.verifiedAt = rec.verifiedAt;
    }
    const lastError = sanitizeLastError(rec.lastError);
    if (lastError !== undefined) {
      credential.lastError = lastError;
    }
    if (rec.isLegacy === true) {
      credential.isLegacy = true;
    }
  }

  return credential;
}

function cloneCredential(cred: Credential): Credential {
  return {
    apiKey: cred.apiKey,
    ...(cred.baseUrl !== undefined ? { baseUrl: cred.baseUrl } : {}),
    ...(cred.verificationStatus !== undefined
      ? { verificationStatus: cred.verificationStatus }
      : {}),
    ...(cred.verifiedAt !== undefined ? { verifiedAt: cred.verifiedAt } : {}),
    ...(cred.lastError !== undefined ? { lastError: cred.lastError } : {}),
    ...(cred.isLegacy === true ? { isLegacy: true } : {})
  };
}

function cloneAccountCredential(cred: AccountCredential): AccountCredential {
  return {
    provider: cred.provider,
    ...cloneCredential(cred)
  };
}

function cloneVaultData(data: VaultData): VaultData {
  const families: VaultData['families'] = {};
  for (const provider of PROVIDERS) {
    const entry = data.families[provider];
    if (entry) {
      families[provider] = cloneCredential(entry);
    }
  }
  const accounts: VaultData['accounts'] = {};
  for (const [accountId, entry] of Object.entries(data.accounts)) {
    accounts[accountId] = cloneAccountCredential(entry);
  }
  return { families, accounts };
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

function backupCorruptFile(filePath: string): void {
  try {
    const backupPath = `${filePath}.corrupt.${Date.now()}.bak`;
    renameSync(filePath, backupPath);
    try {
      chmodSync(backupPath, 0o600);
    } catch {
      // Best-effort permission hardening on backup file.
    }
  } catch {
    // Best-effort backup; never block startup or expose file contents.
  }
}

function loadVaultData(filePath: string): { data: VaultData; dirty: boolean } {
  let contents: string;
  try {
    contents = readFileSync(filePath, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      return { data: { families: {}, accounts: {} }, dirty: false };
    }
    throw err;
  }

  // JSON parser errors can contain excerpts of the secret. Recover cleanly without echoing them.
  let parsed: unknown;
  try {
    parsed = JSON.parse(contents);
  } catch {
    backupCorruptFile(filePath);
    return { data: { families: {}, accounts: {} }, dirty: false };
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    backupCorruptFile(filePath);
    return { data: { families: {}, accounts: {} }, dirty: false };
  }

  const families: VaultData['families'] = {};
  const accounts: VaultData['accounts'] = {};
  let dirty = false;

  for (const [key, entry] of Object.entries(parsed)) {
    if (key === 'accounts') {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
        dirty = true;
        continue;
      }
      for (const [rawAccountId, accountEntry] of Object.entries(
        entry as Record<string, unknown>
      )) {
        try {
          const accountId = normalizeProviderId(rawAccountId);
          if (!accountId || !accountEntry || typeof accountEntry !== 'object') {
            dirty = true;
            continue;
          }
          const rec = accountEntry as Record<string, unknown>;
          const provider = requireProvider(rec.provider ?? 'openai-compat');
          const cred = validateCredential(rec, provider, true);
          accounts[accountId] = { provider, ...cred };
        } catch {
          // Skip corrupt individual account entry while keeping remaining accounts intact.
          dirty = true;
        }
      }
      continue;
    }

    try {
      const family = requireProvider(key);
      families[family] = validateCredential(entry, family, true);
    } catch {
      // Skip corrupt individual family entry while keeping valid credentials intact.
      dirty = true;
    }
  }

  // Auto-clean stale legacy `openai-compat` family slot when an explicit per-account entry
  // already carries the exact same API key (e.g., pre-v0.2.6 DeepSeek migration).
  const legacyOpenAi = families['openai-compat'];
  if (legacyOpenAi) {
    const duplicatedByAccount = Object.values(accounts).some(
      (acct) => acct.provider === 'openai-compat' && acct.apiKey === legacyOpenAi.apiKey
    );
    if (duplicatedByAccount) {
      delete families['openai-compat'];
      dirty = true;
    }
  }

  return { data: { families, accounts }, dirty };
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

function isOpenAiHost(host: string | undefined): boolean {
  return !host || host === 'api.openai.com' || host.endsWith('.openai.com');
}

function legacyOpenAiCompatMatchesAccount(
  legacy: Credential | undefined,
  accountId: string,
  modelBaseUrl?: string,
  strictDisplay = false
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
    if (isOpenAiHost(legacyHost)) {
      return true;
    }
    // In account status listings, only match OpenAI hosts so a custom proxy URL never lights up both OpenAI and Custom.
    if (strictDisplay) {
      return false;
    }
    // Preserve runtime compatibility with legacy OpenAI proxies when resolving openai-standard models.
    return !legacyHost?.includes('deepseek');
  }
  if (accountId === 'custom') {
    if (modelHost && legacyHost && modelHost === legacyHost) {
      return true;
    }
    return Boolean(legacyHost && !isOpenAiHost(legacyHost) && !legacyHost.includes('deepseek'));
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
    const loaded = loadVaultData(this.filePath);
    this.vault = loaded.data;
    if (loaded.dirty) {
      void this.mutateVault(() => true).catch(() => {});
    }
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

  async setCredential(
    params: ProviderSetCredentialRpcParams,
    options?: SetCredentialOptions
  ): Promise<ProviderCredentialStatus> {
    const provider = requireProvider(params.provider);
    const providerId = normalizeProviderId(params.providerId);

    if (params.apiKey === undefined) {
      return this.updateAccountBaseUrl(provider, params.baseUrl, providerId);
    }

    const credential = validateCredential(params, provider, false);
    const resolvedVerificationStatus =
      options?.verificationStatus ?? (providerId ? 'unverified' : undefined);
    if (resolvedVerificationStatus !== undefined) {
      credential.verificationStatus = resolvedVerificationStatus;
      if (resolvedVerificationStatus === 'verified') {
        credential.verifiedAt = Date.now();
      }
    }

    await this.mutateVault((draft) => {
      if (providerId && provider === 'openai-compat') {
        draft.accounts[providerId] = { provider, ...credential };
        const legacy = draft.families['openai-compat'];
        if (
          legacy &&
          (legacyOpenAiCompatMatchesAccount(legacy, providerId, undefined, true) ||
            legacy.apiKey === credential.apiKey)
        ) {
          delete draft.families['openai-compat'];
        }
      } else {
        draft.families[provider] = credential;
        if (providerId && providerId !== provider) {
          draft.accounts[providerId] = { provider, ...credential };
        } else if (providerId === provider && draft.accounts[providerId]) {
          draft.accounts[providerId] = { provider, ...credential };
        }
      }
      return true;
    });

    if (providerId) {
      return this.accountStatus(providerId, provider);
    }
    return this.status(provider);
  }

  /**
   * Updates only `baseUrl` on an existing saved vault credential without requiring
   * the user to re-enter their API key. Passing `undefined` or `""` clears `baseUrl`.
   */
  async updateAccountBaseUrl(
    provider: ProviderFamily,
    baseUrl: string | undefined,
    providerId?: string
  ): Promise<ProviderCredentialStatus> {
    const verifiedProvider = requireProvider(provider);
    const normalizedId = normalizeProviderId(providerId);

    await this.mutateVault((draft) => {
      const target = this.locateVaultEntryForMutation(draft, verifiedProvider, normalizedId);
      if (!target) {
        throw new OrchestratorValidationError(
          'A non-empty API key is required when no credential is saved for this provider.'
        );
      }

      const normalizedBaseUrl = validateAndNormalizeBaseUrl(
        baseUrl,
        verifiedProvider,
        target.credential.apiKey
      );
      const updated: Credential = {
        apiKey: target.credential.apiKey,
        ...(normalizedBaseUrl !== undefined ? { baseUrl: normalizedBaseUrl } : {}),
        verificationStatus: 'unverified'
      };

      if (normalizedId && verifiedProvider === 'openai-compat') {
        draft.accounts[normalizedId] = { provider: verifiedProvider, ...updated };
        if (target.fromLegacy) {
          delete draft.families['openai-compat'];
        }
      } else {
        draft.families[verifiedProvider] = updated;
        if (normalizedId && (normalizedId !== verifiedProvider || draft.accounts[normalizedId])) {
          draft.accounts[normalizedId] = { provider: verifiedProvider, ...updated };
        }
      }
      return true;
    });

    if (normalizedId) {
      return this.accountStatus(normalizedId, verifiedProvider);
    }
    return this.status(verifiedProvider);
  }

  /**
   * Marks an existing saved vault credential as verified (e.g. after live `/models`
   * fetch succeeds) and migrates any matching legacy `openai-compat` entry into `accounts`.
   */
  async markAccountVerified(provider: ProviderFamily, providerId?: string): Promise<void> {
    const verifiedProvider = requireProvider(provider);
    const normalizedId = normalizeProviderId(providerId);

    await this.mutateVault((draft) => {
      const target = this.locateVaultEntryForMutation(draft, verifiedProvider, normalizedId);
      if (!target) {
        return false;
      }

      const updated: Credential = {
        apiKey: target.credential.apiKey,
        ...(target.credential.baseUrl !== undefined ? { baseUrl: target.credential.baseUrl } : {}),
        verificationStatus: 'verified',
        verifiedAt: Date.now()
      };

      if (normalizedId && verifiedProvider === 'openai-compat') {
        draft.accounts[normalizedId] = { provider: verifiedProvider, ...updated };
        if (target.fromLegacy) {
          delete draft.families['openai-compat'];
        }
      } else {
        if (draft.families[verifiedProvider]) {
          draft.families[verifiedProvider] = updated;
        }
        if (normalizedId && draft.accounts[normalizedId]) {
          draft.accounts[normalizedId] = { provider: verifiedProvider, ...updated };
        }
      }
      return true;
    });
  }

  /**
   * Marks an existing saved vault credential as invalid (e.g. HTTP 401/403 from upstream)
   * with a strictly secret-scrubbed error summary.
   */
  async markAccountInvalid(
    provider: ProviderFamily,
    error: string,
    providerId?: string
  ): Promise<void> {
    const verifiedProvider = requireProvider(provider);
    const normalizedId = normalizeProviderId(providerId);
    const safeError = sanitizeLastError(error) ?? 'Authentication rejected by provider.';

    await this.mutateVault((draft) => {
      const target = this.locateVaultEntryForMutation(draft, verifiedProvider, normalizedId);
      if (!target) {
        return false;
      }

      const updated: Credential = {
        apiKey: target.credential.apiKey,
        ...(target.credential.baseUrl !== undefined ? { baseUrl: target.credential.baseUrl } : {}),
        verificationStatus: 'invalid',
        lastError: safeError,
        ...(target.credential.isLegacy === true ? { isLegacy: true } : {})
      };

      if (normalizedId && verifiedProvider === 'openai-compat') {
        if (target.fromLegacy) {
          draft.families['openai-compat'] = updated;
        } else {
          draft.accounts[normalizedId] = { provider: verifiedProvider, ...updated };
        }
      } else {
        if (draft.families[verifiedProvider]) {
          draft.families[verifiedProvider] = updated;
        }
        if (normalizedId && draft.accounts[normalizedId]) {
          draft.accounts[normalizedId] = { provider: verifiedProvider, ...updated };
        }
      }
      return true;
    });
  }

  async clearCredential(
    provider: ProviderFamily,
    providerId?: string
  ): Promise<{ ok: true; provider: ProviderFamily; providerId?: string }> {
    const verifiedProvider = requireProvider(provider);
    const normalizedId = normalizeProviderId(providerId);
    await this.mutateVault((draft) => {
      if (normalizedId && verifiedProvider === 'openai-compat') {
        delete draft.accounts[normalizedId];
        if (legacyOpenAiCompatMatchesAccount(draft.families['openai-compat'], normalizedId, undefined, true)) {
          delete draft.families['openai-compat'];
        }
      } else {
        delete draft.families[verifiedProvider];
        if (normalizedId) {
          delete draft.accounts[normalizedId];
        }
      }
      return true;
    });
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

  private locateVaultEntryForMutation(
    data: VaultData,
    provider: ProviderFamily,
    providerId: string | undefined
  ): { credential: Credential; fromLegacy: boolean } | undefined {
    if (providerId && provider === 'openai-compat') {
      const direct = data.accounts[providerId];
      if (direct) {
        return { credential: direct, fromLegacy: false };
      }
      const legacy = data.families['openai-compat'];
      if (legacy && legacyOpenAiCompatMatchesAccount(legacy, providerId, undefined, true)) {
        return { credential: legacy, fromLegacy: true };
      }
      return undefined;
    }
    if (providerId) {
      const direct = data.accounts[providerId] ?? data.families[provider];
      return direct ? { credential: direct, fromLegacy: false } : undefined;
    }
    const familyEntry = data.families[provider];
    return familyEntry ? { credential: familyEntry, fromLegacy: false } : undefined;
  }

  private lookupAccountVaultEntryWithOrigin(
    provider: ProviderFamily,
    accountId: string,
    modelBaseUrl?: string,
    strictDisplay = false
  ): { credential: Credential; fromLegacy: boolean } | undefined {
    if (provider === 'anthropic' || provider === 'gemini') {
      const direct = this.vault.accounts[accountId] ?? this.vault.families[provider];
      return direct ? { credential: direct, fromLegacy: false } : undefined;
    }
    const direct = this.vault.accounts[accountId];
    if (direct) {
      return { credential: direct, fromLegacy: direct.isLegacy === true };
    }
    const legacy = this.vault.families['openai-compat'];
    if (legacy && legacyOpenAiCompatMatchesAccount(legacy, accountId, modelBaseUrl, strictDisplay)) {
      return { credential: legacy, fromLegacy: true };
    }
    return undefined;
  }

  private lookupAccountVaultEntry(
    provider: ProviderFamily,
    accountId: string,
    modelBaseUrl?: string
  ): Credential | undefined {
    return this.lookupAccountVaultEntryWithOrigin(provider, accountId, modelBaseUrl, false)?.credential;
  }

  private envKeyForAccount(
    provider: ProviderFamily,
    accountId: string,
    dialect?: ModelProfile['dialect']
  ): string | undefined {
    if (provider === 'anthropic') return this.envKey('anthropic');
    if (provider === 'gemini') return this.envKey('gemini');

    const fugueKey = this.env.FUGUE_API_KEY?.trim() || undefined;
    const fugueBaseHost = parseHostname(this.env.FUGUE_BASE_URL);
    const fugueIsDeepSeek = Boolean(fugueBaseHost && fugueBaseHost.includes('deepseek'));
    const fugueIsCustom = Boolean(
      fugueBaseHost && !isOpenAiHost(fugueBaseHost) && !fugueIsDeepSeek
    );

    if (accountId === 'deepseek') {
      return this.env.DEEPSEEK_API_KEY?.trim() || (fugueIsDeepSeek ? fugueKey : undefined) || undefined;
    }
    if (accountId === 'openai') {
      return (
        this.env.OPENAI_API_KEY?.trim() ||
        (!fugueIsCustom && !fugueIsDeepSeek ? fugueKey : undefined) ||
        undefined
      );
    }
    if (dialect) {
      const specific = DIALECT_KEYS[dialect];
      if (specific && this.env[specific]?.trim()) {
        return this.env[specific]?.trim();
      }
    }
    return fugueIsCustom ? fugueKey : undefined;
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
      ...(saved?.baseUrl ? { baseUrl: saved.baseUrl } : {}),
      ...(saved?.verificationStatus ? { verificationStatus: saved.verificationStatus } : {}),
      ...(saved?.verifiedAt !== undefined ? { verifiedAt: saved.verifiedAt } : {}),
      ...(saved?.lastError ? { lastError: saved.lastError } : {})
    };
  }

  private accountStatus(accountId: string, provider: ProviderFamily): ProviderCredentialStatus {
    const found = this.lookupAccountVaultEntryWithOrigin(provider, accountId, undefined, true);
    const saved = found?.credential;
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
      ...(saved?.baseUrl ? { baseUrl: saved.baseUrl } : {}),
      verificationStatus: saved ? (saved.verificationStatus ?? 'unverified') : 'unverified',
      ...(saved?.verifiedAt !== undefined ? { verifiedAt: saved.verifiedAt } : {}),
      ...(saved?.lastError ? { lastError: saved.lastError } : {}),
      ...(found?.fromLegacy ? { isLegacy: true } : {})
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

  private mutateVault(updater: (draft: VaultData) => boolean): Promise<void> {
    // Serialize read/modify/write across concurrent RPCs, including recovery after a failed write.
    const write = this.pending.then(async () => {
      const next = cloneVaultData(this.vault);
      const changed = updater(next);
      if (!changed) {
        return;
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
