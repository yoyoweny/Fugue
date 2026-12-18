import { E2eeCryptoError, toArrayBuffer } from './encoding.js';

export type RandomBytesProvider = (length: number) => Uint8Array;

export interface E2eeCryptoKey {
  readonly type: string;
  readonly extractable: boolean;
  readonly algorithm: { readonly name: string };
  readonly usages: readonly string[];
}

export interface WebCryptoSubtleLike {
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
  readonly subtle?: WebCryptoSubtleLike;
  getRandomValues?<T extends ArrayBufferView>(array: T): T;
}

const PURE_FALLBACK_KEY_MARKER = Symbol('fugue.e2ee.pureFallbackKey');

interface PureFallbackCryptoKey extends E2eeCryptoKey {
  readonly [PURE_FALLBACK_KEY_MARKER]: true;
}

let customRandomBytesProvider: RandomBytesProvider | null = null;

/**
 * Registers a custom cryptographically secure random byte generator (e.g. React Native
 * native CSPRNG module) as fallback or override for `globalThis.crypto.getRandomValues`.
 */
export function setE2eeRandomBytesProvider(provider: RandomBytesProvider | null): void {
  customRandomBytesProvider = provider;
}

export function getSubtleCryptoOrNull(forcePureFallback = false): WebCryptoSubtleLike | null {
  if (forcePureFallback) {
    return null;
  }
  const cryptoObj = (globalThis as { crypto?: unknown }).crypto as WebCryptoLike | undefined;
  const subtle = cryptoObj?.subtle;
  if (
    subtle &&
    typeof subtle.digest === 'function' &&
    typeof subtle.importKey === 'function' &&
    typeof subtle.deriveBits === 'function' &&
    typeof subtle.encrypt === 'function' &&
    typeof subtle.decrypt === 'function'
  ) {
    return subtle;
  }
  return null;
}

export function hasNativeWebCryptoSubtle(): boolean {
  return getSubtleCryptoOrNull(false) !== null;
}

export function createFallbackAesKeyHandle(): PureFallbackCryptoKey {
  return {
    type: 'secret',
    extractable: false,
    algorithm: { name: 'AES-GCM' },
    usages: ['encrypt', 'decrypt'],
    [PURE_FALLBACK_KEY_MARKER]: true
  };
}

export async function resolveSubtleAesKey(
  subtle: WebCryptoSubtleLike,
  aesKey: E2eeCryptoKey,
  rawKeyBytes: Uint8Array
): Promise<E2eeCryptoKey> {
  if (!(aesKey as Partial<PureFallbackCryptoKey>)[PURE_FALLBACK_KEY_MARKER]) {
    return aesKey;
  }
  return subtle.importKey(
    'raw',
    toArrayBuffer(rawKeyBytes),
    { name: 'AES-GCM' },
    false,
    ['encrypt', 'decrypt']
  );
}

export function generateRandomBytes(length: number): Uint8Array {
  if (!Number.isInteger(length) || length < 0) {
    throw new E2eeCryptoError('MALFORMED_ENVELOPE', 'Random byte length must be a non-negative integer');
  }
  if (length === 0) {
    return new Uint8Array(0);
  }
  if (customRandomBytesProvider) {
    const provided = customRandomBytesProvider(length);
    if (!(provided instanceof Uint8Array) || provided.byteLength !== length) {
      throw new E2eeCryptoError(
        'WEBCRYPTO_UNAVAILABLE',
        `Configured CSPRNG returned invalid random bytes (expected ${length} bytes)`
      );
    }
    return new Uint8Array(provided);
  }
  const cryptoObj = (globalThis as { crypto?: unknown }).crypto as WebCryptoLike | undefined;
  if (cryptoObj && typeof cryptoObj.getRandomValues === 'function') {
    const out = new Uint8Array(length);
    cryptoObj.getRandomValues(out);
    return out;
  }
  throw new E2eeCryptoError(
    'WEBCRYPTO_UNAVAILABLE',
    'A cryptographically secure random byte generator (crypto.getRandomValues or setE2eeRandomBytesProvider) is required for zero-knowledge E2EE sync'
  );
}
