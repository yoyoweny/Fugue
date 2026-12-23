export const STREAM_DELTA_BATCH_MS = 32;

export interface StreamBatchEntry<T> {
  value: T;
  timer: ReturnType<typeof setTimeout> | null;
}

/**
 * Coalesces rapid token-level streaming deltas per stream key (`32ms` default window)
 * so React Native lists & Markdown views update smoothly without flooding reconciliation.
 */
export class StreamingDeltaBatcher<T> {
  private readonly pending = new Map<string, StreamBatchEntry<T>>();

  constructor(
    private readonly onFlush: (key: string, value: T) => void,
    private readonly intervalMs: number = STREAM_DELTA_BATCH_MS
  ) {}

  enqueue(key: string, nextValue: T, merge?: (prev: T, next: T) => T): void {
    const existing = this.pending.get(key);
    if (existing) {
      existing.value = merge ? merge(existing.value, nextValue) : nextValue;
      return;
    }
    const timer = setTimeout(() => {
      this.flushKey(key);
    }, this.intervalMs);
    this.pending.set(key, { value: nextValue, timer });
  }

  hasPending(key?: string): boolean {
    if (key !== undefined) return this.pending.has(key);
    return this.pending.size > 0;
  }

  flushKey(key: string): boolean {
    const entry = this.pending.get(key);
    if (!entry) return false;
    if (entry.timer !== null) {
      clearTimeout(entry.timer);
    }
    this.pending.delete(key);
    this.onFlush(key, entry.value);
    return true;
  }

  flushPrefix(keyPrefix: string): void {
    const keys = [...this.pending.keys()].filter((k) => k.startsWith(keyPrefix));
    for (const k of keys) {
      this.flushKey(k);
    }
  }

  flushAll(): void {
    const keys = [...this.pending.keys()];
    for (const k of keys) {
      this.flushKey(k);
    }
  }

  cancelKey(key: string): void {
    const entry = this.pending.get(key);
    if (!entry) return;
    if (entry.timer !== null) clearTimeout(entry.timer);
    this.pending.delete(key);
  }

  cancelAll(): void {
    for (const entry of this.pending.values()) {
      if (entry.timer !== null) clearTimeout(entry.timer);
    }
    this.pending.clear();
  }
}
