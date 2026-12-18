export {
  E2eeCryptoError,
  bytesToBase64,
  base64ToBytes,
  bytesToHex,
  utf8ToBytes,
  bytesToUtf8,
  type E2eeErrorCode
} from './encoding.js';
export {
  E2EE_PBKDF2_ITERATIONS,
  E2EE_SALT_BYTES,
  E2EE_IV_BYTES,
  E2EE_AUTH_TAG_BYTES,
  E2EE_KEY_BITS,
  hasNativeWebCryptoSubtle,
  setE2eeRandomBytesProvider,
  generateRandomBytes,
  computeRawKeyFingerprint,
  deriveE2eeKeyMaterial,
  computePassphrasePreviewFingerprint,
  encryptE2eeEnvelope,
  decryptE2eeEnvelope,
  type RandomBytesProvider,
  type E2eeCryptoKey,
  type E2eeCryptoEngineOptions,
  type DerivedE2eeKeyMaterial,
  type EncryptE2eeOptions,
  type DecryptE2eeOptions
} from './e2ee-envelope.js';
