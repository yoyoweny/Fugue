import { statSync } from 'node:fs';
import type { DatabaseSync } from 'node:sqlite';
import { asNumber, asString, type SqliteContext, type SqlRow } from './sqlite-helpers.js';

export interface CompactSyncEventsOptions {
  now?: number;
  retentionWindowMs?: number;
  retainRecentPerConversation?: number;
  minEventsThreshold?: number;
  incrementalVacuumPages?: number;
}

export interface CompactSyncEventsResult {
  userId: string;
  deletedEvents: number;
  deletedByTombstone: number;
  deletedByRetention: number;
  preservedTombstoneEvents: number;
  remainingEvents: number;
  latestSeq: number;
  vacuumed: boolean;
}

export interface CloudStorageStats {
  storageBytes: number;
  dbBytes: number;
  walBytes: number;
  pageSize: number;
  pageCount: number;
  freelistPages: number;
  autoVacuumMode: number;
}

const DEFAULT_RETENTION_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;
const DEFAULT_RETAIN_RECENT_PER_CONV = 50;
const DEFAULT_VACUUM_PAGES = 200;

export function readPragmaInt(
  db: DatabaseSync,
  pragma: string,
  column: string
): number {
  const row = db.prepare(`PRAGMA ${pragma}`).get() as SqlRow | undefined;
  const raw = row?.[column];
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return raw;
  }
  if (typeof raw === 'bigint') {
    return Number(raw);
  }
  return 0;
}

function safeFileSize(filePath: string): number {
  try {
    return statSync(filePath).size;
  } catch {
    return 0;
  }
}

function extractConversationIdFromSyncItem(
  itemKind: string,
  itemKey: string
): string | null {
  if (itemKind === 'conversation_meta') {
    return itemKey || null;
  }
  if (itemKind === 'conversation_state' && itemKey.startsWith('card:')) {
    return itemKey.slice('card:'.length) || null;
  }
  if (itemKind === 'conversation_plan' && itemKey.startsWith('plan:')) {
    return itemKey.slice('plan:'.length) || null;
  }
  return null;
}

/**
 * Reports SQLite file/WAL and page metrics without exposing filesystem paths.
 */
export function readSqliteStorageStats(
  db: DatabaseSync,
  dbPath: string
): CloudStorageStats {
  const pageSize = readPragmaInt(db, 'page_size', 'page_size');
  const pageCount = readPragmaInt(db, 'page_count', 'page_count');
  const freelistPages = readPragmaInt(db, 'freelist_count', 'freelist_count');
  const autoVacuumMode = readPragmaInt(db, 'auto_vacuum', 'auto_vacuum');

  if (dbPath === ':memory:') {
    const memBytes = pageSize * pageCount;
    return {
      storageBytes: memBytes,
      dbBytes: memBytes,
      walBytes: 0,
      pageSize,
      pageCount,
      freelistPages,
      autoVacuumMode
    };
  }

  const statDb = safeFileSize(dbPath);
  const dbBytes = statDb > 0 ? statDb : pageSize * pageCount;
  const walBytes = safeFileSize(`${dbPath}-wal`);
  const shmBytes = safeFileSize(`${dbPath}-shm`);

  return {
    storageBytes: dbBytes + walBytes + shmBytes,
    dbBytes,
    walBytes,
    pageSize,
    pageCount,
    freelistPages,
    autoVacuumMode
  };
}

/**
 * Runs an idempotent, transaction-safe delta event compaction for a user while strictly preserving
 * `user_sync_cursors.latest_seq`, `sync_items` tombstones, and `conversation.deleted` events.
 */
export function compactUserSyncEventsInStore(
  ctx: SqliteContext,
  userId: string,
  options: CompactSyncEventsOptions = {}
): CompactSyncEventsResult {
  const now = options.now ?? Date.now();
  const retentionWindowMs = Math.max(
    0,
    options.retentionWindowMs ?? DEFAULT_RETENTION_WINDOW_MS
  );
  const retainRecentPerConversation = Math.max(
    0,
    Math.floor(
      options.retainRecentPerConversation ?? DEFAULT_RETAIN_RECENT_PER_CONV
    )
  );
  const minEventsThreshold = Math.max(
    0,
    Math.floor(options.minEventsThreshold ?? 0)
  );
  const incrementalVacuumPages = Math.max(
    0,
    Math.floor(options.incrementalVacuumPages ?? DEFAULT_VACUUM_PAGES)
  );

  const summary = ctx.withTransaction(() => {
    let deletedByTombstone = 0;
    let deletedByRetention = 0;

    // 1) Collect per-conversation tombstone seqs from both deleted events and deleted sync items.
    const tombstoneSeqByConv = new Map<string, number>();
    const deletedEventConvs = ctx.db
      .prepare(
        `SELECT conversation_id, MAX(seq) AS max_seq
         FROM sync_events
         WHERE user_id = ? AND event_type = 'conversation.deleted'
         GROUP BY conversation_id`
      )
      .all(userId) as SqlRow[];
    for (const row of deletedEventConvs) {
      const convId = asString(row.conversation_id, 'conversation_id');
      const maxSeq = asNumber(row.max_seq, 'max_seq');
      tombstoneSeqByConv.set(convId, Math.max(tombstoneSeqByConv.get(convId) ?? 0, maxSeq));
    }

    const deletedItemConvs = ctx.db
      .prepare(
        `SELECT item_kind, item_key, seq
         FROM sync_items
         WHERE user_id = ? AND deleted = 1
           AND item_kind IN ('conversation_meta', 'conversation_state', 'conversation_plan')`
      )
      .all(userId) as SqlRow[];
    for (const row of deletedItemConvs) {
      const convId = extractConversationIdFromSyncItem(
        asString(row.item_kind, 'item_kind'),
        asString(row.item_key, 'item_key')
      );
      if (!convId) continue;
      const seq = asNumber(row.seq, 'seq');
      tombstoneSeqByConv.set(convId, Math.max(tombstoneSeqByConv.get(convId) ?? 0, seq));
    }

    const deletePreTombstoneStmt = ctx.db.prepare(
      `DELETE FROM sync_events
       WHERE user_id = ? AND conversation_id = ? AND event_type != 'conversation.deleted' AND seq < ?`
    );
    for (const [convId, tombstoneSeq] of tombstoneSeqByConv.entries()) {
      const info = deletePreTombstoneStmt.run(userId, convId, tombstoneSeq);
      deletedByTombstone += Number(info.changes);
    }

    // 2) Compact stale non-tombstone events on live conversations covered by a newer LWW snapshot.
    const nonTombstoneRow = ctx.db
      .prepare(
        `SELECT COUNT(*) AS cnt FROM sync_events
         WHERE user_id = ? AND event_type != 'conversation.deleted'`
      )
      .get(userId) as SqlRow;
    const remainingNonTombstone = asNumber(nonTombstoneRow.cnt, 'cnt');

    if (remainingNonTombstone > minEventsThreshold) {
      const cutoffTs = now - retentionWindowMs;
      const snapshotSeqByConv = new Map<string, number>();
      const snapshotRows = ctx.db
        .prepare(
          `SELECT item_kind, item_key, seq
           FROM sync_items
           WHERE user_id = ? AND deleted = 0
             AND item_kind IN ('conversation_meta', 'conversation_state', 'conversation_plan')`
        )
        .all(userId) as SqlRow[];
      for (const row of snapshotRows) {
        const convId = extractConversationIdFromSyncItem(
          asString(row.item_kind, 'item_kind'),
          asString(row.item_key, 'item_key')
        );
        if (!convId) continue;
        const seq = asNumber(row.seq, 'seq');
        snapshotSeqByConv.set(convId, Math.max(snapshotSeqByConv.get(convId) ?? 0, seq));
      }

      const listConvEventsStmt = ctx.db.prepare(
        `SELECT event_id, calibrated_ts_ms, seq
         FROM sync_events
         WHERE user_id = ? AND conversation_id = ? AND event_type != 'conversation.deleted'
         ORDER BY seq DESC`
      );
      const deleteEventStmt = ctx.db.prepare(
        'DELETE FROM sync_events WHERE user_id = ? AND event_id = ?'
      );

      for (const [convId, snapshotSeq] of snapshotSeqByConv.entries()) {
        const events = listConvEventsStmt.all(userId, convId) as SqlRow[];
        for (const row of events.slice(retainRecentPerConversation)) {
          const calibratedTsMs = asNumber(row.calibrated_ts_ms, 'calibrated_ts_ms');
          const seq = asNumber(row.seq, 'seq');
          if (calibratedTsMs < cutoffTs && seq < snapshotSeq) {
            const eventId = asString(row.event_id, 'event_id');
            const info = deleteEventStmt.run(userId, eventId);
            deletedByRetention += Number(info.changes);
          }
        }
      }
    }

    const tombstoneCountRow = ctx.db
      .prepare(
        `SELECT COUNT(*) AS cnt FROM sync_events
         WHERE user_id = ? AND event_type = 'conversation.deleted'`
      )
      .get(userId) as SqlRow;
    const totalCountRow = ctx.db
      .prepare('SELECT COUNT(*) AS cnt FROM sync_events WHERE user_id = ?')
      .get(userId) as SqlRow;
    const cursorRow = ctx.db
      .prepare('SELECT latest_seq FROM user_sync_cursors WHERE user_id = ?')
      .get(userId) as SqlRow | undefined;

    return {
      userId,
      deletedEvents: deletedByTombstone + deletedByRetention,
      deletedByTombstone,
      deletedByRetention,
      preservedTombstoneEvents: asNumber(tombstoneCountRow.cnt, 'cnt'),
      remainingEvents: asNumber(totalCountRow.cnt, 'cnt'),
      latestSeq: cursorRow ? asNumber(cursorRow.latest_seq, 'latest_seq') : 0,
      vacuumed: false
    };
  });

  if (summary.deletedEvents > 0 && incrementalVacuumPages > 0) {
    const clampedPages = Math.min(10_000, incrementalVacuumPages);
    ctx.db.exec(`PRAGMA incremental_vacuum(${clampedPages});`);
    summary.vacuumed = true;
  }

  return summary;
}

/**
 * Runs compaction across all users with sync events and vacuums freed pages once.
 */
export function compactAllUsersSyncEventsInStore(
  ctx: SqliteContext,
  options: CompactSyncEventsOptions = {}
): CompactSyncEventsResult[] {
  const userRows = ctx.db
    .prepare('SELECT DISTINCT user_id FROM sync_events')
    .all() as SqlRow[];
  const incrementalVacuumPages = Math.max(
    0,
    Math.floor(options.incrementalVacuumPages ?? DEFAULT_VACUUM_PAGES)
  );
  const results: CompactSyncEventsResult[] = [];
  let totalDeleted = 0;

  for (const row of userRows) {
    const userId = asString(row.user_id, 'user_id');
    const res = compactUserSyncEventsInStore(ctx, userId, {
      ...options,
      incrementalVacuumPages: 0
    });
    totalDeleted += res.deletedEvents;
    results.push(res);
  }

  if (totalDeleted > 0 && incrementalVacuumPages > 0) {
    const clampedPages = Math.min(10_000, incrementalVacuumPages);
    ctx.db.exec(`PRAGMA incremental_vacuum(${clampedPages});`);
    for (const res of results) {
      if (res.deletedEvents > 0) {
        res.vacuumed = true;
      }
    }
  }

  return results;
}
