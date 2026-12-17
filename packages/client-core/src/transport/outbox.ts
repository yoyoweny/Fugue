import { computeReconnectDelayMs } from './reconnect.js';

export interface OutboxEntry<TPayload = unknown> {
  id: string;
  /** Optional logical key (e.g. `preference:theme`) used to coalesce repeated offline updates. */
  dedupeKey?: string;
  payload: TPayload;
  createdAtMs: number;
  updatedAtMs: number;
  attempts: number;
  nextAttemptAtMs: number;
  lastError?: string;
}

export interface OutboxEnqueueInput<TPayload = unknown> {
  id: string;
  dedupeKey?: string;
  payload: TPayload;
  nowMs?: number;
}

export interface OutboxQueueOptions {
  /** Maximum buffered entries before evicting the oldest entry (default: 500). */
  maxEntries?: number;
  /** Maximum failed attempts before dropping an entry (default: 8). */
  maxRetries?: number;
  retryBaseDelayMs?: number;
  retryMaxDelayMs?: number;
  jitterRatio?: number;
  random?: () => number;
}

export interface OutboxFlushBatchResult {
  ackedIds: readonly string[];
  failed?: ReadonlyArray<{ id: string; error: string }>;
}

export interface OutboxFlushSummary {
  attempted: number;
  acked: number;
  failed: number;
  dropped: number;
  remaining: number;
}

const DEFAULT_MAX_ENTRIES = 500;
const DEFAULT_MAX_RETRIES = 8;

/**
 * Deterministic offline outbox queue supporting logical deduplication, retry backoff,
 * snapshot/hydrate persistence, and safe batch flushing.
 */
export class OfflineOutboxQueue<TPayload = unknown> {
  private readonly maxEntries: number;
  private readonly maxRetries: number;
  private readonly retryBaseDelayMs: number;
  private readonly retryMaxDelayMs: number;
  private readonly jitterRatio: number;
  private readonly random: (() => number) | undefined;
  private readonly entries = new Map<string, OutboxEntry<TPayload>>();
  private readonly dedupeIndex = new Map<string, string>();
  private readonly inFlight = new Set<string>();

  constructor(options: OutboxQueueOptions = {}) {
    this.maxEntries = Math.max(1, options.maxEntries ?? DEFAULT_MAX_ENTRIES);
    this.maxRetries = Math.max(1, options.maxRetries ?? DEFAULT_MAX_RETRIES);
    this.retryBaseDelayMs = options.retryBaseDelayMs ?? 1000;
    this.retryMaxDelayMs = options.retryMaxDelayMs ?? 30_000;
    this.jitterRatio = options.jitterRatio ?? 0.2;
    this.random = options.random;
  }

  get size(): number {
    return this.entries.size;
  }

  get inFlightCount(): number {
    return this.inFlight.size;
  }

  enqueue(input: OutboxEnqueueInput<TPayload>): OutboxEntry<TPayload> {
    const now = input.nowMs ?? Date.now();
    if (input.dedupeKey) {
      const existingId = this.dedupeIndex.get(input.dedupeKey);
      if (existingId && existingId !== input.id) {
        this.deleteEntry(existingId);
      }
    }

    const existing = this.entries.get(input.id);
    if (existing?.dedupeKey && existing.dedupeKey !== input.dedupeKey) {
      this.dedupeIndex.delete(existing.dedupeKey);
    }

    const entry: OutboxEntry<TPayload> = {
      id: input.id,
      ...(input.dedupeKey !== undefined ? { dedupeKey: input.dedupeKey } : {}),
      payload: input.payload,
      createdAtMs: existing?.createdAtMs ?? now,
      updatedAtMs: now,
      attempts: 0,
      nextAttemptAtMs: now
    };

    if (!this.entries.has(input.id) && this.entries.size >= this.maxEntries) {
      const oldestKey = this.entries.keys().next().value;
      if (oldestKey !== undefined) {
        this.deleteEntry(oldestKey);
      }
    }

    this.entries.set(input.id, entry);
    if (input.dedupeKey !== undefined) {
      this.dedupeIndex.set(input.dedupeKey, input.id);
    }
    return entry;
  }

  peekDue(nowMs: number = Date.now(), limit = 50): OutboxEntry<TPayload>[] {
    const due: OutboxEntry<TPayload>[] = [];
    for (const entry of this.entries.values()) {
      if (due.length >= limit) break;
      if (this.inFlight.has(entry.id)) continue;
      if (entry.nextAttemptAtMs <= nowMs) {
        due.push(entry);
      }
    }
    due.sort((a, b) => a.createdAtMs - b.createdAtMs || a.id.localeCompare(b.id));
    return due;
  }

  ack(ids: readonly string[]): number {
    let removed = 0;
    for (const id of ids) {
      this.inFlight.delete(id);
      if (this.deleteEntry(id)) {
        removed += 1;
      }
    }
    return removed;
  }

  nack(
    id: string,
    error: string,
    nowMs: number = Date.now()
  ): { entry?: OutboxEntry<TPayload>; dropped: boolean } {
    this.inFlight.delete(id);
    const entry = this.entries.get(id);
    if (!entry) {
      return { dropped: false };
    }
    const nextAttempts = entry.attempts + 1;
    if (nextAttempts >= this.maxRetries) {
      this.deleteEntry(id);
      return { dropped: true };
    }
    const delayMs = computeReconnectDelayMs(nextAttempts, {
      baseDelayMs: this.retryBaseDelayMs,
      maxDelayMs: this.retryMaxDelayMs,
      jitterRatio: this.jitterRatio,
      ...(this.random ? { random: this.random } : {})
    });
    const updated: OutboxEntry<TPayload> = {
      ...entry,
      attempts: nextAttempts,
      updatedAtMs: nowMs,
      nextAttemptAtMs: nowMs + delayMs,
      lastError: error
    };
    this.entries.set(id, updated);
    return { entry: updated, dropped: false };
  }

  async flush(
    sender: (batch: readonly OutboxEntry<TPayload>[]) => Promise<OutboxFlushBatchResult>,
    options?: { nowMs?: number; batchSize?: number }
  ): Promise<OutboxFlushSummary> {
    const now = options?.nowMs ?? Date.now();
    const batch = this.peekDue(now, options?.batchSize ?? 50);
    if (batch.length === 0) {
      return { attempted: 0, acked: 0, failed: 0, dropped: 0, remaining: this.entries.size };
    }

    for (const entry of batch) {
      this.inFlight.add(entry.id);
    }

    let acked = 0;
    let failed = 0;
    let dropped = 0;

    try {
      const outcome = await sender(batch);
      acked = this.ack(outcome.ackedIds);
      const ackedSet = new Set(outcome.ackedIds);
      const failedMap = new Map<string, string>();
      for (const item of outcome.failed ?? []) {
        failedMap.set(item.id, item.error);
      }

      for (const entry of batch) {
        if (ackedSet.has(entry.id)) continue;
        const err = failedMap.get(entry.id) ?? 'Unacknowledged outbox entry';
        const res = this.nack(entry.id, err, now);
        failed += 1;
        if (res.dropped) dropped += 1;
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      for (const entry of batch) {
        const res = this.nack(entry.id, message, now);
        failed += 1;
        if (res.dropped) dropped += 1;
      }
    }

    return {
      attempted: batch.length,
      acked,
      failed,
      dropped,
      remaining: this.entries.size
    };
  }

  snapshot(): OutboxEntry<TPayload>[] {
    return Array.from(this.entries.values()).map((entry) => ({ ...entry }));
  }

  hydrate(entries: readonly OutboxEntry<TPayload>[]): void {
    this.clear();
    for (const entry of entries) {
      if (this.entries.size >= this.maxEntries) break;
      const copy: OutboxEntry<TPayload> = { ...entry };
      this.entries.set(copy.id, copy);
      if (copy.dedupeKey !== undefined) {
        this.dedupeIndex.set(copy.dedupeKey, copy.id);
      }
    }
  }

  clear(): void {
    this.entries.clear();
    this.dedupeIndex.clear();
    this.inFlight.clear();
  }

  private deleteEntry(id: string): boolean {
    const existing = this.entries.get(id);
    if (!existing) {
      return false;
    }
    this.entries.delete(id);
    if (existing.dedupeKey !== undefined && this.dedupeIndex.get(existing.dedupeKey) === id) {
      this.dedupeIndex.delete(existing.dedupeKey);
    }
    return true;
  }
}
