import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from 'node:crypto';
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync
} from 'node:fs';
import path from 'node:path';
import { OrchestratorValidationError } from '../orchestrator.js';
import type { EncryptedVaultEnvelopeV2 } from './types.js';

const VAULT_ENCRYPTION_KEY_HEX_REGEX = /^[0-9a-fA-F]{64}$/;

export function parseVaultEncryptionKey(rawHex: string | undefined): Buffer | undefined {
  if (rawHex === undefined) {
    return undefined;
  }
  const trimmed = rawHex.trim();
  if (trimmed.length === 0) {
    return undefined;
  }
  if (!VAULT_ENCRYPTION_KEY_HEX_REGEX.test(trimmed)) {
    throw new OrchestratorValidationError(
      'FUGUE_VAULT_KEY must be a 64-character hex string (32-byte AES-256 key).'
    );
  }
  return Buffer.from(trimmed, 'hex');
}

export function isEncryptedEnvelopeV2(value: unknown): value is EncryptedVaultEnvelopeV2 {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }
  const rec = value as Record<string, unknown>;
  return (
    rec.version === 2 &&
    rec.algorithm === 'aes-256-gcm' &&
    typeof rec.iv === 'string' &&
    typeof rec.tag === 'string' &&
    typeof rec.ciphertext === 'string'
  );
}

export function encryptVaultJson(plaintextJson: string, key: Buffer): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintextJson, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  const envelope: EncryptedVaultEnvelopeV2 = {
    version: 2,
    algorithm: 'aes-256-gcm',
    iv: iv.toString('base64'),
    tag: tag.toString('base64'),
    ciphertext: encrypted.toString('base64')
  };
  return JSON.stringify(envelope);
}

export function decryptVaultEnvelopeV2(envelope: EncryptedVaultEnvelopeV2, key: Buffer): string {
  const iv = Buffer.from(envelope.iv, 'base64');
  const tag = Buffer.from(envelope.tag, 'base64');
  const ciphertext = Buffer.from(envelope.ciphertext, 'base64');
  if (iv.length !== 12 || tag.length !== 16) {
    throw new Error('Invalid AES-256-GCM envelope parameters.');
  }
  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
}

export function writeVaultFileSync(filePath: string, payload: string): void {
  mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 });
  const temp = `${filePath}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temp, payload, { mode: 0o600, flag: 'wx' });
    chmodSync(temp, 0o600);
    renameSync(temp, filePath);
    chmodSync(filePath, 0o600);
  } finally {
    try {
      rmSync(temp, { force: true });
    } catch {
      // Best-effort cleanup of temp file.
    }
  }
}

// Resolve existing ancestors even when a new vault directory has not been created yet.
export function canonicalDirectory(directory: string): string {
  const target = path.resolve(directory);
  let current = target;
  while (true) {
    try {
      return path.resolve(realpathSync(current), path.relative(current, target));
    } catch (err) {
      const parent = path.dirname(current);
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT' || parent === current) throw err;
      current = parent;
    }
  }
}

export function copyCorruptBackupFile(filePath: string): void {
  try {
    const backupPath = `${filePath}.corrupt.${Date.now()}.bak`;
    copyFileSync(filePath, backupPath);
    try {
      chmodSync(backupPath, 0o600);
    } catch {
      // Best-effort permission hardening on backup copy.
    }
  } catch {
    // Best-effort backup; never block startup or expose file contents.
  }
}

export function assertVaultOutsideWorkspace(vaultFilePath: string, workspaceRoot: string): void {
  const directory = canonicalDirectory(path.dirname(vaultFilePath));
  const relative = path.relative(canonicalDirectory(workspaceRoot), directory);
  if (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative)) {
    throw new OrchestratorValidationError(
      'Choose a workspace outside the provider vault location.'
    );
  }
}
