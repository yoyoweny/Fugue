import type { IncomingMessage, ServerResponse } from 'node:http';
import type { CloudStore } from '../types.js';

export interface SseRelaySubscriber {
  userId: string;
  deviceId?: string;
  res: ServerResponse;
  closed: boolean;
}

function writeSseChunk(res: ServerResponse, text: string): boolean {
  if (res.destroyed || res.writableEnded) {
    return false;
  }
  try {
    res.write(text);
    return true;
  } catch {
    return false;
  }
}

export function formatSseEvent(
  eventType: string,
  payload: unknown,
  eventId?: number | string
): string {
  const idLine = eventId !== undefined ? `id: ${eventId}\n` : '';
  return `event: ${eventType}\n${idLine}data: ${JSON.stringify(payload)}\n\n`;
}

export class RelaySseManager {
  private readonly subscribersByUser = new Map<string, Set<SseRelaySubscriber>>();

  get totalSubscribers(): number {
    let count = 0;
    for (const pool of this.subscribersByUser.values()) {
      count += pool.size;
    }
    return count;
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
      closed: false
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
      subscriber.closed = true;
      const userPool = this.subscribersByUser.get(userId);
      if (userPool) {
        userPool.delete(subscriber);
        if (userPool.size === 0) {
          this.subscribersByUser.delete(userId);
        }
      }
    };

    req.on('close', cleanup);
    res.on('close', cleanup);
    res.on('error', cleanup);

    if (!writeSseChunk(res, `: connected ts=${Date.now()}\n\n`)) {
      cleanup();
      return cleanup;
    }

    if (afterSeq !== undefined) {
      this.replayCatchup(subscriber, store, afterSeq, cleanup);
    }

    return cleanup;
  }

  private replayCatchup(
    subscriber: SseRelaySubscriber,
    store: CloudStore,
    afterSeq: number,
    cleanup: () => void
  ): void {
    let cursor = afterSeq;
    for (let pageCount = 0; pageCount < 50; pageCount += 1) {
      if (subscriber.closed) {
        return;
      }
      const pulled = store.pullDelta(subscriber.userId, {
        afterSeq: cursor,
        limit: 500,
        serverTimeMs: Date.now()
      });
      if (pulled.items.length === 0 && pulled.events.length === 0) {
        break;
      }
      const frame = {
        type: 'sync.delta' as const,
        serverTimeMs: pulled.serverTimeMs,
        latestSeq: pulled.latestSeq,
        sourceDeviceId: 'cloud-catchup',
        ...(pulled.items.length > 0 ? { items: pulled.items } : {}),
        ...(pulled.events.length > 0 ? { events: pulled.events } : {})
      };
      if (!writeSseChunk(subscriber.res, formatSseEvent('sync.delta', frame, pulled.latestSeq))) {
        cleanup();
        return;
      }
      if (!pulled.hasMore || pulled.latestSeq <= cursor) {
        break;
      }
      cursor = pulled.latestSeq;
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
    const chunk = formatSseEvent(eventType, payload, options.eventId);
    for (const sub of [...pool]) {
      if (sub.closed) {
        pool.delete(sub);
        continue;
      }
      if (options.excludeDeviceId !== undefined && sub.deviceId === options.excludeDeviceId) {
        continue;
      }
      if (!writeSseChunk(sub.res, chunk)) {
        sub.closed = true;
        pool.delete(sub);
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
        if (sub.closed || !writeSseChunk(sub.res, chunk)) {
          sub.closed = true;
          pool.delete(sub);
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
