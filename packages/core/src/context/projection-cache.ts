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

export function computeClearanceCacheScope(
  trustDomain?: string,
  allowedTiers?: readonly string[]
): string {
  const td = trustDomain?.trim() || 'public_cloud';
  const tiers =
    allowedTiers && allowedTiers.length > 0
      ? [...new Set(allowedTiers)].sort().join(',')
      : 'default';
  return `${td}|${tiers}`;
}

export const DEFAULT_CLEARANCE_CACHE_SCOPE = computeClearanceCacheScope();

/**
 * Non-destructive per-session, per-context-window, per-clearance-scope cache of Tier-2
 * AnchoredStateCard projections. Keyed strictly by `(sessionId, contextLimitBucket, clearanceScope)`
 * so switching Big -> Small -> Big preserves verbatim history AND downgrading
 * `private_local -> public_cloud` never reuses a high-clearance cached StateCard.
 */
export class SessionProjectionCache {
  private readonly entries = new Map<string, CachedWindowProjection>();

  private makeKey(
    sessionId: string,
    contextLimitBucket: number,
    clearanceScope = DEFAULT_CLEARANCE_CACHE_SCOPE
  ): string {
    return `${sessionId}::${contextLimitBucket}::${clearanceScope}`;
  }

  get(
    sessionId: string,
    effectiveContextLimit: number,
    clearanceScope = DEFAULT_CLEARANCE_CACHE_SCOPE
  ): CachedWindowProjection | undefined {
    const bucket = computeContextLimitBucket(effectiveContextLimit);
    return this.entries.get(this.makeKey(sessionId, bucket, clearanceScope));
  }

  set(entry: Omit<CachedWindowProjection, 'contextLimitBucket' | 'updatedAt'> & {
    effectiveContextLimit: number;
    clearanceScope?: string;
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
    this.entries.set(
      this.makeKey(
        entry.sessionId,
        contextLimitBucket,
        entry.clearanceScope ?? DEFAULT_CLEARANCE_CACHE_SCOPE
      ),
      stored
    );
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
