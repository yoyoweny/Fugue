export {
  E2eeCryptoError,
  bytesToBase64,
  base64ToBytes,
  bytesToHex,
  type E2eeErrorCode
} from './encoding.js';
export {
  E2EE_PBKDF2_ITERATIONS,
  E2EE_SALT_BYTES,
  E2EE_IV_BYTES,
  E2EE_AUTH_TAG_BYTES,
  E2EE_KEY_BITS,
  generateRandomBytes,
  computeRawKeyFingerprint,
  deriveE2eeKeyMaterial,
  computePassphrasePreviewFingerprint,
  encryptE2eeEnvelope,
  decryptE2eeEnvelope,
  type E2eeCryptoKey,
  type DerivedE2eeKeyMaterial,
  type EncryptE2eeOptions,
  type DecryptE2eeOptions
} from './e2ee-envelope.js';
