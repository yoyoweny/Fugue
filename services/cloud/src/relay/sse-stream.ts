import type { IncomingMessage, ServerResponse } from 'node:http';
import type { CloudStore } from '../types.js';
import {
  buildChunkedSyncDeltaSseEvents,
  DEFAULT_SSE_MAX_CHUNK_BYTES,
  formatBroadcastSseEvent,
  formatSseEvent
} from './sse-framing.js';

export { DEFAULT_SSE_MAX_CHUNK_BYTES, formatSseEvent };
export const DEFAULT_SSE_MAX_PENDING_BYTES = 2 * 1024 * 1024;
const MAX_CATCHUP_REPLAY_PAGES = 50;

export interface SseRelaySubscriber {
  userId: string;
  deviceId?: string;
  res: ServerResponse;
  closed: boolean;
  replayingCatchup: boolean;
  abortWaiter?: () => void;
}

type SseWriteStatus = 'ok' | 'backpressure' | 'closed';

export function getPendingWriteBytes(res: ServerResponse): number {
  const resPending =
    typeof res.writableLength === 'number' && Number.isFinite(res.writableLength)
      ? res.writableLength
      : 0;
  const sock = (res as { socket?: { writableLength?: number } | null }).socket;
  const sockPending =
    sock && typeof sock.writableLength === 'number' && Number.isFinite(sock.writableLength)
      ? sock.writableLength
      : 0;
  return Math.max(resPending, sockPending);
}

function destroyResponseQuietly(res: ServerResponse): void {
  if (!res.destroyed) {
    try {
      res.destroy();
    } catch {
      // Ignore stream destroy errors during slow-consumer eviction.
    }
  }
}

function writeSseChunk(res: ServerResponse, text: string): SseWriteStatus {
  if (res.destroyed || res.writableEnded) {
    return 'closed';
  }
  try {
    return res.write(text) ? 'ok' : 'backpressure';
  } catch {
    return 'closed';
  }
}

function waitForDrainOrClose(subscriber: SseRelaySubscriber): Promise<boolean> {
  const { res } = subscriber;
  if (subscriber.closed || res.destroyed || res.writableEnded) {
    return Promise.resolve(false);
  }
  return new Promise<boolean>((resolve) => {
    let settled = false;
    const finish = (canContinue: boolean) => {
      if (settled) {
        return;
      }
      settled = true;
      res.off('drain', onDrain);
      res.off('close', onAbort);
      res.off('error', onAbort);
      res.off('finish', onAbort);
      if (subscriber.abortWaiter === onAbort) {
        delete subscriber.abortWaiter;
      }
      resolve(canContinue);
    };
    const onDrain = () => finish(!subscriber.closed && !res.destroyed && !res.writableEnded);
    const onAbort = () => finish(false);

    subscriber.abortWaiter = onAbort;
    res.on('drain', onDrain);
    res.on('close', onAbort);
    res.on('error', onAbort);
    res.on('finish', onAbort);
  });
}

export class RelaySseManager {
  private readonly subscribersByUser = new Map<string, Set<SseRelaySubscriber>>();
  private readonly maxPendingBytes: number;
  private readonly maxChunkBytes: number;

  constructor(options: { maxPendingBytes?: number; maxChunkBytes?: number } = {}) {
    this.maxPendingBytes = Math.max(
      1024,
      options.maxPendingBytes ?? DEFAULT_SSE_MAX_PENDING_BYTES
    );
    this.maxChunkBytes = Math.min(
      this.maxPendingBytes,
      Math.max(256, options.maxChunkBytes ?? DEFAULT_SSE_MAX_CHUNK_BYTES)
    );
  }

  get totalSubscribers(): number {
    let count = 0;
    for (const pool of this.subscribersByUser.values()) {
      count += pool.size;
    }
    return count;
  }

  private evictSubscriber(
    sub: SseRelaySubscriber,
    pool: Set<SseRelaySubscriber>,
    destroyStream: boolean
  ): void {
    sub.closed = true;
    sub.abortWaiter?.();
    pool.delete(sub);
    if (pool.size === 0) {
      this.subscribersByUser.delete(sub.userId);
    }
    if (destroyStream) {
      destroyResponseQuietly(sub.res);
    }
  }

  subscribe(params: {
    userId: string;
    deviceId?: string;
    afterSeq?: number;
    req: IncomingMessage;
    res: ServerResponse;
    store: CloudStore;
  }): () => void {
    const { userId, deviceId, afterSeq, req, res, store } = params;

    req.setTimeout(0);
    res.setTimeout(0);
    res.statusCode = 200;
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');

    const subscriber: SseRelaySubscriber = {
      userId,
      ...(deviceId ? { deviceId } : {}),
      res,
      closed: false,
      replayingCatchup: afterSeq !== undefined
    };

    let pool = this.subscribersByUser.get(userId);
    if (!pool) {
      pool = new Set();
      this.subscribersByUser.set(userId, pool);
    }
    pool.add(subscriber);

    const cleanup = () => {
      if (subscriber.closed) {
        return;
      }
      const userPool = this.subscribersByUser.get(userId);
      if (userPool) {
        this.evictSubscriber(subscriber, userPool, false);
      } else {
        subscriber.closed = true;
        subscriber.abortWaiter?.();
      }
    };

    req.on('close', cleanup);
    res.on('close', cleanup);
    res.on('error', cleanup);

    const initialWrite = writeSseChunk(res, `: connected ts=${Date.now()}\n\n`);
    if (initialWrite === 'closed') {
      cleanup();
      return cleanup;
    }

    if (afterSeq !== undefined) {
      void this.replayCatchup(
        subscriber,
        store,
        afterSeq,
        cleanup,
        initialWrite === 'backpressure'
      );
    }

    return cleanup;
  }

  private async replayCatchup(
    subscriber: SseRelaySubscriber,
    store: CloudStore,
    afterSeq: number,
    cleanup: () => void,
    awaitInitialDrain: boolean
  ): Promise<void> {
    try {
      if (awaitInitialDrain && !(await waitForDrainOrClose(subscriber))) {
        cleanup();
        return;
      }
      let cursor = afterSeq;
      for (let pageCount = 0; pageCount < MAX_CATCHUP_REPLAY_PAGES; pageCount += 1) {
        if (subscriber.closed || subscriber.res.destroyed || subscriber.res.writableEnded) {
          cleanup();
          return;
        }
        const pageStartCursor = cursor;
        const pulled = store.pullDelta(subscriber.userId, {
          afterSeq: cursor,
          limit: 500,
          serverTimeMs: Date.now()
        });
        const subFrames = buildChunkedSyncDeltaSseEvents(pulled, this.maxChunkBytes);
        if (subFrames.length === 0) {
          subscriber.replayingCatchup = false;
          return;
        }

        let yieldedDuringPage = false;
        for (const subFrame of subFrames) {
          if (subscriber.closed || subscriber.res.destroyed || subscriber.res.writableEnded) {
            cleanup();
            return;
          }
          if (getPendingWriteBytes(subscriber.res) + subFrame.byteLength > this.maxPendingBytes) {
            cleanup();
            destroyResponseQuietly(subscriber.res);
            return;
          }
          const status = writeSseChunk(subscriber.res, subFrame.chunk);
          if (status === 'closed') {
            cleanup();
            return;
          }
          if (getPendingWriteBytes(subscriber.res) > this.maxPendingBytes) {
            cleanup();
            destroyResponseQuietly(subscriber.res);
            return;
          }
          if (subFrame.latestSeq > cursor) {
            cursor = subFrame.latestSeq;
          }
          if (status === 'backpressure') {
            yieldedDuringPage = true;
            if (!(await waitForDrainOrClose(subscriber))) {
              cleanup();
              return;
            }
          }
        }

        const advanced = cursor > pageStartCursor;
        if (yieldedDuringPage && advanced) {
          // Re-poll after yielding on drain so any live events pushed during pause stay strictly ordered.
          continue;
        }
        if (!pulled.hasMore || !advanced) {
          subscriber.replayingCatchup = false;
          return;
        }
      }

      const probe = store.pullDelta(subscriber.userId, {
        afterSeq: cursor,
        limit: 1,
        serverTimeMs: Date.now()
      });
      if (probe.items.length === 0 && probe.events.length === 0) {
        subscriber.replayingCatchup = false;
        return;
      }
      cleanup();
      if (!subscriber.res.destroyed && !subscriber.res.writableEnded) {
        try {
          subscriber.res.end();
        } catch {
          // Ignore close errors.
        }
      }
    } catch {
      cleanup();
    }
  }

  broadcast(
    userId: string,
    eventType: string,
    payload: unknown,
    options: { excludeDeviceId?: string; eventId?: number | string } = {}
  ): void {
    const pool = this.subscribersByUser.get(userId);
    if (!pool || pool.size === 0) {
      return;
    }
    const { chunk, byteLength } = formatBroadcastSseEvent(
      eventType,
      payload,
      options.eventId,
      this.maxChunkBytes
    );
    for (const sub of [...pool]) {
      if (sub.closed) {
        pool.delete(sub);
        continue;
      }
      if (sub.replayingCatchup) {
        continue;
      }
      if (options.excludeDeviceId !== undefined && sub.deviceId === options.excludeDeviceId) {
        continue;
      }
      if (getPendingWriteBytes(sub.res) + byteLength > this.maxPendingBytes) {
        this.evictSubscriber(sub, pool, true);
        continue;
      }
      const status = writeSseChunk(sub.res, chunk);
      if (status === 'closed' || getPendingWriteBytes(sub.res) > this.maxPendingBytes) {
        this.evictSubscriber(sub, pool, status !== 'closed');
      }
    }
    if (pool.size === 0) {
      this.subscribersByUser.delete(userId);
    }
  }

  sendHeartbeatAll(ts: number): void {
    const chunk = `: heartbeat ts=${ts}\n\n`;
    for (const [userId, pool] of this.subscribersByUser.entries()) {
      for (const sub of [...pool]) {
        if (sub.closed) {
          pool.delete(sub);
          continue;
        }
        if (getPendingWriteBytes(sub.res) > this.maxPendingBytes) {
          this.evictSubscriber(sub, pool, true);
          continue;
        }
        if (sub.replayingCatchup || sub.res.writableNeedDrain) {
          continue;
        }
        if (writeSseChunk(sub.res, chunk) === 'closed') {
          this.evictSubscriber(sub, pool, false);
        }
      }
      if (pool.size === 0) {
        this.subscribersByUser.delete(userId);
      }
    }
  }

  closeUser(userId: string): number {
    const pool = this.subscribersByUser.get(userId);
    if (!pool) {
      return 0;
    }
    this.subscribersByUser.delete(userId);
    let closedCount = 0;
    for (const sub of pool) {
      sub.closed = true;
      sub.abortWaiter?.();
      closedCount += 1;
      if (!sub.res.destroyed && !sub.res.writableEnded) {
        try {
          sub.res.end();
        } catch {
          // Ignore stream close errors during account deletion.
        }
      }
    }
    return closedCount;
  }

  closeAll(): void {
    for (const pool of this.subscribersByUser.values()) {
      for (const sub of pool) {
        sub.closed = true;
        sub.abortWaiter?.();
        if (!sub.res.destroyed && !sub.res.writableEnded) {
          try {
            sub.res.end();
          } catch {
            // Ignore shutdown stream close errors.
          }
        }
      }
    }
    this.subscribersByUser.clear();
  }
}
