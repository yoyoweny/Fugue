import type {
  CloudAuthProvider,
  CloudAuthSession,
  CredentialVerificationStatus,
  ModelProfile,
  ProviderFamily,
  ProviderVaultState
} from '@fugue/protocol';
import type { ApiKeyAuth } from '@fugue/providers';

export interface LocalProviderVaultOptions {
  /** Private daemon storage, independent of the current project or worktree. */
  dataDir: string;
  filePath?: string;
  env?: Readonly<Record<string, string | undefined>>;
  /** Optional 64-char hex (32-byte) AES-256-GCM master key (defaults to `env.FUGUE_VAULT_KEY`). */
  encryptionKeyHex?: string;
}

export interface SetCredentialOptions {
  verificationStatus?: CredentialVerificationStatus;
}

export interface ResolvedProviderAuth {
  auth: ApiKeyAuth;
  baseUrl?: string;
  source: 'vault' | 'env';
}

export interface Credential {
  apiKey: string;
  baseUrl?: string;
  verificationStatus?: CredentialVerificationStatus;
  verifiedAt?: number;
  lastError?: string;
  isLegacy?: boolean;
}

export interface AccountCredential extends Credential {
  provider: ProviderFamily;
}

export interface VaultData {
  families: Partial<Record<ProviderFamily, Credential>>;
  accounts: Record<string, AccountCredential>;
  cloudSession?: CloudAuthSession;
}

export interface EncryptedVaultEnvelopeV2 {
  version: 2;
  algorithm: 'aes-256-gcm';
  iv: string;
  tag: string;
  ciphertext: string;
}

export interface LoadedVaultResult {
  data: VaultData;
  vaultState: ProviderVaultState;
  vaultError?: string;
  dirty: boolean;
  needsEncryptionMigration: boolean;
}

export const VALID_VERIFICATION_STATUSES = new Set<CredentialVerificationStatus>([
  'verified',
  'unverified',
  'invalid'
]);

export const PROVIDERS: readonly ProviderFamily[] = ['openai-compat', 'anthropic', 'gemini'];

export const CANONICAL_ACCOUNTS: ReadonlyArray<{ providerId: string; provider: ProviderFamily }> = [
  { providerId: 'openai', provider: 'openai-compat' },
  { providerId: 'deepseek', provider: 'openai-compat' },
  { providerId: 'anthropic', provider: 'anthropic' },
  { providerId: 'gemini', provider: 'gemini' },
  { providerId: 'custom', provider: 'openai-compat' }
];

export const DIALECT_KEYS: Partial<Record<ModelProfile['dialect'], string>> = {
  'deepseek-reasoning': 'DEEPSEEK_API_KEY',
  'qwen-compatible': 'DASHSCOPE_API_KEY',
  'glm-compatible': 'ZHIPU_API_KEY',
  'minimax-compatible': 'MINIMAX_API_KEY'
};

export const VALID_CLOUD_AUTH_PROVIDERS = new Set<CloudAuthProvider>([
  'email',
  'github',
  'google',
  'apple'
]);
