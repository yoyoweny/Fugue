import {
  ALL_CLOUD_SYNC_DOMAINS,
  type CloudDeltaPullResponse,
  type CloudDeltaPushEventAck,
  type CloudDeltaPushItemAck,
  type CloudDeltaPushRequest,
  type CloudDeltaPushResponse,
  type CloudSyncDomain,
  type CloudSyncEventRecord,
  type CloudSyncItemRecord,
  type CloudSyncPullResponse,
  type CloudSyncPushRequest,
  type CloudSyncPushResponse,
  type E2eeEncryptedEnvelope
} from '@fugue/protocol';
import {
  asNumber,
  asString,
  assertValidSyncEventType,
  assertValidSyncItemKind,
  toEnvelope,
  toSyncEventRecord,
  toSyncItemRecord,
  type SqliteContext,
  type SqlRow
} from './sqlite-helpers.js';

export class SyncRepo {
  private readonly ctx: SqliteContext;

  constructor(ctx: SqliteContext) {
    this.ctx = ctx;
  }

  pullSyncEnvelopes(
    userId: string,
    domains?: readonly CloudSyncDomain[]
  ): CloudSyncPullResponse {
    const targetDomains =
      domains && domains.length > 0 ? domains : ALL_CLOUD_SYNC_DOMAINS;
    const placeholders = targetDomains.map(() => '?').join(', ');
    const params: string[] = [userId, ...targetDomains];
    const rows = this.ctx.db
      .prepare(
        `SELECT domain, version, kdf_salt_b64, iv_b64, ciphertext_b64, auth_tag_b64, key_fingerprint, revision, updated_at, updated_by_device_id
         FROM sync_envelopes
         WHERE user_id = ? AND domain IN (${placeholders})`
      )
      .all(...params) as SqlRow[];

    const items: Partial<Record<CloudSyncDomain, E2eeEncryptedEnvelope>> = {};
    for (const row of rows) {
      const domain = asString(row.domain, 'domain') as CloudSyncDomain;
      items[domain] = toEnvelope(row);
    }
    return { items };
  }

  pushSyncEnvelope(
    userId: string,
    request: CloudSyncPushRequest,
    now: number
  ): CloudSyncPushResponse & { storedEnvelope?: E2eeEncryptedEnvelope } {
    return this.ctx.withTransaction(() => {
      const existingRow = this.ctx.db
        .prepare(
          `SELECT domain, version, kdf_salt_b64, iv_b64, ciphertext_b64, auth_tag_b64, key_fingerprint, revision, updated_at, updated_by_device_id
           FROM sync_envelopes WHERE user_id = ? AND domain = ?`
        )
        .get(userId, request.domain) as SqlRow | undefined;

      const currentRevision = existingRow
        ? asNumber(existingRow.revision, 'revision')
        : 0;

      if (
        request.expectedRevision !== undefined &&
        request.expectedRevision !== currentRevision
      ) {
        return {
          ok: false,
          domain: request.domain,
          revision: currentRevision,
          ...(existingRow ? { conflictEnvelope: toEnvelope(existingRow) } : {})
        };
      }

      const nextRevision = currentRevision + 1;
      const updatedAt =
        Number.isFinite(request.envelope.updatedAt) &&
        request.envelope.updatedAt > 0
          ? request.envelope.updatedAt
          : now;

      const storedEnvelope: E2eeEncryptedEnvelope = {
        version: 1,
        kdfSaltBase64: request.envelope.kdfSaltBase64,
        ivBase64: request.envelope.ivBase64,
        ciphertextBase64: request.envelope.ciphertextBase64,
        authTagBase64: request.envelope.authTagBase64,
        keyFingerprint: request.envelope.keyFingerprint,
        revision: nextRevision,
        updatedAt,
        updatedByDeviceId: request.envelope.updatedByDeviceId
      };

      this.ctx.db
        .prepare(
          `INSERT INTO sync_envelopes (
             user_id, domain, version, kdf_salt_b64, iv_b64, ciphertext_b64, auth_tag_b64, key_fingerprint, revision, updated_at, updated_by_device_id
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(user_id, domain) DO UPDATE SET
             version = excluded.version,
             kdf_salt_b64 = excluded.kdf_salt_b64,
             iv_b64 = excluded.iv_b64,
             ciphertext_b64 = excluded.ciphertext_b64,
             auth_tag_b64 = excluded.auth_tag_b64,
             key_fingerprint = excluded.key_fingerprint,
             revision = excluded.revision,
             updated_at = excluded.updated_at,
             updated_by_device_id = excluded.updated_by_device_id`
        )
        .run(
          userId,
          request.domain,
          storedEnvelope.version,
          storedEnvelope.kdfSaltBase64,
          storedEnvelope.ivBase64,
          storedEnvelope.ciphertextBase64,
          storedEnvelope.authTagBase64,
          storedEnvelope.keyFingerprint,
          storedEnvelope.revision,
          storedEnvelope.updatedAt,
          storedEnvelope.updatedByDeviceId
        );

      return {
        ok: true,
        domain: request.domain,
        revision: nextRevision,
        storedEnvelope
      };
    });
  }

  private getLatestSeq(userId: string): number {
    const row = this.ctx.db
      .prepare('SELECT latest_seq FROM user_sync_cursors WHERE user_id = ?')
      .get(userId) as SqlRow | undefined;
    return row ? asNumber(row.latest_seq, 'latest_seq') : 0;
  }

  private allocateNextSeq(userId: string): number {
    this.ctx.db
      .prepare(
        `INSERT INTO user_sync_cursors (user_id, latest_seq)
         VALUES (?, 1)
         ON CONFLICT(user_id) DO UPDATE SET latest_seq = user_sync_cursors.latest_seq + 1`
      )
      .run(userId);
    return this.getLatestSeq(userId);
  }

  pushDelta(
    userId: string,
    request: CloudDeltaPushRequest,
    serverTimeMs: number
  ): {
    response: CloudDeltaPushResponse;
    appliedItems: CloudSyncItemRecord[];
    newEvents: CloudSyncEventRecord[];
  } {
    return this.ctx.withTransaction(() => {
      const itemAcks: CloudDeltaPushItemAck[] = [];
      const eventAcks: CloudDeltaPushEventAck[] = [];
      const appliedItems: CloudSyncItemRecord[] = [];
      const newEvents: CloudSyncEventRecord[] = [];

      const selectExistingItemStmt = this.ctx.db.prepare(
        `SELECT calibrated_ts_ms, device_id, seq
         FROM sync_items
         WHERE user_id = ? AND item_kind = ? AND item_key = ?`
      );
      const upsertItemStmt = this.ctx.db.prepare(
        `INSERT INTO sync_items (
           user_id, item_kind, item_key, calibrated_ts_ms, device_id, deleted, envelope_json, seq
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(user_id, item_kind, item_key) DO UPDATE SET
           calibrated_ts_ms = excluded.calibrated_ts_ms,
           device_id = excluded.device_id,
           deleted = excluded.deleted,
           envelope_json = excluded.envelope_json,
           seq = excluded.seq`
      );

      for (const item of request.items ?? []) {
        assertValidSyncItemKind(item.itemKind);
        const existingRow = selectExistingItemStmt.get(
          userId,
          item.itemKind,
          item.itemKey
        ) as SqlRow | undefined;

        const existing = existingRow
          ? {
              calibratedTsMs: asNumber(existingRow.calibrated_ts_ms, 'calibrated_ts_ms'),
              deviceId: asString(existingRow.device_id, 'device_id'),
              seq: asNumber(existingRow.seq, 'seq')
            }
          : undefined;

        const shouldAccept =
          !existing ||
          item.calibratedTsMs > existing.calibratedTsMs ||
          (item.calibratedTsMs === existing.calibratedTsMs &&
            item.deviceId >= existing.deviceId);

        if (shouldAccept) {
          const nextSeq = this.allocateNextSeq(userId);
          upsertItemStmt.run(
            userId,
            item.itemKind,
            item.itemKey,
            item.calibratedTsMs,
            item.deviceId,
            item.deleted ? 1 : 0,
            JSON.stringify(item.envelope),
            nextSeq
          );
          itemAcks.push({
            itemKind: item.itemKind,
            itemKey: item.itemKey,
            applied: true,
            seq: nextSeq,
            winnerTsMs: item.calibratedTsMs,
            winnerDeviceId: item.deviceId
          });
          appliedItems.push({
            itemKind: item.itemKind,
            itemKey: item.itemKey,
            calibratedTsMs: item.calibratedTsMs,
            deviceId: item.deviceId,
            ...(item.deleted !== undefined ? { deleted: Boolean(item.deleted) } : {}),
            envelope: item.envelope,
            seq: nextSeq
          });
        } else {
          itemAcks.push({
            itemKind: item.itemKind,
            itemKey: item.itemKey,
            applied: false,
            seq: existing.seq,
            winnerTsMs: existing.calibratedTsMs,
            winnerDeviceId: existing.deviceId
          });
        }
      }

      const selectExistingEventStmt = this.ctx.db.prepare(
        'SELECT seq FROM sync_events WHERE user_id = ? AND event_id = ?'
      );
      const insertEventStmt = this.ctx.db.prepare(
        `INSERT INTO sync_events (
           user_id, event_id, conversation_id, event_type, calibrated_ts_ms, device_id, envelope_json, seq
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      );

      for (const event of request.events ?? []) {
        assertValidSyncEventType(event.eventType);
        const existingRow = selectExistingEventStmt.get(userId, event.eventId) as
          | SqlRow
          | undefined;
        if (existingRow) {
          eventAcks.push({
            eventId: event.eventId,
            accepted: true,
            deduplicated: true,
            seq: asNumber(existingRow.seq, 'seq')
          });
        } else {
          const nextSeq = this.allocateNextSeq(userId);
          insertEventStmt.run(
            userId,
            event.eventId,
            event.conversationId,
            event.eventType,
            event.calibratedTsMs,
            event.deviceId,
            JSON.stringify(event.envelope),
            nextSeq
          );
          eventAcks.push({
            eventId: event.eventId,
            accepted: true,
            deduplicated: false,
            seq: nextSeq
          });
          newEvents.push({
            eventId: event.eventId,
            conversationId: event.conversationId,
            eventType: event.eventType,
            calibratedTsMs: event.calibratedTsMs,
            deviceId: event.deviceId,
            envelope: event.envelope,
            seq: nextSeq
          });
        }
      }

      return {
        response: {
          ok: true,
          serverTimeMs,
          latestSeq: this.getLatestSeq(userId),
          itemAcks,
          eventAcks
        },
        appliedItems,
        newEvents
      };
    });
  }

  pullDelta(
    userId: string,
    options: { afterSeq?: number; limit?: number; serverTimeMs?: number } = {}
  ): CloudDeltaPullResponse {
    const rawAfterSeq = options.afterSeq ?? 0;
    const afterSeq = Number.isFinite(rawAfterSeq)
      ? Math.max(0, Math.floor(rawAfterSeq))
      : 0;
    const rawLimit = options.limit ?? 200;
    const limit = Number.isFinite(rawLimit)
      ? Math.min(1000, Math.max(1, Math.floor(rawLimit)))
      : 200;
    const serverTimeMs = options.serverTimeMs ?? Date.now();
    const fetchLimit = limit + 1;

    const itemRows = this.ctx.db
      .prepare(
        `SELECT item_kind, item_key, calibrated_ts_ms, device_id, deleted, envelope_json, seq
         FROM sync_items
         WHERE user_id = ? AND seq > ?
         ORDER BY seq ASC
         LIMIT ?`
      )
      .all(userId, afterSeq, fetchLimit) as SqlRow[];

    const eventRows = this.ctx.db
      .prepare(
        `SELECT event_id, conversation_id, event_type, calibrated_ts_ms, device_id, envelope_json, seq
         FROM sync_events
         WHERE user_id = ? AND seq > ?
         ORDER BY seq ASC
         LIMIT ?`
      )
      .all(userId, afterSeq, fetchLimit) as SqlRow[];

    type MergedDeltaEntry =
      | { kind: 'item'; seq: number; record: CloudSyncItemRecord }
      | { kind: 'event'; seq: number; record: CloudSyncEventRecord };

    const merged: MergedDeltaEntry[] = [];
    for (const row of itemRows) {
      const record = toSyncItemRecord(row);
      merged.push({ kind: 'item', seq: record.seq, record });
    }
    for (const row of eventRows) {
      const record = toSyncEventRecord(row);
      merged.push({ kind: 'event', seq: record.seq, record });
    }
    merged.sort((a, b) => a.seq - b.seq);

    const hasMore = merged.length > limit;
    const page = hasMore ? merged.slice(0, limit) : merged;

    const items: CloudSyncItemRecord[] = [];
    const events: CloudSyncEventRecord[] = [];
    for (const entry of page) {
      if (entry.kind === 'item') {
        items.push(entry.record);
      } else {
        events.push(entry.record);
      }
    }

    const lastEntry = page[page.length - 1];
    const latestSeq = hasMore
      ? (lastEntry ? lastEntry.seq : afterSeq)
      : Math.max(this.getLatestSeq(userId), lastEntry ? lastEntry.seq : 0);

    return {
      serverTimeMs,
      latestSeq,
      hasMore,
      items,
      events
    };
  }
}
