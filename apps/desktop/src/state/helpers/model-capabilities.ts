import {
  ALL_REASONING_EFFORTS,
  DEFAULT_REASONING_EFFORTS,
  inferProviderAccountId,
  isAcpEngineType,
  normalizeReasoningEffort,
  resolveModelThinkingSupport,
  type AgentEngineType,
  type ExplicitReasoningEffort,
  type ModelProfile,
  type ProviderModelConfigItem,
  type ReasoningEffortLevel,
  type ThinkingSupportMode
} from '@fugue/protocol';

export function syncModelProfileFromConfig(
  existingModels: readonly ModelProfile[],
  config: ProviderModelConfigItem
): ModelProfile[] {
  const existing = existingModels.find((m) => m.id === config.modelId);
  const resolvedProviderId = inferProviderAccountId({
    provider: config.provider,
    providerId: config.providerId ?? existing?.providerId,
    dialect: config.dialect,
    baseUrl: config.baseUrl ?? existing?.baseUrl,
    modelId: config.modelId
  });
  const resolvedMode =
    config.thinkingSupport ??
    existing?.capabilities.thinkingSupport ??
    (existing?.capabilities.thinking ? 'effort_levels' : 'none');
  const resolvedEfforts =
    resolvedMode === 'effort_levels'
      ? config.supportedReasoningEfforts && config.supportedReasoningEfforts.length > 0
        ? [...config.supportedReasoningEfforts]
        : existing?.capabilities.supportedReasoningEfforts &&
            existing.capabilities.supportedReasoningEfforts.length > 0
          ? [...existing.capabilities.supportedReasoningEfforts]
          : [...DEFAULT_REASONING_EFFORTS]
      : undefined;

  const resolvedDefaultEffort =
    resolvedMode === 'effort_levels'
      ? (config.defaultReasoningEffort ?? existing?.capabilities.defaultReasoningEffort)
      : undefined;

  if (existing) {
    return existingModels.map((m) =>
      m.id === config.modelId
        ? {
            ...m,
            displayName: config.displayName,
            provider: config.provider,
            providerId: resolvedProviderId,
            dialect: config.dialect,
            maxContextWindow: config.maxContextWindow,
            effectiveContextLimit: config.effectiveContextLimit,
            maxOutputTokens: config.maxOutputTokens,
            capabilities: {
              ...m.capabilities,
              thinking: resolvedMode !== 'none',
              thinkingSupport: resolvedMode,
              ...(resolvedEfforts !== undefined
                ? { supportedReasoningEfforts: resolvedEfforts }
                : { supportedReasoningEfforts: undefined }),
              ...(resolvedDefaultEffort !== undefined
                ? { defaultReasoningEffort: resolvedDefaultEffort }
                : { defaultReasoningEffort: undefined })
            },
            trustDomain: config.trustDomain,
            ...(config.baseUrl !== undefined ? { baseUrl: config.baseUrl } : {})
          }
        : m
    );
  }
  const created: ModelProfile = {
    id: config.modelId,
    displayName: config.displayName,
    provider: config.provider,
    providerId: resolvedProviderId,
    dialect: config.dialect,
    ...(config.baseUrl !== undefined ? { baseUrl: config.baseUrl } : {}),
    maxContextWindow: config.maxContextWindow,
    effectiveContextLimit: config.effectiveContextLimit,
    maxOutputTokens: config.maxOutputTokens,
    capabilities: {
      tools: true,
      thinking: resolvedMode !== 'none',
      vision: config.provider !== 'openai-compat' || config.dialect === 'openai-standard',
      promptCaching: config.trustDomain !== 'private_local',
      thinkingSupport: resolvedMode,
      ...(resolvedEfforts !== undefined ? { supportedReasoningEfforts: resolvedEfforts } : {}),
      ...(resolvedDefaultEffort !== undefined
        ? { defaultReasoningEffort: resolvedDefaultEffort }
        : {})
    },
    trustDomain: config.trustDomain
  };
  return [...existingModels, created];
}

export interface ResolvedThinkingCapability {
  mode: ThinkingSupportMode;
  efforts: readonly ExplicitReasoningEffort[];
  defaultEffort?: ExplicitReasoningEffort;
}

/**
 * Resolves the authoritative thinking capability for an engine + model pair across
 * Codex CLI bridges, configured user overrides, and built-in model profiles.
 */
export function resolveActiveThinkingCapability(
  engineType: AgentEngineType,
  modelId: string,
  models: readonly ModelProfile[],
  configuredModels: readonly ProviderModelConfigItem[]
): ResolvedThinkingCapability {
  if (engineType === 'bridge:codex' || engineType === 'acp:codex') {
    return {
      mode: 'effort_levels',
      efforts: ALL_REASONING_EFFORTS
    };
  }
  if (engineType === 'bridge:opencode' || isAcpEngineType(engineType)) {
    return { mode: 'none', efforts: [] };
  }

  const configured = configuredModels.find((item) => item.modelId === modelId);
  if (configured?.thinkingSupport !== undefined) {
    if (configured.thinkingSupport === 'none') {
      return { mode: 'none', efforts: [] };
    }
    if (configured.thinkingSupport === 'always_on') {
      return { mode: 'always_on', efforts: [] };
    }
    const efforts =
      configured.supportedReasoningEfforts && configured.supportedReasoningEfforts.length > 0
        ? configured.supportedReasoningEfforts
        : DEFAULT_REASONING_EFFORTS;
    return {
      mode: 'effort_levels',
      efforts,
      ...(configured.defaultReasoningEffort !== undefined
        ? { defaultEffort: configured.defaultReasoningEffort }
        : {})
    };
  }

  const profile = models.find((m) => m.id === modelId);
  if (profile) {
    return resolveModelThinkingSupport(profile.capabilities);
  }

  return { mode: 'none', efforts: [] };
}

export function clampEffortForCapability(
  engineType: AgentEngineType,
  modelId: string,
  requested: ReasoningEffortLevel | undefined,
  models: readonly ModelProfile[],
  configuredModels: readonly ProviderModelConfigItem[]
): ReasoningEffortLevel {
  const normalized = normalizeReasoningEffort(requested) ?? 'default';
  const cap = resolveActiveThinkingCapability(engineType, modelId, models, configuredModels);
  if (cap.mode !== 'effort_levels') {
    return 'default';
  }
  if (normalized === 'default' || cap.efforts.includes(normalized)) {
    return normalized;
  }
  return 'default';
}
