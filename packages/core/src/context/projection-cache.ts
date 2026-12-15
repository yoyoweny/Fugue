import type { AnchoredStateCard } from '@fugue/protocol';
import type { RehydratedFileHeader } from './state-card-merger.js';

export interface CachedWindowProjection {
  readonly sessionId: string;
  readonly contextLimitBucket: number;
  readonly coveredPrefixLen: number;
  readonly lastCoveredMessageId: string;
  readonly coveredThroughTurn: number;
  readonly stateCard: AnchoredStateCard;
  readonly rehydratedFiles: RehydratedFileHeader[];
  readonly updatedAt: number;
}

/**
 * Quantizes a model's `effectiveContextLimit` into a deterministic cache bucket so
 * consecutive turns on the same (or similarly sized) model reuse their window-scoped
 * projection card without re-summarizing, while switching to a larger model cleanly
 * bypasses smaller-window projections.
 */
export function computeContextLimitBucket(effectiveContextLimit: number): number {
  const safe = Number.isFinite(effectiveContextLimit)
    ? Math.max(1, Math.round(effectiveContextLimit))
    : 128_000;
  if (safe <= 16_384) {
    return safe;
  }
  return Math.max(16_384, Math.floor(safe / 4_096) * 4_096);
}

/**
 * Non-destructive per-session, per-context-window cache of Tier-2 AnchoredStateCard projections.
 * Keyed strictly by `(sessionId, contextLimitBucket)` so switching Big -> Small -> Big
 * preserves full canonical verbatim history AND avoids redundant Small-model re-summarization.
 */
export class SessionProjectionCache {
  private readonly entries = new Map<string, CachedWindowProjection>();

  private makeKey(sessionId: string, contextLimitBucket: number): string {
    return `${sessionId}::${contextLimitBucket}`;
  }

  get(sessionId: string, effectiveContextLimit: number): CachedWindowProjection | undefined {
    const bucket = computeContextLimitBucket(effectiveContextLimit);
    return this.entries.get(this.makeKey(sessionId, bucket));
  }

  set(entry: Omit<CachedWindowProjection, 'contextLimitBucket' | 'updatedAt'> & {
    effectiveContextLimit: number;
    updatedAt?: number;
  }): CachedWindowProjection {
    const contextLimitBucket = computeContextLimitBucket(entry.effectiveContextLimit);
    const stored: CachedWindowProjection = {
      sessionId: entry.sessionId,
      contextLimitBucket,
      coveredPrefixLen: entry.coveredPrefixLen,
      lastCoveredMessageId: entry.lastCoveredMessageId,
      coveredThroughTurn: entry.coveredThroughTurn,
      stateCard: entry.stateCard,
      rehydratedFiles: [...entry.rehydratedFiles],
      updatedAt: entry.updatedAt ?? Date.now()
    };
    this.entries.set(this.makeKey(entry.sessionId, contextLimitBucket), stored);
    return stored;
  }

  hasAny(sessionId: string): boolean {
    const prefix = `${sessionId}::`;
    for (const key of this.entries.keys()) {
      if (key.startsWith(prefix)) {
        return true;
      }
    }
    return false;
  }

  clearSession(sessionId: string): void {
    const prefix = `${sessionId}::`;
    for (const key of Array.from(this.entries.keys())) {
      if (key.startsWith(prefix)) {
        this.entries.delete(key);
      }
    }
  }
}
