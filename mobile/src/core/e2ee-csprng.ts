import { setE2eeRandomBytesProvider } from '@fugue/client-core';

export interface MobileCryptoModuleLike {
  getRandomBytes?: (byteCount: number) => Uint8Array;
  getRandomValues?: (array: Uint8Array) => Uint8Array;
}

/**
 * Registers a native CSPRNG provider for `@fugue/client-core` E2EE and polyfills
 * `globalThis.crypto.getRandomValues` when running on runtimes (e.g. Hermes) without it.
 */
export function installMobileE2eeCsprng(
  cryptoMod: MobileCryptoModuleLike | null | undefined
): boolean {
  const hasGetRandomBytes = typeof cryptoMod?.getRandomBytes === 'function';
  const hasGetRandomValues = typeof cryptoMod?.getRandomValues === 'function';
  if (!cryptoMod || (!hasGetRandomBytes && !hasGetRandomValues)) {
    return false;
  }

  const fillRandomBytes = (length: number): Uint8Array => {
    if (length === 0) {
      return new Uint8Array(0);
    }
    if (hasGetRandomBytes) {
      return new Uint8Array(cryptoMod.getRandomBytes!(length));
    }
    const out = new Uint8Array(length);
    cryptoMod.getRandomValues!(out);
    return out;
  };

  const g = globalThis as unknown as { crypto?: Record<string, unknown> };
  const targetCrypto = g.crypto ?? (g.crypto = {});
  if (typeof targetCrypto.getRandomValues !== 'function') {
    targetCrypto.getRandomValues = <T extends ArrayBufferView>(array: T): T => {
      const view = new Uint8Array(array.buffer, array.byteOffset, array.byteLength);
      if (hasGetRandomValues) {
        cryptoMod.getRandomValues!(view);
        return array;
      }
      view.set(fillRandomBytes(array.byteLength));
      return array;
    };
  }

  setE2eeRandomBytesProvider(fillRandomBytes);
  return true;
}
