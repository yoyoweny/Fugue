import type { E2eeEncryptedEnvelope } from '@fugue/protocol';
import {
  E2eeCryptoError,
  base64ToBytes,
  bytesToBase64,
  bytesToHex,
  toArrayBuffer
} from './encoding.js';

export const E2EE_PBKDF2_ITERATIONS = 210_000;
export const E2EE_SALT_BYTES = 16;
export const E2EE_IV_BYTES = 12;
export const E2EE_AUTH_TAG_BYTES = 16;
export const E2EE_KEY_BITS = 256;

export interface E2eeCryptoKey {
  readonly type: string;
  readonly extractable: boolean;
  readonly algorithm: { readonly name: string };
  readonly usages: readonly string[];
}

interface WebCryptoSubtleLike {
  digest(algorithm: string, data: ArrayBuffer): Promise<ArrayBuffer>;
  importKey(
    format: 'raw',
    keyData: ArrayBuffer,
    algorithm: string | { name: string },
    extractable: boolean,
    keyUsages: string[]
  ): Promise<E2eeCryptoKey>;
  deriveBits(
    algorithm: { name: string; salt: ArrayBuffer; iterations: number; hash: string },
    baseKey: E2eeCryptoKey,
    length: number
  ): Promise<ArrayBuffer>;
  encrypt(
    algorithm: { name: string; iv: ArrayBuffer; tagLength: number },
    key: E2eeCryptoKey,
    data: ArrayBuffer
  ): Promise<ArrayBuffer>;
  decrypt(
    algorithm: { name: string; iv: ArrayBuffer; tagLength: number },
    key: E2eeCryptoKey,
    data: ArrayBuffer
  ): Promise<ArrayBuffer>;
}

interface WebCryptoLike {
  readonly subtle: WebCryptoSubtleLike;
  getRandomValues<T extends ArrayBufferView>(array: T): T;
}

export interface DerivedE2eeKeyMaterial {
  aesKey: E2eeCryptoKey;
  rawKeyBytes: Uint8Array;
  saltBytes: Uint8Array;
  kdfSaltBase64: string;
  keyFingerprint: string;
  fullKeyHashHex: string;
}

export interface EncryptE2eeOptions {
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

export interface DecryptE2eeOptions {
  iterations?: number;
  cachedKey?: DerivedE2eeKeyMaterial;
}

function getWebCrypto(): WebCryptoLike {
  const cryptoObj = (globalThis as { crypto?: unknown }).crypto as WebCryptoLike | undefined;
  if (!cryptoObj || !cryptoObj.subtle || typeof cryptoObj.getRandomValues !== 'function') {
    throw new E2eeCryptoError(
      'WEBCRYPTO_UNAVAILABLE',
      'Standard WebCrypto (globalThis.crypto.subtle) is required for zero-knowledge E2EE sync'
    );
  }
  return cryptoObj;
}

export function generateRandomBytes(length: number): Uint8Array {
  const webCrypto = getWebCrypto();
  const out = new Uint8Array(length);
  webCrypto.getRandomValues(out);
  return out;
}

export async function computeRawKeyFingerprint(
  rawKeyBytes: Uint8Array
): Promise<{ keyFingerprint: string; fullKeyHashHex: string }> {
  const webCrypto = getWebCrypto();
  const digestBuffer = await webCrypto.subtle.digest('SHA-256', toArrayBuffer(rawKeyBytes));
  const fullKeyHashHex = bytesToHex(new Uint8Array(digestBuffer));
  return {
    keyFingerprint: fullKeyHashHex.slice(0, 16),
    fullKeyHashHex
  };
}

/**
 * Derives a 256-bit AES-GCM key from a user master passphrase via PBKDF2-SHA-256 (210,000 iterations),
 * producing key bytes identical to Node `crypto.pbkdf2Sync(passphrase, salt, 210_000, 32, 'sha256')`.
 */
export async function deriveE2eeKeyMaterial(
  passphrase: string,
  saltInput?: Uint8Array | string,
  iterations: number = E2EE_PBKDF2_ITERATIONS
): Promise<DerivedE2eeKeyMaterial> {
  if (!passphrase || passphrase.length === 0) {
    throw new E2eeCryptoError('EMPTY_PASSPHRASE', 'Sync master passphrase cannot be empty');
  }
  const webCrypto = getWebCrypto();
  const saltBytes =
    typeof saltInput === 'string'
      ? base64ToBytes(saltInput)
      : saltInput
        ? new Uint8Array(saltInput)
        : generateRandomBytes(E2EE_SALT_BYTES);

  if (saltBytes.byteLength < 8) {
    throw new E2eeCryptoError('MALFORMED_ENVELOPE', 'KDF salt must be at least 8 bytes');
  }

  const passphraseBytes = new TextEncoder().encode(passphrase.normalize('NFKC'));
  const baseKey = await webCrypto.subtle.importKey(
    'raw',
    toArrayBuffer(passphraseBytes),
    'PBKDF2',
    false,
    ['deriveBits']
  );

  const derivedBits = await webCrypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt: toArrayBuffer(saltBytes),
      iterations,
      hash: 'SHA-256'
    },
    baseKey,
    E2EE_KEY_BITS
  );

  const rawKeyBytes = new Uint8Array(derivedBits);
  const aesKey = await webCrypto.subtle.importKey(
    'raw',
    toArrayBuffer(rawKeyBytes),
    { name: 'AES-GCM' },
    false,
    ['encrypt', 'decrypt']
  );

  const { keyFingerprint, fullKeyHashHex } = await computeRawKeyFingerprint(rawKeyBytes);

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
  kdfSaltBase64?: string
): Promise<{ keyFingerprint: string; kdfSaltBase64: string }> {
  const material = await deriveE2eeKeyMaterial(passphrase, kdfSaltBase64);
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
  const webCrypto = getWebCrypto();
  const saltSource = options.saltBytes ?? options.kdfSaltBase64;
  const keyMaterial =
    options.cachedKey &&
    !options.saltBytes &&
    (!options.kdfSaltBase64 || options.cachedKey.kdfSaltBase64 === options.kdfSaltBase64)
      ? options.cachedKey
      : await deriveE2eeKeyMaterial(
          options.passphrase,
          saltSource,
          options.iterations ?? E2EE_PBKDF2_ITERATIONS
        );

  const ivBytes = options.ivBytes
    ? new Uint8Array(options.ivBytes)
    : generateRandomBytes(E2EE_IV_BYTES);
  if (ivBytes.byteLength !== E2EE_IV_BYTES) {
    throw new E2eeCryptoError('MALFORMED_ENVELOPE', `AES-GCM IV must be ${E2EE_IV_BYTES} bytes`);
  }

  const plaintextBytes = new TextEncoder().encode(JSON.stringify(payload));
  const encryptedBuffer = await webCrypto.subtle.encrypt(
    {
      name: 'AES-GCM',
      iv: toArrayBuffer(ivBytes),
      tagLength: E2EE_AUTH_TAG_BYTES * 8
    },
    keyMaterial.aesKey,
    toArrayBuffer(plaintextBytes)
  );

  const combined = new Uint8Array(encryptedBuffer);
  if (combined.byteLength < E2EE_AUTH_TAG_BYTES) {
    throw new E2eeCryptoError('MALFORMED_ENVELOPE', 'AES-GCM output shorter than auth tag');
  }

  const ciphertextLength = combined.byteLength - E2EE_AUTH_TAG_BYTES;
  const ciphertextBytes = combined.slice(0, ciphertextLength);
  const authTagBytes = combined.slice(ciphertextLength);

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
 * Decrypts an `E2eeEncryptedEnvelope` produced either by WebCrypto or by desktop Node `crypto`
 * (`createCipheriv('aes-256-gcm', key, iv)` + `cipher.getAuthTag()`).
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
  const webCrypto = getWebCrypto();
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
          options?.iterations ?? E2EE_PBKDF2_ITERATIONS
        );

  const combined = new Uint8Array(ciphertextBytes.byteLength + authTagBytes.byteLength);
  combined.set(ciphertextBytes, 0);
  combined.set(authTagBytes, ciphertextBytes.byteLength);

  let plaintextBuffer: ArrayBuffer;
  try {
    plaintextBuffer = await webCrypto.subtle.decrypt(
      {
        name: 'AES-GCM',
        iv: toArrayBuffer(ivBytes),
        tagLength: E2EE_AUTH_TAG_BYTES * 8
      },
      keyMaterial.aesKey,
      toArrayBuffer(combined)
    );
  } catch {
    throw new E2eeCryptoError(
      'DECRYPTION_FAILED',
      'Unable to decrypt E2EE envelope: invalid master passphrase or tampered ciphertext'
    );
  }

  const jsonText = new TextDecoder().decode(new Uint8Array(plaintextBuffer));
  try {
    return JSON.parse(jsonText) as T;
  } catch {
    throw new E2eeCryptoError('MALFORMED_ENVELOPE', 'Decrypted E2EE payload is not valid JSON');
  }
}
