import { E2eeCryptoError } from './encoding.js';

/**
 * Zero-dependency pure TypeScript FIPS 197 AES-256 + NIST SP 800-38D AES-256-GCM
 * (12-byte IV, 16-byte authentication tag, constant-time tag verification).
 *
 * Wire-compatible byte-for-byte with WebCrypto `AES-GCM` and Node `node:crypto`
 * `createCipheriv('aes-256-gcm', key, iv)`.
 */

const AES_SBOX = new Uint8Array([
  0x63, 0x7c, 0x77, 0x7b, 0xf2, 0x6b, 0x6f, 0xc5, 0x30, 0x01, 0x67, 0x2b, 0xfe, 0xd7, 0xab, 0x76,
  0xca, 0x82, 0xc9, 0x7d, 0xfa, 0x59, 0x47, 0xf0, 0xad, 0xd4, 0xa2, 0xaf, 0x9c, 0xa4, 0x72, 0xc0,
  0xb7, 0xfd, 0x93, 0x26, 0x36, 0x3f, 0xf7, 0xcc, 0x34, 0xa5, 0xe5, 0xf1, 0x71, 0xd8, 0x31, 0x15,
  0x04, 0xc7, 0x23, 0xc3, 0x18, 0x96, 0x05, 0x9a, 0x07, 0x12, 0x80, 0xe2, 0xeb, 0x27, 0xb2, 0x75,
  0x09, 0x83, 0x2c, 0x1a, 0x1b, 0x6e, 0x5a, 0xa0, 0x52, 0x3b, 0xd6, 0xb3, 0x29, 0xe3, 0x2f, 0x84,
  0x53, 0xd1, 0x00, 0xed, 0x20, 0xfc, 0xb1, 0x5b, 0x6a, 0xcb, 0xbe, 0x39, 0x4a, 0x4c, 0x58, 0xcf,
  0xd0, 0xef, 0xaa, 0xfb, 0x43, 0x4d, 0x33, 0x85, 0x45, 0xf9, 0x02, 0x7f, 0x50, 0x3c, 0x9f, 0xa8,
  0x51, 0xa3, 0x40, 0x8f, 0x92, 0x9d, 0x38, 0xf5, 0xbc, 0xb6, 0xda, 0x21, 0x10, 0xff, 0xf3, 0xd2,
  0xcd, 0x0c, 0x13, 0xec, 0x5f, 0x97, 0x44, 0x17, 0xc4, 0xa7, 0x7e, 0x3d, 0x64, 0x5d, 0x19, 0x73,
  0x60, 0x81, 0x4f, 0xdc, 0x22, 0x2a, 0x90, 0x88, 0x46, 0xee, 0xb8, 0x14, 0xde, 0x5e, 0x0b, 0xdb,
  0xe0, 0x32, 0x3a, 0x0a, 0x49, 0x06, 0x24, 0x5c, 0xc2, 0xd3, 0xac, 0x62, 0x91, 0x95, 0xe4, 0x79,
  0xe7, 0xc8, 0x37, 0x6d, 0x8d, 0xd5, 0x4e, 0xa9, 0x6c, 0x56, 0xf4, 0xea, 0x65, 0x7a, 0xae, 0x08,
  0xba, 0x78, 0x25, 0x2e, 0x1c, 0xa6, 0xb4, 0xc6, 0xe8, 0xdd, 0x74, 0x1f, 0x4b, 0xbd, 0x8b, 0x8a,
  0x70, 0x3e, 0xb5, 0x66, 0x48, 0x03, 0xf6, 0x0e, 0x61, 0x35, 0x57, 0xb9, 0x86, 0xc1, 0x1d, 0x9e,
  0xe1, 0xf8, 0x98, 0x11, 0x69, 0xd9, 0x8e, 0x94, 0x9b, 0x1e, 0x87, 0xe9, 0xce, 0x55, 0x28, 0xdf,
  0x8c, 0xa1, 0x89, 0x0d, 0xbf, 0xe6, 0x42, 0x68, 0x41, 0x99, 0x2d, 0x0f, 0xb0, 0x54, 0xbb, 0x16
]);

const AES_RCON = new Uint8Array([0x01, 0x02, 0x04, 0x08, 0x10, 0x20, 0x40]);
const EMPTY_BYTES = new Uint8Array(0);

function subWord(word: number): number {
  return (
    ((AES_SBOX[(word >>> 24) & 0xff]! << 24) |
      (AES_SBOX[(word >>> 16) & 0xff]! << 16) |
      (AES_SBOX[(word >>> 8) & 0xff]! << 8) |
      AES_SBOX[word & 0xff]!) >>>
    0
  );
}

function xtime(b: number): number {
  return ((b << 1) ^ ((b & 0x80) !== 0 ? 0x1b : 0)) & 0xff;
}

export function expandAes256Key(key: Uint8Array): Uint32Array {
  if (key.byteLength !== 32) {
    throw new E2eeCryptoError('MALFORMED_ENVELOPE', 'AES-256 key must be 32 bytes');
  }
  const rk = new Uint32Array(60);
  for (let i = 0; i < 8; i += 1) {
    const j = i * 4;
    rk[i] =
      ((key[j]! << 24) | (key[j + 1]! << 16) | (key[j + 2]! << 8) | key[j + 3]!) >>> 0;
  }
  for (let i = 8; i < 60; i += 1) {
    let temp = rk[i - 1]!;
    if (i % 8 === 0) {
      const rot = ((temp << 8) | (temp >>> 24)) >>> 0;
      temp = (subWord(rot) ^ ((AES_RCON[i / 8 - 1]! << 24) >>> 0)) >>> 0;
    } else if (i % 8 === 4) {
      temp = subWord(temp);
    }
    rk[i] = (rk[i - 8]! ^ temp) >>> 0;
  }
  return rk;
}

function addRoundKey(state: Uint8Array, rk: Uint32Array, round: number): void {
  const base = round * 4;
  for (let c = 0; c < 4; c += 1) {
    const w = rk[base + c]!;
    const idx = c * 4;
    state[idx] = state[idx]! ^ ((w >>> 24) & 0xff);
    state[idx + 1] = state[idx + 1]! ^ ((w >>> 16) & 0xff);
    state[idx + 2] = state[idx + 2]! ^ ((w >>> 8) & 0xff);
    state[idx + 3] = state[idx + 3]! ^ (w & 0xff);
  }
}

export function aes256EncryptBlock(
  rk: Uint32Array,
  input: Uint8Array,
  output: Uint8Array
): void {
  const s = new Uint8Array(16);
  s.set(input.subarray(0, 16), 0);
  addRoundKey(s, rk, 0);

  for (let round = 1; round <= 14; round += 1) {
    for (let i = 0; i < 16; i += 1) {
      s[i] = AES_SBOX[s[i]!]!;
    }

    // ShiftRows
    let tmp = s[1]!;
    s[1] = s[5]!;
    s[5] = s[9]!;
    s[9] = s[13]!;
    s[13] = tmp;

    tmp = s[2]!;
    s[2] = s[10]!;
    s[10] = tmp;
    tmp = s[6]!;
    s[6] = s[14]!;
    s[14] = tmp;

    tmp = s[15]!;
    s[15] = s[11]!;
    s[11] = s[7]!;
    s[7] = s[3]!;
    s[3] = tmp;

    // MixColumns (omitted on final round 14)
    if (round < 14) {
      for (let c = 0; c < 16; c += 4) {
        const a0 = s[c]!;
        const a1 = s[c + 1]!;
        const a2 = s[c + 2]!;
        const a3 = s[c + 3]!;
        const t = a0 ^ a1 ^ a2 ^ a3;
        s[c] = a0 ^ t ^ xtime(a0 ^ a1);
        s[c + 1] = a1 ^ t ^ xtime(a1 ^ a2);
        s[c + 2] = a2 ^ t ^ xtime(a2 ^ a3);
        s[c + 3] = a3 ^ t ^ xtime(a3 ^ a0);
      }
    }

    addRoundKey(s, rk, round);
  }

  output.set(s, 0);
}

function readBlockWords(bytes: Uint8Array, offset: number, out: Uint32Array): void {
  for (let i = 0; i < 4; i += 1) {
    const j = offset + i * 4;
    out[i] =
      ((bytes[j]! << 24) | (bytes[j + 1]! << 16) | (bytes[j + 2]! << 8) | bytes[j + 3]!) >>> 0;
  }
}

function writeBlockWords(words: Uint32Array, out: Uint8Array): void {
  for (let i = 0; i < 4; i += 1) {
    const w = words[i]!;
    const j = i * 4;
    out[j] = (w >>> 24) & 0xff;
    out[j + 1] = (w >>> 16) & 0xff;
    out[j + 2] = (w >>> 8) & 0xff;
    out[j + 3] = w & 0xff;
  }
}

/**
 * Branch-free GF(2^128) multiplication (NIST SP 800-38D Algorithm 1) with
 * irreducible polynomial x^128 + x^7 + x^2 + x + 1 (reflected R = 0xe1000000).
 */
function ghashMul(x: Uint32Array, h: Uint32Array): void {
  let z0 = 0;
  let z1 = 0;
  let z2 = 0;
  let z3 = 0;
  let v0 = h[0]!;
  let v1 = h[1]!;
  let v2 = h[2]!;
  let v3 = h[3]!;

  for (let i = 0; i < 128; i += 1) {
    const bit = (x[i >>> 5]! >>> (31 - (i & 31))) & 1;
    const mask = -bit;
    z0 ^= v0 & mask;
    z1 ^= v1 & mask;
    z2 ^= v2 & mask;
    z3 ^= v3 & mask;

    const rMask = -(v3 & 1);
    v3 = (v3 >>> 1) | ((v2 & 1) << 31);
    v2 = (v2 >>> 1) | ((v1 & 1) << 31);
    v1 = (v1 >>> 1) | ((v0 & 1) << 31);
    v0 = (v0 >>> 1) ^ (0xe1000000 & rMask);
  }

  x[0] = z0 >>> 0;
  x[1] = z1 >>> 0;
  x[2] = z2 >>> 0;
  x[3] = z3 >>> 0;
}

function ghashFeedBlocks(acc: Uint32Array, h: Uint32Array, data: Uint8Array): void {
  const fullLen = data.byteLength & ~15;
  for (let offset = 0; offset < fullLen; offset += 16) {
    for (let i = 0; i < 4; i += 1) {
      const j = offset + i * 4;
      const word =
        ((data[j]! << 24) | (data[j + 1]! << 16) | (data[j + 2]! << 8) | data[j + 3]!) >>> 0;
      acc[i] = (acc[i]! ^ word) >>> 0;
    }
    ghashMul(acc, h);
  }
  if (fullLen < data.byteLength) {
    const padded = new Uint8Array(16);
    padded.set(data.subarray(fullLen), 0);
    for (let i = 0; i < 4; i += 1) {
      const j = i * 4;
      const word =
        ((padded[j]! << 24) | (padded[j + 1]! << 16) | (padded[j + 2]! << 8) | padded[j + 3]!) >>>
        0;
      acc[i] = (acc[i]! ^ word) >>> 0;
    }
    ghashMul(acc, h);
  }
}

function computeGhashTag(
  rk: Uint32Array,
  hWords: Uint32Array,
  j0: Uint8Array,
  aad: Uint8Array,
  ciphertext: Uint8Array
): Uint8Array {
  const acc = new Uint32Array(4);
  if (aad.byteLength > 0) {
    ghashFeedBlocks(acc, hWords, aad);
  }
  if (ciphertext.byteLength > 0) {
    ghashFeedBlocks(acc, hWords, ciphertext);
  }

  const aadHigh = Math.floor(aad.byteLength / 0x20000000) >>> 0;
  const aadLow = (aad.byteLength << 3) >>> 0;
  const ctHigh = Math.floor(ciphertext.byteLength / 0x20000000) >>> 0;
  const ctLow = (ciphertext.byteLength << 3) >>> 0;

  acc[0] = (acc[0]! ^ aadHigh) >>> 0;
  acc[1] = (acc[1]! ^ aadLow) >>> 0;
  acc[2] = (acc[2]! ^ ctHigh) >>> 0;
  acc[3] = (acc[3]! ^ ctLow) >>> 0;
  ghashMul(acc, hWords);

  const sBytes = new Uint8Array(16);
  writeBlockWords(acc, sBytes);

  const eJ0 = new Uint8Array(16);
  aes256EncryptBlock(rk, j0, eJ0);

  const tag = new Uint8Array(16);
  for (let i = 0; i < 16; i += 1) {
    tag[i] = sBytes[i]! ^ eJ0[i]!;
  }
  return tag;
}

function inc32(counterBlock: Uint8Array): void {
  const ctr =
    (((counterBlock[12]! << 24) |
      (counterBlock[13]! << 16) |
      (counterBlock[14]! << 8) |
      counterBlock[15]!) +
      1) >>>
    0;
  counterBlock[12] = (ctr >>> 24) & 0xff;
  counterBlock[13] = (ctr >>> 16) & 0xff;
  counterBlock[14] = (ctr >>> 8) & 0xff;
  counterBlock[15] = ctr & 0xff;
}

function runGctr(rk: Uint32Array, j0: Uint8Array, input: Uint8Array): Uint8Array {
  const output = new Uint8Array(input.byteLength);
  if (input.byteLength === 0) {
    return output;
  }
  const cb = new Uint8Array(j0);
  const keystream = new Uint8Array(16);

  for (let offset = 0; offset < input.byteLength; offset += 16) {
    inc32(cb);
    aes256EncryptBlock(rk, cb, keystream);
    const blockLen = Math.min(16, input.byteLength - offset);
    for (let i = 0; i < blockLen; i += 1) {
      output[offset + i] = input[offset + i]! ^ keystream[i]!;
    }
  }
  return output;
}

function prepareGcmState(key: Uint8Array, iv: Uint8Array): {
  rk: Uint32Array;
  hWords: Uint32Array;
  j0: Uint8Array;
} {
  if (iv.byteLength !== 12) {
    throw new E2eeCryptoError('MALFORMED_ENVELOPE', 'AES-256-GCM requires a 12-byte IV');
  }
  const rk = expandAes256Key(key);
  const zeroBlock = new Uint8Array(16);
  const hBytes = new Uint8Array(16);
  aes256EncryptBlock(rk, zeroBlock, hBytes);
  const hWords = new Uint32Array(4);
  readBlockWords(hBytes, 0, hWords);

  const j0 = new Uint8Array(16);
  j0.set(iv, 0);
  j0[15] = 1;
  return { rk, hWords, j0 };
}

export function aes256GcmEncrypt(
  key: Uint8Array,
  iv: Uint8Array,
  plaintext: Uint8Array,
  aad: Uint8Array = EMPTY_BYTES
): { ciphertext: Uint8Array; authTag: Uint8Array } {
  const { rk, hWords, j0 } = prepareGcmState(key, iv);
  const ciphertext = runGctr(rk, j0, plaintext);
  const authTag = computeGhashTag(rk, hWords, j0, aad, ciphertext);
  return { ciphertext, authTag };
}

export function aes256GcmDecrypt(
  key: Uint8Array,
  iv: Uint8Array,
  ciphertext: Uint8Array,
  authTag: Uint8Array,
  aad: Uint8Array = EMPTY_BYTES
): Uint8Array {
  if (authTag.byteLength !== 16) {
    throw new E2eeCryptoError('MALFORMED_ENVELOPE', 'AES-256-GCM authTag must be 16 bytes');
  }
  const { rk, hWords, j0 } = prepareGcmState(key, iv);
  const expectedTag = computeGhashTag(rk, hWords, j0, aad, ciphertext);

  // Constant-time authentication tag comparison before decrypting any plaintext.
  let diff = 0;
  for (let i = 0; i < 16; i += 1) {
    diff |= authTag[i]! ^ expectedTag[i]!;
  }
  if (diff !== 0) {
    throw new E2eeCryptoError(
      'DECRYPTION_FAILED',
      'Unable to decrypt E2EE envelope: invalid master passphrase or tampered ciphertext'
    );
  }

  return runGctr(rk, j0, ciphertext);
}
