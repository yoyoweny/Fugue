import { Linking } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import * as SecureStore from 'expo-secure-store';
import type { MobileStorageAdapter } from '../../core';

const SECURE_CHUNK_SIZE = 1800;

function sanitizeSecureKey(key: string): string {
  return key.replace(/[^A-Za-z0-9._-]/g, '_');
}

/**
 * Hardware Keychain (iOS) / EncryptedSharedPreferences Keystore (Android) storage adapter
 * with automatic 1,800-byte chunking so multi-session state never hits SecureStore's 2 KiB single-entry cap.
 */
export function createSecureMobileStorageAdapter(): MobileStorageAdapter {
  const memoryFallback = new Map<string, string>();

  return {
    async getItem(rawKey: string): Promise<string | null> {
      const baseKey = sanitizeSecureKey(rawKey);
      try {
        const meta = await SecureStore.getItemAsync(`${baseKey}__chunks`);
        if (meta) {
          const count = Number.parseInt(meta, 10);
          if (Number.isFinite(count) && count > 0) {
            const parts: string[] = [];
            for (let i = 0; i < count; i += 1) {
              const part = await SecureStore.getItemAsync(`${baseKey}__c${i}`);
              if (part === null) return memoryFallback.get(rawKey) ?? null;
              parts.push(part);
            }
            return parts.join('');
          }
        }
        const single = await SecureStore.getItemAsync(baseKey);
        return single ?? memoryFallback.get(rawKey) ?? null;
      } catch {
        return memoryFallback.get(rawKey) ?? null;
      }
    },

    async setItem(rawKey: string, value: string): Promise<void> {
      memoryFallback.set(rawKey, value);
      const baseKey = sanitizeSecureKey(rawKey);
      try {
        if (value.length <= SECURE_CHUNK_SIZE) {
          await SecureStore.setItemAsync(baseKey, value);
          await SecureStore.deleteItemAsync(`${baseKey}__chunks`);
          return;
        }
        const chunks: string[] = [];
        for (let offset = 0; offset < value.length; offset += SECURE_CHUNK_SIZE) {
          chunks.push(value.slice(offset, offset + SECURE_CHUNK_SIZE));
        }
        for (let i = 0; i < chunks.length; i += 1) {
          const chunk = chunks[i];
          if (chunk !== undefined) {
            await SecureStore.setItemAsync(`${baseKey}__c${i}`, chunk);
          }
        }
        await SecureStore.setItemAsync(`${baseKey}__chunks`, String(chunks.length));
        await SecureStore.deleteItemAsync(baseKey);
      } catch {
        // Keep in-memory copy if running in simulator or web preview without SecureStore entitlement.
      }
    },

    async removeItem(rawKey: string): Promise<void> {
      memoryFallback.delete(rawKey);
      const baseKey = sanitizeSecureKey(rawKey);
      try {
        const meta = await SecureStore.getItemAsync(`${baseKey}__chunks`);
        if (meta) {
          const count = Number.parseInt(meta, 10);
          for (let i = 0; i < count; i += 1) {
            await SecureStore.deleteItemAsync(`${baseKey}__c${i}`);
          }
          await SecureStore.deleteItemAsync(`${baseKey}__chunks`);
        }
        await SecureStore.deleteItemAsync(baseKey);
      } catch {
        // Ignore cleanup errors.
      }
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
