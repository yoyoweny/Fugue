import {
  computeOutputReserve,
  computeTriggerThreshold,
  EXPLICIT_REASONING_EFFORTS,
  type ExplicitReasoningEffort,
  type ModelTrustDomain,
  type ProviderModelConfigItem,
  type ThinkingSupportMode
} from '@fugue/protocol';

export const TRUST_DOMAINS: readonly ModelTrustDomain[] = [
  'public_cloud',
  'enterprise_lan',
  'private_local',
  'external_bridge'
];

export const MODAL_EFFORT_TIERS: readonly ExplicitReasoningEffort[] = EXPLICIT_REASONING_EFFORTS;
export const SLIDER_STEP_TOKENS = 4_096;

export function formatCompactTokens(tokens: number): string {
  const safe = Math.max(0, Number.isFinite(tokens) ? tokens : 0);
  if (safe >= 1_000_000) {
    const m = (safe / 1_000_000).toFixed(1).replace(/\.0$/, '');
    return `${m}M`;
  }
  return `${Math.round(safe / 1_000)}K`;
}

export function parsePositiveIntegerDraft(raw: string): number | undefined {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return undefined;
  }
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return undefined;
  }
  return Math.round(parsed);
}

export function resolveWireProtocolLabel(
  model: ProviderModelConfigItem,
  mode: ThinkingSupportMode,
  standardChatLabel: string
): string {
  if (mode === 'none') {
    return standardChatLabel;
  }
  if (model.provider === 'gemini') {
    if (mode === 'effort_levels' && /gemini-[34]/i.test(model.modelId)) {
      return 'Gemini thinkingLevel';
    }
    return 'Gemini thinkingBudget';
  }
  if (model.provider === 'anthropic') {
    return mode === 'effort_levels' ? 'Anthropic adaptive effort' : 'Anthropic thinking';
  }
  if (model.dialect === 'deepseek-reasoning') {
    return 'DeepSeek reasoning_effort';
  }
  if (model.dialect === 'qwen-compatible') {
    return 'Qwen enable_thinking';
  }
  if (model.dialect === 'glm-compatible') {
    return 'GLM thinking';
  }
  return 'OpenAI reasoning_effort';
}

export interface ContextSliderMetrics {
  safeMaxWindow: number;
  safeOutput: number;
  minContextLimit: number;
  clampedContextLimit: number;
  triggerThreshold: number;
  maxSliderStep: number;
  currentSliderStep: number;
  rangePct: number;
}

export function computeContextSliderMetrics(
  maxContextWindow: number,
  effectiveContextLimit: number,
  maxOutputTokens: number
): ContextSliderMetrics {
  const safeMaxWindow = Math.max(8_192, maxContextWindow);
  const safeOutput = Math.max(1_024, Math.min(safeMaxWindow - 4_096, maxOutputTokens));
  const reserve = computeOutputReserve({ maxOutputTokens: safeOutput });
  const minContextLimit = Math.min(safeMaxWindow, reserve + 4_096);
  const clampedContextLimit = Math.max(
    minContextLimit,
    Math.min(safeMaxWindow, effectiveContextLimit)
  );
  const triggerThreshold = computeTriggerThreshold({
    maxContextWindow: safeMaxWindow,
    effectiveContextLimit: clampedContextLimit,
    maxOutputTokens: safeOutput
  });

  // Map range to discrete 4K steps with the final step pinned to exact `safeMaxWindow`
  // so ceilings like 200K or 1,048,576 are always reachable.
  const sliderSpan = Math.max(0, safeMaxWindow - minContextLimit);
  const maxSliderStep = sliderSpan > 0 ? Math.ceil(sliderSpan / SLIDER_STEP_TOKENS) : 0;
  const currentSliderStep =
    maxSliderStep === 0
      ? 0
      : clampedContextLimit >= safeMaxWindow
        ? maxSliderStep
        : Math.min(
            maxSliderStep,
            Math.max(0, Math.round((clampedContextLimit - minContextLimit) / SLIDER_STEP_TOKENS))
          );
  const rangePct =
    maxSliderStep === 0
      ? 100
      : Math.max(0, Math.min(100, Math.round((currentSliderStep / maxSliderStep) * 100)));

  return {
    safeMaxWindow,
    safeOutput,
    minContextLimit,
    clampedContextLimit,
    triggerThreshold,
    maxSliderStep,
    currentSliderStep,
    rangePct
  };
}
