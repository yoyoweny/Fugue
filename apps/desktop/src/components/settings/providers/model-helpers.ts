import {
  computeDefaultEffectiveContextLimit,
  inferProviderAccountId,
  type AcpAgentDescriptor,
  type AcpConfigureAgentRpcParams,
  type AcpPresetId,
  type ModelProfile,
  type ModelUpdateConfigRpcParams,
  type ProviderFamily,
  type ProviderFetchedModelItem,
  type ProviderModelConfigItem
} from '@fugue/protocol';
import { ownRecordGet } from '../../../state/helpers/preferences-storage';
import {
  inferManualDialect,
  inferTrustDomainFromBaseUrl,
  splitCommandArgs,
  type ApiProviderPreset
} from '../shared';

export function mergeProviderModelsList(options: {
  activePreset?: ApiProviderPreset;
  fetchedModelsByAccount?: Record<string, ProviderFetchedModelItem[]>;
  fetchedModelsByProvider: Partial<Record<ProviderFamily, ProviderFetchedModelItem[]>>;
  configuredModels: readonly ProviderModelConfigItem[];
  activeBaseUrlValue: string;
}): ProviderModelConfigItem[] {
  const {
    activePreset,
    fetchedModelsByAccount,
    fetchedModelsByProvider,
    configuredModels,
    activeBaseUrlValue
  } = options;
  if (!activePreset) {
    return [];
  }

  const merged = new Map<string, ProviderModelConfigItem>();
  const fetched =
    fetchedModelsByAccount !== undefined
      ? (ownRecordGet(fetchedModelsByAccount, activePreset.id) ?? [])
      : (ownRecordGet(fetchedModelsByProvider, activePreset.family) ?? []).filter(
          (item) =>
            inferProviderAccountId({
              provider: item.provider,
              providerId: item.providerId,
              dialect: item.dialect,
              modelId: item.id
            }) === activePreset.id
        );

  const trimmedBaseUrl = activeBaseUrlValue.trim();

  for (const item of fetched) {
    const itemAccountId = inferProviderAccountId({
      provider: item.provider,
      providerId: item.providerId ?? activePreset.id,
      dialect: item.dialect,
      baseUrl: trimmedBaseUrl || undefined,
      modelId: item.id
    });
    if (itemAccountId !== activePreset.id) {
      continue;
    }
    merged.set(item.id, {
      modelId: item.id,
      displayName: item.displayName,
      provider: item.provider,
      providerId: activePreset.id,
      dialect: item.dialect,
      enabled: false,
      maxContextWindow: item.maxContextWindow,
      effectiveContextLimit: item.effectiveContextLimit,
      maxOutputTokens: item.maxOutputTokens,
      trustDomain: 'public_cloud',
      ...(trimmedBaseUrl ? { baseUrl: trimmedBaseUrl } : {}),
      ...(item.thinkingSupport !== undefined ? { thinkingSupport: item.thinkingSupport } : {}),
      ...(item.supportedReasoningEfforts !== undefined
        ? { supportedReasoningEfforts: [...item.supportedReasoningEfforts] }
        : {}),
      ...(item.defaultReasoningEffort !== undefined
        ? { defaultReasoningEffort: item.defaultReasoningEffort }
        : {}),
      ...(item.thinkingMetadataSource !== undefined
        ? { thinkingMetadataSource: item.thinkingMetadataSource }
        : {})
    });
  }

  for (const cfg of configuredModels) {
    const cfgAccountId = inferProviderAccountId({
      provider: cfg.provider,
      providerId: cfg.providerId,
      dialect: cfg.dialect,
      baseUrl: cfg.baseUrl,
      modelId: cfg.modelId
    });
    if (cfgAccountId === activePreset.id) {
      merged.set(cfg.modelId, cfg);
    }
  }

  return Array.from(merged.values());
}

export function buildManualModelConfigParams(options: {
  modelId: string;
  activePreset: ApiProviderPreset;
  activeBaseUrlValue: string;
  configuredModels: readonly ProviderModelConfigItem[];
  providerModelsList: readonly ProviderModelConfigItem[];
  models?: readonly ModelProfile[];
}): ModelUpdateConfigRpcParams {
  const {
    modelId,
    activePreset,
    activeBaseUrlValue,
    configuredModels,
    providerModelsList,
    models
  } = options;
  const existingCfg = configuredModels.find((c) => c.modelId === modelId);
  const existingFetched = providerModelsList.find((c) => c.modelId === modelId);
  const catalogMatch = models?.find(
    (profile) => profile.id === modelId || profile.id.toLowerCase() === modelId.toLowerCase()
  );

  const trimmedBaseUrl = activeBaseUrlValue.trim();
  const maxContextWindow =
    existingCfg?.maxContextWindow ??
    existingFetched?.maxContextWindow ??
    catalogMatch?.maxContextWindow ??
    128_000;
  const maxOutputTokens =
    existingCfg?.maxOutputTokens ??
    existingFetched?.maxOutputTokens ??
    catalogMatch?.maxOutputTokens ??
    8_192;
  const effectiveContextLimit =
    existingCfg?.effectiveContextLimit ??
    existingFetched?.effectiveContextLimit ??
    catalogMatch?.effectiveContextLimit ??
    computeDefaultEffectiveContextLimit(maxContextWindow, maxOutputTokens);
  const dialect =
    existingCfg?.dialect ??
    existingFetched?.dialect ??
    (catalogMatch && catalogMatch.provider === activePreset.family
      ? catalogMatch.dialect
      : inferManualDialect(modelId, trimmedBaseUrl, activePreset.dialect));
  const trustDomain =
    existingCfg?.trustDomain ??
    catalogMatch?.trustDomain ??
    inferTrustDomainFromBaseUrl(trimmedBaseUrl);
  const thinkingSupport =
    existingCfg?.thinkingSupport ??
    existingFetched?.thinkingSupport ??
    catalogMatch?.capabilities.thinkingSupport;
  const supportedReasoningEfforts =
    existingCfg?.supportedReasoningEfforts ??
    existingFetched?.supportedReasoningEfforts ??
    (catalogMatch?.capabilities.supportedReasoningEfforts
      ? [...catalogMatch.capabilities.supportedReasoningEfforts]
      : undefined);
  const defaultReasoningEffort =
    existingCfg?.defaultReasoningEffort ??
    existingFetched?.defaultReasoningEffort ??
    catalogMatch?.capabilities.defaultReasoningEffort;
  const thinkingMetadataSource =
    existingCfg?.thinkingMetadataSource ??
    existingFetched?.thinkingMetadataSource ??
    'catalog';

  return {
    modelId,
    enabled: true,
    displayName:
      existingCfg?.displayName ??
      existingFetched?.displayName ??
      catalogMatch?.displayName ??
      modelId,
    provider: activePreset.family,
    providerId: activePreset.id,
    dialect,
    maxContextWindow,
    effectiveContextLimit,
    maxOutputTokens,
    trustDomain,
    ...(thinkingSupport !== undefined ? { thinkingSupport } : {}),
    ...(supportedReasoningEfforts !== undefined
      ? { supportedReasoningEfforts: [...supportedReasoningEfforts] }
      : {}),
    ...(defaultReasoningEffort !== undefined ? { defaultReasoningEffort } : {}),
    thinkingMetadataSource,
    ...(trimmedBaseUrl ? { baseUrl: trimmedBaseUrl } : {})
  };
}

export interface AcpDraftValues {
  nameDraft?: string;
  commandDraft?: string;
  argsDraft?: string;
  modelDraft?: string;
  fallbackDraft?: string;
}

export function buildAcpConfigureParams(options: {
  id: string;
  presetId: AcpPresetId | 'custom';
  fallbackDisplayName: string;
  defaultCommand: string;
  defaultArgs: readonly string[];
  descriptor?: AcpAgentDescriptor;
  drafts: AcpDraftValues;
  enabled: boolean;
  probeNow: boolean;
  defaultModelOverride?: string;
  fallbackModelOverride?: string;
  resetCommandDefaults?: boolean;
}): AcpConfigureAgentRpcParams {
  const {
    id,
    presetId,
    fallbackDisplayName,
    defaultCommand,
    defaultArgs,
    descriptor,
    drafts,
    enabled,
    probeNow,
    defaultModelOverride,
    fallbackModelOverride,
    resetCommandDefaults
  } = options;

  const commandVal = resetCommandDefaults
    ? defaultCommand
    : (drafts.commandDraft ?? descriptor?.command ?? defaultCommand).trim();
  const argsVal = resetCommandDefaults
    ? [...defaultArgs]
    : drafts.argsDraft !== undefined
      ? splitCommandArgs(drafts.argsDraft)
      : [...(descriptor?.args ?? defaultArgs)];
  const nameVal = (drafts.nameDraft ?? descriptor?.displayName ?? fallbackDisplayName).trim();
  const hasModelDraft = defaultModelOverride !== undefined || drafts.modelDraft !== undefined;
  const modelVal =
    defaultModelOverride !== undefined
      ? defaultModelOverride
      : drafts.modelDraft !== undefined
        ? drafts.modelDraft
        : descriptor?.defaultModel;
  const fallbackVal =
    fallbackModelOverride !== undefined
      ? fallbackModelOverride
      : (drafts.fallbackDraft ?? descriptor?.fallbackModelId ?? '');

  return {
    id,
    presetId,
    ...(nameVal ? { displayName: nameVal } : {}),
    enabled,
    ...(commandVal ? { command: commandVal } : {}),
    args: argsVal,
    ...(modelVal?.trim()
      ? { defaultModel: modelVal.trim() }
      : hasModelDraft
        ? { defaultModel: null }
        : {}),
    fallbackModelId: fallbackVal.trim() ? fallbackVal.trim() : null,
    probeNow
  };
}
