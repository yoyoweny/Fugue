import type { ModelTrustDomain } from './knowledge.js';

export type ProviderFamily = 'openai-compat' | 'anthropic' | 'gemini';

export type ProviderDialect =
  | 'openai-standard'
  | 'deepseek-reasoning'
  | 'qwen-compatible'
  | 'glm-compatible'
  | 'minimax-compatible'
  | 'anthropic-messages'
  | 'gemini-native';

export interface ModelCapabilities {
  tools: boolean;
  thinking: boolean;
  vision: boolean;
  promptCaching: boolean;
}

export interface ModelPricingPerMillion {
  input: number;
  cacheRead?: number;
  cacheWrite?: number;
  output: number;
}

export interface ModelProfile {
  id: string;
  displayName: string;
  provider: ProviderFamily;
  dialect: ProviderDialect;
  baseUrl?: string;
  maxContextWindow: number;
  effectiveContextLimit: number;
  maxOutputTokens: number;
  capabilities: ModelCapabilities;
  pricingPerMillion?: ModelPricingPerMillion;
  /** Optional trust domain used by Layer 2 ACL to determine allowed KB clearance tiers. */
  trustDomain?: ModelTrustDomain;
}

export const DEFAULT_OUTPUT_RESERVE_CAP = 16_384;

/**
 * Validates that a model's user-configured sweet-spot budget stays strictly
 * within physical bounds and leaves positive input headroom.
 */
export function validateSweetSpotConfig(profile: ModelProfile): void {
  if (profile.maxContextWindow <= 0) {
    throw new RangeError(`maxContextWindow must be positive, got ${profile.maxContextWindow}`);
  }
  if (
    profile.effectiveContextLimit <= 0 ||
    profile.effectiveContextLimit > profile.maxContextWindow
  ) {
    throw new RangeError(
      `effectiveContextLimit (${profile.effectiveContextLimit}) must be within (0, ${profile.maxContextWindow}]`
    );
  }
  const reserve = computeOutputReserve(profile);
  if (profile.effectiveContextLimit <= reserve) {
    throw new RangeError(
      `effectiveContextLimit (${profile.effectiveContextLimit}) must exceed outputReserve (${reserve})`
    );
  }
}

export function computeOutputReserve(profile: Pick<ModelProfile, 'maxOutputTokens'>): number {
  return Math.min(Math.max(profile.maxOutputTokens, 1_024), DEFAULT_OUTPUT_RESERVE_CAP);
}

/**
 * Exact sweet-spot compaction trigger formula:
 * TriggerThreshold = effectiveContextLimit - outputReserve
 */
export function computeTriggerThreshold(
  profile: Pick<ModelProfile, 'maxContextWindow' | 'effectiveContextLimit' | 'maxOutputTokens'>
): number {
  return profile.effectiveContextLimit - computeOutputReserve(profile);
}
