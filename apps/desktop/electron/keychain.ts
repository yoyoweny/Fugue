import { randomBytes } from 'node:crypto';
import { chmodSync, existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { safeStorage } from 'electron';

const VAULT_KEY_FILENAME = 'vault-key.bin';
const VAULT_KEY_BACKUP_FILENAME = 'vault-key.legacy-keychain.bak';
const PROVIDER_CREDENTIALS_FILENAME = 'provider-credentials.json';
const PROVIDER_CREDENTIALS_BACKUP_FILENAME = 'provider-credentials.legacy-keychain.bak';
const HEX_KEY_RE = /^[0-9a-f]{64}$/i;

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
function migrateLegacyKeychainFilesOnPosix(dataDir: string): void {
  const keyFilePath = path.join(dataDir, VAULT_KEY_FILENAME);
  if (existsSync(keyFilePath)) {
    const keyBackupPath = resolveUniqueBackupPath(dataDir, VAULT_KEY_BACKUP_FILENAME);
    if (backupFileWithRestrictedMode(keyFilePath, keyBackupPath)) {
      process.stderr.write(
        `[fugue-keychain] Archived legacy ${VAULT_KEY_FILENAME} to ${path.basename(keyBackupPath)} (0600); macOS/Linux now uses 0600 local vault storage without OS Keychain prompts.\n`
      );
    }
  }

  const credsFilePath = path.join(dataDir, PROVIDER_CREDENTIALS_FILENAME);
  if (existsSync(credsFilePath) && isLegacyEncryptedV2VaultFile(credsFilePath)) {
    const credsBackupPath = resolveUniqueBackupPath(dataDir, PROVIDER_CREDENTIALS_BACKUP_FILENAME);
    if (backupFileWithRestrictedMode(credsFilePath, credsBackupPath)) {
      process.stderr.write(
        `[fugue-keychain] Archived legacy encrypted v2 ${PROVIDER_CREDENTIALS_FILENAME} to ${path.basename(credsBackupPath)} (0600) so the daemon starts cleanly unlocked.\n`
      );
    }
  }
}

/**
 * Resolves the optional AES-256-GCM provider vault master key:
 * - Explicit `FUGUE_VAULT_KEY` environment override always takes priority on every OS.
 * - macOS (`darwin`) and Linux (`linux`): NEVER invokes Electron `safeStorage` (avoiding
 *   macOS Keychain `SecurityAgent` password prompts on unsigned/cross-version builds).
 *   Credentials stay protected by user-exclusive `0o600` local file permissions, matching
 *   Codex / Claude Code / OpenCode.
 * - Windows (`win32`): uses silent per-user Windows DPAPI via Electron `safeStorage`.
 *   Safety invariant: if `vault-key.bin` already exists on Windows and DPAPI decryption fails,
 *   NEVER overwrite the existing key file.
 */
export function resolveOrCreateVaultKey(
  dataDir: string,
  options?: ResolveVaultKeyOptions
): string | undefined {
  const env = options?.env ?? process.env;
  const envOverride = env.FUGUE_VAULT_KEY?.trim();
  if (envOverride && HEX_KEY_RE.test(envOverride)) {
    return envOverride.toLowerCase();
  }

  const platform = options?.platform ?? process.platform;
  if (platform === 'darwin' || platform === 'linux') {
    migrateLegacyKeychainFilesOnPosix(dataDir);
    return undefined;
  }

  const storage = options?.safeStorage ?? safeStorage;
  try {
    if (!storage.isEncryptionAvailable()) {
      return undefined;
    }
  } catch {
    return undefined;
  }

  const keyFilePath = path.join(dataDir, VAULT_KEY_FILENAME);

  if (existsSync(keyFilePath)) {
    try {
      const encrypted = readFileSync(keyFilePath);
      const decrypted = storage.decryptString(encrypted).trim();
      if (HEX_KEY_RE.test(decrypted)) {
        return decrypted.toLowerCase();
      }
      process.stderr.write(
        `[fugue-keychain] Existing ${VAULT_KEY_FILENAME} decrypted to unexpected format; refusing to overwrite existing key file.\n`
      );
      return undefined;
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      process.stderr.write(
        `[fugue-keychain] Failed to decrypt existing ${VAULT_KEY_FILENAME} (OS keychain locked or access denied: ${detail}); refusing to overwrite key file.\n`
      );
      return undefined;
    }
  }

  try {
    const freshKey = randomBytes(32).toString('hex');
    const encrypted = storage.encryptString(freshKey);
    const tmpPath = `${keyFilePath}.${process.pid}.${Date.now()}.tmp`;
    writeFileSync(tmpPath, encrypted, { mode: 0o600 });
    renameSync(tmpPath, keyFilePath);
    return freshKey;
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    process.stderr.write(
      `[fugue-keychain] Unable to persist OS-keychain vault key (${detail}); continuing without vault encryption.\n`
    );
    return undefined;
  }
}
