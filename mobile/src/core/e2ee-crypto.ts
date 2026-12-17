import type { E2eeEncryptedEnvelope } from './protocol-contracts';

export const E2EE_PBKDF2_ITERATIONS = 210_000;
export const E2EE_SALT_BYTES = 16;
export const E2EE_IV_BYTES = 12;
export const E2EE_AUTH_TAG_BYTES = 16;
export const E2EE_KEY_BITS = 256;

export type E2eeErrorCode =
  | 'WEBCRYPTO_UNAVAILABLE'
  | 'EMPTY_PASSPHRASE'
  | 'MALFORMED_ENVELOPE'
  | 'DECRYPTION_FAILED';

export class E2eeCryptoError extends Error {
  readonly code: E2eeErrorCode;

  constructor(code: E2eeErrorCode, message: string) {
    super(message);
    this.name = 'E2eeCryptoError';
    this.code = code;
  }
}

export interface DerivedE2eeKeyMaterial {
  aesKey: CryptoKey;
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

const BASE64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const BASE64_LOOKUP = new Int16Array(128).fill(-1);
for (let i = 0; i < BASE64_ALPHABET.length; i += 1) {
  BASE64_LOOKUP[BASE64_ALPHABET.charCodeAt(i)] = i;
}

/**
 * Pure RFC 4648 Base64 encoder that requires neither Node `Buffer` nor browser `btoa`,
 * ensuring deterministic execution across React Native Hermes, JSC, and Node Vitest.
 */
export function bytesToBase64(bytes: Uint8Array): string {
  const len = bytes.length;
  let out = '';
  for (let i = 0; i < len; i += 3) {
    const b0 = bytes[i] ?? 0;
    const hasB1 = i + 1 < len;
    const hasB2 = i + 2 < len;
    const b1 = hasB1 ? (bytes[i + 1] ?? 0) : 0;
    const b2 = hasB2 ? (bytes[i + 2] ?? 0) : 0;

    const triplet = (b0 << 16) | (b1 << 8) | b2;
    out += BASE64_ALPHABET[(triplet >> 18) & 0x3f];
    out += BASE64_ALPHABET[(triplet >> 12) & 0x3f];
    out += hasB1 ? BASE64_ALPHABET[(triplet >> 6) & 0x3f] : '=';
    out += hasB2 ? BASE64_ALPHABET[triplet & 0x3f] : '=';
  }
  return out;
}

export function base64ToBytes(base64: string): Uint8Array {
  const normalized = base64.trim().replace(/-/g, '+').replace(/_/g, '/');
  if (normalized.length === 0) {
    return new Uint8Array(0);
  }
  const clean = normalized.replace(/\s+/g, '');
  if (clean.length % 4 === 1) {
    throw new E2eeCryptoError('MALFORMED_ENVELOPE', 'Invalid Base64 string length');
  }
  const padded =
    clean.length % 4 === 0 ? clean : clean + '='.repeat(4 - (clean.length % 4));

  let padding = 0;
  if (padded.endsWith('==')) {
    padding = 2;
  } else if (padded.endsWith('=')) {
    padding = 1;
  }

  const outLen = (padded.length / 4) * 3 - padding;
  const out = new Uint8Array(outLen);
  let outIdx = 0;

  for (let i = 0; i < padded.length; i += 4) {
    const c0 = padded.charCodeAt(i);
    const c1 = padded.charCodeAt(i + 1);
    const c2 = padded.charCodeAt(i + 2);
    const c3 = padded.charCodeAt(i + 3);

    const v0 = c0 < 128 ? (BASE64_LOOKUP[c0] ?? -1) : -1;
    const v1 = c1 < 128 ? (BASE64_LOOKUP[c1] ?? -1) : -1;
    const v2 = c2 === 61 ? 0 : c2 < 128 ? (BASE64_LOOKUP[c2] ?? -1) : -1;
    const v3 = c3 === 61 ? 0 : c3 < 128 ? (BASE64_LOOKUP[c3] ?? -1) : -1;

    if (v0 < 0 || v1 < 0 || v2 < 0 || v3 < 0) {
      throw new E2eeCryptoError('MALFORMED_ENVELOPE', 'Invalid Base64 character encountered');
    }

    const triplet = (v0 << 18) | (v1 << 12) | (v2 << 6) | v3;
    if (outIdx < outLen) {
      out[outIdx++] = (triplet >> 16) & 0xff;
    }
    if (outIdx < outLen) {
      out[outIdx++] = (triplet >> 8) & 0xff;
    }
    if (outIdx < outLen) {
      out[outIdx++] = triplet & 0xff;
    }
  }
  return out;
}

export function bytesToHex(bytes: Uint8Array): string {
  let hex = '';
  for (let i = 0; i < bytes.length; i += 1) {
    hex += (bytes[i] ?? 0).toString(16).padStart(2, '0');
  }
  return hex;
}

function getWebCrypto(): Crypto {
  const cryptoObj = globalThis.crypto;
  if (!cryptoObj || !cryptoObj.subtle || typeof cryptoObj.getRandomValues !== 'function') {
    throw new E2eeCryptoError(
      'WEBCRYPTO_UNAVAILABLE',
      'Standard WebCrypto (globalThis.crypto.subtle) is required for zero-knowledge E2EE sync'
    );
  }
  return cryptoObj;
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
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
