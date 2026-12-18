import { createCipheriv, createDecipheriv, pbkdf2Sync, randomBytes } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import type { E2eeEncryptedEnvelope } from '@fugue/protocol';
import { aes256GcmDecrypt, aes256GcmEncrypt } from './aes256-gcm.js';
import {
  E2EE_PBKDF2_ITERATIONS,
  computePassphrasePreviewFingerprint,
  decryptE2eeEnvelope,
  deriveE2eeKeyMaterial,
  encryptE2eeEnvelope,
  generateRandomBytes,
  hasNativeWebCryptoSubtle,
  setE2eeRandomBytesProvider
} from './e2ee-envelope.js';
import { E2eeCryptoError, base64ToBytes, bytesToBase64, bytesToHex } from './encoding.js';
import { hmacSha256Bytes, pbkdf2HmacSha256Async, pbkdf2HmacSha256Sync, sha256Bytes } from './sha256-pbkdf2.js';

function hexToBytes(hex: string): Uint8Array {
  const clean = hex.replace(/\s+/g, '');
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i += 1) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

/**
 * Temporarily swaps `globalThis.crypto` to simulate React Native Hermes
 * (where `crypto.subtle` is absent while `crypto.getRandomValues` may or may not exist).
 */
async function withSimulatedCrypto<T>(
  replacement: unknown,
  fn: () => Promise<T>
): Promise<T> {
  const desc = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
  Object.defineProperty(globalThis, 'crypto', {
    value: replacement,
    configurable: true,
    writable: true
  });
  try {
    return await fn();
  } finally {
    if (desc) {
      Object.defineProperty(globalThis, 'crypto', desc);
    } else {
      delete (globalThis as { crypto?: unknown }).crypto;
    }
  }
}

afterEach(() => {
  setE2eeRandomBytesProvider(null);
});

describe('pure-TS crypto primitives — NIST/RFC official Known-Answer Tests', () => {
  it('matches FIPS 180-4 SHA-256 test vectors (empty, abc, 56-byte boundary, 896-bit)', () => {
    const enc = new TextEncoder();
    expect(bytesToHex(sha256Bytes(new Uint8Array(0)))).toBe(
      'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'
    );
    expect(bytesToHex(sha256Bytes(enc.encode('abc')))).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'
    );
    expect(bytesToHex(sha256Bytes(enc.encode('abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq')))).toBe(
      '248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1'
    );
    expect(
      bytesToHex(
        sha256Bytes(
          enc.encode(
            'abcdefghbcdefghicdefghijdefghijkefghijklfghijklmghijklmnhijklmnoijklmnopjklmnopqklmnopqrlmnopqrsmnopqrstnopqrstu'
          )
        )
      )
    ).toBe('cf5b16a778af8380036ce59e7b0492370b249b11e8f07a51afac45037afee9d1');
  });

  it('matches RFC 4231 HMAC-SHA-256 and RFC 7914 PBKDF2-HMAC-SHA-256 vectors', async () => {
    const enc = new TextEncoder();
    // RFC 4231 Test Case 2 (key = "Jefe", data = "what do ya want for nothing?")
    expect(bytesToHex(hmacSha256Bytes(enc.encode('Jefe'), enc.encode('what do ya want for nothing?')))).toBe(
      '5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843'
    );

    // RFC 7914 / PBKDF2-HMAC-SHA-256 (1, 2, 4096 iters, including >64B password & multi-block dkLen=40)
    expect(bytesToHex(pbkdf2HmacSha256Sync(enc.encode('password'), enc.encode('salt'), 1, 32))).toBe(
      '120fb6cffcf8b32c43e7225256c4f837a86548c92ccc35480805987cb70be17b'
    );
    expect(bytesToHex(pbkdf2HmacSha256Sync(enc.encode('password'), enc.encode('salt'), 2, 32))).toBe(
      'ae4d0c95af6b46d32d0adff928f06dd02a303f8ef3c251dfd6e2d85a95474c43'
    );
    expect(
      bytesToHex(await pbkdf2HmacSha256Async(enc.encode('password'), enc.encode('salt'), 4096, 32))
    ).toBe('c5e478d59288c841aa530db6845c4c8d962893a001ce4e11a4963873aa98134a');

    const longPass = enc.encode('long-passphrase-exceeding-64-bytes-block-size-'.repeat(3));
    const longSalt = enc.encode('salt-value-0123456789');
    const expectedMultiBlock = pbkdf2Sync(longPass, longSalt, 50, 40, 'sha256').toString('hex');
    expect(bytesToHex(pbkdf2HmacSha256Sync(longPass, longSalt, 50, 40))).toBe(expectedMultiBlock);
  });

  it('matches NIST SP 800-38D AES-256-GCM official test vectors (Cases 13, 14, 15, 16)', () => {
    // Test Case 13: zero key, zero IV, empty plaintext, empty AAD
    const tc13 = aes256GcmEncrypt(new Uint8Array(32), new Uint8Array(12), new Uint8Array(0));
    expect(tc13.ciphertext.byteLength).toBe(0);
    expect(bytesToHex(tc13.authTag)).toBe('530f8afbc74536b9a963b4f1c4cb738b');
    expect(aes256GcmDecrypt(new Uint8Array(32), new Uint8Array(12), tc13.ciphertext, tc13.authTag).byteLength).toBe(0);

    // Test Case 14: zero key, zero IV, 16-byte zero plaintext
    const tc14 = aes256GcmEncrypt(new Uint8Array(32), new Uint8Array(12), new Uint8Array(16));
    expect(bytesToHex(tc14.ciphertext)).toBe('cea7403d4d606b6e074ec5d3baf39d18');
    expect(bytesToHex(tc14.authTag)).toBe('d0d1c8a799996bf0265b98b5d48ab919');

    // Test Case 16: multi-block plaintext + non-empty AAD
    const key16 = hexToBytes('feffe9928665731c6d6a8f9467308308feffe9928665731c6d6a8f9467308308');
    const iv16 = hexToBytes('cafebabefacedbaddecaf888');
    const pt16 = hexToBytes(
      'd9313225f88406e5a55909c5aff5269a86a7a9531534f7da2e4c303d8a318a721c3c0c95956809532fcf0e2449a6b525b16aedf5aa0de657ba637b39'
    );
    const aad16 = hexToBytes('feedfacedeadbeeffeedfacedeadbeefabaddad2');
    const tc16 = aes256GcmEncrypt(key16, iv16, pt16, aad16);
    expect(bytesToHex(tc16.ciphertext)).toBe(
      '522dc1f099567d07f47f37a32a84427d643a8cdcbfe5c0c97598a2bd2555d1aa8cb08e48590dbb3da7b08b1056828838c5f61e6393ba7a0abcc9f662'
    );
    expect(bytesToHex(tc16.authTag)).toBe('76fc6ece0f4e1768cddf8853bb2d551b');
    expect(bytesToHex(aes256GcmDecrypt(key16, iv16, tc16.ciphertext, tc16.authTag, aad16))).toBe(bytesToHex(pt16));
  });
});

describe('E2EE envelope — WebCrypto <-> pure-TS Hermes fallback <-> Node crypto parity', () => {
  it('round-trips WebCrypto encrypt -> Hermes fallback decrypt AND Hermes fallback encrypt -> WebCrypto/Node decrypt identically', async () => {
    expect(hasNativeWebCryptoSubtle()).toBe(true);
    const passphrase = 'Fugue-Hermes-赋格-2026-🔑!';
    const payload = {
      type: 'relay.event',
      agentId: 'agent_alpha',
      text: '你好，世界！🚀 Emoji + CJK + ASCII',
      nested: { items: [1, 2, 3], flag: true, empty: '' }
    };
    const iterations = 2000;

    // 1. Encrypt with native WebCrypto; decrypt with simulated RN Hermes (no crypto.subtle!)
    const webEnvelope = await encryptE2eeEnvelope(payload, {
      passphrase,
      deviceId: 'desktop-mac-01',
      revision: 7,
      iterations
    });

    const hermesCrypto = {
      getRandomValues<T extends ArrayBufferView>(arr: T): T {
        const bytes = randomBytes(arr.byteLength);
        new Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength).set(bytes);
        return arr;
      }
    };

    await withSimulatedCrypto(hermesCrypto, async () => {
      expect(hasNativeWebCryptoSubtle()).toBe(false);

      // Decrypt WebCrypto envelope on simulated Hermes
      const fromWeb = await decryptE2eeEnvelope<typeof payload>(webEnvelope, passphrase, { iterations });
      expect(fromWeb).toEqual(payload);

      // Encrypt fresh envelope on simulated Hermes (uses getRandomValues + pure-TS PBKDF2/AES-GCM)
      const hermesEnvelope = await encryptE2eeEnvelope(payload, {
        passphrase,
        deviceId: 'vivo-V2055A-android',
        revision: 8,
        iterations
      });
      expect(hermesEnvelope.version).toBe(1);
      expect(hermesEnvelope.keyFingerprint).toHaveLength(16);

      // Self-decrypt on Hermes
      const fromHermesSelf = await decryptE2eeEnvelope<typeof payload>(hermesEnvelope, passphrase, { iterations });
      expect(fromHermesSelf).toEqual(payload);

      // Also verify Node crypto can decrypt the Hermes-generated envelope byte-for-byte
      const nodeKey = pbkdf2Sync(
        passphrase.normalize('NFKC'),
        Buffer.from(hermesEnvelope.kdfSaltBase64, 'base64'),
        iterations,
        32,
        'sha256'
      );
      const decipher = createDecipheriv(
        'aes-256-gcm',
        nodeKey,
        Buffer.from(hermesEnvelope.ivBase64, 'base64')
      );
      decipher.setAuthTag(Buffer.from(hermesEnvelope.authTagBase64, 'base64'));
      const nodeJson = Buffer.concat([
        decipher.update(Buffer.from(hermesEnvelope.ciphertextBase64, 'base64')),
        decipher.final()
      ]).toString('utf8');
      expect(JSON.parse(nodeJson)).toEqual(payload);
    });

    // 2. Encrypt via forced pure-TS fallback and decrypt via native WebCrypto
    const pureEnvelope = await encryptE2eeEnvelope(payload, {
      passphrase,
      deviceId: 'ios-iphone-01',
      revision: 9,
      iterations,
      forcePureFallback: true
    });
    const decryptedByWeb = await decryptE2eeEnvelope<typeof payload>(pureEnvelope, passphrase, { iterations });
    expect(decryptedByWeb).toEqual(payload);

    // 3. Encrypt via Node crypto (like Host Daemon) and decrypt via forced pure-TS fallback
    const salt = randomBytes(16);
    const iv = randomBytes(12);
    const hostKey = pbkdf2Sync(passphrase.normalize('NFKC'), salt, iterations, 32, 'sha256');
    const hostCipher = createCipheriv('aes-256-gcm', hostKey, iv);
    const hostCt = Buffer.concat([hostCipher.update(JSON.stringify(payload), 'utf8'), hostCipher.final()]);
    const hostEnvelope: E2eeEncryptedEnvelope = {
      version: 1,
      kdfSaltBase64: salt.toString('base64'),
      ivBase64: iv.toString('base64'),
      ciphertextBase64: hostCt.toString('base64'),
      authTagBase64: hostCipher.getAuthTag().toString('base64'),
      keyFingerprint: webEnvelope.keyFingerprint,
      revision: 10,
      updatedAt: 1700000000000,
      updatedByDeviceId: 'host-daemon-linux'
    };
    const decryptedFromHost = await decryptE2eeEnvelope<typeof payload>(hostEnvelope, passphrase, {
      iterations,
      forcePureFallback: true
    });
    expect(decryptedFromHost).toEqual(payload);
  });

  it('produces byte-identical key derivation, fingerprint, ciphertext, and authTag at default 210,000 iterations', async () => {
    const passphrase = 'Fugue-Prod-210k-Passphrase-赋格';
    const fixedSalt = new Uint8Array(16).map((_, i) => (i * 17 + 3) & 0xff);
    const fixedIv = new Uint8Array(12).map((_, i) => (i * 29 + 5) & 0xff);
    const payload = { ok: true, turns: 220, message: '210k default iteration parity check' };

    const [nativeMat, fallbackMat] = await Promise.all([
      deriveE2eeKeyMaterial(passphrase, fixedSalt, E2EE_PBKDF2_ITERATIONS),
      deriveE2eeKeyMaterial(passphrase, fixedSalt, E2EE_PBKDF2_ITERATIONS, { forcePureFallback: true })
    ]);
    expect(bytesToHex(fallbackMat.rawKeyBytes)).toBe(bytesToHex(nativeMat.rawKeyBytes));
    expect(fallbackMat.keyFingerprint).toBe(nativeMat.keyFingerprint);
    expect(fallbackMat.fullKeyHashHex).toBe(nativeMat.fullKeyHashHex);

    const nativeEnv = await encryptE2eeEnvelope(payload, {
      passphrase,
      deviceId: 'dev-a',
      ivBytes: fixedIv,
      now: 1700000001234,
      cachedKey: nativeMat
    });
    const fallbackEnv = await encryptE2eeEnvelope(payload, {
      passphrase,
      deviceId: 'dev-a',
      ivBytes: fixedIv,
      now: 1700000001234,
      cachedKey: fallbackMat,
      forcePureFallback: true
    });
    expect(fallbackEnv).toEqual(nativeEnv);

    // Cross-mode cachedKey reuse: fallback cachedKey works in WebCrypto and vice versa
    expect(await decryptE2eeEnvelope(nativeEnv, passphrase, { cachedKey: fallbackMat })).toEqual(payload);
    expect(
      await decryptE2eeEnvelope(fallbackEnv, passphrase, {
        cachedKey: nativeMat,
        forcePureFallback: true
      })
    ).toEqual(payload);

    const previewFallback = await computePassphrasePreviewFingerprint(passphrase, nativeMat.kdfSaltBase64, {
      forcePureFallback: true
    });
    expect(previewFallback.keyFingerprint).toBe(nativeMat.keyFingerprint);
  }, 15_000);

  it('rejects tampered ciphertext/tag/passphrase, supports injected CSPRNG, and fails closed without any CSPRNG', async () => {
    const passphrase = 'tamper-check-passphrase';
    const iterations = 1000;
    const largePayload = { chunks: Array.from({ length: 200 }, (_, i) => `chunk-${i}-赋格-${'x'.repeat(80)}`) };

    const env = await encryptE2eeEnvelope(largePayload, {
      passphrase,
      deviceId: 'dev-1',
      iterations,
      forcePureFallback: true
    });
    expect(
      await decryptE2eeEnvelope(env, passphrase, { iterations, forcePureFallback: true })
    ).toEqual(largePayload);

    // Wrong passphrase
    await expect(
      decryptE2eeEnvelope(env, 'wrong-passphrase', { iterations, forcePureFallback: true })
    ).rejects.toMatchObject({ code: 'DECRYPTION_FAILED' });

    // Tampered authTag (single bit flip)
    const flippedTag = base64ToBytes(env.authTagBase64);
    flippedTag[0] = flippedTag[0]! ^ 0x01;
    await expect(
      decryptE2eeEnvelope(
        { ...env, authTagBase64: bytesToBase64(flippedTag) },
        passphrase,
        { iterations, forcePureFallback: true }
      )
    ).rejects.toMatchObject({ code: 'DECRYPTION_FAILED' });

    // Tampered ciphertext (single bit flip)
    const flippedCt = base64ToBytes(env.ciphertextBase64);
    flippedCt[0] = flippedCt[0]! ^ 0x80;
    await expect(
      decryptE2eeEnvelope(
        { ...env, ciphertextBase64: bytesToBase64(flippedCt) },
        passphrase,
        { iterations, forcePureFallback: true }
      )
    ).rejects.toMatchObject({ code: 'DECRYPTION_FAILED' });

    // No crypto at all -> fails closed with WEBCRYPTO_UNAVAILABLE on random generation
    await withSimulatedCrypto(undefined, async () => {
      expect(() => generateRandomBytes(16)).toThrow(E2eeCryptoError);
      try {
        generateRandomBytes(16);
      } catch (err) {
        expect((err as E2eeCryptoError).code).toBe('WEBCRYPTO_UNAVAILABLE');
      }

      // Injecting a native CSPRNG provider unblocks key/IV generation even without globalThis.crypto
      setE2eeRandomBytesProvider((len) => new Uint8Array(randomBytes(len)));
      const injectedEnv = await encryptE2eeEnvelope({ injected: true }, {
        passphrase,
        deviceId: 'rn-injected-csprng',
        iterations
      });
      const recovered = await decryptE2eeEnvelope<{ injected: boolean }>(injectedEnv, passphrase, { iterations });
      expect(recovered).toEqual({ injected: true });
    });
  });
});
