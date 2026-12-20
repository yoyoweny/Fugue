import { useEffect, useMemo, useState } from 'react';
import type {
  ModelProfile,
  ModelUpdateConfigRpcParams,
  ProviderCredentialStatus,
  ProviderFamily,
  ProviderFetchedModelItem,
  ProviderFetchModelsRpcResult,
  ProviderModelConfigItem
} from '@fugue/protocol';
import { getMessages, type EffectiveLocale } from '../../../i18n';
import { ownRecordGet } from '../../../state/helpers/preferences-storage';
import {
  resolveCredentialForPreset,
  resolveCredentialVisualState,
  type ApiProviderPreset
} from '../shared';
import { buildManualModelConfigParams, mergeProviderModelsList } from './model-helpers';

export interface UseApiProviderControllerOptions {
  locale: EffectiveLocale;
  resetNonce: number;
  activePreset?: ApiProviderPreset;
  isVaultBlocked: boolean;
  credentials: ProviderCredentialStatus[];
  providerAccounts?: ProviderCredentialStatus[];
  models?: ModelProfile[];
  configuredModels: ProviderModelConfigItem[];
  fetchedModelsByProvider: Partial<Record<ProviderFamily, ProviderFetchedModelItem[]>>;
  fetchedModelsByAccount?: Record<string, ProviderFetchedModelItem[]>;
  onSaveCredential: (
    provider: ProviderFamily,
    apiKey: string,
    baseUrl?: string,
    providerId?: string
  ) => Promise<void>;
  onUpdateBaseUrl?: (
    provider: ProviderFamily,
    baseUrl: string,
    providerId?: string
  ) => Promise<void>;
  onClearCredential: (provider: ProviderFamily, providerId?: string) => Promise<void>;
  onFetchProviderModels: (
    provider: ProviderFamily,
    apiKey?: string,
    baseUrl?: string,
    providerId?: string
  ) => Promise<ProviderFetchModelsRpcResult>;
  onUpdateModelConfig: (params: ModelUpdateConfigRpcParams) => Promise<void>;
  onRemoveModel?: (modelId: string) => Promise<void>;
  onModelRemoved: (modelId: string) => void;
  onError: (message: string | null) => void;
}

export function useApiProviderController({
  locale,
  resetNonce,
  activePreset,
  isVaultBlocked,
  credentials,
  providerAccounts,
  models,
  configuredModels,
  fetchedModelsByProvider,
  fetchedModelsByAccount,
  onSaveCredential,
  onUpdateBaseUrl,
  onClearCredential,
  onFetchProviderModels,
  onUpdateModelConfig,
  onRemoveModel,
  onModelRemoved,
  onError
}: UseApiProviderControllerOptions) {
  const m = getMessages(locale);

  const [keyDrafts, setKeyDrafts] = useState<Record<string, string>>({});
  const [urlDrafts, setUrlDrafts] = useState<Record<string, string>>({});
  const [manualModelDraft, setManualModelDraft] = useState('');
  const [modelSearchQuery, setModelSearchQuery] = useState('');
  const [fetchStatusNote, setFetchStatusNote] = useState<string | null>(null);
  const [busyKey, setBusyKey] = useState(false);
  const [fetchingModels, setFetchingModels] = useState(false);
  const [removingModelId, setRemovingModelId] = useState<string | null>(null);

  useEffect(() => {
    setFetchStatusNote(null);
    setManualModelDraft('');
    setModelSearchQuery('');
  }, [resetNonce]);

  const resetTabTransientState = () => {
    setFetchStatusNote(null);
    setManualModelDraft('');
    setModelSearchQuery('');
  };

  const activeCredential = activePreset
    ? resolveCredentialForPreset(activePreset, providerAccounts, credentials)
    : undefined;
  const activeVisualState = resolveCredentialVisualState(activeCredential);
  const activeBaseUrlValue = activePreset
    ? (ownRecordGet(urlDrafts, activePreset.id) ??
        activeCredential?.baseUrl ??
        activePreset.defaultBaseUrl)
    : '';
  const activeKeyDraft = activePreset ? (ownRecordGet(keyDrafts, activePreset.id) ?? '') : '';

  const hasSavedVaultCredential = Boolean(
    activeCredential?.configured && activeCredential.source === 'vault'
  );
  const baseUrlDirty = Boolean(
    activePreset &&
      hasSavedVaultCredential &&
      ownRecordGet(urlDrafts, activePreset.id) !== undefined &&
      activeBaseUrlValue.trim() !== (activeCredential?.baseUrl ?? '').trim()
  );
  const canUpdateBaseUrlOnly = Boolean(!activeKeyDraft.trim() && baseUrlDirty && onUpdateBaseUrl);

  const configuredModelIds = useMemo(
    () => new Set(configuredModels.map((item) => item.modelId)),
    [configuredModels]
  );

  const providerModelsList = useMemo(
    () =>
      mergeProviderModelsList({
        activePreset,
        fetchedModelsByAccount,
        fetchedModelsByProvider,
        configuredModels,
        activeBaseUrlValue
      }),
    [activePreset, fetchedModelsByAccount, fetchedModelsByProvider, configuredModels, activeBaseUrlValue]
  );

  const filteredProviderModels = useMemo(() => {
    const q = modelSearchQuery.trim().toLowerCase();
    if (!q) return providerModelsList;
    return providerModelsList.filter(
      (item) =>
        item.modelId.toLowerCase().includes(q) || item.displayName.toLowerCase().includes(q)
    );
  }, [providerModelsList, modelSearchQuery]);

  const clearUrlDraft = (presetId: string) =>
    setUrlDrafts((prev) => {
      const next = { ...prev };
      delete next[presetId];
      return next;
    });

  const handleSaveCredential = async () => {
    if (!activePreset || isVaultBlocked) return;
    const apiKey = activeKeyDraft.trim();
    if (!apiKey) {
      if (!canUpdateBaseUrlOnly || !onUpdateBaseUrl) return;
      onError(null);
      setBusyKey(true);
      try {
        await onUpdateBaseUrl(activePreset.family, activeBaseUrlValue.trim(), activePreset.id);
        clearUrlDraft(activePreset.id);
      } catch (err) {
        onError(err instanceof Error ? err.message : String(err));
      } finally {
        setBusyKey(false);
      }
      return;
    }
    onError(null);
    setBusyKey(true);
    try {
      await onSaveCredential(
        activePreset.family,
        apiKey,
        activeBaseUrlValue.trim() || undefined,
        activePreset.id
      );
      setKeyDrafts((prev) => ({ ...prev, [activePreset.id]: '' }));
      clearUrlDraft(activePreset.id);
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyKey(false);
    }
  };

  const handleClearCredential = async () => {
    if (!activePreset || isVaultBlocked) return;
    onError(null);
    setFetchStatusNote(null);
    setBusyKey(true);
    try {
      await onClearCredential(activePreset.family, activePreset.id);
      setKeyDrafts((prev) => ({ ...prev, [activePreset.id]: '' }));
      clearUrlDraft(activePreset.id);
      setManualModelDraft('');
      setModelSearchQuery('');
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyKey(false);
    }
  };

  const handleFetchModels = async () => {
    if (!activePreset) return;
    const enteredKey = activeKeyDraft.trim();
    onError(null);
    setFetchStatusNote(null);
    setFetchingModels(true);
    try {
      const result = await onFetchProviderModels(
        activePreset.family,
        enteredKey || undefined,
        activeBaseUrlValue.trim() || undefined,
        activePreset.id
      );
      if (enteredKey && result.source === 'remote') {
        setKeyDrafts((prev) => ({ ...prev, [activePreset.id]: '' }));
        setFetchStatusNote(result.warning ?? m.settings.fetchSuccessAndSaved(result.models.length));
      } else {
        setFetchStatusNote(
          result.warning ?? m.settings.fetchSuccess(result.models.length, result.source)
        );
      }
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    } finally {
      setFetchingModels(false);
    }
  };

  const handleToggleModel = async (item: ProviderModelConfigItem, nextEnabled: boolean) => {
    onError(null);
    try {
      if (
        !isVaultBlocked &&
        nextEnabled &&
        !activeCredential?.configured &&
        activeKeyDraft.trim() &&
        activePreset
      ) {
        await onSaveCredential(
          activePreset.family,
          activeKeyDraft.trim(),
          activeBaseUrlValue.trim() || undefined,
          activePreset.id
        );
        setKeyDrafts((prev) => ({ ...prev, [activePreset.id]: '' }));
      }
      const targetProviderId = activePreset?.id ?? item.providerId;
      const targetBaseUrl = item.baseUrl || activeBaseUrlValue.trim() || undefined;
      await onUpdateModelConfig({
        modelId: item.modelId,
        enabled: nextEnabled,
        displayName: item.displayName,
        provider: item.provider,
        ...(targetProviderId ? { providerId: targetProviderId } : {}),
        dialect: item.dialect,
        maxContextWindow: item.maxContextWindow,
        effectiveContextLimit: item.effectiveContextLimit,
        ...(item.effectiveContextLimitCustomized ? { effectiveContextLimitCustomized: true } : {}),
        maxOutputTokens: item.maxOutputTokens,
        trustDomain: item.trustDomain,
        ...(item.thinkingSupport !== undefined ? { thinkingSupport: item.thinkingSupport } : {}),
        ...(item.supportedReasoningEfforts !== undefined
          ? { supportedReasoningEfforts: [...item.supportedReasoningEfforts] }
          : {}),
        ...(item.defaultReasoningEffort !== undefined
          ? { defaultReasoningEffort: item.defaultReasoningEffort }
          : {}),
        ...(item.thinkingMetadataSource !== undefined
          ? { thinkingMetadataSource: item.thinkingMetadataSource }
          : {}),
        ...(targetBaseUrl ? { baseUrl: targetBaseUrl } : {})
      });
      if (nextEnabled && !activeCredential?.configured && !activeKeyDraft.trim()) {
        onError(m.settings.missingCredentialToggleWarn);
      }
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleAddManualModel = async () => {
    if (!activePreset) return;
    const modelId = manualModelDraft.trim();
    if (!modelId) return;
    onError(null);
    try {
      if (!isVaultBlocked && !activeCredential?.configured && activeKeyDraft.trim()) {
        await onSaveCredential(
          activePreset.family,
          activeKeyDraft.trim(),
          activeBaseUrlValue.trim() || undefined,
          activePreset.id
        );
        setKeyDrafts((prev) => ({ ...prev, [activePreset.id]: '' }));
      }
      await onUpdateModelConfig(
        buildManualModelConfigParams({
          modelId,
          activePreset,
          activeBaseUrlValue,
          configuredModels,
          providerModelsList,
          models
        })
      );
      setManualModelDraft('');
      if (!activeCredential?.configured && !activeKeyDraft.trim()) {
        onError(m.settings.missingCredentialToggleWarn);
      }
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleRemoveModel = async (modelId: string) => {
    if (!onRemoveModel) return;
    onError(null);
    setRemovingModelId(modelId);
    try {
      await onRemoveModel(modelId);
      onModelRemoved(modelId);
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    } finally {
      setRemovingModelId((prev) => (prev === modelId ? null : prev));
    }
  };

  return {
    activeCredential,
    activeVisualState,
    activeBaseUrlValue,
    activeKeyDraft,
    canUpdateBaseUrlOnly,
    configuredModelIds,
    providerModelsList,
    filteredProviderModels,
    modelSearchQuery,
    manualModelDraft,
    fetchStatusNote,
    busyKey,
    fetchingModels,
    removingModelId,
    resetTabTransientState,
    setBaseUrlDraft: (presetId: string, val: string) =>
      setUrlDrafts((prev) => ({ ...prev, [presetId]: val })),
    setApiKeyDraft: (presetId: string, val: string) =>
      setKeyDrafts((prev) => ({ ...prev, [presetId]: val })),
    setModelSearchQuery,
    setManualModelDraft,
    handleSaveCredential,
    handleClearCredential,
    handleFetchModels,
    handleToggleModel,
    handleAddManualModel,
    handleRemoveModel
  };
}
