import type { StandaloneMobileSession } from '../core/mobile-types';
import { conversationDirPath, encodeSafeConversationSegment } from './storage-migration';
import type { MobileStoreInternals } from './types';

export const MAX_CACHED_CONVERSATION_DOCS = 50;

export interface DocumentStorageStats {
  conversationDocCount: number;
  totalBytes: number;
}

/**
 * Selects cached conversation IDs that exceed the local `maxCached` LRU budget (`50`).
 * Always keeps `activeSessionId` and any currently dirty/streaming conversation.
 */
export function selectLruEvictedConversationIds(
  sessions: readonly StandaloneMobileSession[],
  activeSessionId: string,
  maxCached: number = MAX_CACHED_CONVERSATION_DOCS
): string[] {
  const cached = sessions.filter((s) => s.transcriptLoaded !== false);
  if (cached.length <= maxCached) return [];

  const sorted = [...cached].sort((a, b) => {
    if (a.sessionId === activeSessionId) return -1;
    if (b.sessionId === activeSessionId) return 1;
    return b.updatedAt - a.updatedAt;
  });

  const keepLimit = Math.max(1, maxCached);
  return sorted.slice(keepLimit).map((s) => s.sessionId);
}

/**
 * Formats byte sizes cleanly (`B` / `KB` / `MB`) for Settings storage summaries.
 */
export function formatByteSizeCompact(bytes: number): string {
  const safe = Math.max(0, Math.round(bytes));
  if (safe < 1024) return `${safe} B`;
  if (safe < 1024 * 1024) return `${(safe / 1024).toFixed(1)} KB`;
  return `${(safe / (1024 * 1024)).toFixed(1)} MB`;
}

export async function evictStaleConversationDocs(
  store: MobileStoreInternals,
  maxCached: number = MAX_CACHED_CONVERSATION_DOCS
): Promise<string[]> {
  const evictedIds = selectLruEvictedConversationIds(
    store.snapshot.standaloneSessions,
    store.snapshot.activeStandaloneSessionId,
    maxCached
  );
  if (evictedIds.length === 0) return [];

  await Promise.all(
    evictedIds.map((id) =>
      store.documentStore.deletePath(conversationDirPath(id)).catch(() => undefined)
    )
  );

  const evictedSet = new Set(evictedIds);
  store.updateSnapshot(
    {
      standaloneSessions: store.snapshot.standaloneSessions.map((s) =>
        evictedSet.has(s.sessionId)
          ? {
              ...s,
              messages: [],
              artifacts: [],
              diffs: [],
              transcriptLoaded: false,
              messageCount: s.messageCount ?? s.messages.length
            }
          : s
      )
    },
    false
  );
  return evictedIds;
}

export async function getStoreDocumentCacheStats(
  store: MobileStoreInternals
): Promise<DocumentStorageStats> {
  if (typeof store.documentStore.getStorageStats === 'function') {
    return store.documentStore.getStorageStats();
  }
  const cachedCount = store.snapshot.standaloneSessions.filter(
    (s) => s.transcriptLoaded !== false
  ).length;
  return { conversationDocCount: cachedCount, totalBytes: 0 };
}

export async function clearStoreNonActiveDocumentCache(
  store: MobileStoreInternals
): Promise<{ evictedCount: number; freedBytes: number }> {
  const activeId = store.snapshot.activeStandaloneSessionId;
  const keepSegment = encodeSafeConversationSegment(activeId);
  let result = { evictedCount: 0, freedBytes: 0 };
  if (typeof store.documentStore.clearConversationCaches === 'function') {
    result = await store.documentStore.clearConversationCaches([keepSegment]);
  } else {
    const victims = store.snapshot.standaloneSessions
      .filter((s) => s.sessionId !== activeId && s.transcriptLoaded !== false)
      .map((s) => s.sessionId);
    await Promise.all(
      victims.map((id) =>
        store.documentStore.deletePath(conversationDirPath(id)).catch(() => undefined)
      )
    );
    result = { evictedCount: victims.length, freedBytes: 0 };
  }

  store.updateSnapshot({
    standaloneSessions: store.snapshot.standaloneSessions.map((s) =>
      s.sessionId === activeId
        ? s
        : {
            ...s,
            messages: [],
            artifacts: [],
            diffs: [],
            transcriptLoaded: false,
            messageCount: s.messageCount ?? s.messages.length
          }
    )
  });
  return result;
}
