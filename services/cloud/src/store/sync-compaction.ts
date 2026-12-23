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

    // Never truncate live conversations' transcript events (message.user / message.assistant_result).
    // Only compact historical pre-tombstone events belonging to permanently deleted conversations
    // past retentionWindowMs while keeping `conversation.deleted` tombstones and `sync_items` intact.
    const nonTombstoneRow = ctx.db
      .prepare(
        `SELECT COUNT(*) AS cnt FROM sync_events
         WHERE user_id = ? AND event_type != 'conversation.deleted'`
      )
      .get(userId) as SqlRow;
    const remainingNonTombstone = asNumber(nonTombstoneRow.cnt, 'cnt');

    if (remainingNonTombstone > minEventsThreshold) {
      const cutoffTs = now - retentionWindowMs;
      const tombstoneByConv = new Map<string, { maxSeq: number; maxTsMs: number }>();
      const mergeTombstone = (convId: string, seq: number, tsMs: number) => {
        if (!convId) return;
        const prev = tombstoneByConv.get(convId);
        if (!prev) {
          tombstoneByConv.set(convId, { maxSeq: seq, maxTsMs: tsMs });
        } else {
          tombstoneByConv.set(convId, {
            maxSeq: Math.max(prev.maxSeq, seq),
            maxTsMs: Math.max(prev.maxTsMs, tsMs)
          });
        }
      };

      const deletedEventConvs = ctx.db
        .prepare(
          `SELECT conversation_id, MAX(seq) AS max_seq, MAX(calibrated_ts_ms) AS max_ts_ms
           FROM sync_events
           WHERE user_id = ? AND event_type = 'conversation.deleted'
           GROUP BY conversation_id`
        )
        .all(userId) as SqlRow[];
      for (const row of deletedEventConvs) {
        mergeTombstone(
          asString(row.conversation_id, 'conversation_id'),
          asNumber(row.max_seq, 'max_seq'),
          asNumber(row.max_ts_ms, 'max_ts_ms')
        );
      }

      const deletedMetaConvs = ctx.db
        .prepare(
          `SELECT item_key, seq, calibrated_ts_ms
           FROM sync_items
           WHERE user_id = ? AND item_kind = 'conversation_meta' AND deleted = 1`
        )
        .all(userId) as SqlRow[];
      for (const row of deletedMetaConvs) {
        mergeTombstone(
          asString(row.item_key, 'item_key'),
          asNumber(row.seq, 'seq'),
          asNumber(row.calibrated_ts_ms, 'calibrated_ts_ms')
        );
      }

      // Guard against resurrecting/recreated conversations whose live conversation_meta outranks tombstone seq.
      const liveMetaRows = ctx.db
        .prepare(
          `SELECT item_key, seq
           FROM sync_items
           WHERE user_id = ? AND item_kind = 'conversation_meta' AND deleted = 0`
        )
        .all(userId) as SqlRow[];
      for (const row of liveMetaRows) {
        const convId = asString(row.item_key, 'item_key');
        const liveSeq = asNumber(row.seq, 'seq');
        const tomb = tombstoneByConv.get(convId);
        if (tomb && liveSeq > tomb.maxSeq) {
          tombstoneByConv.delete(convId);
        }
      }

      const deletePreTombstoneStmt = ctx.db.prepare(
        `DELETE FROM sync_events
         WHERE user_id = ? AND conversation_id = ? AND event_type != 'conversation.deleted' AND seq < ?`
      );
      for (const [convId, tomb] of tombstoneByConv.entries()) {
        if (tomb.maxTsMs < cutoffTs) {
          const info = deletePreTombstoneStmt.run(userId, convId, tomb.maxSeq);
          deletedByTombstone += Number(info.changes);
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
      deletedEvents: deletedByTombstone,
      deletedByTombstone,
      deletedByRetention: 0,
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
