import type {
  ProviderCredentialStatus,
  ProviderFamily,
  ProviderVaultState
} from '@fugue/protocol';
import { CANONICAL_ACCOUNTS, type VaultData } from './types.js';
import { normalizeProviderId } from './validators.js';
import {
  buildAccountStatus,
  ownRecordValue,
  resolveRawCredentialFromVault,
  type VaultEnv
} from './vault-resolver.js';

export function listAllAccountStatuses(
  vault: VaultData,
  env: VaultEnv,
  vaultState: ProviderVaultState
): ProviderCredentialStatus[] {
  const seen = new Set<string>();
  const out: ProviderCredentialStatus[] = [];

  for (const preset of CANONICAL_ACCOUNTS) {
    seen.add(preset.providerId);
    out.push(buildAccountStatus(vault, env, vaultState, preset.providerId, preset.provider));
  }

  for (const [accountId, entry] of Object.entries(vault.accounts)) {
    if (seen.has(accountId)) {
      continue;
    }
    seen.add(accountId);
    out.push(buildAccountStatus(vault, env, vaultState, accountId, entry.provider));
  }

  return out;
}

export function resolveRawCredentialByAccountIdFromVault(
  vault: VaultData,
  env: VaultEnv,
  accountId: string
):
  | { apiKey: string; baseUrl?: string; provider: ProviderFamily; source: 'vault' | 'env' }
  | undefined {
  const normalizedId = normalizeProviderId(accountId);
  if (!normalizedId) {
    return undefined;
  }
  const directAccount = ownRecordValue(vault.accounts, normalizedId);
  if (directAccount) {
    return {
      apiKey: directAccount.apiKey,
      provider: directAccount.provider,
      source: 'vault',
      ...(directAccount.baseUrl ? { baseUrl: directAccount.baseUrl } : {})
    };
  }
  const inferredProvider: ProviderFamily =
    normalizedId === 'gemini' || normalizedId === 'google'
      ? 'gemini'
      : normalizedId === 'anthropic' || normalizedId === 'claude'
        ? 'anthropic'
        : 'openai-compat';
  const resolved = resolveRawCredentialFromVault(vault, env, inferredProvider, normalizedId);
  if (!resolved) {
    return undefined;
  }
  return {
    ...resolved,
    provider: inferredProvider
  };
}
