import type {
  CloudDeltaPullResponse,
  CloudSyncEventRecord,
  CloudSyncItemRecord
} from '@fugue/protocol';

export const DEFAULT_SSE_MAX_CHUNK_BYTES = 512 * 1024;
const SSE_ENVELOPE_RESERVE_BYTES = 256;

export interface ChunkedSyncDeltaSseFrame {
  latestSeq: number;
  chunk: string;
  byteLength: number;
}

export function formatSseEvent(
  eventType: string,
  payload: unknown,
  eventId?: number | string
): string {
  const idLine = eventId !== undefined ? `id: ${eventId}\n` : '';
  return `event: ${eventType}\n${idLine}data: ${JSON.stringify(payload)}\n\n`;
}

function buildSeqOnlySyncDeltaEvent(
  serverTimeMs: number,
  latestSeq: number,
  sourceDeviceId: string,
  eventId?: number | string
): { chunk: string; byteLength: number } {
  const chunk = formatSseEvent(
    'sync.delta',
    {
      type: 'sync.delta',
      serverTimeMs,
      latestSeq,
      sourceDeviceId
    },
    eventId ?? latestSeq
  );
  return { chunk, byteLength: Buffer.byteLength(chunk, 'utf8') };
}

/**
 * Splits a pulled `sync.delta` catchup page into strictly seq-ordered SSE frames
 * bounded by `maxChunkBytes`, downgrading single oversized records to seq-only
 * notifications so healthy subscribers never hit pending-queue eviction or livelock.
 */
export function buildChunkedSyncDeltaSseEvents(
  pulled: CloudDeltaPullResponse,
  maxChunkBytes: number = DEFAULT_SSE_MAX_CHUNK_BYTES
): ChunkedSyncDeltaSseFrame[] {
  if (pulled.items.length === 0 && pulled.events.length === 0) {
    return [];
  }

  const fullChunk = formatSseEvent(
    'sync.delta',
    {
      type: 'sync.delta',
      serverTimeMs: pulled.serverTimeMs,
      latestSeq: pulled.latestSeq,
      sourceDeviceId: 'cloud-catchup',
      ...(pulled.items.length > 0 ? { items: pulled.items } : {}),
      ...(pulled.events.length > 0 ? { events: pulled.events } : {})
    },
    pulled.latestSeq
  );
  const fullBytes = Buffer.byteLength(fullChunk, 'utf8');
  if (fullBytes <= maxChunkBytes) {
    return [{ latestSeq: pulled.latestSeq, chunk: fullChunk, byteLength: fullBytes }];
  }

  type OrderedRecord =
    | { kind: 'item'; seq: number; value: CloudSyncItemRecord; bytes: number }
    | { kind: 'event'; seq: number; value: CloudSyncEventRecord; bytes: number };

  const ordered: OrderedRecord[] = [];
  for (const item of pulled.items) {
    ordered.push({
      kind: 'item',
      seq: item.seq,
      value: item,
      bytes: Buffer.byteLength(JSON.stringify(item), 'utf8') + 1
    });
  }
  for (const ev of pulled.events) {
    ordered.push({
      kind: 'event',
      seq: ev.seq,
      value: ev,
      bytes: Buffer.byteLength(JSON.stringify(ev), 'utf8') + 1
    });
  }
  ordered.sort((a, b) => a.seq - b.seq);

  const out: ChunkedSyncDeltaSseFrame[] = [];
  let batchItems: CloudSyncItemRecord[] = [];
  let batchEvents: CloudSyncEventRecord[] = [];
  let batchDataBytes = 0;
  let batchMaxSeq = 0;

  const flushBatch = (isFinal: boolean) => {
    if (batchItems.length === 0 && batchEvents.length === 0) {
      return;
    }
    const batchSeq = isFinal ? Math.max(batchMaxSeq, pulled.latestSeq) : batchMaxSeq;
    const chunk = formatSseEvent(
      'sync.delta',
      {
        type: 'sync.delta',
        serverTimeMs: pulled.serverTimeMs,
        latestSeq: batchSeq,
        sourceDeviceId: 'cloud-catchup',
        ...(batchItems.length > 0 ? { items: batchItems } : {}),
        ...(batchEvents.length > 0 ? { events: batchEvents } : {})
      },
      batchSeq
    );
    out.push({ latestSeq: batchSeq, chunk, byteLength: Buffer.byteLength(chunk, 'utf8') });
    batchItems = [];
    batchEvents = [];
    batchDataBytes = 0;
    batchMaxSeq = 0;
  };

  for (let i = 0; i < ordered.length; i += 1) {
    const entry = ordered[i]!;
    const isLast = i === ordered.length - 1;
    if (SSE_ENVELOPE_RESERVE_BYTES + entry.bytes > maxChunkBytes) {
      flushBatch(false);
      const notifySeq = isLast ? Math.max(entry.seq, pulled.latestSeq) : entry.seq;
      const notify = buildSeqOnlySyncDeltaEvent(pulled.serverTimeMs, notifySeq, 'cloud-catchup', notifySeq);
      out.push({ latestSeq: notifySeq, chunk: notify.chunk, byteLength: notify.byteLength });
      continue;
    }
    if (
      (batchItems.length > 0 || batchEvents.length > 0) &&
      SSE_ENVELOPE_RESERVE_BYTES + batchDataBytes + entry.bytes > maxChunkBytes
    ) {
      flushBatch(false);
    }
    if (entry.kind === 'item') {
      batchItems.push(entry.value);
    } else {
      batchEvents.push(entry.value);
    }
    batchDataBytes += entry.bytes;
    batchMaxSeq = Math.max(batchMaxSeq, entry.seq);
  }
  flushBatch(true);
  return out;
}

/**
 * Formats an SSE broadcast frame, downgrading oversized `sync.delta` broadcasts above
 * `maxChunkBytes` into a compact seq-only wake-up notification so healthy clients pull via HTTP.
 */
export function formatBroadcastSseEvent(
  eventType: string,
  payload: unknown,
  eventId: number | string | undefined,
  maxChunkBytes: number
): { chunk: string; byteLength: number } {
  const fullChunk = formatSseEvent(eventType, payload, eventId);
  const fullBytes = Buffer.byteLength(fullChunk, 'utf8');
  if (fullBytes <= maxChunkBytes) {
    return { chunk: fullChunk, byteLength: fullBytes };
  }
  if (eventType === 'sync.delta' && payload && typeof payload === 'object' && !Array.isArray(payload)) {
    const raw = payload as Record<string, unknown>;
    if (raw.type === 'sync.delta' && typeof raw.latestSeq === 'number' && Number.isFinite(raw.latestSeq)) {
      const serverTimeMs = typeof raw.serverTimeMs === 'number' ? raw.serverTimeMs : Date.now();
      const sourceDeviceId = typeof raw.sourceDeviceId === 'string' ? raw.sourceDeviceId : 'cloud';
      return buildSeqOnlySyncDeltaEvent(serverTimeMs, raw.latestSeq, sourceDeviceId, eventId ?? raw.latestSeq);
    }
  }
  return { chunk: fullChunk, byteLength: fullBytes };
}
