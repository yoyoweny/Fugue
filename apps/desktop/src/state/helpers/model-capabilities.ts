import { isGenericEngineModelAlias } from '@fugue/client-core';
import {
  DEFAULT_REASONING_EFFORTS,
  inferProviderAccountId,
  isAcpEngineType,
  normalizeExplicitReasoningEffort,
  normalizeReasoningEffort,
  resolveModelThinkingSupport,
  type AcpAgentDescriptor,
  type AcpSessionConfigOption,
  type AcpSessionHandleState,
  type AcpSessionModelInfo,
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

function findMatchingAcpModel(
  models: readonly AcpSessionModelInfo[] | undefined,
  modelId: string
): AcpSessionModelInfo | undefined {
  if (!models || models.length === 0) return undefined;
  const exact = models.find((m) => m.modelId === modelId);
  if (exact) return exact;
  const lower = modelId.toLowerCase();
  return models.find((m) => m.modelId.toLowerCase() === lower);
}

function resolveCapabilityFromThoughtConfigOptions(
  configOptions: readonly AcpSessionConfigOption[] | undefined
): ResolvedThinkingCapability | undefined {
  if (!configOptions || configOptions.length === 0) return undefined;
  const thoughtOpt = configOptions.find(
    (opt) => opt.category === 'thought_level' || /thought|reason|effort/i.test(opt.id)
  );
  if (!thoughtOpt) return undefined;
  const seen = new Set<ExplicitReasoningEffort>();
  const efforts: ExplicitReasoningEffort[] = [];
  for (const choice of thoughtOpt.options) {
    const norm = normalizeExplicitReasoningEffort(choice.value);
    if (norm && !seen.has(norm)) {
      seen.add(norm);
      efforts.push(norm);
    }
  }
  if (efforts.length === 0) return undefined;
  const defaultEffort = normalizeExplicitReasoningEffort(thoughtOpt.currentValue);
  return {
    mode: 'effort_levels',
    efforts,
    ...(defaultEffort !== undefined ? { defaultEffort } : {})
  };
}

/**
 * Resolves the authoritative thinking capability for an engine + concrete model pair.
 * Strictly hides thinking controls (`mode: 'none'`) whenever no concrete model is selected
 * (empty or generic engine alias like `'acp:codex'` / `'codex-default'`), and derives ACP
 * reasoning tiers from discovered per-model metadata or advertised `thought_level` configOptions.
 */
export function resolveActiveThinkingCapability(
  engineType: AgentEngineType,
  modelId: string,
  models: readonly ModelProfile[],
  configuredModels: readonly ProviderModelConfigItem[],
  acpAgents?: readonly AcpAgentDescriptor[],
  acpHandleState?: AcpSessionHandleState
): ResolvedThinkingCapability {
  const cleanModelId = modelId.trim();
  if (!cleanModelId || isGenericEngineModelAlias(engineType, cleanModelId)) {
    return { mode: 'none', efforts: [] };
  }

  if (engineType !== 'native') {
    const liveHandle =
      acpHandleState && acpHandleState.engineType === engineType ? acpHandleState : undefined;
    const acpDesc = acpAgents?.find(
      (a) => a.engineType === engineType || (engineType === 'bridge:codex' && a.engineType === 'acp:codex')
    );

    const matchedModel =
      findMatchingAcpModel(liveHandle?.availableModels, cleanModelId) ??
      findMatchingAcpModel(acpDesc?.discoveredModels, cleanModelId);
    if (matchedModel) {
      if (matchedModel.supportedReasoningEfforts && matchedModel.supportedReasoningEfforts.length > 0) {
        return {
          mode: 'effort_levels',
          efforts: [...matchedModel.supportedReasoningEfforts],
          ...(matchedModel.defaultReasoningEffort !== undefined
            ? { defaultEffort: matchedModel.defaultReasoningEffort }
            : {})
        };
      }
      // Explicitly discovered model with no supported reasoning efforts -> check configOptions or hide.
      const fromOpts =
        resolveCapabilityFromThoughtConfigOptions(liveHandle?.configOptions) ??
        resolveCapabilityFromThoughtConfigOptions(acpDesc?.discoveredConfigOptions);
      return fromOpts ?? { mode: 'none', efforts: [] };
    }

    const fromConfigOpts =
      resolveCapabilityFromThoughtConfigOptions(liveHandle?.configOptions) ??
      resolveCapabilityFromThoughtConfigOptions(acpDesc?.discoveredConfigOptions);
    if (fromConfigOpts) {
      return fromConfigOpts;
    }

    // Conservative Codex fallback ONLY when a concrete model slug is selected and local
    // models_cache metadata is unavailable.
    if (engineType === 'acp:codex' || engineType === 'bridge:codex') {
      return {
        mode: 'effort_levels',
        efforts: DEFAULT_REASONING_EFFORTS
      };
    }
    if (engineType === 'bridge:opencode' || isAcpEngineType(engineType)) {
      return { mode: 'none', efforts: [] };
    }
  }

  const configured = configuredModels.find((item) => item.modelId === cleanModelId);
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

  const profile = models.find((m) => m.id === cleanModelId);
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
  configuredModels: readonly ProviderModelConfigItem[],
  acpAgents?: readonly AcpAgentDescriptor[],
  acpHandleState?: AcpSessionHandleState
): ReasoningEffortLevel {
  const normalized = normalizeReasoningEffort(requested) ?? 'default';
  const cap = resolveActiveThinkingCapability(
    engineType,
    modelId,
    models,
    configuredModels,
    acpAgents,
    acpHandleState
  );
  if (cap.mode !== 'effort_levels') {
    return 'default';
  }
  if (normalized === 'default' || cap.efforts.includes(normalized)) {
    return normalized;
  }
  return 'default';
}
