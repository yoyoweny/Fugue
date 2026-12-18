/**
 * Zero-dependency pure TypeScript FIPS 180-4 SHA-256, RFC 2104 HMAC-SHA-256,
 * and RFC 2898 PBKDF2-HMAC-SHA-256 fallback for runtimes lacking `crypto.subtle`
 * (e.g. React Native Hermes).
 *
 * Uses precomputed HMAC ipad/opad midstates and zero-allocation inner compression
 * loops so 210,000 PBKDF2 iterations stay fast and responsive across mobile CPUs.
 */

const SHA256_IV = new Int32Array([
  0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
  0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19
]);

const SHA256_K = new Int32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
]);

const SHA256_BLOCK_BYTES = 64;
const SHA256_DIGEST_BYTES = 32;
const PBKDF2_ASYNC_YIELD_EVERY = 16_384;

function sha256CompressWords(state: Int32Array, w: Int32Array): void {
  for (let i = 16; i < 64; i += 1) {
    const w15 = w[i - 15]!;
    const s0 = ((w15 >>> 7) | (w15 << 25)) ^ ((w15 >>> 18) | (w15 << 14)) ^ (w15 >>> 3);
    const w2 = w[i - 2]!;
    const s1 = ((w2 >>> 17) | (w2 << 15)) ^ ((w2 >>> 19) | (w2 << 13)) ^ (w2 >>> 10);
    w[i] = (w[i - 16]! + s0 + w[i - 7]! + s1) | 0;
  }

  let a = state[0]!;
  let b = state[1]!;
  let c = state[2]!;
  let d = state[3]!;
  let e = state[4]!;
  let f = state[5]!;
  let g = state[6]!;
  let h = state[7]!;

  for (let i = 0; i < 64; i += 1) {
    const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
    const ch = (e & f) ^ (~e & g);
    const temp1 = (h + S1 + ch + SHA256_K[i]! + w[i]!) | 0;
    const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
    const maj = (a & b) ^ (a & c) ^ (b & c);
    const temp2 = (S0 + maj) | 0;

    h = g;
    g = f;
    f = e;
    e = (d + temp1) | 0;
    d = c;
    c = b;
    b = a;
    a = (temp1 + temp2) | 0;
  }

  state[0] = (state[0]! + a) | 0;
  state[1] = (state[1]! + b) | 0;
  state[2] = (state[2]! + c) | 0;
  state[3] = (state[3]! + d) | 0;
  state[4] = (state[4]! + e) | 0;
  state[5] = (state[5]! + f) | 0;
  state[6] = (state[6]! + g) | 0;
  state[7] = (state[7]! + h) | 0;
}

function loadBlockIntoWords(block: Uint8Array, offset: number, w: Int32Array): void {
  for (let i = 0; i < 16; i += 1) {
    const j = offset + i * 4;
    w[i] =
      ((block[j]! << 24) |
        (block[j + 1]! << 16) |
        (block[j + 2]! << 8) |
        block[j + 3]!) |
      0;
  }
}

function sha256FinalizeFromState(
  initState: Int32Array,
  data: Uint8Array,
  prefixBytes: number,
  outState: Int32Array,
  w: Int32Array
): void {
  for (let i = 0; i < 8; i += 1) {
    outState[i] = initState[i]!;
  }
  const dataLen = data.byteLength;
  const fullBlocksLen = dataLen & ~63;
  for (let offset = 0; offset < fullBlocksLen; offset += SHA256_BLOCK_BYTES) {
    loadBlockIntoWords(data, offset, w);
    sha256CompressWords(outState, w);
  }

  const tailLen = dataLen - fullBlocksLen;
  const paddedTailLen = tailLen + 9 <= SHA256_BLOCK_BYTES ? SHA256_BLOCK_BYTES : 128;
  const tail = new Uint8Array(paddedTailLen);
  if (tailLen > 0) {
    tail.set(data.subarray(fullBlocksLen), 0);
  }
  tail[tailLen] = 0x80;

  const totalBytes = prefixBytes + dataLen;
  const bitLenHigh = Math.floor(totalBytes / 0x20000000) >>> 0;
  const bitLenLow = (totalBytes << 3) >>> 0;
  const lenOffset = paddedTailLen - 8;
  tail[lenOffset] = (bitLenHigh >>> 24) & 0xff;
  tail[lenOffset + 1] = (bitLenHigh >>> 16) & 0xff;
  tail[lenOffset + 2] = (bitLenHigh >>> 8) & 0xff;
  tail[lenOffset + 3] = bitLenHigh & 0xff;
  tail[lenOffset + 4] = (bitLenLow >>> 24) & 0xff;
  tail[lenOffset + 5] = (bitLenLow >>> 16) & 0xff;
  tail[lenOffset + 6] = (bitLenLow >>> 8) & 0xff;
  tail[lenOffset + 7] = bitLenLow & 0xff;

  for (let offset = 0; offset < paddedTailLen; offset += SHA256_BLOCK_BYTES) {
    loadBlockIntoWords(tail, offset, w);
    sha256CompressWords(outState, w);
  }
}

function writeWordsBigEndian(words: Int32Array, out: Uint8Array, offset: number, count: number): void {
  let pos = offset;
  for (let i = 0; i < 8 && pos < offset + count; i += 1) {
    const word = words[i]!;
    if (pos < offset + count) out[pos++] = (word >>> 24) & 0xff;
    if (pos < offset + count) out[pos++] = (word >>> 16) & 0xff;
    if (pos < offset + count) out[pos++] = (word >>> 8) & 0xff;
    if (pos < offset + count) out[pos++] = word & 0xff;
  }
}

export function sha256Bytes(data: Uint8Array): Uint8Array {
  const state = new Int32Array(8);
  const w = new Int32Array(64);
  sha256FinalizeFromState(SHA256_IV, data, 0, state, w);
  const out = new Uint8Array(SHA256_DIGEST_BYTES);
  writeWordsBigEndian(state, out, 0, SHA256_DIGEST_BYTES);
  return out;
}

interface HmacMidstates {
  ipadState: Int32Array;
  opadState: Int32Array;
}

function buildHmacSha256Midstates(key: Uint8Array): HmacMidstates {
  const keyBlock = new Uint8Array(SHA256_BLOCK_BYTES);
  if (key.byteLength > SHA256_BLOCK_BYTES) {
    keyBlock.set(sha256Bytes(key), 0);
  } else {
    keyBlock.set(key, 0);
  }

  const ipad = new Uint8Array(SHA256_BLOCK_BYTES);
  const opad = new Uint8Array(SHA256_BLOCK_BYTES);
  for (let i = 0; i < SHA256_BLOCK_BYTES; i += 1) {
    const kb = keyBlock[i]!;
    ipad[i] = kb ^ 0x36;
    opad[i] = kb ^ 0x5c;
  }

  const w = new Int32Array(64);
  const ipadState = new Int32Array(SHA256_IV);
  loadBlockIntoWords(ipad, 0, w);
  sha256CompressWords(ipadState, w);

  const opadState = new Int32Array(SHA256_IV);
  loadBlockIntoWords(opad, 0, w);
  sha256CompressWords(opadState, w);

  return { ipadState, opadState };
}

function hmacOneBlock32(
  mid: HmacMidstates,
  inputWords: Int32Array,
  innerState: Int32Array,
  outWords: Int32Array,
  w: Int32Array
): void {
  for (let i = 0; i < 8; i += 1) {
    innerState[i] = mid.ipadState[i]!;
    w[i] = inputWords[i]!;
  }
  w[8] = 0x80000000 | 0;
  w[9] = 0;
  w[10] = 0;
  w[11] = 0;
  w[12] = 0;
  w[13] = 0;
  w[14] = 0;
  w[15] = 768; // (64 + 32) * 8 bits
  sha256CompressWords(innerState, w);

  for (let i = 0; i < 8; i += 1) {
    outWords[i] = mid.opadState[i]!;
    w[i] = innerState[i]!;
  }
  w[8] = 0x80000000 | 0;
  w[9] = 0;
  w[10] = 0;
  w[11] = 0;
  w[12] = 0;
  w[13] = 0;
  w[14] = 0;
  w[15] = 768;
  sha256CompressWords(outWords, w);
}

export function hmacSha256Bytes(key: Uint8Array, message: Uint8Array): Uint8Array {
  const mid = buildHmacSha256Midstates(key);
  const w = new Int32Array(64);
  const inner = new Int32Array(8);
  const outer = new Int32Array(8);
  sha256FinalizeFromState(mid.ipadState, message, SHA256_BLOCK_BYTES, inner, w);

  for (let i = 0; i < 8; i += 1) {
    outer[i] = mid.opadState[i]!;
    w[i] = inner[i]!;
  }
  w[8] = 0x80000000 | 0;
  w[9] = 0;
  w[10] = 0;
  w[11] = 0;
  w[12] = 0;
  w[13] = 0;
  w[14] = 0;
  w[15] = 768;
  sha256CompressWords(outer, w);

  const out = new Uint8Array(SHA256_DIGEST_BYTES);
  writeWordsBigEndian(outer, out, 0, SHA256_DIGEST_BYTES);
  return out;
}

function yieldEventLoop(): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
}

function initPbkdf2BlockU1(
  mid: HmacMidstates,
  saltBlock: Uint8Array,
  saltLen: number,
  blockIdx: number,
  inner: Int32Array,
  uWords: Int32Array,
  tWords: Int32Array,
  w: Int32Array
): void {
  saltBlock[saltLen] = (blockIdx >>> 24) & 0xff;
  saltBlock[saltLen + 1] = (blockIdx >>> 16) & 0xff;
  saltBlock[saltLen + 2] = (blockIdx >>> 8) & 0xff;
  saltBlock[saltLen + 3] = blockIdx & 0xff;

  sha256FinalizeFromState(mid.ipadState, saltBlock, SHA256_BLOCK_BYTES, inner, w);
  for (let i = 0; i < 8; i += 1) {
    uWords[i] = mid.opadState[i]!;
    w[i] = inner[i]!;
  }
  w[8] = 0x80000000 | 0;
  w[9] = 0;
  w[10] = 0;
  w[11] = 0;
  w[12] = 0;
  w[13] = 0;
  w[14] = 0;
  w[15] = 768;
  sha256CompressWords(uWords, w);

  for (let i = 0; i < 8; i += 1) {
    tWords[i] = uWords[i]!;
  }
}

function validatePbkdf2Params(iterations: number, dkLen: number): void {
  if (!Number.isInteger(iterations) || iterations <= 0) {
    throw new RangeError('PBKDF2 iterations must be a positive integer');
  }
  if (!Number.isInteger(dkLen) || dkLen <= 0) {
    throw new RangeError('PBKDF2 derived key length must be a positive integer');
  }
}

export function pbkdf2HmacSha256Sync(
  password: Uint8Array,
  salt: Uint8Array,
  iterations: number,
  dkLen: number
): Uint8Array {
  validatePbkdf2Params(iterations, dkLen);

  const mid = buildHmacSha256Midstates(password);
  const blockCount = Math.ceil(dkLen / SHA256_DIGEST_BYTES);
  const derived = new Uint8Array(dkLen);
  const saltBlock = new Uint8Array(salt.byteLength + 4);
  saltBlock.set(salt, 0);

  const w = new Int32Array(64);
  const inner = new Int32Array(8);
  const uWords = new Int32Array(8);
  const tWords = new Int32Array(8);

  for (let blockIdx = 1; blockIdx <= blockCount; blockIdx += 1) {
    initPbkdf2BlockU1(mid, saltBlock, salt.byteLength, blockIdx, inner, uWords, tWords, w);

    for (let iter = 1; iter < iterations; iter += 1) {
      hmacOneBlock32(mid, uWords, inner, uWords, w);
      for (let i = 0; i < 8; i += 1) {
        tWords[i] = tWords[i]! ^ uWords[i]!;
      }
    }

    const offset = (blockIdx - 1) * SHA256_DIGEST_BYTES;
    const remaining = Math.min(SHA256_DIGEST_BYTES, dkLen - offset);
    writeWordsBigEndian(tWords, derived, offset, remaining);
  }

  return derived;
}

export async function pbkdf2HmacSha256Async(
  password: Uint8Array,
  salt: Uint8Array,
  iterations: number,
  dkLen: number
): Promise<Uint8Array> {
  if (iterations <= PBKDF2_ASYNC_YIELD_EVERY) {
    return pbkdf2HmacSha256Sync(password, salt, iterations, dkLen);
  }
  validatePbkdf2Params(iterations, dkLen);

  const mid = buildHmacSha256Midstates(password);
  const blockCount = Math.ceil(dkLen / SHA256_DIGEST_BYTES);
  const derived = new Uint8Array(dkLen);
  const saltBlock = new Uint8Array(salt.byteLength + 4);
  saltBlock.set(salt, 0);

  const w = new Int32Array(64);
  const inner = new Int32Array(8);
  const uWords = new Int32Array(8);
  const tWords = new Int32Array(8);

  for (let blockIdx = 1; blockIdx <= blockCount; blockIdx += 1) {
    initPbkdf2BlockU1(mid, saltBlock, salt.byteLength, blockIdx, inner, uWords, tWords, w);

    for (let iter = 1; iter < iterations; iter += 1) {
      hmacOneBlock32(mid, uWords, inner, uWords, w);
      for (let i = 0; i < 8; i += 1) {
        tWords[i] = tWords[i]! ^ uWords[i]!;
      }
      if ((iter & (PBKDF2_ASYNC_YIELD_EVERY - 1)) === 0) {
        await yieldEventLoop();
      }
    }

    const offset = (blockIdx - 1) * SHA256_DIGEST_BYTES;
    const remaining = Math.min(SHA256_DIGEST_BYTES, dkLen - offset);
    writeWordsBigEndian(tWords, derived, offset, remaining);
  }

  return derived;
}
