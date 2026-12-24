import type { StandaloneMobileSession } from '../core/mobile-types';
import { writeConversationArtifactsToDocs } from './storage-migration';
import type { MobileStoreInternals } from './types';

export const MAX_CACHED_CONVERSATION_DOCS = 50;

export interface DocumentStorageStats {
  conversationDocCount: number;
  totalBytes: number;
}

function isEvictionEligible(
  session: StandaloneMobileSession,
  activeSessionId: string
): boolean {
  return session.sessionId !== activeSessionId && !session.messages.some((m) => m.streaming);
}

/**
 * Selects cached conversation IDs that exceed the local `maxCached` LRU budget (`50`).
 * Always keeps `activeSessionId` and any currently streaming conversation.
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
  return sorted
    .slice(keepLimit)
    .filter((s) => isEvictionEligible(s, activeSessionId))
    .map((s) => s.sessionId);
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

function estimateSessionMemoryBytes(session: StandaloneMobileSession): number {
  try {
    return JSON.stringify({
      messages: session.messages,
      artifacts: session.artifacts,
      diffs: session.diffs,
      stateCard: session.stateCard,
      activePlan: session.activePlan
    }).length;
  } catch {
    return 0;
  }
}

async function flushAndVerifyMemoryEvictionCandidates(
  store: MobileStoreInternals,
  candidateIds: readonly string[],
  startEpoch: number
): Promise<{ releasedSet: Set<string>; freedBytes: number }> {
  const snapshotById = new Map<string, { session: StandaloneMobileSession; version: number }>();
  for (const s of store.snapshot.standaloneSessions) {
    if (candidateIds.includes(s.sessionId)) {
      snapshotById.set(s.sessionId, {
        session: s,
        version: store.conversationVersions.get(s.sessionId) ?? 0
      });
    }
  }

  for (const id of candidateIds) {
    if (store.authEpoch !== startEpoch) {
      return { releasedSet: new Set(), freedBytes: 0 };
    }
    const snapEntry = snapshotById.get(id);
    if (!snapEntry) continue;
    const { session, version } = snapEntry;
    if (store.dirtyConversationIds.has(id) && session.transcriptLoaded !== false) {
      try {
        await writeConversationArtifactsToDocs(store.documentStore, session);
        if (store.authEpoch !== startEpoch) {
          return { releasedSet: new Set(), freedBytes: 0 };
        }
        if ((store.conversationVersions.get(id) ?? 0) === version) {
          store.dirtyConversationIds.delete(id);
        }
      } catch {
        // Keep session dirty and resident in RAM if disk persistence failed.
      }
    }
  }

  if (store.authEpoch !== startEpoch) {
    return { releasedSet: new Set(), freedBytes: 0 };
  }

  const activeNow = store.snapshot.activeStandaloneSessionId;
  const releasedSet = new Set<string>();
  let freedBytes = 0;
  for (const live of store.snapshot.standaloneSessions) {
    const snapEntry = snapshotById.get(live.sessionId);
    if (!snapEntry) continue;
    const currentVersion = store.conversationVersions.get(live.sessionId) ?? 0;
    if (
      live.sessionId !== activeNow &&
      !live.messages.some((m) => m.streaming) &&
      !store.deletedConversationIds.has(live.sessionId) &&
      !store.dirtyConversationIds.has(live.sessionId) &&
      currentVersion === snapEntry.version
    ) {
      releasedSet.add(live.sessionId);
      freedBytes += estimateSessionMemoryBytes(live);
    }
  }
  return { releasedSet, freedBytes };
}

function stripSessionMemoryCache(session: StandaloneMobileSession): StandaloneMobileSession {
  return {
    ...session,
    messages: [],
    artifacts: [],
    diffs: undefined,
    stateCard: undefined,
    activePlan: undefined,
    transcriptLoaded: false,
    messageCount: session.messages.length > 0 ? session.messages.length : (session.messageCount ?? 0)
  };
}

/**
 * Releases stale non-active transcripts from RAM once exceeding `maxCached` (`50`),
 * preserving every conversation's documents intact on disk for lossless lazy reload.
 */
export async function evictStaleConversationDocs(
  store: MobileStoreInternals,
  maxCached: number = MAX_CACHED_CONVERSATION_DOCS
): Promise<string[]> {
  const startEpoch = store.authEpoch;
  const evictedIds = selectLruEvictedConversationIds(
    store.snapshot.standaloneSessions,
    store.snapshot.activeStandaloneSessionId,
    maxCached
  );
  if (evictedIds.length === 0) return [];

  const { releasedSet } = await flushAndVerifyMemoryEvictionCandidates(store, evictedIds, startEpoch);
  if (releasedSet.size === 0 || store.authEpoch !== startEpoch) return [];

  store.updateSnapshot(
    {
      standaloneSessions: store.snapshot.standaloneSessions.map((s) =>
        releasedSet.has(s.sessionId) ? stripSessionMemoryCache(s) : s
      )
    },
    false
  );
  return Array.from(releasedSet);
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

/**
 * Serialized on `persistChain`: flushes dirty inactive transcripts cleanly and releases RAM
 * caches while guarding `authEpoch` and per-conversation mutation versions against TOCTOU races.
 */
export async function clearStoreNonActiveDocumentCache(
  store: MobileStoreInternals
): Promise<{ evictedCount: number; freedBytes: number }> {
  const startEpoch = store.authEpoch;
  let result = { evictedCount: 0, freedBytes: 0 };

  const run = async (): Promise<void> => {
    if (store.authEpoch !== startEpoch) return;
    const activeId = store.snapshot.activeStandaloneSessionId;
    const victimIds = store.snapshot.standaloneSessions
      .filter((s) => s.transcriptLoaded !== false && isEvictionEligible(s, activeId))
      .map((s) => s.sessionId);
    if (victimIds.length === 0) return;

    const { releasedSet, freedBytes } = await flushAndVerifyMemoryEvictionCandidates(
      store,
      victimIds,
      startEpoch
    );
    if (releasedSet.size === 0 || store.authEpoch !== startEpoch) return;

    store.updateSnapshot(
      {
        standaloneSessions: store.snapshot.standaloneSessions.map((s) =>
          releasedSet.has(s.sessionId) ? stripSessionMemoryCache(s) : s
        )
      },
      false
    );
    result = { evictedCount: releasedSet.size, freedBytes };
  };

  const chained = store.persistChain.then(run, run);
  store.persistChain = chained.catch(() => undefined);
  await chained.catch(() => undefined);
  return result;
}
