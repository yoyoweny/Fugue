import type { ModelPricingPerMillion, ModelProfile, TokenUsage } from '@fugue/protocol';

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
