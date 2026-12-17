import { readFileSync } from 'node:fs';
import type { CloudAuthSession } from '@fugue/protocol';
import {
  copyCorruptBackupFile,
  decryptVaultEnvelopeV2,
  encryptVaultJson,
  isEncryptedEnvelopeV2
} from './crypto-envelope.js';
import { PROVIDERS, type LoadedVaultResult, type VaultData } from './types.js';
import {
  normalizeProviderId,
  requireProvider,
  validateCloudSession,
  validateCredential
} from './validators.js';

export function loadVaultData(filePath: string, encryptionKey?: Buffer): LoadedVaultResult {
  let contents: string;
  try {
    contents = readFileSync(filePath, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      return {
        data: { families: {}, accounts: {} },
        vaultState: 'uninitialized',
        dirty: false,
        needsEncryptionMigration: false
      };
    }
    throw err;
  }

  // JSON parser errors can contain excerpts of the secret. Recover cleanly without echoing them,
  // while preserving original disk bytes untouched and blocking destructive overwrites.
  let parsed: unknown;
  try {
    parsed = JSON.parse(contents);
  } catch {
    copyCorruptBackupFile(filePath);
    return {
      data: { families: {}, accounts: {} },
      vaultState: 'corrupt',
      vaultError:
        'VAULT_CORRUPT: Provider vault file on disk is malformed JSON. Writes are blocked to preserve original bytes on disk.',
      dirty: false,
      needsEncryptionMigration: false
    };
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    copyCorruptBackupFile(filePath);
    return {
      data: { families: {}, accounts: {} },
      vaultState: 'corrupt',
      vaultError:
        'VAULT_CORRUPT: Provider vault file on disk does not contain a valid JSON object. Writes are blocked to preserve original bytes on disk.',
      dirty: false,
      needsEncryptionMigration: false
    };
  }

  let needsEncryptionMigration = false;
  const parsedRec = parsed as Record<string, unknown>;
  if (parsedRec.version === 2) {
    if (!isEncryptedEnvelopeV2(parsed)) {
      copyCorruptBackupFile(filePath);
      return {
        data: { families: {}, accounts: {} },
        vaultState: 'corrupt',
        vaultError:
          'VAULT_CORRUPT: Encrypted v2 provider vault envelope is incomplete or tampered. Writes are blocked to preserve original bytes on disk.',
        dirty: false,
        needsEncryptionMigration: false
      };
    }
    if (!encryptionKey) {
      // Encrypted v2 vault opened without OS keychain master key: preserve ciphertext untouched and block writes.
      return {
        data: { families: {}, accounts: {} },
        vaultState: 'locked',
        vaultError:
          'VAULT_LOCKED: Encrypted provider vault is locked because FUGUE_VAULT_KEY / OS Keychain master key is unavailable. Writes are blocked to protect existing credentials.',
        dirty: false,
        needsEncryptionMigration: false
      };
    }
    try {
      const decryptedJson = decryptVaultEnvelopeV2(parsed, encryptionKey);
      parsed = JSON.parse(decryptedJson);
    } catch {
      copyCorruptBackupFile(filePath);
      return {
        data: { families: {}, accounts: {} },
        vaultState: 'corrupt',
        vaultError:
          'VAULT_CORRUPT: AES-256-GCM authentication tag or ciphertext decryption failed for provider vault. Writes are blocked to preserve original encrypted bytes on disk.',
        dirty: false,
        needsEncryptionMigration: false
      };
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      copyCorruptBackupFile(filePath);
      return {
        data: { families: {}, accounts: {} },
        vaultState: 'corrupt',
        vaultError:
          'VAULT_CORRUPT: Decrypted provider vault payload is invalid. Writes are blocked to preserve original encrypted bytes on disk.',
        dirty: false,
        needsEncryptionMigration: false
      };
    }
  } else if (encryptionKey) {
    // Plain-text v1 vault loaded with an active OS keychain master key -> migrate seamlessly to v2!
    needsEncryptionMigration = true;
  }

  const families: VaultData['families'] = {};
  const accounts: VaultData['accounts'] = {};
  let cloudSession: CloudAuthSession | undefined;
  let dirty = false;

  for (const [key, entry] of Object.entries(parsed)) {
    if (key === 'cloudSession') {
      const validated = validateCloudSession(entry);
      if (validated) {
        cloudSession = validated;
      } else if (entry !== undefined && entry !== null) {
        dirty = true;
      }
      continue;
    }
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

  return {
    data: {
      families,
      accounts,
      ...(cloudSession !== undefined ? { cloudSession } : {})
    },
    vaultState: 'ready',
    dirty,
    needsEncryptionMigration
  };
}

export function serializeVaultData(data: VaultData, encryptionKey?: Buffer): string {
  const raw: Record<string, unknown> = {};
  for (const provider of PROVIDERS) {
    if (data.families[provider]) {
      raw[provider] = data.families[provider];
    }
  }
  if (Object.keys(data.accounts).length > 0) {
    raw.accounts = data.accounts;
  }
  if (data.cloudSession) {
    raw.cloudSession = data.cloudSession;
  }
  const plaintext = JSON.stringify(raw);
  return encryptionKey ? encryptVaultJson(plaintext, encryptionKey) : plaintext;
}
