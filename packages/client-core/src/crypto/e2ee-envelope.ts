import type { E2eeEncryptedEnvelope } from '@fugue/protocol';
import { aes256GcmDecrypt, aes256GcmEncrypt } from './aes256-gcm.js';
import {
  E2eeCryptoError,
  base64ToBytes,
  bytesToBase64,
  bytesToHex,
  bytesToUtf8,
  toArrayBuffer,
  utf8ToBytes
} from './encoding.js';
import {
  createFallbackAesKeyHandle,
  generateRandomBytes,
  getSubtleCryptoOrNull,
  hasNativeWebCryptoSubtle,
  resolveSubtleAesKey,
  setE2eeRandomBytesProvider,
  type E2eeCryptoKey,
  type RandomBytesProvider
} from './runtime.js';
import { pbkdf2HmacSha256Async, sha256Bytes } from './sha256-pbkdf2.js';

export {
  generateRandomBytes,
  hasNativeWebCryptoSubtle,
  setE2eeRandomBytesProvider,
  type E2eeCryptoKey,
  type RandomBytesProvider
};

export const E2EE_PBKDF2_ITERATIONS = 210_000;
export const E2EE_SALT_BYTES = 16;
export const E2EE_IV_BYTES = 12;
export const E2EE_AUTH_TAG_BYTES = 16;
export const E2EE_KEY_BITS = 256;

export interface DerivedE2eeKeyMaterial {
  aesKey: E2eeCryptoKey;
  rawKeyBytes: Uint8Array;
  saltBytes: Uint8Array;
  kdfSaltBase64: string;
  keyFingerprint: string;
  fullKeyHashHex: string;
}

export interface E2eeCryptoEngineOptions {
  /** Force the zero-dependency pure-TS crypto backend even when `crypto.subtle` is present (tests). */
  forcePureFallback?: boolean;
}

export interface EncryptE2eeOptions extends E2eeCryptoEngineOptions {
  passphrase: string;
  deviceId: string;
  revision?: number;
  saltBytes?: Uint8Array;
  kdfSaltBase64?: string;
  ivBytes?: Uint8Array;
  now?: number;
  iterations?: number;
  cachedKey?: DerivedE2eeKeyMaterial;
}

export interface DecryptE2eeOptions extends E2eeCryptoEngineOptions {
  iterations?: number;
  cachedKey?: DerivedE2eeKeyMaterial;
}

export async function computeRawKeyFingerprint(
  rawKeyBytes: Uint8Array,
  options?: E2eeCryptoEngineOptions
): Promise<{ keyFingerprint: string; fullKeyHashHex: string }> {
  const subtle = getSubtleCryptoOrNull(options?.forcePureFallback);
  const digestBytes = subtle
    ? new Uint8Array(await subtle.digest('SHA-256', toArrayBuffer(rawKeyBytes)))
    : sha256Bytes(rawKeyBytes);
  const fullKeyHashHex = bytesToHex(digestBytes);
  return {
    keyFingerprint: fullKeyHashHex.slice(0, 16),
    fullKeyHashHex
  };
}

/**
 * Derives a 256-bit AES-GCM key from a user master passphrase via PBKDF2-SHA-256 (210,000 iterations),
 * producing key bytes identical to Node `crypto.pbkdf2Sync(passphrase, salt, 210_000, 32, 'sha256')`.
 * Uses native `globalThis.crypto.subtle` fast path when present and falls back cleanly to pure TS.
 */
export async function deriveE2eeKeyMaterial(
  passphrase: string,
  saltInput?: Uint8Array | string,
  iterations: number = E2EE_PBKDF2_ITERATIONS,
  options?: E2eeCryptoEngineOptions
): Promise<DerivedE2eeKeyMaterial> {
  if (!passphrase || passphrase.length === 0) {
    throw new E2eeCryptoError('EMPTY_PASSPHRASE', 'Sync master passphrase cannot be empty');
  }
  const saltBytes =
    typeof saltInput === 'string'
      ? base64ToBytes(saltInput)
      : saltInput
        ? new Uint8Array(saltInput)
        : generateRandomBytes(E2EE_SALT_BYTES);

  if (saltBytes.byteLength < 8) {
    throw new E2eeCryptoError('MALFORMED_ENVELOPE', 'KDF salt must be at least 8 bytes');
  }

  const passphraseBytes = utf8ToBytes(passphrase.normalize('NFKC'));
  const subtle = getSubtleCryptoOrNull(options?.forcePureFallback);

  let rawKeyBytes: Uint8Array;
  let aesKey: E2eeCryptoKey;

  if (subtle) {
    const baseKey = await subtle.importKey(
      'raw',
      toArrayBuffer(passphraseBytes),
      'PBKDF2',
      false,
      ['deriveBits']
    );
    const derivedBits = await subtle.deriveBits(
      {
        name: 'PBKDF2',
        salt: toArrayBuffer(saltBytes),
        iterations,
        hash: 'SHA-256'
      },
      baseKey,
      E2EE_KEY_BITS
    );
    rawKeyBytes = new Uint8Array(derivedBits);
    aesKey = await subtle.importKey(
      'raw',
      toArrayBuffer(rawKeyBytes),
      { name: 'AES-GCM' },
      false,
      ['encrypt', 'decrypt']
    );
  } else {
    rawKeyBytes = await pbkdf2HmacSha256Async(
      passphraseBytes,
      saltBytes,
      iterations,
      E2EE_KEY_BITS / 8
    );
    aesKey = createFallbackAesKeyHandle();
  }

  const { keyFingerprint, fullKeyHashHex } = await computeRawKeyFingerprint(rawKeyBytes, options);

  return {
    aesKey,
    rawKeyBytes,
    saltBytes,
    kdfSaltBase64: bytesToBase64(saltBytes),
    keyFingerprint,
    fullKeyHashHex
  };
}

/**
 * Computes a deterministic display fingerprint for a passphrase using a canonical salt
 * when no existing remote envelope salt has been pulled yet.
 */
export async function computePassphrasePreviewFingerprint(
  passphrase: string,
  kdfSaltBase64?: string,
  options?: E2eeCryptoEngineOptions
): Promise<{ keyFingerprint: string; kdfSaltBase64: string }> {
  const material = await deriveE2eeKeyMaterial(
    passphrase,
    kdfSaltBase64,
    E2EE_PBKDF2_ITERATIONS,
    options
  );
  return {
    keyFingerprint: material.keyFingerprint,
    kdfSaltBase64: material.kdfSaltBase64
  };
}

/**
 * Encrypts a JSON-serializable payload into an `E2eeEncryptedEnvelope` compatible 100% with
 * desktop Node `crypto.createDecipheriv('aes-256-gcm', key, iv)` (splitting ciphertext & 16-byte authTag).
 */
export async function encryptE2eeEnvelope<T>(
  payload: T,
  options: EncryptE2eeOptions
): Promise<E2eeEncryptedEnvelope> {
  const subtle = getSubtleCryptoOrNull(options.forcePureFallback);
  const saltSource = options.saltBytes ?? options.kdfSaltBase64;
  const keyMaterial =
    options.cachedKey &&
    !options.saltBytes &&
    (!options.kdfSaltBase64 || options.cachedKey.kdfSaltBase64 === options.kdfSaltBase64)
      ? options.cachedKey
      : await deriveE2eeKeyMaterial(
          options.passphrase,
          saltSource,
          options.iterations ?? E2EE_PBKDF2_ITERATIONS,
          options
        );

  const ivBytes = options.ivBytes
    ? new Uint8Array(options.ivBytes)
    : generateRandomBytes(E2EE_IV_BYTES);
  if (ivBytes.byteLength !== E2EE_IV_BYTES) {
    throw new E2eeCryptoError('MALFORMED_ENVELOPE', `AES-GCM IV must be ${E2EE_IV_BYTES} bytes`);
  }

  const plaintextBytes = utf8ToBytes(JSON.stringify(payload));
  let ciphertextBytes: Uint8Array;
  let authTagBytes: Uint8Array;

  if (subtle) {
    const subtleKey = await resolveSubtleAesKey(subtle, keyMaterial.aesKey, keyMaterial.rawKeyBytes);
    const encryptedBuffer = await subtle.encrypt(
      {
        name: 'AES-GCM',
        iv: toArrayBuffer(ivBytes),
        tagLength: E2EE_AUTH_TAG_BYTES * 8
      },
      subtleKey,
      toArrayBuffer(plaintextBytes)
    );
    const combined = new Uint8Array(encryptedBuffer);
    if (combined.byteLength < E2EE_AUTH_TAG_BYTES) {
      throw new E2eeCryptoError('MALFORMED_ENVELOPE', 'AES-GCM output shorter than auth tag');
    }
    const ciphertextLength = combined.byteLength - E2EE_AUTH_TAG_BYTES;
    ciphertextBytes = combined.slice(0, ciphertextLength);
    authTagBytes = combined.slice(ciphertextLength);
  } else {
    const encrypted = aes256GcmEncrypt(keyMaterial.rawKeyBytes, ivBytes, plaintextBytes);
    ciphertextBytes = encrypted.ciphertext;
    authTagBytes = encrypted.authTag;
  }

  return {
    version: 1,
    kdfSaltBase64: keyMaterial.kdfSaltBase64,
    ivBase64: bytesToBase64(ivBytes),
    ciphertextBase64: bytesToBase64(ciphertextBytes),
    authTagBase64: bytesToBase64(authTagBytes),
    keyFingerprint: keyMaterial.keyFingerprint,
    revision: options.revision ?? 1,
    updatedAt: options.now ?? Date.now(),
    updatedByDeviceId: options.deviceId
  };
}

/**
 * Decrypts an `E2eeEncryptedEnvelope` produced by WebCrypto, pure-TS fallback, or desktop
 * Node `crypto` (`createCipheriv('aes-256-gcm', key, iv)` + `cipher.getAuthTag()`).
 */
export async function decryptE2eeEnvelope<T>(
  envelope: E2eeEncryptedEnvelope,
  passphrase: string,
  options?: DecryptE2eeOptions
): Promise<T> {
  if (!envelope || envelope.version !== 1) {
    throw new E2eeCryptoError(
      'MALFORMED_ENVELOPE',
      `Unsupported E2EE envelope version: ${String((envelope as { version?: unknown })?.version)}`
    );
  }
  const subtle = getSubtleCryptoOrNull(options?.forcePureFallback);
  const ivBytes = base64ToBytes(envelope.ivBase64);
  const ciphertextBytes = base64ToBytes(envelope.ciphertextBase64);
  const authTagBytes = base64ToBytes(envelope.authTagBase64);

  if (ivBytes.byteLength !== E2EE_IV_BYTES) {
    throw new E2eeCryptoError('MALFORMED_ENVELOPE', 'Invalid AES-GCM IV length in envelope');
  }
  if (authTagBytes.byteLength !== E2EE_AUTH_TAG_BYTES) {
    throw new E2eeCryptoError('MALFORMED_ENVELOPE', 'Invalid AES-GCM authTag length in envelope');
  }

  const keyMaterial =
    options?.cachedKey && options.cachedKey.kdfSaltBase64 === envelope.kdfSaltBase64
      ? options.cachedKey
      : await deriveE2eeKeyMaterial(
          passphrase,
          envelope.kdfSaltBase64,
          options?.iterations ?? E2EE_PBKDF2_ITERATIONS,
          options
        );

  let plaintextBytes: Uint8Array;
  if (subtle) {
    const subtleKey = await resolveSubtleAesKey(subtle, keyMaterial.aesKey, keyMaterial.rawKeyBytes);
    const combined = new Uint8Array(ciphertextBytes.byteLength + authTagBytes.byteLength);
    combined.set(ciphertextBytes, 0);
    combined.set(authTagBytes, ciphertextBytes.byteLength);

    try {
      const plaintextBuffer = await subtle.decrypt(
        {
          name: 'AES-GCM',
          iv: toArrayBuffer(ivBytes),
          tagLength: E2EE_AUTH_TAG_BYTES * 8
        },
        subtleKey,
        toArrayBuffer(combined)
      );
      plaintextBytes = new Uint8Array(plaintextBuffer);
    } catch {
      throw new E2eeCryptoError(
        'DECRYPTION_FAILED',
        'Unable to decrypt E2EE envelope: invalid master passphrase or tampered ciphertext'
      );
    }
  } else {
    plaintextBytes = aes256GcmDecrypt(
      keyMaterial.rawKeyBytes,
      ivBytes,
      ciphertextBytes,
      authTagBytes
    );
  }

  const jsonText = bytesToUtf8(plaintextBytes);
  try {
    return JSON.parse(jsonText) as T;
  } catch {
    throw new E2eeCryptoError('MALFORMED_ENVELOPE', 'Decrypted E2EE payload is not valid JSON');
  }
}
