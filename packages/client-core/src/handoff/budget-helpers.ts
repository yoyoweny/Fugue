const DEFAULT_EFFECTIVE_CONTEXT_TOKENS = 128_000;
const MIN_HANDOFF_TOKENS = 1_200;
const MAX_HANDOFF_TOKENS = 16_000;
const HANDOFF_CONTEXT_RATIO = 0.08;
const STATE_CARD_BUDGET_RATIO = 0.3;
const MIN_STATE_CARD_TOKENS = 400;
const MAX_STATE_CARD_TOKENS = 4_096;

export interface HandoffTokenBudget {
  effectiveContextTokens: number;
  totalTokens: number;
  stateCardTokens: number;
  recentTurnsTokens: number;
  totalChars: number;
  stateCardChars: number;
  recentTurnsChars: number;
  maxRecentTurns: number;
}

/**
 * Bilingual conservative token estimator (ASCII ~4 chars/token, CJK/non-ASCII ~1.4 chars/token,
 * astral emoji 1.0 token per surrogate pair).
 */
export function estimateHandoffTokens(text: string): number {
  if (!text) {
    return 0;
  }
  let units = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        units += 1.0;
        i += 1;
        continue;
      }
    }
    units += code <= 0x7f ? 0.25 : 0.7;
  }
  return Math.max(1, Math.ceil(units));
}

/**
 * Surrogate-safe token-aware truncation guaranteeing `estimateHandoffTokens(result) <= maxTokens`
 * even for 100% CJK or emoji text (preventing 2.8x token-budget overshoots).
 */
export function truncateToTokenBudget(
  text: string,
  maxTokens: number,
  suffix = '...'
): string {
  if (maxTokens === Number.POSITIVE_INFINITY) {
    return text;
  }
  const safeMax = Number.isFinite(maxTokens) ? Math.max(1, Math.floor(maxTokens)) : 1;
  if (estimateHandoffTokens(text) <= safeMax) {
    return text;
  }
  const suffixTokens = estimateHandoffTokens(suffix);
  const effectiveSuffix = suffixTokens < safeMax ? suffix : '';
  const unitLimit = Math.max(0.25, safeMax - (effectiveSuffix ? suffixTokens : 0));

  let units = 0;
  let endIndex = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    let step = 1;
    let charUnits = code <= 0x7f ? 0.25 : 0.7;
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        step = 2;
        charUnits = 1.0;
      }
    }
    if (units + charUnits > unitLimit) {
      break;
    }
    units += charUnits;
    endIndex = i + step;
    if (step === 2) {
      i += 1;
    }
  }
  return `${text.slice(0, endIndex).trimEnd()}${effectiveSuffix}`;
}

/**
 * Computes a dynamic cross-engine handoff budget scaled to the target engine's
 * effective context window so small windows stay compact while large windows
 * retain richer recent continuity.
 */
export function computeHandoffTokenBudget(effectiveContextTokens?: number): HandoffTokenBudget {
  const effective =
    typeof effectiveContextTokens === 'number' &&
    Number.isFinite(effectiveContextTokens) &&
    effectiveContextTokens > 0
      ? Math.floor(effectiveContextTokens)
      : DEFAULT_EFFECTIVE_CONTEXT_TOKENS;

  const scaledTotal = Math.round(effective * HANDOFF_CONTEXT_RATIO);
  const totalTokens = Math.min(MAX_HANDOFF_TOKENS, Math.max(MIN_HANDOFF_TOKENS, scaledTotal));
  const stateCardTokens = Math.min(
    MAX_STATE_CARD_TOKENS,
    Math.max(MIN_STATE_CARD_TOKENS, Math.round(totalTokens * STATE_CARD_BUDGET_RATIO))
  );
  const recentTurnsTokens = Math.max(400, totalTokens - stateCardTokens);
  const maxRecentTurns =
    effective <= 32_768 ? 4 : effective <= 65_536 ? 8 : effective <= 131_072 ? 12 : 16;

  return {
    effectiveContextTokens: effective,
    totalTokens,
    stateCardTokens,
    recentTurnsTokens,
    totalChars: totalTokens * 4,
    stateCardChars: stateCardTokens * 4,
    recentTurnsChars: recentTurnsTokens * 4,
    maxRecentTurns
  };
}
