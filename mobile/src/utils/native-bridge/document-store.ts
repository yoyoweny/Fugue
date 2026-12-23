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
    },

    async getStorageStats(): Promise<{ conversationDocCount: number; totalBytes: number }> {
      const root = resolveRootUri();
      if (!root) return { conversationDocCount: 0, totalBytes: 0 };
      try {
        let totalBytes = 0;
        let conversationDocCount = 0;

        const convRoot = `${root}conversations/`;
        const rootInfo = await FileSystem.getInfoAsync(convRoot);
        if (rootInfo.exists && rootInfo.isDirectory) {
          const segments = await FileSystem.readDirectoryAsync(convRoot);
          conversationDocCount = segments.length;
          for (const seg of segments) {
            const dirUri = `${convRoot}${seg}/`;
            const files = await FileSystem.readDirectoryAsync(dirUri).catch(() => [] as string[]);
            const infos = await Promise.all(
              files.map((f) => FileSystem.getInfoAsync(`${dirUri}${f}`).catch(() => null))
            );
            for (const info of infos) {
              if (info && info.exists && !info.isDirectory && typeof info.size === 'number') {
                totalBytes += info.size;
              }
            }
          }
        }

        const indexRoot = `${root}index/`;
        const indexInfo = await FileSystem.getInfoAsync(indexRoot);
        if (indexInfo.exists && indexInfo.isDirectory) {
          const idxFiles = await FileSystem.readDirectoryAsync(indexRoot).catch(() => [] as string[]);
          const idxInfos = await Promise.all(
            idxFiles.map((f) => FileSystem.getInfoAsync(`${indexRoot}${f}`).catch(() => null))
          );
          for (const info of idxInfos) {
            if (info && info.exists && !info.isDirectory && typeof info.size === 'number') {
              totalBytes += info.size;
            }
          }
        }
        return { conversationDocCount, totalBytes };
      } catch {
        return { conversationDocCount: 0, totalBytes: 0 };
      }
    },

    async clearConversationCaches(
      keepSegments: readonly string[] = []
    ): Promise<{ evictedCount: number; freedBytes: number }> {
      const root = resolveRootUri();
      if (!root) return { evictedCount: 0, freedBytes: 0 };
      const keepSet = new Set(keepSegments);
      let evictedCount = 0;
      let freedBytes = 0;
      try {
        const convRoot = `${root}conversations/`;
        const rootInfo = await FileSystem.getInfoAsync(convRoot);
        if (!rootInfo.exists || !rootInfo.isDirectory) {
          return { evictedCount: 0, freedBytes: 0 };
        }
        const segments = await FileSystem.readDirectoryAsync(convRoot);
        for (const seg of segments) {
          if (keepSet.has(seg)) continue;
          const dirUri = `${convRoot}${seg}/`;
          const files = await FileSystem.readDirectoryAsync(dirUri).catch(() => [] as string[]);
          const infos = await Promise.all(
            files.map((f) => FileSystem.getInfoAsync(`${dirUri}${f}`).catch(() => null))
          );
          for (const info of infos) {
            if (info && info.exists && !info.isDirectory && typeof info.size === 'number') {
              freedBytes += info.size;
            }
          }
          await FileSystem.deleteAsync(dirUri, { idempotent: true }).catch(() => undefined);
          evictedCount += 1;
        }
      } catch {
        // Ignore transient FS errors.
      }
      return { evictedCount, freedBytes };
    }
  };
}
