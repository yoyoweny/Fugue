import { randomUUID } from 'node:crypto';
import { chmod, mkdir, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  inferProviderAccountId,
  type CloudAuthSession,
  type CredentialVerificationStatus,
  type ModelProfile,
  type ProviderCredentialStatus,
  type ProviderFamily,
  type ProviderSetCredentialRpcParams,
  type ProviderVaultState
} from '@fugue/protocol';
import { OrchestratorValidationError } from '../orchestrator.js';
import {
  listAllAccountStatuses,
  resolveRawCredentialByAccountIdFromVault
} from './account-queries.js';
import {
  assertVaultOutsideWorkspace,
  parseVaultEncryptionKey,
  writeVaultFileSync
} from './crypto-envelope.js';
import {
  PROVIDERS,
  type LocalProviderVaultOptions,
  type ResolvedProviderAuth,
  type SetCredentialOptions,
  type VaultData
} from './types.js';
import {
  cloneCloudSession,
  cloneVaultData,
  normalizeProviderId,
  requireProvider,
  sanitizeLastError,
  validateCloudSession,
  validateCredential
} from './validators.js';
import { loadVaultData, serializeVaultData } from './vault-io.js';
import {
  applyClearCredential,
  applyImportSyncCredentials,
  applyMarkAccountInvalid,
  applyMarkAccountVerified,
  applySetCredential,
  applyUpdateAccountBaseUrl
} from './vault-mutations.js';
import {
  buildAccountStatus,
  buildProviderStatus,
  exportSyncCredentialsFromVault,
  resolveAccountAuth,
  resolveFamilyAuth,
  resolveRawCredentialFromVault
} from './vault-resolver.js';

export class LocalProviderVault {
  private readonly filePath: string;
  private readonly env: NonNullable<LocalProviderVaultOptions['env']>;
  private readonly encryptionKey?: Buffer;
  private vault: VaultData;
  private vaultState: ProviderVaultState;
  private vaultError?: string;
  private pending: Promise<void> = Promise.resolve();

  constructor(options: LocalProviderVaultOptions) {
    if (!options.dataDir.trim()) {
      throw new OrchestratorValidationError('Provider vault requires a local engine data directory.');
    }
    this.filePath = path.resolve(options.dataDir, options.filePath ?? 'provider-credentials.json');
    this.env = options.env ?? process.env;
    this.encryptionKey = parseVaultEncryptionKey(
      options.encryptionKeyHex ?? this.env.FUGUE_VAULT_KEY
    );
    const loaded = loadVaultData(this.filePath, this.encryptionKey);
    this.vault = loaded.data;
    this.vaultState = loaded.vaultState;
    this.vaultError = loaded.vaultError;
    if (this.vaultState === 'ready') {
      if (loaded.needsEncryptionMigration) {
        try {
          writeVaultFileSync(this.filePath, serializeVaultData(this.vault, this.encryptionKey));
        } catch {
          void this.mutateVault(() => true).catch(() => {});
        }
      } else if (loaded.dirty) {
        void this.mutateVault(() => true).catch(() => {});
      }
    }
  }

  isEncrypted(): boolean {
    return this.encryptionKey !== undefined;
  }

  getVaultState(): ProviderVaultState {
    return this.vaultState;
  }

  getVaultError(): string | undefined {
    return this.vaultError;
  }

  private assertVaultWritable(): void {
    if (this.vaultState === 'locked') {
      throw new OrchestratorValidationError(
        this.vaultError ??
          'VAULT_LOCKED: Provider vault is locked (missing FUGUE_VAULT_KEY). Unlock OS Keychain and restart local engine before saving credentials.'
      );
    }
    if (this.vaultState === 'corrupt') {
      throw new OrchestratorValidationError(
        this.vaultError ??
          'VAULT_CORRUPT: Provider vault failed decryption or integrity verification. Writes are blocked to preserve original disk bytes.'
      );
    }
  }

  assertOutsideWorkspace(workspaceRoot: string): void {
    assertVaultOutsideWorkspace(this.filePath, workspaceRoot);
  }

  listStatuses(): ProviderCredentialStatus[] {
    return PROVIDERS.map((provider) =>
      buildProviderStatus(this.vault, this.env, this.vaultState, provider)
    );
  }

  listAccountStatuses(): ProviderCredentialStatus[] {
    return listAllAccountStatuses(this.vault, this.env, this.vaultState);
  }

  async setCredential(
    params: ProviderSetCredentialRpcParams,
    options?: SetCredentialOptions
  ): Promise<ProviderCredentialStatus> {
    this.assertVaultWritable();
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

    await this.mutateVault((draft) => applySetCredential(draft, provider, providerId, credential));

    if (providerId) {
      return buildAccountStatus(this.vault, this.env, this.vaultState, providerId, provider);
    }
    return buildProviderStatus(this.vault, this.env, this.vaultState, provider);
  }

  async setApiKey(
    provider: ProviderFamily,
    apiKey: string,
    options?: {
      providerId?: string;
      baseUrl?: string;
      verificationStatus?: CredentialVerificationStatus;
    }
  ): Promise<ProviderCredentialStatus> {
    return this.setCredential(
      {
        provider,
        apiKey,
        ...(options?.providerId !== undefined ? { providerId: options.providerId } : {}),
        ...(options?.baseUrl !== undefined ? { baseUrl: options.baseUrl } : {})
      },
      options?.verificationStatus !== undefined
        ? { verificationStatus: options.verificationStatus }
        : undefined
    );
  }

  async saveProviderAccount(
    params: ProviderSetCredentialRpcParams,
    options?: SetCredentialOptions
  ): Promise<ProviderCredentialStatus> {
    return this.setCredential(params, options);
  }

  async deleteCredential(
    provider: ProviderFamily,
    providerId?: string
  ): Promise<{ ok: true; provider: ProviderFamily; providerId?: string }> {
    return this.clearCredential(provider, providerId);
  }

  async updateAccountBaseUrl(
    provider: ProviderFamily,
    baseUrl: string | undefined,
    providerId?: string
  ): Promise<ProviderCredentialStatus> {
    this.assertVaultWritable();
    const verifiedProvider = requireProvider(provider);
    const normalizedId = normalizeProviderId(providerId);

    await this.mutateVault((draft) =>
      applyUpdateAccountBaseUrl(draft, verifiedProvider, normalizedId, baseUrl)
    );

    if (normalizedId) {
      return buildAccountStatus(
        this.vault,
        this.env,
        this.vaultState,
        normalizedId,
        verifiedProvider
      );
    }
    return buildProviderStatus(this.vault, this.env, this.vaultState, verifiedProvider);
  }

  async markAccountVerified(provider: ProviderFamily, providerId?: string): Promise<void> {
    this.assertVaultWritable();
    const verifiedProvider = requireProvider(provider);
    const normalizedId = normalizeProviderId(providerId);
    await this.mutateVault((draft) =>
      applyMarkAccountVerified(draft, verifiedProvider, normalizedId)
    );
  }

  async markAccountInvalid(
    provider: ProviderFamily,
    error: string,
    providerId?: string
  ): Promise<void> {
    this.assertVaultWritable();
    const verifiedProvider = requireProvider(provider);
    const normalizedId = normalizeProviderId(providerId);
    const safeError = sanitizeLastError(error) ?? 'Authentication rejected by provider.';
    await this.mutateVault((draft) =>
      applyMarkAccountInvalid(draft, verifiedProvider, normalizedId, safeError)
    );
  }

  async clearCredential(
    provider: ProviderFamily,
    providerId?: string,
    options?: { shouldProceed?: () => boolean }
  ): Promise<{ ok: true; provider: ProviderFamily; providerId?: string }> {
    this.assertVaultWritable();
    const verifiedProvider = requireProvider(provider);
    const normalizedId = normalizeProviderId(providerId);
    await this.mutateVault((draft) => applyClearCredential(draft, verifiedProvider, normalizedId), options);
    return { ok: true, provider: verifiedProvider, ...(normalizedId ? { providerId: normalizedId } : {}) };
  }

  resolveAuth(provider: ProviderFamily, providerId?: string): ResolvedProviderAuth | undefined {
    const verifiedProvider = requireProvider(provider);
    const normalizedId = normalizeProviderId(providerId);
    if (normalizedId) {
      return resolveAccountAuth(this.vault, this.env, verifiedProvider, normalizedId);
    }
    return resolveFamilyAuth(this.vault, this.env, verifiedProvider);
  }

  resolveRawCredential(
    provider: ProviderFamily,
    providerId?: string
  ): { apiKey: string; baseUrl?: string; source: 'vault' | 'env' } | undefined {
    return resolveRawCredentialFromVault(this.vault, this.env, provider, providerId);
  }

  resolveRawCredentialByAccountId(
    accountId: string
  ):
    | { apiKey: string; baseUrl?: string; provider: ProviderFamily; source: 'vault' | 'env' }
    | undefined {
    return resolveRawCredentialByAccountIdFromVault(this.vault, this.env, accountId);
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
    return resolveAccountAuth(this.vault, this.env, provider, accountId, model.baseUrl, model.dialect);
  }

  getCloudSession(): CloudAuthSession | undefined {
    return this.vault.cloudSession ? cloneCloudSession(this.vault.cloudSession) : undefined;
  }

  async setCloudSession(
    session: CloudAuthSession,
    options?: { shouldProceed?: () => boolean }
  ): Promise<void> {
    const validated = validateCloudSession(session);
    if (!validated) {
      throw new OrchestratorValidationError('Invalid CloudAuthSession payload.');
    }
    await this.mutateVault(
      (draft) => {
        draft.cloudSession = cloneCloudSession(validated);
        return true;
      },
      options
    );
  }

  async clearCloudSession(options?: { shouldProceed?: () => boolean }): Promise<void> {
    await this.mutateVault((draft) => {
      if (!draft.cloudSession) return false;
      delete draft.cloudSession;
      return true;
    }, options);
  }

  exportSyncCredentials(): {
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
    return exportSyncCredentialsFromVault(this.vault);
  }

  async importSyncCredentials(
    snapshot: { accounts?: Record<string, unknown> },
    options?: { shouldProceed?: () => boolean }
  ): Promise<void> {
    if (!snapshot.accounts || typeof snapshot.accounts !== 'object') return;
    const rawAccounts = snapshot.accounts;
    await this.mutateVault((draft) => applyImportSyncCredentials(draft, rawAccounts), options);
  }

  private mutateVault(
    updater: (draft: VaultData) => boolean,
    options?: { shouldProceed?: () => boolean }
  ): Promise<void> {
    this.assertVaultWritable();
    // Serialize read/modify/write across concurrent RPCs, including recovery after a failed write.
    const write = this.pending.then(async () => {
      if (options?.shouldProceed && !options.shouldProceed()) {
        return;
      }
      this.assertVaultWritable();
      const next = cloneVaultData(this.vault);
      const changed = updater(next);
      if (!changed) {
        return;
      }
      if (options?.shouldProceed && !options.shouldProceed()) {
        return;
      }

      await mkdir(path.dirname(this.filePath), { recursive: true, mode: 0o700 });
      const temp = `${this.filePath}.${randomUUID()}.tmp`;
      try {
        await writeFile(temp, serializeVaultData(next, this.encryptionKey), {
          mode: 0o600,
          flag: 'wx'
        });
        await chmod(temp, 0o600);
        if (options?.shouldProceed && !options.shouldProceed()) {
          return;
        }
        await rename(temp, this.filePath);
        this.vault = next;
        this.vaultState = 'ready';
        await chmod(this.filePath, 0o600);
      } finally {
        await rm(temp, { force: true });
      }
    });
    this.pending = write.catch(() => {});
    return write;
  }
}
