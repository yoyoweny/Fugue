import {
  computeOutputReserve,
  computeTriggerThreshold,
  type ModelProfile,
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

    if (
      !Number.isSafeInteger(startLine) ||
      startLine < 1 ||
      !Number.isSafeInteger(parsedEnd) ||
      parsedEnd < 1
    ) {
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
