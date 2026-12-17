import type {
  CloudAuthProvider,
  CloudAuthSession,
  CredentialVerificationStatus,
  ProviderFamily
} from '@fugue/protocol';
import {
  normalizeGeminiBaseUrl,
  normalizeOpenAICompatBaseUrl,
  redactKeyFragments
} from '@fugue/providers';
import { OrchestratorValidationError } from '../orchestrator.js';
import {
  PROVIDERS,
  VALID_CLOUD_AUTH_PROVIDERS,
  VALID_VERIFICATION_STATUSES,
  type AccountCredential,
  type Credential,
  type VaultData
} from './types.js';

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

export function validateAndNormalizeBaseUrl(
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

export function sanitizeLastError(value: unknown): string | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }
  const cleaned = redactKeyFragments(value).trim().slice(0, 300);
  return cleaned.length > 0 ? cleaned : undefined;
}

export function validateCredential(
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

export function cloneCredential(cred: Credential): Credential {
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

export function cloneAccountCredential(cred: AccountCredential): AccountCredential {
  return {
    provider: cred.provider,
    ...cloneCredential(cred)
  };
}

export function cloneCloudSession(session: CloudAuthSession): CloudAuthSession {
  return {
    accessToken: session.accessToken,
    refreshToken: session.refreshToken,
    expiresAt: session.expiresAt,
    serverUrl: session.serverUrl,
    user: {
      userId: session.user.userId,
      email: session.user.email,
      displayName: session.user.displayName,
      ...(session.user.avatarUrl !== undefined ? { avatarUrl: session.user.avatarUrl } : {}),
      providers: [...session.user.providers],
      createdAt: session.user.createdAt
    }
  };
}

export function validateCloudSession(raw: unknown): CloudAuthSession | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return undefined;
  }
  const rec = raw as Record<string, unknown>;
  if (
    typeof rec.accessToken !== 'string' ||
    !rec.accessToken.trim() ||
    typeof rec.refreshToken !== 'string' ||
    typeof rec.expiresAt !== 'number' ||
    !Number.isFinite(rec.expiresAt) ||
    typeof rec.serverUrl !== 'string' ||
    !rec.serverUrl.trim() ||
    !rec.user ||
    typeof rec.user !== 'object' ||
    Array.isArray(rec.user)
  ) {
    return undefined;
  }
  const userRec = rec.user as Record<string, unknown>;
  if (
    typeof userRec.userId !== 'string' ||
    !userRec.userId.trim() ||
    typeof userRec.email !== 'string' ||
    typeof userRec.displayName !== 'string' ||
    typeof userRec.createdAt !== 'number' ||
    !Number.isFinite(userRec.createdAt)
  ) {
    return undefined;
  }
  const providers: CloudAuthProvider[] = Array.isArray(userRec.providers)
    ? userRec.providers.filter(
        (p): p is CloudAuthProvider =>
          typeof p === 'string' && VALID_CLOUD_AUTH_PROVIDERS.has(p as CloudAuthProvider)
      )
    : [];
  return {
    accessToken: rec.accessToken.trim(),
    refreshToken: rec.refreshToken.trim(),
    expiresAt: rec.expiresAt,
    serverUrl: rec.serverUrl.trim(),
    user: {
      userId: userRec.userId.trim(),
      email: userRec.email.trim(),
      displayName: userRec.displayName.trim() || userRec.email.trim(),
      ...(typeof userRec.avatarUrl === 'string' && userRec.avatarUrl.trim()
        ? { avatarUrl: userRec.avatarUrl.trim() }
        : {}),
      providers,
      createdAt: userRec.createdAt
    }
  };
}

export function cloneVaultData(data: VaultData): VaultData {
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
  return {
    families,
    accounts,
    ...(data.cloudSession !== undefined
      ? { cloudSession: cloneCloudSession(data.cloudSession) }
      : {})
  };
}

export function maskHint(key: string): string {
  return key.length <= 8 ? '***' : `${key.startsWith('sk-') ? 'sk-' : ''}***${key.slice(-4)}`;
}

export function parseHostname(rawUrl?: string): string | undefined {
  if (!rawUrl?.trim()) {
    return undefined;
  }
  try {
    return new URL(rawUrl.trim()).hostname.toLowerCase();
  } catch {
    return undefined;
  }
}

export function isOpenAiHost(host: string | undefined): boolean {
  return !host || host === 'api.openai.com' || host.endsWith('.openai.com');
}

export function legacyOpenAiCompatMatchesAccount(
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
