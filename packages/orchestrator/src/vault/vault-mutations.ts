import type { ProviderFamily } from '@fugue/protocol';
import { OrchestratorValidationError } from '../orchestrator.js';
import type { Credential, VaultData } from './types.js';
import {
  legacyOpenAiCompatMatchesAccount,
  normalizeProviderId,
  requireProvider,
  validateAndNormalizeBaseUrl,
  validateCredential
} from './validators.js';
import { locateVaultEntryForMutation, ownRecordValue } from './vault-resolver.js';

export function applySetCredential(
  draft: VaultData,
  provider: ProviderFamily,
  providerId: string | undefined,
  credential: Credential
): boolean {
  if (providerId && provider === 'openai-compat') {
    draft.accounts[providerId] = { provider, ...credential };
    const legacy = ownRecordValue(draft.families, 'openai-compat');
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
    } else if (providerId === provider && Object.hasOwn(draft.accounts, providerId)) {
      draft.accounts[providerId] = { provider, ...credential };
    }
  }
  return true;
}

export function applyUpdateAccountBaseUrl(
  draft: VaultData,
  verifiedProvider: ProviderFamily,
  normalizedId: string | undefined,
  baseUrl: string | undefined
): boolean {
  const target = locateVaultEntryForMutation(draft, verifiedProvider, normalizedId);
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
    if (normalizedId && (normalizedId !== verifiedProvider || Object.hasOwn(draft.accounts, normalizedId))) {
      draft.accounts[normalizedId] = { provider: verifiedProvider, ...updated };
    }
  }
  return true;
}

export function applyMarkAccountVerified(
  draft: VaultData,
  verifiedProvider: ProviderFamily,
  normalizedId: string | undefined
): boolean {
  const target = locateVaultEntryForMutation(draft, verifiedProvider, normalizedId);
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
    if (Object.hasOwn(draft.families, verifiedProvider)) {
      draft.families[verifiedProvider] = updated;
    }
    if (normalizedId && Object.hasOwn(draft.accounts, normalizedId)) {
      draft.accounts[normalizedId] = { provider: verifiedProvider, ...updated };
    }
  }
  return true;
}

export function applyMarkAccountInvalid(
  draft: VaultData,
  verifiedProvider: ProviderFamily,
  normalizedId: string | undefined,
  safeError: string
): boolean {
  const target = locateVaultEntryForMutation(draft, verifiedProvider, normalizedId);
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
    if (Object.hasOwn(draft.families, verifiedProvider)) {
      draft.families[verifiedProvider] = updated;
    }
    if (normalizedId && Object.hasOwn(draft.accounts, normalizedId)) {
      draft.accounts[normalizedId] = { provider: verifiedProvider, ...updated };
    }
  }
  return true;
}

export function applyClearCredential(
  draft: VaultData,
  verifiedProvider: ProviderFamily,
  normalizedId: string | undefined
): boolean {
  if (normalizedId && verifiedProvider === 'openai-compat') {
    delete draft.accounts[normalizedId];
    if (
      legacyOpenAiCompatMatchesAccount(
        draft.families['openai-compat'],
        normalizedId,
        undefined,
        true
      )
    ) {
      delete draft.families['openai-compat'];
    }
  } else {
    delete draft.families[verifiedProvider];
    if (normalizedId) {
      delete draft.accounts[normalizedId];
    }
  }
  return true;
}

export function applyImportSyncCredentials(
  draft: VaultData,
  rawAccounts: Record<string, unknown>
): boolean {
  let changed = false;
  for (const [rawId, entry] of Object.entries(rawAccounts)) {
    try {
      const accountId = normalizeProviderId(rawId);
      if (!accountId || !entry || typeof entry !== 'object') {
        continue;
      }
      const rec = entry as Record<string, unknown>;
      const provider = requireProvider(rec.provider ?? 'openai-compat');
      const cred = validateCredential(rec, provider, true);
      const existing = ownRecordValue(draft.accounts, accountId);
      if (
        !existing ||
        existing.apiKey !== cred.apiKey ||
        existing.baseUrl !== cred.baseUrl ||
        existing.provider !== provider
      ) {
        draft.accounts[accountId] = { provider, ...cred };
        changed = true;
      }
    } catch {
      // Skip invalid synced entry without aborting valid accounts.
    }
  }
  return changed;
}
