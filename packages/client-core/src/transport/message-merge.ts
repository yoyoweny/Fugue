export interface ClockOffsetSample {
  localSentMs: number;
  localReceivedMs: number;
  serverTimeMs: number;
}

export interface LwwStamp {
  calibratedTsMs: number;
  deviceId: string;
}

export interface MergeableMessageItem {
  id: string;
  calibratedTsMs: number;
  deviceId: string;
  updatedAtMs?: number;
  deleted?: boolean;
}

export interface MergeMessagesOptions<T extends MergeableMessageItem> {
  /** Custom conflict resolver when two records share the same `id`. */
  resolveConflict?: (existing: T, incoming: T) => T;
}

/**
 * Locale-independent lexicographical comparison using UTF-16 code units,
 * ensuring identical ordering across macOS, Windows, Linux, iOS, and Android.
 */
export function compareCodePointStrings(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

/**
 * Deterministic Last-Write-Wins (LWW) total order over `(calibratedTsMs, deviceId)`.
 * Returns `> 0` when `a` is strictly newer than `b`, `< 0` when older, and `0` when identical.
 */
export function compareLwwStamps(a: LwwStamp, b: LwwStamp): number {
  if (a.calibratedTsMs !== b.calibratedTsMs) {
    return a.calibratedTsMs - b.calibratedTsMs;
  }
  return compareCodePointStrings(a.deviceId, b.deviceId);
}

/**
 * Deterministic total order over `(calibratedTsMs, deviceId, id)` for multi-device message timelines.
 */
export function compareOrderedMessages(
  a: Pick<MergeableMessageItem, 'calibratedTsMs' | 'deviceId' | 'id'>,
  b: Pick<MergeableMessageItem, 'calibratedTsMs' | 'deviceId' | 'id'>
): number {
  const stampCmp = compareLwwStamps(a, b);
  if (stampCmp !== 0) {
    return stampCmp;
  }
  return compareCodePointStrings(a.id, b.id);
}

function defaultResolveMessageConflict<T extends MergeableMessageItem>(existing: T, incoming: T): T {
  if (existing.deleted !== incoming.deleted) {
    return incoming.deleted ? incoming : existing;
  }
  const existingStamp: LwwStamp = {
    calibratedTsMs: existing.updatedAtMs ?? existing.calibratedTsMs,
    deviceId: existing.deviceId
  };
  const incomingStamp: LwwStamp = {
    calibratedTsMs: incoming.updatedAtMs ?? incoming.calibratedTsMs,
    deviceId: incoming.deviceId
  };
  return compareLwwStamps(incomingStamp, existingStamp) >= 0 ? incoming : existing;
}

/**
 * Commutative, idempotent multi-device message merger ordered strictly by
 * `(calibratedTsMs, deviceId, id)`.
 */
export function mergeDeterministicMessages<T extends MergeableMessageItem>(
  existing: readonly T[],
  incoming: readonly T[],
  options?: MergeMessagesOptions<T>
): T[] {
  const resolve = options?.resolveConflict ?? defaultResolveMessageConflict;
  const byId = new Map<string, T>();

  for (const item of existing) {
    const prev = byId.get(item.id);
    byId.set(item.id, prev ? resolve(prev, item) : item);
  }

  for (const item of incoming) {
    const prev = byId.get(item.id);
    byId.set(item.id, prev ? resolve(prev, item) : item);
  }

  return Array.from(byId.values()).sort(compareOrderedMessages);
}

/**
 * Lightweight NTP-style clock offset estimator that calibrates local timestamps
 * against server time while smoothing jitter from high-RTT packets.
 */
export class ClockOffsetEstimator {
  private currentOffsetMs = 0;
  private bestRttMs = Number.POSITIVE_INFINITY;
  private samples = 0;

  get offsetMs(): number {
    return this.currentOffsetMs;
  }

  get sampleCount(): number {
    return this.samples;
  }

  recordSample(sample: ClockOffsetSample): number {
    const rttMs = Math.max(0, sample.localReceivedMs - sample.localSentMs);
    const midpointMs = sample.localSentMs + rttMs / 2;
    const rawOffsetMs = Math.round(sample.serverTimeMs - midpointMs);

    if (this.samples === 0) {
      this.currentOffsetMs = rawOffsetMs;
      this.bestRttMs = rttMs;
    } else if (rttMs <= this.bestRttMs * 1.25 + 20) {
      const alpha = rttMs < this.bestRttMs ? 0.6 : 0.3;
      this.currentOffsetMs = Math.round(this.currentOffsetMs * (1 - alpha) + rawOffsetMs * alpha);
      this.bestRttMs = Math.min(this.bestRttMs, rttMs);
    }

    this.samples += 1;
    return this.currentOffsetMs;
  }

  calibrateFromServerTime(serverTimeMs: number, localNowMs: number = Date.now()): number {
    return this.recordSample({
      localSentMs: localNowMs,
      localReceivedMs: localNowMs,
      serverTimeMs
    });
  }

  nowCalibrated(localNowMs: number = Date.now()): number {
    return Math.round(localNowMs + this.currentOffsetMs);
  }

  reset(): void {
    this.currentOffsetMs = 0;
    this.bestRttMs = Number.POSITIVE_INFINITY;
    this.samples = 0;
  }
}
