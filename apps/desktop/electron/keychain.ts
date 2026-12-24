import { createHash, randomBytes } from 'node:crypto';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  readdirSync,
  readFileSync,
  renameSync,
  writeFileSync
} from 'node:fs';
import path from 'node:path';
import { safeStorage } from 'electron';

const VAULT_KEY_FILENAME = 'vault-key.bin';
const VAULT_KEY_BACKUP_FILENAME = 'vault-key.legacy-keychain.bak';
const VAULT_KEY_DECRYPT_FAILED_BACKUP_FILENAME = 'vault-key.decrypt-failed.bak';
const PROVIDER_CREDENTIALS_FILENAME = 'provider-credentials.json';
const PROVIDER_CREDENTIALS_BACKUP_FILENAME = 'provider-credentials.legacy-keychain.bak';
const HEX_KEY_RE = /^[0-9a-f]{64}$/i;

export interface VaultRecoveryNotice {
  kind: 'legacy_v2_migrated' | 'dpapi_decrypt_failed';
  message: string;
  backupFiles: string[];
  detectedAt: number;
}

let lastVaultRecoveryNotice: VaultRecoveryNotice | null = null;

export function getLastVaultRecoveryNotice(): VaultRecoveryNotice | null {
  return lastVaultRecoveryNotice;
}

export function clearLastVaultRecoveryNotice(): void {
  lastVaultRecoveryNotice = null;
}

export interface SafeStorageLike {
  isEncryptionAvailable(): boolean;
  decryptString(encrypted: Buffer): string;
  encryptString(plainText: string): Buffer;
}

export interface ResolveVaultKeyOptions {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  safeStorage?: SafeStorageLike;
}

function resolveUniqueBackupPath(dataDir: string, baseFileName: string): string {
  const primary = path.join(dataDir, baseFileName);
  if (!existsSync(primary)) {
    return primary;
  }
  const ext = path.extname(baseFileName);
  const stem = baseFileName.slice(0, baseFileName.length - ext.length);
  return path.join(dataDir, `${stem}.${Date.now()}.${randomBytes(3).toString('hex')}${ext}`);
}

function backupFileWithRestrictedMode(sourcePath: string, backupPath: string): boolean {
  try {
    renameSync(sourcePath, backupPath);
    try {
      chmodSync(backupPath, 0o600);
    } catch {
      // Best-effort mode hardening on non-POSIX filesystems.
    }
    return true;
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    process.stderr.write(
      `[fugue-keychain] Failed to back up legacy file ${path.basename(sourcePath)} (${detail}).\n`
    );
    return false;
  }
}

function isLegacyEncryptedV2VaultFile(filePath: string): boolean {
  try {
    const parsed = JSON.parse(readFileSync(filePath, 'utf8')) as unknown;
    return (
      Boolean(parsed) &&
      typeof parsed === 'object' &&
      !Array.isArray(parsed) &&
      (parsed as Record<string, unknown>).version === 2
    );
  } catch {
    return false;
  }
}

/**
 * Smoothly migrates macOS/Linux installations off Electron's legacy OS keychain wrapper
 * without ever calling `safeStorage` or triggering a macOS Keychain password dialog.
 *
 * Existing `vault-key.bin` and legacy `version: 2` encrypted `provider-credentials.json`
 * files are safely renamed to `*.legacy-keychain.bak` (`0o600`, zero data destruction)
 * so the daemon boots cleanly in unlocked `0o600` v1 local-file mode instead of hitting
 * `VAULT_LOCKED`. Plaintext v1 `provider-credentials.json` files are left untouched.
 */
function copyBackupFileWithRestrictedMode(sourcePath: string, backupPath: string): boolean {
  try {
    copyFileSync(sourcePath, backupPath);
    try {
      chmodSync(backupPath, 0o600);
    } catch {
      // Best-effort mode hardening on non-POSIX filesystems.
    }
    return true;
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    process.stderr.write(
      `[fugue-keychain] Failed to copy backup for ${path.basename(sourcePath)} (${detail}).\n`
    );
    return false;
  }
}

function sha256File(filePath: string): string | null {
  try {
    return createHash('sha256').update(readFileSync(filePath)).digest('hex');
  } catch {
    return null;
  }
}

function copyDecryptFailedBackupDeduplicated(dataDir: string, sourcePath: string): string | null {
  const sourceHash = sha256File(sourcePath);
  if (sourceHash) {
    try {
      const existingBackups = readdirSync(dataDir).filter(
        (name) => name.startsWith('vault-key.decrypt-failed') && name.endsWith('.bak')
      );
      for (const name of existingBackups) {
        if (sha256File(path.join(dataDir, name)) === sourceHash) {
          return name;
        }
      }
    } catch {
      // Fall through to creating a fresh backup copy.
    }
  }
  const backupPath = resolveUniqueBackupPath(dataDir, VAULT_KEY_DECRYPT_FAILED_BACKUP_FILENAME);
  return copyBackupFileWithRestrictedMode(sourcePath, backupPath)
    ? path.basename(backupPath)
    : null;
}

function migrateLegacyKeychainFilesOnPosix(dataDir: string): VaultRecoveryNotice | null {
  const backupFiles: string[] = [];
  const keyFilePath = path.join(dataDir, VAULT_KEY_FILENAME);
  if (existsSync(keyFilePath)) {
    const keyBackupPath = resolveUniqueBackupPath(dataDir, VAULT_KEY_BACKUP_FILENAME);
    if (backupFileWithRestrictedMode(keyFilePath, keyBackupPath)) {
      backupFiles.push(path.basename(keyBackupPath));
      process.stderr.write(
        `[fugue-keychain] Archived legacy ${VAULT_KEY_FILENAME} to ${path.basename(keyBackupPath)} (0600); macOS/Linux now uses 0600 local vault storage without OS Keychain prompts.\n`
      );
    }
  }

  let archivedEncryptedCreds = false;
  const credsFilePath = path.join(dataDir, PROVIDER_CREDENTIALS_FILENAME);
  if (existsSync(credsFilePath) && isLegacyEncryptedV2VaultFile(credsFilePath)) {
    const credsBackupPath = resolveUniqueBackupPath(dataDir, PROVIDER_CREDENTIALS_BACKUP_FILENAME);
    if (backupFileWithRestrictedMode(credsFilePath, credsBackupPath)) {
      archivedEncryptedCreds = true;
      backupFiles.push(path.basename(credsBackupPath));
      process.stderr.write(
        `[fugue-keychain] Archived legacy encrypted v2 ${PROVIDER_CREDENTIALS_FILENAME} to ${path.basename(credsBackupPath)} (0600) so the daemon starts cleanly unlocked.\n`
      );
    }
  }

  if (archivedEncryptedCreds) {
    return {
      kind: 'legacy_v2_migrated',
      message: `Legacy encrypted API credentials were safely backed up (${backupFiles.join(', ')}) during upgrade. Please re-enter your provider API keys in Settings or unlock Cloud Sync to restore them.`,
      backupFiles,
      detectedAt: Date.now()
    };
  }
  return null;
}

export function resolveOrCreateVaultKeyWithNotice(
  dataDir: string,
  options?: ResolveVaultKeyOptions
): { vaultKey?: string; recoveryNotice: VaultRecoveryNotice | null } {
  const env = options?.env ?? process.env;
  const envOverride = env.FUGUE_VAULT_KEY?.trim();
  if (envOverride && HEX_KEY_RE.test(envOverride)) {
    lastVaultRecoveryNotice = null;
    return { vaultKey: envOverride.toLowerCase(), recoveryNotice: null };
  }

  const platform = options?.platform ?? process.platform;
  if (platform === 'darwin' || platform === 'linux') {
    const notice = migrateLegacyKeychainFilesOnPosix(dataDir);
    lastVaultRecoveryNotice = notice;
    return { recoveryNotice: notice };
  }

  const storage = options?.safeStorage ?? safeStorage;
  try {
    if (!storage.isEncryptionAvailable()) {
      return { recoveryNotice: null };
    }
  } catch {
    return { recoveryNotice: null };
  }

  const keyFilePath = path.join(dataDir, VAULT_KEY_FILENAME);

  if (existsSync(keyFilePath)) {
    try {
      const encrypted = readFileSync(keyFilePath);
      const decrypted = storage.decryptString(encrypted).trim();
      if (HEX_KEY_RE.test(decrypted)) {
        lastVaultRecoveryNotice = null;
        return { vaultKey: decrypted.toLowerCase(), recoveryNotice: null };
      }
      const existingOrNewBackup = copyDecryptFailedBackupDeduplicated(dataDir, keyFilePath);
      const backupFiles = existingOrNewBackup ? [existingOrNewBackup] : [];
      const notice: VaultRecoveryNotice = {
        kind: 'dpapi_decrypt_failed',
        message: `Local credential vault key could not be validated${backupFiles.length > 0 ? ` (backup saved to ${backupFiles[0]})` : ''}. Please verify OS credential access or re-enter provider API keys in Settings.`,
        backupFiles,
        detectedAt: Date.now()
      };
      lastVaultRecoveryNotice = notice;
      process.stderr.write(
        `[fugue-keychain] Existing ${VAULT_KEY_FILENAME} decrypted to unexpected format; refusing to overwrite existing key file.\n`
      );
      return { recoveryNotice: notice };
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      const existingOrNewBackup = copyDecryptFailedBackupDeduplicated(dataDir, keyFilePath);
      const backupFiles = existingOrNewBackup ? [existingOrNewBackup] : [];
      const notice: VaultRecoveryNotice = {
        kind: 'dpapi_decrypt_failed',
        message: `Failed to unlock local credential vault key (${detail})${backupFiles.length > 0 ? `; safety backup saved to ${backupFiles[0]}` : ''}. Existing key was preserved; re-enter provider API keys or unlock Cloud Sync if needed.`,
        backupFiles,
        detectedAt: Date.now()
      };
      lastVaultRecoveryNotice = notice;
      process.stderr.write(
        `[fugue-keychain] Failed to decrypt existing ${VAULT_KEY_FILENAME} (OS keychain locked or access denied: ${detail}); refusing to overwrite key file.\n`
      );
      return { recoveryNotice: notice };
    }
  }

  try {
    const freshKey = randomBytes(32).toString('hex');
    const encrypted = storage.encryptString(freshKey);
    const tmpPath = `${keyFilePath}.${process.pid}.${Date.now()}.tmp`;
    writeFileSync(tmpPath, encrypted, { mode: 0o600 });
    renameSync(tmpPath, keyFilePath);
    lastVaultRecoveryNotice = null;
    return { vaultKey: freshKey, recoveryNotice: null };
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    process.stderr.write(
      `[fugue-keychain] Unable to persist OS-keychain vault key (${detail}); continuing without vault encryption.\n`
    );
    return { recoveryNotice: null };
  }
}

export function resolveOrCreateVaultKey(
  dataDir: string,
  options?: ResolveVaultKeyOptions
): string | undefined {
  return resolveOrCreateVaultKeyWithNotice(dataDir, options).vaultKey;
}
