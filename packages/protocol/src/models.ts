import type { ModelTrustDomain } from './knowledge.js';

export type ProviderFamily = 'openai-compat' | 'anthropic' | 'gemini';
export type ProviderType = ProviderFamily;

export type ProviderDialect =
  | 'openai-standard'
  | 'deepseek-reasoning'
  | 'qwen-compatible'
  | 'glm-compatible'
  | 'minimax-compatible'
  | 'anthropic-messages'
  | 'gemini-native';

export type ExplicitReasoningEffort =
  | 'none'
  | 'minimal'
  | 'low'
  | 'medium'
  | 'high'
  | 'xhigh'
  | 'max';

/**
 * Canonical reasoning effort level across RPC, runtime kernel, native providers, and bridges.
 * `'default'` defers strictly to the model/provider's native default behavior without heuristic guessing.
 */
export type ReasoningEffortLevel = 'default' | ExplicitReasoningEffort;

export type ThinkingSupportMode = 'none' | 'always_on' | 'effort_levels';

/**
 * Provenance of a model's resolved thinking/reasoning metadata:
 * - `'remote'`: directly declared by the provider's remote models endpoint
 * - `'catalog'`: matched against Fugue's official vendor specification catalog
 * - `'manual'`: explicitly calibrated/overridden by the user
 */
export type ThinkingMetadataSource = 'remote' | 'catalog' | 'manual';

export const EXPLICIT_REASONING_EFFORTS: readonly ExplicitReasoningEffort[] = [
  'none',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max'
] as const;

export const DEFAULT_REASONING_EFFORTS: readonly ExplicitReasoningEffort[] = [
  'low',
  'medium',
  'high'
] as const;

export const ALL_REASONING_EFFORTS: readonly ExplicitReasoningEffort[] = [
  'low',
  'medium',
  'high',
  'max'
] as const;

const VALID_EXPLICIT_EFFORT_SET: ReadonlySet<string> = new Set<string>(EXPLICIT_REASONING_EFFORTS);

export function normalizeExplicitReasoningEffort(
  value: unknown
): ExplicitReasoningEffort | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }
  const normalized = value.trim().toLowerCase();
  if (VALID_EXPLICIT_EFFORT_SET.has(normalized)) {
    return normalized as ExplicitReasoningEffort;
  }
  return undefined;
}

/**
 * Normalizes persisted or external reasoning effort values (including legacy `'auto'`
 * from v0.1.x–v0.2.1 configs) into the canonical `ReasoningEffortLevel`.
 */
export function normalizeReasoningEffort(value: unknown): ReasoningEffortLevel | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }
  const normalized = value.trim().toLowerCase();
  if (normalized === 'default' || normalized === 'auto') {
    return 'default';
  }
  return normalizeExplicitReasoningEffort(normalized);
}

export interface ModelCapabilities {
  tools: boolean;
  thinking: boolean;
  vision: boolean;
  promptCaching: boolean;
  /**
   * Explicit thinking capability mode driving both UI controls and provider wire payloads:
   * - `'none'`: non-reasoning model (hide effort picker, never send effort params)
   * - `'always_on'`: fixed reasoning model (read-only indicator, no effort parameter)
   * - `'effort_levels'`: supports selectable explicit tiers listed in `supportedReasoningEfforts`
   */
  thinkingSupport?: ThinkingSupportMode;
  /** Exact explicit effort levels supported when `thinkingSupport === 'effort_levels'`. */
  supportedReasoningEfforts?: readonly ExplicitReasoningEffort[];
  /** Optional server-declared default effort level (e.g., DeepSeek `effort.default_level`). */
  defaultReasoningEffort?: ExplicitReasoningEffort;
}

export function resolveModelThinkingSupport(
  capabilities?: Pick<
    ModelCapabilities,
    'thinking' | 'thinkingSupport' | 'supportedReasoningEfforts' | 'defaultReasoningEffort'
  >
): {
  mode: ThinkingSupportMode;
  efforts: readonly ExplicitReasoningEffort[];
  defaultEffort?: ExplicitReasoningEffort;
} {
  if (!capabilities) {
    return { mode: 'none', efforts: [] };
  }
  if (capabilities.thinkingSupport === 'none') {
    return { mode: 'none', efforts: [] };
  }
  if (capabilities.thinkingSupport === 'always_on') {
    return { mode: 'always_on', efforts: [] };
  }
  if (capabilities.thinkingSupport === 'effort_levels') {
    const efforts =
      capabilities.supportedReasoningEfforts && capabilities.supportedReasoningEfforts.length > 0
        ? capabilities.supportedReasoningEfforts
        : DEFAULT_REASONING_EFFORTS;
    return {
      mode: 'effort_levels',
      efforts,
      ...(capabilities.defaultReasoningEffort !== undefined
        ? { defaultEffort: capabilities.defaultReasoningEffort }
        : {})
    };
  }
  if (capabilities.thinking) {
    return {
      mode: 'effort_levels',
      efforts:
        capabilities.supportedReasoningEfforts && capabilities.supportedReasoningEfforts.length > 0
          ? capabilities.supportedReasoningEfforts
          : DEFAULT_REASONING_EFFORTS,
      ...(capabilities.defaultReasoningEffort !== undefined
        ? { defaultEffort: capabilities.defaultReasoningEffort }
        : {})
    };
  }
  return { mode: 'none', efforts: [] };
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
  /** Logical provider account / preset slot (e.g. `'openai'`, `'deepseek'`, `'anthropic'`, `'gemini'`, `'custom'`). */
  providerId?: string;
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

/**
 * Deterministically resolves the logical provider account ID (`'openai'`, `'deepseek'`,
 * `'anthropic'`, `'gemini'`, `'custom'`, or explicit custom slug) so credentials and model
 * lists stay strictly isolated across OpenAI-compatible vendors.
 */
export function inferProviderAccountId(input: {
  provider: ProviderFamily;
  providerId?: string;
  dialect?: ProviderDialect;
  baseUrl?: string;
  modelId?: string;
}): string {
  const explicit = input.providerId?.trim().toLowerCase();
  if (explicit && explicit.length > 0) {
    if (explicit === 'openai-compat') {
      // Fall through to infer concrete preset from dialect/baseUrl/modelId.
    } else {
      return explicit;
    }
  }
  if (input.provider === 'anthropic') {
    return 'anthropic';
  }
  if (input.provider === 'gemini') {
    return 'gemini';
  }
  const normalizedUrl = (input.baseUrl ?? '').trim().toLowerCase();
  const normalizedModel = (input.modelId ?? '').trim().toLowerCase();
  if (
    input.dialect === 'deepseek-reasoning' ||
    normalizedUrl.includes('deepseek') ||
    /(?:^|\/)deepseek/i.test(normalizedModel)
  ) {
    return 'deepseek';
  }
  if (
    normalizedUrl.length > 0 &&
    !normalizedUrl.includes('api.openai.com') &&
    !normalizedUrl.includes('openai.com')
  ) {
    return 'custom';
  }
  if (
    input.dialect &&
    input.dialect !== 'openai-standard'
  ) {
    return 'custom';
  }
  return 'openai';
}

/**
 * Normalizes a provider base URL for deterministic composite registry keying.
 */
export function normalizeProviderBaseUrl(baseUrl?: string): string {
  const trimmed = (baseUrl ?? '').trim().toLowerCase();
  if (!trimmed) {
    return '';
  }
  return trimmed.replace(/\/+$/, '');
}

/**
 * Builds a composite `(accountId, baseUrl, modelId)` key so custom endpoints with colliding
 * model names (e.g. `gpt-4o` on a third-party relay) never silently inherit official model
 * trust domains or clearance tiers.
 */
export function buildScopedModelKey(input: {
  modelId: string;
  accountId?: string;
  providerId?: string;
  provider?: ProviderFamily;
  dialect?: ProviderDialect;
  baseUrl?: string;
}): string {
  const rawAccount = (input.accountId ?? input.providerId ?? '').trim().toLowerCase();
  const accountId =
    rawAccount.length > 0 && rawAccount !== 'openai-compat'
      ? rawAccount
      : input.provider
        ? inferProviderAccountId({
            provider: input.provider,
            providerId: input.providerId,
            dialect: input.dialect,
            baseUrl: input.baseUrl,
            modelId: input.modelId
          })
        : 'default';
  const normalizedUrl = normalizeProviderBaseUrl(input.baseUrl);
  return `${accountId}::${normalizedUrl}::${input.modelId.trim()}`;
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
 * Computes a sensible default `effectiveContextLimit` (sweet-spot compaction budget)
 * for any model's physical `maxContextWindow` and `maxOutputTokens`:
 * - `<= 128 KiB (131_072)`: 100% of `maxContextWindow` (e.g. `128_000 -> 128_000`)
 * - `128 KiB < W <= 256 KiB (262_144)`: ~90% rounded to 1K (e.g. `200_000 -> 180_000`, `256_000 -> 230_000`)
 * - `256 KiB < W <= 512 KiB (524_288)`: ~75% rounded to 1K (e.g. `400_000 -> 300_000`, `512_000 -> 384_000`)
 * - `W > 512 KiB`: `512_000` (e.g. 1M / 2M models default to a generous 512K sweet spot)
 * Always clamped within `[min(W, outputReserve + 4_096), W]`.
 */
export function computeDefaultEffectiveContextLimit(
  maxContextWindow: number,
  maxOutputTokens = DEFAULT_OUTPUT_RESERVE_CAP
): number {
  const safeMax = Number.isFinite(maxContextWindow)
    ? Math.max(1, Math.round(maxContextWindow))
    : 128_000;
  const safeOut = Number.isFinite(maxOutputTokens)
    ? Math.max(1_024, Math.round(maxOutputTokens))
    : DEFAULT_OUTPUT_RESERVE_CAP;

  let target: number;
  if (safeMax <= 131_072) {
    target = safeMax;
  } else if (safeMax <= 262_144) {
    target = Math.max(128_000, Math.round((safeMax * 0.9) / 1_000) * 1_000);
  } else if (safeMax <= 524_288) {
    target = Math.max(236_000, Math.round((safeMax * 0.75) / 1_000) * 1_000);
  } else {
    target = 512_000;
  }

  const reserve = computeOutputReserve({ maxOutputTokens: safeOut });
  const minValid = Math.min(safeMax, reserve + 4_096);
  return Math.min(safeMax, Math.max(minValid, target));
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
