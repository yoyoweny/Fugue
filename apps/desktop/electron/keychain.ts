import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { safeStorage } from 'electron';

const VAULT_KEY_FILENAME = 'vault-key.bin';
const HEX_KEY_RE = /^[0-9a-f]{64}$/i;

/**
 * Loads or provisions a persistent 256-bit (64 hex chars) AES-256-GCM vault master key
 * protected by Electron's OS keychain (`safeStorage`: macOS Keychain / Windows DPAPI / Linux libsecret).
 *
 * Safety invariant: if `vault-key.bin` already exists on disk and OS keychain decryption fails
 * (e.g. macOS Keychain locked or user clicked "Deny"), NEVER overwrite the existing key file —
 * overwriting would permanently orphan an already-encrypted `provider-credentials.json`.
 */
export function resolveOrCreateVaultKey(dataDir: string): string | undefined {
  const envOverride = process.env.FUGUE_VAULT_KEY?.trim();
  if (envOverride && HEX_KEY_RE.test(envOverride)) {
    return envOverride.toLowerCase();
  }

  try {
    if (!safeStorage.isEncryptionAvailable()) {
      return undefined;
    }
  } catch {
    return undefined;
  }

  const keyFilePath = path.join(dataDir, VAULT_KEY_FILENAME);

  if (existsSync(keyFilePath)) {
    try {
      const encrypted = readFileSync(keyFilePath);
      const decrypted = safeStorage.decryptString(encrypted).trim();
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
    const encrypted = safeStorage.encryptString(freshKey);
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
