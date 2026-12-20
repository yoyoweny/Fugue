import type {
  CredentialVerificationStatus,
  ModelProfile,
  ProviderCredentialStatus,
  ProviderFamily,
  ProviderVaultState
} from '@fugue/protocol';
import { ApiKeyAuth } from '@fugue/providers';
import {
  DIALECT_KEYS,
  PROVIDERS,
  type Credential,
  type ResolvedProviderAuth,
  type VaultData
} from './types.js';
import {
  isOpenAiHost,
  legacyOpenAiCompatMatchesAccount,
  maskHint,
  normalizeProviderId,
  parseHostname,
  requireProvider
} from './validators.js';

export type VaultEnv = Readonly<Record<string, string | undefined>>;

export function ownRecordValue<T>(
  record: Readonly<Record<string, T>> | undefined,
  key: string
): T | undefined {
  return record && Object.hasOwn(record, key) ? record[key] : undefined;
}

export function locateVaultEntryForMutation(
  data: VaultData,
  provider: ProviderFamily,
  providerId: string | undefined
): { credential: Credential; fromLegacy: boolean } | undefined {
  if (providerId && provider === 'openai-compat') {
    const direct = ownRecordValue(data.accounts, providerId);
    if (direct) {
      return { credential: direct, fromLegacy: false };
    }
    const legacy = ownRecordValue(data.families, 'openai-compat');
    if (legacy && legacyOpenAiCompatMatchesAccount(legacy, providerId, undefined, true)) {
      return { credential: legacy, fromLegacy: true };
    }
    return undefined;
  }
  if (providerId) {
    const direct = ownRecordValue(data.accounts, providerId) ?? ownRecordValue(data.families, provider);
    return direct ? { credential: direct, fromLegacy: false } : undefined;
  }
  const familyEntry = ownRecordValue(data.families, provider);
  return familyEntry ? { credential: familyEntry, fromLegacy: false } : undefined;
}

export function lookupAccountVaultEntryWithOrigin(
  vault: VaultData,
  provider: ProviderFamily,
  accountId: string,
  modelBaseUrl?: string,
  strictDisplay = false
): { credential: Credential; fromLegacy: boolean } | undefined {
  if (provider === 'anthropic' || provider === 'gemini') {
    const direct = ownRecordValue(vault.accounts, accountId) ?? ownRecordValue(vault.families, provider);
    return direct ? { credential: direct, fromLegacy: false } : undefined;
  }
  const direct = ownRecordValue(vault.accounts, accountId);
  if (direct) {
    return { credential: direct, fromLegacy: direct.isLegacy === true };
  }
  const legacy = ownRecordValue(vault.families, 'openai-compat');
  if (legacy && legacyOpenAiCompatMatchesAccount(legacy, accountId, modelBaseUrl, strictDisplay)) {
    return { credential: legacy, fromLegacy: true };
  }
  return undefined;
}

export function lookupAccountVaultEntry(
  vault: VaultData,
  provider: ProviderFamily,
  accountId: string,
  modelBaseUrl?: string
): Credential | undefined {
  return lookupAccountVaultEntryWithOrigin(vault, provider, accountId, modelBaseUrl, false)?.credential;
}

export function envKey(
  env: VaultEnv,
  provider: ProviderFamily,
  dialect?: ModelProfile['dialect']
): string | undefined {
  if (provider === 'anthropic') return env.ANTHROPIC_API_KEY?.trim();
  if (provider === 'gemini') return env.GEMINI_API_KEY?.trim() || env.GOOGLE_API_KEY?.trim();

  // Only family-level lookups scan all dialects. Models retain the daemon's OpenAI fallback.
  const specific = dialect ? ownRecordValue(DIALECT_KEYS, dialect) : undefined;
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

export function envKeyForAccount(
  env: VaultEnv,
  provider: ProviderFamily,
  accountId: string,
  dialect?: ModelProfile['dialect']
): string | undefined {
  if (provider === 'anthropic') return envKey(env, 'anthropic');
  if (provider === 'gemini') return envKey(env, 'gemini');

  const fugueKey = env.FUGUE_API_KEY?.trim() || undefined;
  const fugueBaseHost = parseHostname(env.FUGUE_BASE_URL);
  const fugueIsDeepSeek = Boolean(fugueBaseHost && fugueBaseHost.includes('deepseek'));
  const fugueIsCustom = Boolean(
    fugueBaseHost && !isOpenAiHost(fugueBaseHost) && !fugueIsDeepSeek
  );

  if (accountId === 'deepseek') {
    return env.DEEPSEEK_API_KEY?.trim() || (fugueIsDeepSeek ? fugueKey : undefined) || undefined;
  }
  if (accountId === 'openai') {
    return (
      env.OPENAI_API_KEY?.trim() ||
      (!fugueIsCustom && !fugueIsDeepSeek ? fugueKey : undefined) ||
      undefined
    );
  }
  if (dialect) {
    const specific = ownRecordValue(DIALECT_KEYS, dialect);
    if (specific && env[specific]?.trim()) {
      return env[specific]?.trim();
    }
  }
  return fugueIsCustom ? fugueKey : undefined;
}

export function buildProviderStatus(
  vault: VaultData,
  env: VaultEnv,
  vaultState: ProviderVaultState,
  provider: ProviderFamily
): ProviderCredentialStatus {
  const saved = ownRecordValue(vault.families, provider);
  const key = saved?.apiKey ?? envKey(env, provider);
  const nonHealthyState =
    vaultState === 'locked' || vaultState === 'corrupt' ? { vaultState } : {};
  if (!key) {
    return {
      provider,
      configured: false,
      source: 'none',
      ...nonHealthyState
    };
  }
  return {
    provider,
    configured: true,
    source: saved ? 'vault' : 'env',
    maskedHint: maskHint(key),
    ...(saved?.baseUrl ? { baseUrl: saved.baseUrl } : {}),
    ...(saved?.verificationStatus ? { verificationStatus: saved.verificationStatus } : {}),
    ...(saved?.verifiedAt !== undefined ? { verifiedAt: saved.verifiedAt } : {}),
    ...(saved?.lastError ? { lastError: saved.lastError } : {}),
    ...nonHealthyState
  };
}

export function buildAccountStatus(
  vault: VaultData,
  env: VaultEnv,
  vaultState: ProviderVaultState,
  accountId: string,
  provider: ProviderFamily
): ProviderCredentialStatus {
  const found = lookupAccountVaultEntryWithOrigin(vault, provider, accountId, undefined, true);
  const saved = found?.credential;
  const key = saved?.apiKey ?? envKeyForAccount(env, provider, accountId);
  if (!key) {
    return {
      provider,
      providerId: accountId,
      configured: false,
      source: 'none',
      vaultState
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
    ...(found?.fromLegacy ? { isLegacy: true } : {}),
    vaultState
  };
}

function authHeaderForProvider(provider: ProviderFamily): string {
  return provider === 'anthropic'
    ? 'x-api-key'
    : provider === 'gemini'
      ? 'x-goog-api-key'
      : 'Authorization';
}

export function resolveFamilyAuth(
  vault: VaultData,
  env: VaultEnv,
  provider: ProviderFamily,
  dialect?: ModelProfile['dialect']
): ResolvedProviderAuth | undefined {
  const saved = ownRecordValue(vault.families, provider);
  const key = saved?.apiKey ?? envKey(env, provider, dialect);
  if (!key) return undefined;
  return {
    auth: new ApiKeyAuth(key, { headerName: authHeaderForProvider(provider) }),
    source: saved ? 'vault' : 'env',
    ...(saved?.baseUrl ? { baseUrl: saved.baseUrl } : {})
  };
}

export function resolveAccountAuth(
  vault: VaultData,
  env: VaultEnv,
  provider: ProviderFamily,
  accountId: string,
  modelBaseUrl?: string,
  dialect?: ModelProfile['dialect']
): ResolvedProviderAuth | undefined {
  const saved = lookupAccountVaultEntry(vault, provider, accountId, modelBaseUrl);
  const key = saved?.apiKey ?? envKeyForAccount(env, provider, accountId, dialect);
  if (!key) {
    return undefined;
  }
  return {
    auth: new ApiKeyAuth(key, { headerName: authHeaderForProvider(provider) }),
    source: saved ? 'vault' : 'env',
    ...(saved?.baseUrl ? { baseUrl: saved.baseUrl } : {})
  };
}

export function resolveRawCredentialFromVault(
  vault: VaultData,
  env: VaultEnv,
  provider: ProviderFamily,
  providerId?: string
): { apiKey: string; baseUrl?: string; source: 'vault' | 'env' } | undefined {
  const verified = requireProvider(provider);
  const normalizedId = normalizeProviderId(providerId);

  if (normalizedId) {
    const saved = lookupAccountVaultEntry(vault, verified, normalizedId);
    if (saved) {
      return {
        apiKey: saved.apiKey,
        source: 'vault',
        ...(saved.baseUrl ? { baseUrl: saved.baseUrl } : {})
      };
    }
    const key = envKeyForAccount(env, verified, normalizedId);
    if (key) {
      return { apiKey: key, source: 'env' };
    }
    return undefined;
  }

  const saved = ownRecordValue(vault.families, verified);
  const apiKey = saved?.apiKey ?? envKey(env, verified);
  if (!apiKey) {
    return undefined;
  }
  return {
    apiKey,
    source: saved ? 'vault' : 'env',
    ...(saved?.baseUrl ? { baseUrl: saved.baseUrl } : {})
  };
}

export function exportSyncCredentialsFromVault(vault: VaultData): {
  accounts: Record<
    string,
    {
      provider: ProviderFamily;
      apiKey: string;
      baseUrl?: string;
      verificationStatus?: CredentialVerificationStatus;
    }
  >;
} {
  const accounts: Record<
    string,
    {
      provider: ProviderFamily;
      apiKey: string;
      baseUrl?: string;
      verificationStatus?: CredentialVerificationStatus;
    }
  > = {};
  for (const [accountId, cred] of Object.entries(vault.accounts)) {
    accounts[accountId] = {
      provider: cred.provider,
      apiKey: cred.apiKey,
      ...(cred.baseUrl !== undefined ? { baseUrl: cred.baseUrl } : {}),
      ...(cred.verificationStatus !== undefined
        ? { verificationStatus: cred.verificationStatus }
        : {})
    };
  }
  for (const provider of PROVIDERS) {
    const fam = ownRecordValue(vault.families, provider);
    if (fam && !Object.hasOwn(accounts, provider)) {
      const canonicalId = provider === 'openai-compat' ? 'openai' : provider;
      if (!Object.hasOwn(accounts, canonicalId)) {
        accounts[canonicalId] = {
          provider,
          apiKey: fam.apiKey,
          ...(fam.baseUrl !== undefined ? { baseUrl: fam.baseUrl } : {}),
          ...(fam.verificationStatus !== undefined
            ? { verificationStatus: fam.verificationStatus }
            : {})
        };
      }
    }
  }
  return { accounts };
}
