import { createCipheriv, createDecipheriv, pbkdf2, randomBytes } from 'node:crypto';
import {
  compareCloudLwwTimestamps,
  type CanonicalMessage,
  type E2eeEncryptedEnvelope
} from '@fugue/protocol';
import { OrchestratorValidationError } from '../orchestrator.js';
import { isInternalSystemUserPromptText } from '../store.js';
import {
  computeKeyFingerprint,
  E2EE_KEY_BYTES,
  E2EE_PBKDF2_ITERATIONS,
  type LwwVersionStamp,
  type StrippedSyncTranscriptEntry
} from './types.js';

/**
 * Deterministic Last-Write-Wins (LWW) total order across `(calibratedTsMs, deviceId)`.
 * Delegates to the shared locale-independent code-unit comparator in `@fugue/protocol`.
 */
export function compareLwwTimestamps(a: LwwVersionStamp, b: LwwVersionStamp): number {
  return compareCloudLwwTimestamps(a, b);
}

/**
 * Extracts clean user prompts and final assistant answers from canonical session history,
 * stripping intermediate `thinking` blocks and `tool_call` / `tool_result` logs (`v0.8.0`).
 */
export function stripCanonicalMessagesForSync(
  messages: readonly CanonicalMessage[]
): StrippedSyncTranscriptEntry[] {
  const result: StrippedSyncTranscriptEntry[] = [];
  let pendingAssistantGroup: CanonicalMessage[] = [];

  const flushAssistantGroup = (): void => {
    if (pendingAssistantGroup.length === 0) {
      return;
    }
    let chosen: CanonicalMessage | undefined;
    for (let i = pendingAssistantGroup.length - 1; i >= 0; i -= 1) {
      const candidate = pendingAssistantGroup[i]!;
      const hasToolCall = candidate.blocks.some((b) => b.type === 'tool_call');
      const hasText = candidate.blocks.some((b) => b.type === 'text' && b.text.trim().length > 0);
      if (!hasToolCall && hasText) {
        chosen = candidate;
        break;
      }
    }
    if (!chosen) {
      for (let i = pendingAssistantGroup.length - 1; i >= 0; i -= 1) {
        const candidate = pendingAssistantGroup[i]!;
        if (candidate.blocks.some((b) => b.type === 'text' && b.text.trim().length > 0)) {
          chosen = candidate;
          break;
        }
      }
    }
    const groupHandoff =
      chosen?.handoffSummary ??
      pendingAssistantGroup.find((m) => m.handoffSummary !== undefined)?.handoffSummary;
    pendingAssistantGroup = [];
    if (!chosen) {
      return;
    }
    const cleanText = chosen.blocks
      .filter(
        (b): b is Extract<CanonicalMessage['blocks'][number], { type: 'text' }> =>
          b.type === 'text'
      )
      .map((b) => b.text)
      .join('\n')
      .trim();
    if (cleanText.length > 0) {
      result.push({
        messageId: chosen.id,
        role: 'assistant',
        text: cleanText,
        createdAtMs: chosen.createdAt,
        ...(chosen.originEngineType !== undefined
          ? { originEngineType: chosen.originEngineType }
          : {}),
        ...(chosen.originModelId !== undefined ? { originModelId: chosen.originModelId } : {}),
        ...(groupHandoff !== undefined ? { handoffSummary: groupHandoff } : {})
      });
    }
  };

  for (const msg of messages) {
    if (msg.role === 'user') {
      const hasOnlyToolResults =
        msg.blocks.length > 0 && msg.blocks.every((b) => b.type === 'tool_result');
      if (hasOnlyToolResults) {
        continue;
      }
      flushAssistantGroup();
      const userText = msg.blocks
        .filter(
          (b): b is Extract<CanonicalMessage['blocks'][number], { type: 'text' }> =>
            b.type === 'text'
        )
        .map((b) => b.text)
        .join('\n')
        .trim();
      const hasReferencedPeers = Boolean(msg.referencedPeers && msg.referencedPeers.length > 0);
      if ((!userText && !hasReferencedPeers) || isInternalSystemUserPromptText(userText)) {
        continue;
      }
      result.push({
        messageId: msg.id,
        role: 'user',
        text: userText,
        createdAtMs: msg.createdAt,
        ...(msg.originEngineType !== undefined ? { originEngineType: msg.originEngineType } : {}),
        ...(hasReferencedPeers
          ? { referencedPeers: msg.referencedPeers!.map((p) => ({ ...p })) }
          : {}),
        ...(msg.peerOrigin !== undefined ? { peerOrigin: { ...msg.peerOrigin } } : {})
      });
      continue;
    }

    if (msg.role === 'assistant') {
      pendingAssistantGroup.push(msg);
    }
  }

  flushAssistantGroup();
  return result;
}

function pbkdf2Sha256Async(passphrase: string, salt: Buffer): Promise<Buffer> {
  return new Promise<Buffer>((resolve, reject) => {
    pbkdf2(
      Buffer.from(passphrase.normalize('NFKC'), 'utf8'),
      salt,
      E2EE_PBKDF2_ITERATIONS,
      E2EE_KEY_BYTES,
      'sha256',
      (err, derivedKey) => {
        if (err) {
          reject(err);
          return;
        }
        resolve(derivedKey);
      }
    );
  });
}

/**
 * Derives a 256-bit AES-GCM key from the user's sync passphrase using `PBKDF2-SHA256`
 * with 210,000 iterations (`v0.7.0+` Zero-Knowledge E2EE Sync).
 */
export async function deriveE2eeKey(
  passphrase: string,
  kdfSaltBase64?: string
): Promise<{ key: Buffer; kdfSaltBase64: string; keyFingerprint: string }> {
  if (typeof passphrase !== 'string' || passphrase.trim().length < 4) {
    throw new OrchestratorValidationError(
      'E2EE sync passphrase must be at least 4 characters long.'
    );
  }
  const salt =
    kdfSaltBase64 && kdfSaltBase64.trim().length > 0
      ? Buffer.from(kdfSaltBase64.trim(), 'base64')
      : randomBytes(16);
  if (salt.length < 8) {
    throw new OrchestratorValidationError('Invalid E2EE KDF salt length.');
  }
  const key = await pbkdf2Sha256Async(passphrase, salt);
  return {
    key,
    kdfSaltBase64: salt.toString('base64'),
    keyFingerprint: computeKeyFingerprint(key)
  };
}

/**
 * Encrypts a JSON-serializable payload into a versioned `E2eeEncryptedEnvelope` (`AES-256-GCM`).
 */
export function encryptE2eeEnvelope(params: {
  payload: unknown;
  key: Buffer;
  kdfSaltBase64: string;
  keyFingerprint?: string;
  revision: number;
  deviceId: string;
  now?: number;
}): E2eeEncryptedEnvelope {
  if (params.key.length !== E2EE_KEY_BYTES) {
    throw new OrchestratorValidationError('E2EE encryption key must be 32 bytes (AES-256).');
  }
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', params.key, iv);
  const plaintext = Buffer.from(JSON.stringify(params.payload), 'utf8');
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return {
    version: 1,
    kdfSaltBase64: params.kdfSaltBase64,
    ivBase64: iv.toString('base64'),
    ciphertextBase64: ciphertext.toString('base64'),
    authTagBase64: authTag.toString('base64'),
    keyFingerprint: params.keyFingerprint ?? computeKeyFingerprint(params.key),
    revision: params.revision,
    updatedAt: params.now ?? Date.now(),
    updatedByDeviceId: params.deviceId
  };
}

/**
 * Decrypts and authenticates an `E2eeEncryptedEnvelope` (`AES-256-GCM`), re-deriving the key
 * via `PBKDF2-SHA256` whenever the envelope's `kdfSaltBase64` differs from the cached salt.
 */
export async function decryptE2eeEnvelope<T = unknown>(params: {
  envelope: E2eeEncryptedEnvelope;
  passphrase?: string;
  cachedKey?: { key: Buffer; kdfSaltBase64: string };
}): Promise<{ payload: T; key: Buffer; kdfSaltBase64: string; keyFingerprint: string }> {
  const { envelope } = params;
  if (envelope.version !== 1) {
    throw new OrchestratorValidationError(
      `Unsupported E2EE envelope version: ${String(envelope.version)}.`
    );
  }

  let key: Buffer;
  let kdfSaltBase64: string;
  if (params.cachedKey && params.cachedKey.kdfSaltBase64 === envelope.kdfSaltBase64) {
    key = params.cachedKey.key;
    kdfSaltBase64 = params.cachedKey.kdfSaltBase64;
  } else if (params.passphrase !== undefined) {
    const derived = await deriveE2eeKey(params.passphrase, envelope.kdfSaltBase64);
    key = derived.key;
    kdfSaltBase64 = derived.kdfSaltBase64;
  } else if (params.cachedKey) {
    key = params.cachedKey.key;
    kdfSaltBase64 = params.cachedKey.kdfSaltBase64;
  } else {
    throw new OrchestratorValidationError(
      'E2EE_LOCKED: Unlock E2EE sync with your passphrase first.'
    );
  }

  const iv = Buffer.from(envelope.ivBase64, 'base64');
  const authTag = Buffer.from(envelope.authTagBase64, 'base64');
  const ciphertext = Buffer.from(envelope.ciphertextBase64, 'base64');
  if (iv.length !== 12 || authTag.length !== 16) {
    throw new OrchestratorValidationError('E2EE_CORRUPT: Invalid IV or authentication tag size.');
  }

  let plaintext: string;
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(authTag);
    plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
  } catch {
    throw new OrchestratorValidationError(
      'E2EE_PASSPHRASE_MISMATCH: Unable to decrypt E2EE payload (incorrect passphrase or tampered ciphertext).'
    );
  }

  let parsed: T;
  try {
    parsed = JSON.parse(plaintext) as T;
  } catch {
    throw new OrchestratorValidationError(
      'E2EE_CORRUPT: Decrypted E2EE payload is not valid JSON.'
    );
  }

  return {
    payload: parsed,
    key,
    kdfSaltBase64,
    keyFingerprint: computeKeyFingerprint(key)
  };
}
