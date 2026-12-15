import {
  computeOutputReserve,
  computeTriggerThreshold,
  type AnchoredStateCard,
  type ModelPricingPerMillion,
  type ModelProfile,
  type ModifiedFileLedgerEntry,
  type RuledOutHypothesisEntry,
  type TokenUsage
} from '@fugue/protocol';

// -----------------------------------------------------------------------------
// 1. Inline Knowledge Citation Parser (`[[cite:docId#Lstart-Lend]]`)
// -----------------------------------------------------------------------------

export interface CitationTextSegment {
  type: 'text';
  text: string;
}

export interface CitationBadgeSegment {
  type: 'citation';
  raw: string;
  docId: string;
  startLine: number;
  endLine: number;
  label: string;
}

export type CitationSegment = CitationTextSegment | CitationBadgeSegment;

const CITATION_REGEX = /\[\[cite:([A-Za-z0-9._:/-]+)#L(\d+)(?:-L(\d+))?\]\]/g;

/**
 * Parses `[[cite:docId#Lstart-Lend]]` (and single-line `[[cite:docId#L45]]`) provenance
 * markers into structured inline text and clickable citation segments without dropping any text.
 */
export function parseCitations(text: string): CitationSegment[] {
  if (text.length === 0) {
    return [];
  }

  const segments: CitationSegment[] = [];
  let cursor = 0;
  CITATION_REGEX.lastIndex = 0;

  let match: RegExpExecArray | null;
  while ((match = CITATION_REGEX.exec(text)) !== null) {
    const raw = match[0];
    const docId = match[1];
    const rawStart = match[2];
    const rawEnd = match[3];

    if (!docId || !rawStart) {
      continue;
    }

    const startLine = Number.parseInt(rawStart, 10);
    const parsedEnd = rawEnd ? Number.parseInt(rawEnd, 10) : startLine;

    if (!Number.isSafeInteger(startLine) || startLine < 1 || !Number.isSafeInteger(parsedEnd) || parsedEnd < 1) {
      continue;
    }

    const endLine = Math.max(startLine, parsedEnd);

    if (match.index > cursor) {
      segments.push({
        type: 'text',
        text: text.slice(cursor, match.index)
      });
    }

    const lineRangeLabel = endLine === startLine ? `L${startLine}` : `L${startLine}-L${endLine}`;
    segments.push({
      type: 'citation',
      raw,
      docId,
      startLine,
      endLine,
      label: `${docId}#${lineRangeLabel}`
    });

    cursor = match.index + raw.length;
  }

  if (cursor < text.length) {
    segments.push({
      type: 'text',
      text: text.slice(cursor)
    });
  }

  return segments;
}

// -----------------------------------------------------------------------------
// 2. Sweet-Spot Context Fill Gauge
// -----------------------------------------------------------------------------

export type SweetSpotHealthStatus = 'optimal' | 'approaching' | 'compacting';

export type SweetSpotLimitsInput =
  | Pick<ModelProfile, 'maxContextWindow' | 'effectiveContextLimit' | 'maxOutputTokens'>
  | {
      triggerThreshold: number;
      effectiveContextLimit?: number;
      maxContextWindow?: number;
      outputReserve?: number;
    };

export interface SweetSpotGaugeMetrics {
  estimatedInputTokens: number;
  effectiveContextLimit: number;
  maxContextWindow: number;
  outputReserve: number;
  triggerThreshold: number;
  fillRatio: number;
  fillPercent: number;
  remainingHeadroom: number;
  overflowTokens: number;
  status: SweetSpotHealthStatus;
}

const APPROACHING_RATIO_THRESHOLD = 0.78;

export function computeSweetSpotGauge(
  estimatedInputTokens: number,
  modelOrLimits: SweetSpotLimitsInput
): SweetSpotGaugeMetrics {
  const safeEstimated = Number.isFinite(estimatedInputTokens)
    ? Math.max(0, Math.round(estimatedInputTokens))
    : 0;

  let triggerThreshold: number;
  let outputReserve: number;
  let effectiveContextLimit: number;
  let maxContextWindow: number;

  if ('triggerThreshold' in modelOrLimits) {
    triggerThreshold = Math.max(1, Math.round(modelOrLimits.triggerThreshold));
    outputReserve = Math.max(0, Math.round(modelOrLimits.outputReserve ?? 0));
    effectiveContextLimit = Math.max(
      triggerThreshold,
      Math.round(modelOrLimits.effectiveContextLimit ?? triggerThreshold + outputReserve)
    );
    maxContextWindow = Math.max(
      effectiveContextLimit,
      Math.round(modelOrLimits.maxContextWindow ?? effectiveContextLimit)
    );
  } else {
    outputReserve = computeOutputReserve(modelOrLimits);
    triggerThreshold = Math.max(1, computeTriggerThreshold(modelOrLimits));
    effectiveContextLimit = modelOrLimits.effectiveContextLimit;
    maxContextWindow = modelOrLimits.maxContextWindow;
  }

  const fillRatio = safeEstimated / triggerThreshold;
  const fillPercent = Math.min(100, Math.max(0, Math.round(fillRatio * 1000) / 10));
  const remainingHeadroom = Math.max(0, triggerThreshold - safeEstimated);
  const overflowTokens = Math.max(0, safeEstimated - triggerThreshold);

  let status: SweetSpotHealthStatus = 'optimal';
  if (fillRatio >= 1) {
    status = 'compacting';
  } else if (fillRatio >= APPROACHING_RATIO_THRESHOLD) {
    status = 'approaching';
  }

  return {
    estimatedInputTokens: safeEstimated,
    effectiveContextLimit,
    maxContextWindow,
    outputReserve,
    triggerThreshold,
    fillRatio,
    fillPercent,
    remainingHeadroom,
    overflowTokens,
    status
  };
}

// -----------------------------------------------------------------------------
// 3. Prefix Cache Hit & Latency Metrics
// -----------------------------------------------------------------------------

export type LatencyBand = 'fast' | 'normal' | 'slow' | 'unknown';

export interface CacheHitMetrics {
  inputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  uncachedInputTokens: number;
  outputTokens: number;
  reasoningTokens: number;
  cacheHitRatio: number;
  cacheHitPercent: number;
  ttftMs: number | null;
  latencyBand: LatencyBand;
  latencySummary: string;
}

export function computeCacheHitMetrics(usage: TokenUsage, ttftMs?: number): CacheHitMetrics {
  const inputTokens = Math.max(0, Math.round(usage.inputTokens));
  const cacheReadTokens = Math.max(0, Math.round(usage.cacheReadTokens));
  const cacheWriteTokens = Math.max(0, Math.round(usage.cacheWriteTokens));
  const outputTokens = Math.max(0, Math.round(usage.outputTokens));
  const reasoningTokens = Math.max(0, Math.round(usage.reasoningTokens ?? 0));

  const cacheHitRatio =
    inputTokens > 0 ? Math.min(1, Math.max(0, cacheReadTokens / inputTokens)) : 0;
  const cacheHitPercent = Math.round(cacheHitRatio * 1000) / 10;
  const uncachedInputTokens = Math.max(0, inputTokens - cacheReadTokens);

  const normalizedTtft =
    ttftMs !== undefined && Number.isFinite(ttftMs) && ttftMs >= 0 ? Math.round(ttftMs) : null;

  let latencyBand: LatencyBand = 'unknown';
  let latencySummary = 'No TTFT sample';

  if (normalizedTtft !== null) {
    if (normalizedTtft <= 600) {
      latencyBand = 'fast';
    } else if (normalizedTtft <= 1_800) {
      latencyBand = 'normal';
    } else {
      latencyBand = 'slow';
    }
    latencySummary = `${normalizedTtft} ms TTFT (${latencyBand})`;
  }

  return {
    inputTokens,
    cacheReadTokens,
    cacheWriteTokens,
    uncachedInputTokens,
    outputTokens,
    reasoningTokens,
    cacheHitRatio,
    cacheHitPercent,
    ttftMs: normalizedTtft,
    latencyBand,
    latencySummary
  };
}

// -----------------------------------------------------------------------------
// 4. 7-Slot AnchoredStateCard Compaction Diff
// -----------------------------------------------------------------------------

export interface StringSlotDiff {
  added: string[];
  removed: string[];
  unchangedCount: number;
}

export interface ModifiedFileLedgerDiff {
  added: ModifiedFileLedgerEntry[];
  removed: ModifiedFileLedgerEntry[];
  changed: Array<{
    path: string;
    before: ModifiedFileLedgerEntry;
    after: ModifiedFileLedgerEntry;
  }>;
  unchangedCount: number;
}

export interface RuledOutHypothesisDiff {
  added: RuledOutHypothesisEntry[];
  removed: RuledOutHypothesisEntry[];
  changed: Array<{
    issue: string;
    before: RuledOutHypothesisEntry;
    after: RuledOutHypothesisEntry;
  }>;
  unchangedCount: number;
}

export interface ActiveFocusSlotDiff {
  changed: boolean;
  before: string | null;
  after: string;
}

export interface StateCardDiff {
  previousGeneration: number | null;
  nextGeneration: number;
  slot1_goalAndHardConstraintsRef: StringSlotDiff;
  slot2_architecturalConsensus: StringSlotDiff;
  slot3_modifiedFilesLedger: ModifiedFileLedgerDiff;
  slot4_ruledOutHypothesesAndFixes: RuledOutHypothesisDiff;
  slot5_keyUserDirectivesVerbatim: StringSlotDiff;
  slot6_currentActiveFocus: ActiveFocusSlotDiff;
  slot7_pendingNextSteps: StringSlotDiff;
  totalAdded: number;
  totalRemoved: number;
  totalChanged: number;
  hasAnyDiff: boolean;
}

function diffStringSlot(previous: readonly string[], next: readonly string[]): StringSlotDiff {
  const prevSet = new Set(previous);
  const nextSet = new Set(next);

  const added: string[] = [];
  const removed: string[] = [];
  let unchangedCount = 0;

  for (const item of next) {
    if (prevSet.has(item)) {
      unchangedCount += 1;
    } else {
      added.push(item);
    }
  }

  for (const item of previous) {
    if (!nextSet.has(item)) {
      removed.push(item);
    }
  }

  return { added, removed, unchangedCount };
}

function stringArraysEqual(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) {
    return false;
  }
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) {
      return false;
    }
  }
  return true;
}

function diffModifiedFilesLedger(
  previous: readonly ModifiedFileLedgerEntry[],
  next: readonly ModifiedFileLedgerEntry[]
): ModifiedFileLedgerDiff {
  const prevByPath = new Map<string, ModifiedFileLedgerEntry>();
  for (const entry of previous) {
    prevByPath.set(entry.path, entry);
  }
  const nextByPath = new Map<string, ModifiedFileLedgerEntry>();
  for (const entry of next) {
    nextByPath.set(entry.path, entry);
  }

  const added: ModifiedFileLedgerEntry[] = [];
  const removed: ModifiedFileLedgerEntry[] = [];
  const changed: ModifiedFileLedgerDiff['changed'] = [];
  let unchangedCount = 0;

  for (const nextEntry of next) {
    const prevEntry = prevByPath.get(nextEntry.path);
    if (!prevEntry) {
      added.push(nextEntry);
      continue;
    }
    const isSame =
      prevEntry.changeSummary === nextEntry.changeSummary &&
      stringArraysEqual(prevEntry.symbolsChanged, nextEntry.symbolsChanged);
    if (isSame) {
      unchangedCount += 1;
    } else {
      changed.push({
        path: nextEntry.path,
        before: prevEntry,
        after: nextEntry
      });
    }
  }

  for (const prevEntry of previous) {
    if (!nextByPath.has(prevEntry.path)) {
      removed.push(prevEntry);
    }
  }

  return { added, removed, changed, unchangedCount };
}

function diffRuledOutHypotheses(
  previous: readonly RuledOutHypothesisEntry[],
  next: readonly RuledOutHypothesisEntry[]
): RuledOutHypothesisDiff {
  const prevByIssue = new Map<string, RuledOutHypothesisEntry>();
  for (const entry of previous) {
    prevByIssue.set(entry.issue, entry);
  }
  const nextByIssue = new Map<string, RuledOutHypothesisEntry>();
  for (const entry of next) {
    nextByIssue.set(entry.issue, entry);
  }

  const added: RuledOutHypothesisEntry[] = [];
  const removed: RuledOutHypothesisEntry[] = [];
  const changed: RuledOutHypothesisDiff['changed'] = [];
  let unchangedCount = 0;

  for (const nextEntry of next) {
    const prevEntry = prevByIssue.get(nextEntry.issue);
    if (!prevEntry) {
      added.push(nextEntry);
      continue;
    }
    const isSame =
      prevEntry.failedAttempt === nextEntry.failedAttempt &&
      prevEntry.rootCauseOrResolution === nextEntry.rootCauseOrResolution;
    if (isSame) {
      unchangedCount += 1;
    } else {
      changed.push({
        issue: nextEntry.issue,
        before: prevEntry,
        after: nextEntry
      });
    }
  }

  for (const prevEntry of previous) {
    if (!nextByIssue.has(prevEntry.issue)) {
      removed.push(prevEntry);
    }
  }

  return { added, removed, changed, unchangedCount };
}

/**
 * Computes an exact structural before/after diff across all 7 slots of `AnchoredStateCard`.
 */
export function computeStateCardDiff(
  previousCard: AnchoredStateCard | undefined,
  nextCard: AnchoredStateCard
): StateCardDiff {
  const slot1 = diffStringSlot(
    previousCard?.slot1_goalAndHardConstraintsRef ?? [],
    nextCard.slot1_goalAndHardConstraintsRef
  );
  const slot2 = diffStringSlot(
    previousCard?.slot2_architecturalConsensus ?? [],
    nextCard.slot2_architecturalConsensus
  );
  const slot3 = diffModifiedFilesLedger(
    previousCard?.slot3_modifiedFilesLedger ?? [],
    nextCard.slot3_modifiedFilesLedger
  );
  const slot4 = diffRuledOutHypotheses(
    previousCard?.slot4_ruledOutHypothesesAndFixes ?? [],
    nextCard.slot4_ruledOutHypothesesAndFixes
  );
  const slot5 = diffStringSlot(
    previousCard?.slot5_keyUserDirectivesVerbatim ?? [],
    nextCard.slot5_keyUserDirectivesVerbatim
  );
  const slot6: ActiveFocusSlotDiff = {
    changed: previousCard ? previousCard.slot6_currentActiveFocus !== nextCard.slot6_currentActiveFocus : true,
    before: previousCard ? previousCard.slot6_currentActiveFocus : null,
    after: nextCard.slot6_currentActiveFocus
  };
  const slot7 = diffStringSlot(
    previousCard?.slot7_pendingNextSteps ?? [],
    nextCard.slot7_pendingNextSteps
  );

  const totalAdded =
    slot1.added.length +
    slot2.added.length +
    slot3.added.length +
    slot4.added.length +
    slot5.added.length +
    slot7.added.length;
  const totalRemoved =
    slot1.removed.length +
    slot2.removed.length +
    slot3.removed.length +
    slot4.removed.length +
    slot5.removed.length +
    slot7.removed.length;
  const totalChanged =
    slot3.changed.length + slot4.changed.length + (slot6.changed ? 1 : 0);

  return {
    previousGeneration: previousCard ? previousCard.compactionGeneration : null,
    nextGeneration: nextCard.compactionGeneration,
    slot1_goalAndHardConstraintsRef: slot1,
    slot2_architecturalConsensus: slot2,
    slot3_modifiedFilesLedger: slot3,
    slot4_ruledOutHypothesesAndFixes: slot4,
    slot5_keyUserDirectivesVerbatim: slot5,
    slot6_currentActiveFocus: slot6,
    slot7_pendingNextSteps: slot7,
    totalAdded,
    totalRemoved,
    totalChanged,
    hasAnyDiff: totalAdded > 0 || totalRemoved > 0 || totalChanged > 0
  };
}

// -----------------------------------------------------------------------------
// 5. Estimated Turn & Session Cost Observability (Read-Only — Zero Budget Caps)
// -----------------------------------------------------------------------------

export interface TurnEstimatedCost {
  inputCostUsd: number;
  cacheReadCostUsd: number;
  cacheWriteCostUsd: number;
  outputCostUsd: number;
  totalCostUsd: number;
  /** Estimated USD saved versus billing cache-read tokens at full uncached input rate. */
  cacheSavingsUsd: number;
}

export interface SessionEstimatedCost {
  totalCostUsd: number;
  cacheSavingsUsd: number;
  pricedTurnCount: number;
  totalTurnCount: number;
}

export interface TurnUsageCostInput {
  modelId?: string;
  usage?: TokenUsage;
}

const TOKENS_PER_MILLION = 1_000_000;

/**
 * Computes read-only estimated USD spend for a single turn from `TokenUsage` and
 * `ModelProfile.pricingPerMillion`. Returns `null` when usage or pricing is absent.
 */
export function computeTurnEstimatedCost(
  usage: TokenUsage | undefined,
  pricing: ModelPricingPerMillion | undefined
): TurnEstimatedCost | null {
  if (!usage || !pricing) {
    return null;
  }

  const inputRate = Number.isFinite(pricing.input) ? Math.max(0, pricing.input) : 0;
  const cacheReadRate =
    pricing.cacheRead !== undefined && Number.isFinite(pricing.cacheRead)
      ? Math.max(0, pricing.cacheRead)
      : inputRate;
  const cacheWriteRate =
    pricing.cacheWrite !== undefined && Number.isFinite(pricing.cacheWrite)
      ? Math.max(0, pricing.cacheWrite)
      : inputRate;
  const outputRate = Number.isFinite(pricing.output) ? Math.max(0, pricing.output) : 0;

  const inputTokens = Math.max(0, Math.round(usage.inputTokens));
  const cacheReadTokens = Math.max(0, Math.round(usage.cacheReadTokens));
  const cacheWriteTokens = Math.max(0, Math.round(usage.cacheWriteTokens));
  const outputTokens = Math.max(0, Math.round(usage.outputTokens));

  const cachedTotal = cacheReadTokens + cacheWriteTokens;
  const uncachedInputTokens =
    inputTokens >= cachedTotal ? inputTokens - cachedTotal : inputTokens;

  const inputCostUsd = (uncachedInputTokens * inputRate) / TOKENS_PER_MILLION;
  const cacheReadCostUsd = (cacheReadTokens * cacheReadRate) / TOKENS_PER_MILLION;
  const cacheWriteCostUsd = (cacheWriteTokens * cacheWriteRate) / TOKENS_PER_MILLION;
  const outputCostUsd = (outputTokens * outputRate) / TOKENS_PER_MILLION;
  const totalCostUsd = inputCostUsd + cacheReadCostUsd + cacheWriteCostUsd + outputCostUsd;
  const cacheSavingsUsd =
    cacheReadTokens > 0 && inputRate > cacheReadRate
      ? (cacheReadTokens * (inputRate - cacheReadRate)) / TOKENS_PER_MILLION
      : 0;

  return {
    inputCostUsd,
    cacheReadCostUsd,
    cacheWriteCostUsd,
    outputCostUsd,
    totalCostUsd,
    cacheSavingsUsd
  };
}

/**
 * Aggregates read-only estimated USD spend across a session's turns.
 * Returns `null` when no turn has both token usage and resolved model pricing.
 */
export function computeSessionEstimatedCost(
  turns: readonly TurnUsageCostInput[],
  activeModel?: Pick<ModelProfile, 'id' | 'pricingPerMillion'>,
  modelsById?: ReadonlyMap<string, Pick<ModelProfile, 'id' | 'pricingPerMillion'>>
): SessionEstimatedCost | null {
  let totalCostUsd = 0;
  let cacheSavingsUsd = 0;
  let pricedTurnCount = 0;

  for (const turn of turns) {
    if (!turn.usage) {
      continue;
    }
    const resolvedPricing = modelsById
      ? (turn.modelId ? modelsById.get(turn.modelId)?.pricingPerMillion : undefined) ??
        (activeModel && (!turn.modelId || activeModel.id === turn.modelId)
          ? activeModel.pricingPerMillion
          : undefined)
      : activeModel?.pricingPerMillion;
    const cost = computeTurnEstimatedCost(turn.usage, resolvedPricing);
    if (!cost) {
      continue;
    }
    totalCostUsd += cost.totalCostUsd;
    cacheSavingsUsd += cost.cacheSavingsUsd;
    pricedTurnCount += 1;
  }

  if (pricedTurnCount === 0) {
    return null;
  }

  return {
    totalCostUsd,
    cacheSavingsUsd,
    pricedTurnCount,
    totalTurnCount: turns.length
  };
}

/** Formats a USD cost estimate compactly for Inspector telemetry tiles. */
export function formatUsdCost(usd: number): string {
  if (!Number.isFinite(usd) || usd <= 0) {
    return '$0.00';
  }
  if (usd < 0.0001) {
    return '<$0.0001';
  }
  if (usd < 0.01) {
    return `$${usd.toFixed(4)}`;
  }
  if (usd < 1) {
    return `$${usd.toFixed(3)}`;
  }
  return `$${usd.toFixed(2)}`;
}
