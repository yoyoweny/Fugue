import { base64ToBytes, bytesToHex } from '@fugue/client-core';
import * as FileSystem from 'expo-file-system';

const K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
]);

const H_INIT = new Uint32Array([
  0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19
]);

function rotr(x: number, n: number): number {
  return (x >>> n) | (x << (32 - n));
}

export function createIncrementalSha256(): {
  update: (chunk: Uint8Array) => void;
  digestHex: () => string;
} {
  const h = new Uint32Array(H_INIT);
  const w = new Uint32Array(64);
  const block = new Uint8Array(64);
  let blockLen = 0;
  let totalBytes = 0;

  const compressBlock = (b: Uint8Array, off: number): void => {
    for (let i = 0; i < 16; i += 1) {
      const idx = off + i * 4;
      w[i] = ((b[idx]! << 24) | (b[idx + 1]! << 16) | (b[idx + 2]! << 8) | b[idx + 3]!) >>> 0;
    }
    for (let i = 16; i < 64; i += 1) {
      const w15 = w[i - 15]!;
      const w2 = w[i - 2]!;
      const s0 = (rotr(w15, 7) ^ rotr(w15, 18) ^ (w15 >>> 3)) >>> 0;
      const s1 = (rotr(w2, 17) ^ rotr(w2, 19) ^ (w2 >>> 10)) >>> 0;
      w[i] = (w[i - 16]! + s0 + w[i - 7]! + s1) >>> 0;
    }
    let [a, b0, c, d, e, f, g, h0] = h as unknown as [number, number, number, number, number, number, number, number];
    for (let i = 0; i < 64; i += 1) {
      const S1 = (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) >>> 0;
      const ch = ((e & f) ^ (~e & g)) >>> 0;
      const temp1 = (h0 + S1 + ch + K[i]! + w[i]!) >>> 0;
      const S0 = (rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) >>> 0;
      const maj = ((a & b0) ^ (a & c) ^ (b0 & c)) >>> 0;
      const temp2 = (S0 + maj) >>> 0;
      h0 = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b0;
      b0 = a;
      a = (temp1 + temp2) >>> 0;
    }
    h[0] = (h[0]! + a) >>> 0;
    h[1] = (h[1]! + b0) >>> 0;
    h[2] = (h[2]! + c) >>> 0;
    h[3] = (h[3]! + d) >>> 0;
    h[4] = (h[4]! + e) >>> 0;
    h[5] = (h[5]! + f) >>> 0;
    h[6] = (h[6]! + g) >>> 0;
    h[7] = (h[7]! + h0) >>> 0;
  };

  return {
    update(chunk: Uint8Array): void {
      totalBytes += chunk.length;
      let offset = 0;
      if (blockLen > 0) {
        const take = Math.min(64 - blockLen, chunk.length);
        block.set(chunk.subarray(0, take), blockLen);
        blockLen += take;
        offset += take;
        if (blockLen === 64) {
          compressBlock(block, 0);
          blockLen = 0;
        }
      }
      while (offset + 64 <= chunk.length) {
        compressBlock(chunk, offset);
        offset += 64;
      }
      if (offset < chunk.length) {
        block.set(chunk.subarray(offset), 0);
        blockLen = chunk.length - offset;
      }
    },
    digestHex(): string {
      const bitLen = totalBytes * 8;
      const padLen = blockLen < 56 ? 56 - blockLen : 120 - blockLen;
      const tail = new Uint8Array(padLen + 8);
      tail[0] = 0x80;
      const hi = Math.floor(bitLen / 0x100000000);
      const lo = bitLen >>> 0;
      const dv = new DataView(tail.buffer);
      dv.setUint32(padLen, hi, false);
      dv.setUint32(padLen + 4, lo, false);

      const finalStream = new Uint8Array(blockLen + tail.length);
      finalStream.set(block.subarray(0, blockLen), 0);
      finalStream.set(tail, blockLen);
      for (let off = 0; off < finalStream.length; off += 64) {
        compressBlock(finalStream, off);
      }

      const out = new Uint8Array(32);
      const outView = new DataView(out.buffer);
      for (let i = 0; i < 8; i += 1) {
        outView.setUint32(i * 4, h[i]!, false);
      }
      return bytesToHex(out);
    }
  };
}

const STREAM_HASH_CHUNK_BYTES = 196_608;

export async function computeFileSha256Hex(
  fileUri: string,
  fileSize: number,
  readChunkFn?: (uri: string, position: number, length: number) => Promise<string>,
  isCancelled?: () => boolean
): Promise<string> {
  const hasher = createIncrementalSha256();
  const readB64 =
    readChunkFn ??
    ((uri: string, position: number, length: number) =>
      FileSystem.readAsStringAsync(uri, {
        encoding: FileSystem.EncodingType.Base64,
        position,
        length
      }));
  for (let pos = 0; pos < fileSize; pos += STREAM_HASH_CHUNK_BYTES) {
    if (isCancelled?.()) {
      throw new Error('APK SHA-256 computation cancelled');
    }
    const length = Math.min(STREAM_HASH_CHUNK_BYTES, fileSize - pos);
    const b64 = await readB64(fileUri, pos, length);
    if (isCancelled?.()) {
      throw new Error('APK SHA-256 computation cancelled');
    }
    hasher.update(base64ToBytes(b64));
  }
  return hasher.digestHex();
}
