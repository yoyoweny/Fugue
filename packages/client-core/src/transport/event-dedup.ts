export interface EventDeduplicatorOptions {
  /** Maximum distinct event IDs retained in the FIFO dedup window (default: 4096). */
  maxEventIds?: number;
  /** Maximum distinct sequence scopes retained before oldest scope is evicted (default: 512). */
  maxScopes?: number;
}

export interface EventDedupResult {
  accepted: boolean;
  reason: 'accepted' | 'duplicate_seq' | 'duplicate_id';
  previousSeq: number;
  gapDetected: boolean;
}

const DEFAULT_MAX_EVENT_IDS = 4096;
const DEFAULT_MAX_SCOPES = 512;

/**
 * Bounded event deduplicator combining per-scope monotonic sequence cursors
 * and an O(1) bounded FIFO window of event IDs.
 */
export class BoundedEventDeduplicator {
  private readonly maxEventIds: number;
  private readonly maxScopes: number;
  private readonly scopeSeqs = new Map<string, number>();
  private readonly seenIds = new Set<string>();

  constructor(options: EventDeduplicatorOptions = {}) {
    this.maxEventIds = Math.max(1, options.maxEventIds ?? DEFAULT_MAX_EVENT_IDS);
    this.maxScopes = Math.max(1, options.maxScopes ?? DEFAULT_MAX_SCOPES);
  }

  get trackedEventIdCount(): number {
    return this.seenIds.size;
  }

  get trackedScopeCount(): number {
    return this.scopeSeqs.size;
  }

  getLastSeq(scopeKey: string): number {
    return this.scopeSeqs.get(scopeKey) ?? 0;
  }

  seedSeq(scopeKey: string, seq: number): void {
    const normalized = Math.max(0, Math.floor(seq));
    const current = this.scopeSeqs.get(scopeKey) ?? 0;
    if (normalized > current || !this.scopeSeqs.has(scopeKey)) {
      this.setScopeSeq(scopeKey, Math.max(current, normalized));
    }
  }

  hasEventId(eventId: string): boolean {
    return this.seenIds.has(eventId);
  }

  acceptEventId(eventId: string): boolean {
    if (!eventId) {
      return true;
    }
    if (this.seenIds.has(eventId)) {
      return false;
    }
    this.recordEventId(eventId);
    return true;
  }

  acceptSeq(scopeKey: string, seq: number): EventDedupResult {
    const previousSeq = this.scopeSeqs.get(scopeKey) ?? 0;
    if (seq <= previousSeq) {
      return {
        accepted: false,
        reason: 'duplicate_seq',
        previousSeq,
        gapDetected: false
      };
    }
    const gapDetected = previousSeq > 0 && seq > previousSeq + 1;
    this.setScopeSeq(scopeKey, seq);
    return {
      accepted: true,
      reason: 'accepted',
      previousSeq,
      gapDetected
    };
  }

  acceptEnvelope(params: {
    scopeKey: string;
    seq?: number;
    eventId?: string;
  }): EventDedupResult {
    const previousSeq = this.scopeSeqs.get(params.scopeKey) ?? 0;
    if (params.eventId && this.seenIds.has(params.eventId)) {
      return {
        accepted: false,
        reason: 'duplicate_id',
        previousSeq,
        gapDetected: false
      };
    }

    let gapDetected = false;
    if (params.seq !== undefined) {
      if (params.seq <= previousSeq) {
        return {
          accepted: false,
          reason: 'duplicate_seq',
          previousSeq,
          gapDetected: false
        };
      }
      gapDetected = previousSeq > 0 && params.seq > previousSeq + 1;
      this.setScopeSeq(params.scopeKey, params.seq);
    }

    if (params.eventId) {
      this.recordEventId(params.eventId);
    }

    return {
      accepted: true,
      reason: 'accepted',
      previousSeq,
      gapDetected
    };
  }

  resetScope(scopeKey: string): void {
    this.scopeSeqs.delete(scopeKey);
  }

  clear(): void {
    this.scopeSeqs.clear();
    this.seenIds.clear();
  }

  private recordEventId(eventId: string): void {
    if (this.seenIds.size >= this.maxEventIds) {
      const oldest = this.seenIds.values().next().value;
      if (oldest !== undefined) {
        this.seenIds.delete(oldest);
      }
    }
    this.seenIds.add(eventId);
  }

  private setScopeSeq(scopeKey: string, seq: number): void {
    if (this.scopeSeqs.has(scopeKey)) {
      this.scopeSeqs.delete(scopeKey);
    } else if (this.scopeSeqs.size >= this.maxScopes) {
      const oldest = this.scopeSeqs.keys().next().value;
      if (oldest !== undefined) {
        this.scopeSeqs.delete(oldest);
      }
    }
    this.scopeSeqs.set(scopeKey, seq);
  }
}
