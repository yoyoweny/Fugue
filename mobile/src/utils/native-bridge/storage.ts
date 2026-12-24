import { Linking } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import * as SecureStore from 'expo-secure-store';
import type { MobileStorageAdapter } from '../../core';

const SECURE_CHUNK_BYTE_LIMIT = 1800;

function utf8CodePointByteLength(cp: number): number {
  if (cp <= 0x7f) return 1;
  if (cp <= 0x7ff) return 2;
  if (cp <= 0xffff) return 3;
  return 4;
}

function measureUtf8ByteLength(str: string): number {
  if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(str).length;
  let bytes = 0;
  for (let i = 0; i < str.length; ) {
    const cp = str.codePointAt(i) ?? 0;
    bytes += utf8CodePointByteLength(cp);
    i += cp > 0xffff ? 2 : 1;
  }
  return bytes;
}

function splitIntoUtf8ByteChunks(value: string, maxBytes: number): string[] {
  const chunks: string[] = [];
  let start = 0;
  let chunkBytes = 0;
  for (let i = 0; i < value.length; ) {
    const cp = value.codePointAt(i) ?? 0;
    const charLen = cp > 0xffff ? 2 : 1;
    const cpBytes = utf8CodePointByteLength(cp);
    if (chunkBytes > 0 && chunkBytes + cpBytes > maxBytes) {
      chunks.push(value.slice(start, i));
      start = i;
      chunkBytes = 0;
    }
    chunkBytes += cpBytes;
    i += charLen;
  }
  if (start < value.length || chunks.length === 0) {
    chunks.push(value.slice(start));
  }
  return chunks;
}

function sanitizeSecureKey(key: string): string {
  return key.replace(/[^A-Za-z0-9._-]/g, '_');
}

/**
 * Hardware Keychain (iOS) / EncryptedSharedPreferences Keystore (Android) storage adapter
 * with per-key serialization and double-buffered atomic chunking so >2 KiB payloads never
 * race or corrupt adjacent chunks on interrupted writes.
 */
export function createSecureMobileStorageAdapter(): MobileStorageAdapter {
  const memoryFallback = new Map<string, string>();
  const keyLocks = new Map<string, Promise<unknown>>();

  const withKeyLock = <T>(baseKey: string, task: () => Promise<T>): Promise<T> => {
    const prev = keyLocks.get(baseKey) ?? Promise.resolve();
    const next = prev.then(task, task);
    const tail = next.then(() => undefined, () => undefined);
    keyLocks.set(baseKey, tail);
    void tail.finally(() => {
      if (keyLocks.get(baseKey) === tail) keyLocks.delete(baseKey);
    });
    return next;
  };

  const readChunkRange = async (prefix: string, count: number): Promise<string | null> => {
    if (!Number.isFinite(count) || count <= 0) return null;
    const parts: string[] = [];
    for (let i = 0; i < count; i += 1) {
      const part = await SecureStore.getItemAsync(`${prefix}${i}`);
      if (part === null) return null;
      parts.push(part);
    }
    return parts.join('');
  };

  const deleteChunkRange = async (prefix: string, count: number): Promise<void> => {
    if (!Number.isFinite(count) || count <= 0) return;
    for (let i = 0; i < count; i += 1) {
      await SecureStore.deleteItemAsync(`${prefix}${i}`).catch(() => undefined);
    }
  };

  const readGenMeta = async (baseKey: string): Promise<{ g: 0 | 1; n: number } | null> => {
    const raw = await SecureStore.getItemAsync(`${baseKey}__gmeta`);
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw) as { g?: unknown; n?: unknown };
      if ((parsed.g === 0 || parsed.g === 1) && typeof parsed.n === 'number' && parsed.n > 0) {
        return { g: parsed.g, n: Math.floor(parsed.n) };
      }
    } catch {
      // Ignore malformed generation header and check legacy fallback.
    }
    return null;
  };

  const cleanupLegacyAndOldGen = async (
    baseKey: string,
    keepGen?: 0 | 1
  ): Promise<void> => {
    const legacyMeta = await SecureStore.getItemAsync(`${baseKey}__chunks`).catch(() => null);
    if (legacyMeta) {
      const legacyCount = Number.parseInt(legacyMeta, 10);
      await deleteChunkRange(`${baseKey}__c`, legacyCount);
      await SecureStore.deleteItemAsync(`${baseKey}__chunks`).catch(() => undefined);
    }
    const gens: Array<0 | 1> = keepGen === 0 ? [1] : keepGen === 1 ? [0] : [0, 1];
    for (const g of gens) {
      let i = 0;
      while (i < 256) {
        const val = await SecureStore.getItemAsync(`${baseKey}__g${g}_c${i}`).catch(() => null);
        if (val === null) break;
        await SecureStore.deleteItemAsync(`${baseKey}__g${g}_c${i}`).catch(() => undefined);
        i += 1;
      }
    }
  };

  return {
    getItem(rawKey: string): Promise<string | null> {
      const baseKey = sanitizeSecureKey(rawKey);
      return withKeyLock(baseKey, async () => {
        try {
          const genMeta = await readGenMeta(baseKey);
          if (genMeta) {
            const assembled = await readChunkRange(`${baseKey}__g${genMeta.g}_c`, genMeta.n);
            if (assembled !== null) return assembled;
          }
          const legacyMeta = await SecureStore.getItemAsync(`${baseKey}__chunks`);
          if (legacyMeta) {
            const legacyCount = Number.parseInt(legacyMeta, 10);
            const legacyVal = await readChunkRange(`${baseKey}__c`, legacyCount);
            if (legacyVal !== null) return legacyVal;
          }
          const single = await SecureStore.getItemAsync(baseKey);
          return single ?? memoryFallback.get(rawKey) ?? null;
        } catch {
          return memoryFallback.get(rawKey) ?? null;
        }
      });
    },

    setItem(rawKey: string, value: string): Promise<void> {
      memoryFallback.set(rawKey, value);
      const baseKey = sanitizeSecureKey(rawKey);
      return withKeyLock(baseKey, async () => {
        try {
          if (measureUtf8ByteLength(value) <= SECURE_CHUNK_BYTE_LIMIT) {
            await SecureStore.setItemAsync(baseKey, value);
            await SecureStore.deleteItemAsync(`${baseKey}__gmeta`).catch(() => undefined);
            await cleanupLegacyAndOldGen(baseKey);
            return;
          }
          const chunks = splitIntoUtf8ByteChunks(value, SECURE_CHUNK_BYTE_LIMIT);
          const prevMeta = await readGenMeta(baseKey);
          const nextGen: 0 | 1 = prevMeta?.g === 0 ? 1 : 0;
          for (let i = 0; i < chunks.length; i += 1) {
            await SecureStore.setItemAsync(`${baseKey}__g${nextGen}_c${i}`, chunks[i]!);
          }
          await SecureStore.setItemAsync(
            `${baseKey}__gmeta`,
            JSON.stringify({ v: 2, g: nextGen, n: chunks.length })
          );
          await SecureStore.deleteItemAsync(baseKey).catch(() => undefined);
          await cleanupLegacyAndOldGen(baseKey, nextGen);
        } catch {
          // Keep in-memory copy if running in simulator or web preview without SecureStore entitlement.
        }
      });
    },

    removeItem(rawKey: string): Promise<void> {
      memoryFallback.delete(rawKey);
      const baseKey = sanitizeSecureKey(rawKey);
      return withKeyLock(baseKey, async () => {
        try {
          await SecureStore.deleteItemAsync(`${baseKey}__gmeta`).catch(() => undefined);
          await cleanupLegacyAndOldGen(baseKey);
          await SecureStore.deleteItemAsync(baseKey).catch(() => undefined);
        } catch {
          // Ignore cleanup errors.
        }
      });
    }
  };
}

/**
 * Silent native system clipboard write via `expo-clipboard` (§6.2, §6.5, §9.1).
 * Never triggers system share sheets (`Share.share`).
 */
export async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    await Clipboard.setStringAsync(text);
    return true;
  } catch {
    return false;
  }
}

/**
 * Reads plaintext string from native system clipboard via `expo-clipboard`.
 */
export async function readTextFromClipboard(): Promise<string> {
  try {
    const content = await Clipboard.getStringAsync();
    return typeof content === 'string' ? content : '';
  } catch {
    return '';
  }
}

export async function openSystemAppSettings(): Promise<boolean> {
  try {
    await Linking.openSettings();
    return true;
  } catch {
    return false;
  }
}
