import * as FileSystem from 'expo-file-system';
import type { MobileDocumentStore } from '../../store/types';

const STORE_SUBDIR = 'fugue-store-v1';

function normalizeRelativePath(rawPath: string): string {
  const clean = rawPath.replace(/^\/+/, '').trim();
  if (!clean || clean.includes('..') || clean.includes('\\') || /[\0-\x1f\x7f]/.test(clean)) {
    throw new Error(`Unsafe document store path: ${rawPath}`);
  }
  return clean;
}

function resolveRootUri(): string | null {
  const base = FileSystem.documentDirectory;
  if (!base) return null;
  return base.endsWith('/') ? `${base}${STORE_SUBDIR}/` : `${base}/${STORE_SUBDIR}/`;
}

async function ensureDirForFile(fileUri: string): Promise<void> {
  const lastSlash = fileUri.lastIndexOf('/');
  if (lastSlash <= 0) return;
  const dirUri = fileUri.slice(0, lastSlash);
  await FileSystem.makeDirectoryAsync(dirUri, { intermediates: true });
}

/**
 * Per-conversation & index document store backed by `expo-file-system`, keeping
 * `expo-secure-store` free of >2 KiB transcript/StateCard payloads on iOS/Android.
 */
export function createFileSystemDocumentStore(): MobileDocumentStore {
  return {
    async readJson<T>(relativePath: string): Promise<T | null> {
      const root = resolveRootUri();
      if (!root) return null;
      const clean = normalizeRelativePath(relativePath);
      const uri = `${root}${clean}`;
      try {
        const info = await FileSystem.getInfoAsync(uri);
        if (!info.exists || info.isDirectory) return null;
        const raw = await FileSystem.readAsStringAsync(uri, {
          encoding: FileSystem.EncodingType.UTF8
        });
        if (!raw) return null;
        return JSON.parse(raw) as T;
      } catch {
        return null;
      }
    },

    async writeJson(relativePath: string, value: unknown): Promise<void> {
      const root = resolveRootUri();
      if (!root) return;
      const clean = normalizeRelativePath(relativePath);
      const uri = `${root}${clean}`;
      await ensureDirForFile(uri);
      const serialized = JSON.stringify(value);
      const tempUri = `${uri}.tmp`;
      try {
        await FileSystem.writeAsStringAsync(tempUri, serialized, {
          encoding: FileSystem.EncodingType.UTF8
        });
        await FileSystem.moveAsync({ from: tempUri, to: uri });
      } catch {
        await FileSystem.writeAsStringAsync(uri, serialized, {
          encoding: FileSystem.EncodingType.UTF8
        });
      }
    },

    async deletePath(relativePath: string): Promise<void> {
      const root = resolveRootUri();
      if (!root) return;
      const clean = normalizeRelativePath(relativePath);
      await FileSystem.deleteAsync(`${root}${clean}`, { idempotent: true }).catch(() => undefined);
    },

    async clearAll(): Promise<void> {
      const root = resolveRootUri();
      if (!root) return;
      await FileSystem.deleteAsync(root, { idempotent: true }).catch(() => undefined);
    }
  };
}
