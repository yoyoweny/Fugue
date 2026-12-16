import { useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  ArrowClockwise,
  CaretRight,
  Key,
  LockKey,
  MagnifyingGlass,
  Plug,
  Plus,
  SlidersHorizontal,
  Terminal,
  Trash,
  WarningCircle
} from '@phosphor-icons/react';
import {
  computeDefaultEffectiveContextLimit,
  inferProviderAccountId,
  normalizeReasoningEffort,
  type AcpAgentDescriptor,
  type AcpConfigureAgentRpcParams,
  type AcpConfigureAgentRpcResult,
  type AcpPresetId,
  type BridgeConfigureRpcParams,
  type BridgeStatusSummary,
  type ModelProfile,
  type ModelUpdateConfigRpcParams,
  type ProviderCredentialStatus,
  type ProviderFamily,
  type ProviderFetchedModelItem,
  type ProviderFetchModelsRpcResult,
  type ProviderModelConfigItem,
  type ProviderVaultState,
  type ReasoningEffortLevel
} from '@fugue/protocol';
import { formatEffortLabel, getMessages, type EffectiveLocale } from '../../i18n';
import { formatCompactTokens } from '../ModelConfigModal';
import { SelectMenu } from '../ui/SelectMenu';
import { Switch } from '../ui/Switch';
import {
  API_PRESETS,
  BUILT_IN_ACP_PRESETS,
  EFFORT_LEVELS,
  FLAT_SECTION_HEADING_CLASS,
  INPUT_FIELD_CLASS,
  inferManualDialect,
  inferTrustDomainFromBaseUrl,
  isAcpSelectionId,
  resolveCredentialForPreset,
  resolveCredentialVisualState,
  splitCommandArgs,
  type ProviderSelectionId
} from './shared';

export interface ProvidersSettingsPanelProps {
  locale: EffectiveLocale;
  resetNonce: number;
  selectedProvider: ProviderSelectionId;
  onSelectProvider: (nextId: ProviderSelectionId) => void;
  credentials: ProviderCredentialStatus[];
  providerAccounts?: ProviderCredentialStatus[];
  vaultState?: ProviderVaultState;
  vaultError?: string | null;
  onRestartDaemon?: () => Promise<void> | void;
  bridges: BridgeStatusSummary[];
  acpAgents?: readonly AcpAgentDescriptor[];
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
  onConfigureBridge: (params: BridgeConfigureRpcParams) => Promise<BridgeStatusSummary>;
  onConfigureAcpAgent?: (
    params: AcpConfigureAgentRpcParams
  ) => Promise<AcpAgentDescriptor | AcpConfigureAgentRpcResult | void>;
  onRemoveCustomAcpAgent?: (id: string) => Promise<boolean | void>;
  onEditModel: (model: ProviderModelConfigItem) => void;
  onModelRemoved: (modelId: string) => void;
  onError: (message: string | null) => void;
}

export function ProvidersSettingsPanel({
  locale,
  resetNonce,
  selectedProvider,
  onSelectProvider,
  credentials,
  providerAccounts,
  vaultState,
  vaultError,
  onRestartDaemon,
  bridges,
  acpAgents,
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
  onConfigureBridge,
  onConfigureAcpAgent,
  onRemoveCustomAcpAgent,
  onEditModel,
  onModelRemoved,
  onError
}: ProvidersSettingsPanelProps) {
  const m = getMessages(locale);
  const zh = locale === 'zh-CN';

  const [keyDrafts, setKeyDrafts] = useState<Record<string, string>>({});
  const [urlDrafts, setUrlDrafts] = useState<Record<string, string>>({});
  const [manualModelDraft, setManualModelDraft] = useState('');
  const [modelSearchQuery, setModelSearchQuery] = useState('');
  const [fetchStatusNote, setFetchStatusNote] = useState<string | null>(null);
  const [busyKey, setBusyKey] = useState(false);
  const [fetchingModels, setFetchingModels] = useState(false);
  const [removingModelId, setRemovingModelId] = useState<string | null>(null);
  const [busyBridge, setBusyBridge] = useState(false);
  const [restartingDaemon, setRestartingDaemon] = useState(false);

  const effectiveVaultState: ProviderVaultState | undefined = useMemo(() => {
    if (vaultState) {
      return vaultState;
    }
    const allCreds = [...(providerAccounts ?? []), ...credentials];
    const blocked = allCreds.find(
      (item) => item.vaultState === 'corrupt' || item.vaultState === 'locked'
    );
    return blocked?.vaultState;
  }, [vaultState, providerAccounts, credentials]);

  const isVaultBlocked = effectiveVaultState === 'locked' || effectiveVaultState === 'corrupt';

  const handleRestartDaemonClick = async () => {
    if (!onRestartDaemon || restartingDaemon) {
      return;
    }
    setRestartingDaemon(true);
    try {
      await onRestartDaemon();
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    } finally {
      setRestartingDaemon(false);
    }
  };

  const [bridgeBinaryPathDrafts, setBridgeBinaryPathDrafts] = useState<Record<string, string>>({});
  const [bridgeEndpointDrafts, setBridgeEndpointDrafts] = useState<Record<string, string>>({});
  const [bridgeModelDrafts, setBridgeModelDrafts] = useState<Record<string, string>>({});
  const [bridgeEffortDrafts, setBridgeEffortDrafts] = useState<
    Record<string, ReasoningEffortLevel>
  >({});
  const [bridgeFallbackDrafts, setBridgeFallbackDrafts] = useState<Record<string, string>>({});

  // Universal Native Agents (ACP) drafts
  const [acpNameDrafts, setAcpNameDrafts] = useState<Record<string, string>>({});
  const [acpCommandDrafts, setAcpCommandDrafts] = useState<Record<string, string>>({});
  const [acpArgsDrafts, setAcpArgsDrafts] = useState<Record<string, string>>({});
  const [acpModelDrafts, setAcpModelDrafts] = useState<Record<string, string>>({});
  const [acpFallbackDrafts, setAcpFallbackDrafts] = useState<Record<string, string>>({});
  const [acpAdvancedOpen, setAcpAdvancedOpen] = useState<Record<string, boolean>>({});
  const [busyAcpId, setBusyAcpId] = useState<string | null>(null);
  const [removingAcpId, setRemovingAcpId] = useState<string | null>(null);
  const [newAcpName, setNewAcpName] = useState('');
  const [newAcpCommand, setNewAcpCommand] = useState('');
  const [newAcpArgs, setNewAcpArgs] = useState('--acp');
  const [newAcpModel, setNewAcpModel] = useState('');
  const [newAcpFallback, setNewAcpFallback] = useState('');

  useEffect(() => {
    setFetchStatusNote(null);
    setManualModelDraft('');
    setModelSearchQuery('');
    setNewAcpName('');
    setNewAcpCommand('');
    setNewAcpArgs('--acp');
    setNewAcpModel('');
    setNewAcpFallback('');
  }, [resetNonce]);

  const activePreset = API_PRESETS.find((p) => p.id === selectedProvider);
  const activeCredential = activePreset
    ? resolveCredentialForPreset(activePreset, providerAccounts, credentials)
    : undefined;
  const activeVisualState = resolveCredentialVisualState(activeCredential);

  const activeBaseUrlValue = activePreset
    ? (urlDrafts[activePreset.id] ?? activeCredential?.baseUrl ?? activePreset.defaultBaseUrl)
    : '';
  const activeKeyDraft = activePreset ? (keyDrafts[activePreset.id] ?? '') : '';

  const hasSavedVaultCredential = Boolean(
    activeCredential?.configured && activeCredential.source === 'vault'
  );
  const baseUrlDirty = Boolean(
    activePreset &&
      hasSavedVaultCredential &&
      urlDrafts[activePreset.id] !== undefined &&
      activeBaseUrlValue.trim() !== (activeCredential?.baseUrl ?? '').trim()
  );
  const canUpdateBaseUrlOnly = Boolean(
    !activeKeyDraft.trim() && baseUrlDirty && onUpdateBaseUrl
  );

  const configuredModelIds = useMemo(
    () => new Set(configuredModels.map((item) => item.modelId)),
    [configuredModels]
  );

  const selectProviderTab = (nextId: ProviderSelectionId) => {
    onError(null);
    setFetchStatusNote(null);
    setManualModelDraft('');
    setModelSearchQuery('');
    onSelectProvider(nextId);
  };

  const providerModelsList = useMemo((): ProviderModelConfigItem[] => {
    if (!activePreset) {
      return [];
    }
    const merged = new Map<string, ProviderModelConfigItem>();
    const fetched =
      fetchedModelsByAccount !== undefined
        ? (fetchedModelsByAccount[activePreset.id] ?? [])
        : (fetchedModelsByProvider[activePreset.family] ?? []).filter(
            (item) =>
              inferProviderAccountId({
                provider: item.provider,
                providerId: item.providerId,
                dialect: item.dialect,
                modelId: item.id
              }) === activePreset.id
          );

    for (const item of fetched) {
      const itemAccountId = inferProviderAccountId({
        provider: item.provider,
        providerId: item.providerId ?? activePreset.id,
        dialect: item.dialect,
        baseUrl: activeBaseUrlValue.trim() || undefined,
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
        ...(activeBaseUrlValue.trim() ? { baseUrl: activeBaseUrlValue.trim() } : {}),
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
  }, [
    activePreset,
    fetchedModelsByAccount,
    fetchedModelsByProvider,
    configuredModels,
    activeBaseUrlValue
  ]);

  const filteredProviderModels = useMemo(() => {
    const q = modelSearchQuery.trim().toLowerCase();
    if (!q) {
      return providerModelsList;
    }
    return providerModelsList.filter(
      (item) =>
        item.modelId.toLowerCase().includes(q) || item.displayName.toLowerCase().includes(q)
    );
  }, [providerModelsList, modelSearchQuery]);

  const enabledNativeModels = useMemo(
    () => configuredModels.filter((item) => item.enabled),
    [configuredModels]
  );

  const handleUpdateBaseUrl = async () => {
    if (!activePreset || !onUpdateBaseUrl || isVaultBlocked) return;
    onError(null);
    setBusyKey(true);
    try {
      await onUpdateBaseUrl(activePreset.family, activeBaseUrlValue.trim(), activePreset.id);
      setUrlDrafts((prev) => {
        const next = { ...prev };
        delete next[activePreset.id];
        return next;
      });
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyKey(false);
    }
  };

  const handleSaveCredential = async () => {
    if (!activePreset || isVaultBlocked) return;
    const apiKey = activeKeyDraft.trim();
    if (!apiKey) {
      if (canUpdateBaseUrlOnly && onUpdateBaseUrl) {
        await handleUpdateBaseUrl();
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
      setUrlDrafts((prev) => {
        const next = { ...prev };
        delete next[activePreset.id];
        return next;
      });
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
      setUrlDrafts((prev) => {
        const next = { ...prev };
        delete next[activePreset.id];
        return next;
      });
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

      await onUpdateModelConfig({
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
      });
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

  const activeBridgeType =
    selectedProvider === 'bridge:codex' || selectedProvider === 'bridge:opencode'
      ? selectedProvider
      : null;
  const activeBridge = activeBridgeType
    ? bridges.find((b) => b.engineType === activeBridgeType)
    : undefined;

  const useNativeAgentsUi = Boolean(
    onConfigureAcpAgent || (acpAgents && acpAgents.length > 0) || isAcpSelectionId(selectedProvider)
  );

  const acpAgentByEngine = useMemo(() => {
    const map = new Map<string, AcpAgentDescriptor>();
    for (const agent of acpAgents ?? []) {
      map.set(agent.engineType, agent);
    }
    return map;
  }, [acpAgents]);

  const customAcpAgents = useMemo(
    () =>
      (acpAgents ?? []).filter(
        (agent) => agent.presetId === 'custom' || agent.engineType.startsWith('acp:custom:')
      ),
    [acpAgents]
  );

  const activeAcpPreset = useMemo(
    () => BUILT_IN_ACP_PRESETS.find((preset) => preset.engineType === selectedProvider),
    [selectedProvider]
  );

  const activeAcpDescriptor = useMemo(() => {
    if (!isAcpSelectionId(selectedProvider) || selectedProvider === 'acp:new') {
      return undefined;
    }
    return acpAgentByEngine.get(selectedProvider);
  }, [selectedProvider, acpAgentByEngine]);

  const isCreatingCustomAcp = selectedProvider === 'acp:new';
  const isSelectedCustomAcp = Boolean(
    !activeAcpPreset &&
      selectedProvider.startsWith('acp:custom:') &&
      activeAcpDescriptor
  );
  const showAcpAgentDetail = Boolean(activeAcpPreset || isSelectedCustomAcp);

  const handleConfigureAcpAction = async (options: {
    engineKey: string;
    id: string;
    presetId: AcpPresetId | 'custom';
    fallbackDisplayName: string;
    defaultCommand: string;
    defaultArgs: readonly string[];
    descriptor?: AcpAgentDescriptor;
    enabled: boolean;
    probeNow: boolean;
    fallbackModelOverride?: string;
    resetCommandDefaults?: boolean;
  }) => {
    if (!onConfigureAcpAgent) {
      return;
    }
    onError(null);
    setBusyAcpId(options.engineKey);
    try {
      const commandVal = options.resetCommandDefaults
        ? options.defaultCommand
        : (
            acpCommandDrafts[options.engineKey] ??
            options.descriptor?.command ??
            options.defaultCommand
          ).trim();
      const rawArgsDraft = acpArgsDrafts[options.engineKey];
      const argsVal = options.resetCommandDefaults
        ? [...options.defaultArgs]
        : rawArgsDraft !== undefined
          ? splitCommandArgs(rawArgsDraft)
          : [...(options.descriptor?.args ?? options.defaultArgs)];
      const nameVal = (
        acpNameDrafts[options.engineKey] ??
        options.descriptor?.displayName ??
        options.fallbackDisplayName
      ).trim();
      const rawModelDraft = acpModelDrafts[options.engineKey];
      const hasModelDraft = rawModelDraft !== undefined;
      const modelVal = hasModelDraft ? rawModelDraft : options.descriptor?.defaultModel;
      const fallbackVal =
        options.fallbackModelOverride !== undefined
          ? options.fallbackModelOverride
          : (acpFallbackDrafts[options.engineKey] ?? options.descriptor?.fallbackModelId ?? '');

      await onConfigureAcpAgent({
        id: options.id,
        presetId: options.presetId,
        ...(nameVal ? { displayName: nameVal } : {}),
        enabled: options.enabled,
        ...(commandVal ? { command: commandVal } : {}),
        args: argsVal,
        ...(modelVal?.trim()
          ? { defaultModel: modelVal.trim() }
          : hasModelDraft
            ? { defaultModel: null }
            : {}),
        fallbackModelId: fallbackVal.trim() ? fallbackVal.trim() : null,
        probeNow: options.probeNow
      });

      if (options.resetCommandDefaults) {
        setAcpCommandDrafts((prev) => {
          const next = { ...prev };
          delete next[options.engineKey];
          return next;
        });
        setAcpArgsDrafts((prev) => {
          const next = { ...prev };
          delete next[options.engineKey];
          return next;
        });
      }
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAcpId(null);
    }
  };

  const handleCreateCustomAcpSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (!onConfigureAcpAgent) {
      return;
    }
    const cleanName = newAcpName.trim();
    const cleanCommand = newAcpCommand.trim();
    if (!cleanName || !cleanCommand) {
      return;
    }
    onError(null);
    setBusyAcpId('acp:new');
    try {
      const existingIds = new Set((acpAgents ?? []).map((a) => a.id));
      const baseSlug = cleanName
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '');
      let candidateId = baseSlug || `agent-${Date.now().toString(36)}`;
      if (existingIds.has(candidateId) || BUILT_IN_ACP_PRESETS.some((p) => p.id === candidateId)) {
        candidateId = `${candidateId}-${Date.now().toString(36).slice(-4)}`;
      }
      const parsedArgs = splitCommandArgs(newAcpArgs);
      const result = await onConfigureAcpAgent({
        id: candidateId,
        presetId: 'custom',
        displayName: cleanName,
        enabled: true,
        command: cleanCommand,
        args: parsedArgs,
        ...(newAcpModel.trim() ? { defaultModel: newAcpModel.trim() } : {}),
        fallbackModelId: newAcpFallback.trim() ? newAcpFallback.trim() : null,
        probeNow: true
      });
      const resolvedEngineType =
        result && typeof result === 'object' && 'agent' in result && result.agent?.engineType
          ? result.agent.engineType
          : result && typeof result === 'object' && 'engineType' in result && result.engineType
            ? result.engineType
            : (`acp:custom:${candidateId}` as const);
      setNewAcpName('');
      setNewAcpCommand('');
      setNewAcpArgs('--acp');
      setNewAcpModel('');
      setNewAcpFallback('');
      selectProviderTab(resolvedEngineType);
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAcpId(null);
    }
  };

  const handleRemoveCustomAcp = async (agent: AcpAgentDescriptor) => {
    if (!onRemoveCustomAcpAgent || removingAcpId) {
      return;
    }
    onError(null);
    setRemovingAcpId(agent.id);
    try {
      await onRemoveCustomAcpAgent(agent.id);
      selectProviderTab('acp:claude-code');
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    } finally {
      setRemovingAcpId(null);
    }
  };

  const handleConfigureBridgeAction = async (
    engineType: 'bridge:codex' | 'bridge:opencode',
    enabled: boolean,
    probeNow: boolean
  ) => {
    onError(null);
    setBusyBridge(true);
    try {
      const rawModelDraft = bridgeModelDrafts[engineType];
      const hasModelDraft = rawModelDraft !== undefined;
      const modelDraft = hasModelDraft ? rawModelDraft : activeBridge?.model;
      const effortDraft =
        bridgeEffortDrafts[engineType] ??
        normalizeReasoningEffort(activeBridge?.reasoningEffort) ??
        'default';
      const fallbackDraft =
        bridgeFallbackDrafts[engineType] ?? activeBridge?.fallbackModelId ?? '';
      const binaryPathDraft =
        engineType === 'bridge:codex'
          ? (bridgeBinaryPathDrafts[engineType] ?? activeBridge?.binaryOrEndpoint)
          : undefined;
      const endpointUrlDraft =
        engineType === 'bridge:opencode'
          ? (bridgeEndpointDrafts[engineType] ?? activeBridge?.binaryOrEndpoint)
          : undefined;

      await onConfigureBridge({
        engineType,
        enabled,
        probeNow,
        ...(binaryPathDraft?.trim() ? { binaryPath: binaryPathDraft.trim() } : {}),
        ...(endpointUrlDraft?.trim() ? { endpointUrl: endpointUrlDraft.trim() } : {}),
        ...(modelDraft?.trim()
          ? { model: modelDraft.trim() }
          : hasModelDraft
            ? { model: null }
            : {}),
        reasoningEffort: effortDraft,
        fallbackModelId: fallbackDraft.trim() ? fallbackDraft.trim() : null
      });
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyBridge(false);
    }
  };

  return (
    <div className="flex flex-col gap-5">
      {isVaultBlocked && (
        <div
          role="alert"
          data-testid="vault-state-banner"
          data-vault-state={effectiveVaultState}
          className={`flex flex-wrap items-start justify-between gap-3 rounded-xl px-4 py-3 text-[12.5px] ${
            effectiveVaultState === 'corrupt'
              ? 'bg-[var(--tone-rose-soft)] text-[var(--tone-rose)]'
              : 'bg-[var(--tone-amber-soft)] text-[var(--tone-amber)]'
          }`}
        >
          <div className="flex min-w-0 flex-1 items-start gap-2.5">
            {effectiveVaultState === 'corrupt' ? (
              <WarningCircle size={16} weight="fill" className="mt-0.5 shrink-0" aria-hidden="true" />
            ) : (
              <LockKey size={16} weight="fill" className="mt-0.5 shrink-0" aria-hidden="true" />
            )}
            <div className="flex min-w-0 flex-col gap-0.5">
              <span className="font-semibold">
                {effectiveVaultState === 'corrupt'
                  ? m.settings.vaultCorruptTitle
                  : m.settings.vaultLockedTitle}
              </span>
              <span className="leading-relaxed opacity-95" title={vaultError ?? undefined}>
                {effectiveVaultState === 'corrupt'
                  ? m.settings.vaultCorruptDesc
                  : m.settings.vaultLockedDesc}
                {!zh &&
                  vaultError &&
                  !/^VAULT_(?:LOCKED|CORRUPT):/i.test(vaultError.trim()) &&
                  ` (${vaultError.trim()})`}
              </span>
            </div>
          </div>
          {onRestartDaemon && (
            <button
              type="button"
              disabled={restartingDaemon}
              onClick={() => void handleRestartDaemonClick()}
              className="shrink-0 rounded-lg bg-[var(--surface-elevated)] px-3 py-1.5 text-[12px] font-medium text-[var(--ink-primary)] hover:bg-[var(--surface-active)] disabled:opacity-45 transition-colors cursor-pointer"
            >
              {m.settings.vaultRestartDaemon}
            </button>
          )}
        </div>
      )}

      <div className="grid grid-cols-[164px_minmax(0,1fr)] items-start gap-6">
      {/* Provider Directory */}
      <div className="flex flex-col gap-4">
        <div className="flex flex-col gap-0.5">
          <div className="px-2 pb-1 text-[11px] font-medium text-[var(--ink-muted)]">
            {m.settings.providersGroupApi}
          </div>
          {API_PRESETS.map((preset) => {
            const cred = resolveCredentialForPreset(preset, providerAccounts, credentials);
            const visualState = resolveCredentialVisualState(cred);
            const display = preset.id === 'custom' ? m.settings.providerCustomName : preset.label;
            const selected = selectedProvider === preset.id;
            return (
              <button
                key={preset.id}
                type="button"
                aria-selected={selected}
                onClick={() => selectProviderTab(preset.id)}
                className={`flex h-8 w-full items-center justify-between gap-2 rounded-lg px-2.5 text-left text-[12.5px] transition-colors cursor-pointer ${
                  selected
                    ? 'bg-[var(--surface-active)] font-medium text-[var(--ink-primary)]'
                    : 'text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]'
                }`}
              >
                <span className="truncate">{display}</span>
                {visualState !== 'none' && (
                  <span
                    className="fg-dot"
                    data-state={
                      visualState === 'verified'
                        ? 'WORKING'
                        : visualState === 'invalid'
                          ? 'PAUSED'
                          : 'AWAITING_APPROVAL'
                    }
                    title={
                      visualState === 'verified'
                        ? m.settings.verified
                        : visualState === 'invalid'
                          ? m.settings.invalid
                          : cred?.source === 'env'
                            ? m.settings.fromEnv
                            : m.settings.unverified
                    }
                    aria-hidden="true"
                  />
                )}
              </button>
            );
          })}
        </div>

        <div className="flex flex-col gap-0.5">
          <div className="px-2 pb-1 text-[11px] font-medium text-[var(--ink-muted)]">
            {useNativeAgentsUi
              ? zh
                ? '原厂智能体'
                : 'Native Agents'
              : m.settings.providersGroupCli}
          </div>
          {useNativeAgentsUi ? (
            <>
              {BUILT_IN_ACP_PRESETS.map((preset) => {
                const descriptor = acpAgentByEngine.get(preset.engineType);
                const selected = selectedProvider === preset.engineType;
                return (
                  <button
                    key={preset.engineType}
                    type="button"
                    aria-selected={selected}
                    onClick={() => selectProviderTab(preset.engineType)}
                    className={`flex h-8 w-full items-center justify-between gap-2 rounded-lg px-2.5 text-left text-[12.5px] transition-colors cursor-pointer ${
                      selected
                        ? 'bg-[var(--surface-active)] font-medium text-[var(--ink-primary)]'
                        : 'text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]'
                    }`}
                  >
                    <span className="truncate">{descriptor?.displayName || preset.displayName}</span>
                    {descriptor?.enabled && (
                      <span
                        className="fg-dot"
                        data-state={
                          descriptor.quotaExhausted || !descriptor.available
                            ? 'AWAITING_APPROVAL'
                            : 'WORKING'
                        }
                        aria-hidden="true"
                      />
                    )}
                  </button>
                );
              })}

              {customAcpAgents.map((agent) => {
                const selected = selectedProvider === agent.engineType;
                return (
                  <button
                    key={agent.engineType}
                    type="button"
                    aria-selected={selected}
                    onClick={() => selectProviderTab(agent.engineType)}
                    className={`flex h-8 w-full items-center justify-between gap-2 rounded-lg px-2.5 text-left text-[12.5px] transition-colors cursor-pointer ${
                      selected
                        ? 'bg-[var(--surface-active)] font-medium text-[var(--ink-primary)]'
                        : 'text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]'
                    }`}
                  >
                    <span className="truncate">{agent.displayName}</span>
                    {agent.enabled && (
                      <span
                        className="fg-dot"
                        data-state={
                          agent.quotaExhausted || !agent.available
                            ? 'AWAITING_APPROVAL'
                            : 'WORKING'
                        }
                        aria-hidden="true"
                      />
                    )}
                  </button>
                );
              })}

              {onConfigureAcpAgent && (
                <button
                  type="button"
                  aria-selected={isCreatingCustomAcp}
                  data-testid="add-custom-native-agent-btn"
                  onClick={() => selectProviderTab('acp:new')}
                  className={`mt-0.5 flex h-8 w-full items-center gap-1.5 rounded-lg px-2.5 text-left text-[12px] transition-colors cursor-pointer ${
                    isCreatingCustomAcp
                      ? 'bg-[var(--surface-active)] font-medium text-[var(--ink-primary)]'
                      : 'text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]'
                  }`}
                >
                  <Plus size={12} weight="bold" className="shrink-0" aria-hidden="true" />
                  <span className="truncate">
                    {zh ? '添加自定义智能体' : 'Add custom agent'}
                  </span>
                </button>
              )}
            </>
          ) : (
            (['bridge:codex', 'bridge:opencode'] as const).map((engineType) => {
              const bridge = bridges.find((b) => b.engineType === engineType);
              const label = engineType === 'bridge:codex' ? 'Codex CLI' : 'OpenCode';
              const selected = selectedProvider === engineType;
              return (
                <button
                  key={engineType}
                  type="button"
                  aria-selected={selected}
                  onClick={() => selectProviderTab(engineType)}
                  className={`flex h-8 w-full items-center justify-between gap-2 rounded-lg px-2.5 text-left text-[12.5px] transition-colors cursor-pointer ${
                    selected
                      ? 'bg-[var(--surface-active)] font-medium text-[var(--ink-primary)]'
                      : 'text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]'
                  }`}
                >
                  <span className="truncate">{label}</span>
                  {bridge?.enabled && (
                    <span
                      className="fg-dot"
                      data-state={
                        bridge.quotaExhausted
                          ? 'AWAITING_APPROVAL'
                          : bridge.available
                            ? 'WORKING'
                            : 'PAUSED'
                      }
                      aria-hidden="true"
                    />
                  )}
                </button>
              );
            })
          )}
        </div>

        <div className="flex flex-col gap-0.5">
          <div className="px-2 pb-1 text-[11px] font-medium text-[var(--ink-muted)]">
            {m.settings.providersGroupOauth}
          </div>
          <button
            type="button"
            aria-selected={selectedProvider === 'oauth'}
            onClick={() => selectProviderTab('oauth')}
            className={`flex h-8 w-full items-center justify-between gap-2 rounded-lg px-2.5 text-left text-[12.5px] transition-colors cursor-pointer ${
              selectedProvider === 'oauth'
                ? 'bg-[var(--surface-active)] font-medium text-[var(--ink-primary)]'
                : 'text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]'
            }`}
          >
            <span className="truncate">{m.settings.providerOauthName}</span>
          </button>
        </div>
      </div>

      {/* Provider Detail — Flat De-Boxed Sections */}
      <div className="flex min-w-0 flex-col gap-9">
        {activePreset && (
          <>
            {/* Panel 1: Connection & Credentials */}
            <div className="flex flex-col">
              <div className={FLAT_SECTION_HEADING_CLASS}>
                {zh ? '连接凭证' : 'Connection & Credentials'}
              </div>
              <section className="flex flex-col gap-4 pt-4">
                <div className="flex items-center justify-between gap-3">
                  <div className="flex items-center gap-2">
                    <Key
                      size={15}
                      weight="regular"
                      className="text-[var(--ink-muted)]"
                      aria-hidden="true"
                    />
                    <h3 className="text-[14px] font-semibold text-[var(--ink-primary)]">
                      {activePreset.id === 'custom'
                        ? m.settings.providerCustomName
                        : activePreset.label}
                    </h3>
                  </div>
                  {activeVisualState === 'verified' ? (
                    <span className="inline-flex items-center gap-1.5 text-[12px] font-medium text-[var(--tone-emerald)]">
                      <span>{m.settings.verified}</span>
                      {activeCredential?.source === 'env' && (
                        <span className="rounded bg-[var(--surface-field)] px-1.5 py-0.5 text-[10.5px] font-medium text-[var(--ink-secondary)]">
                          {m.settings.fromEnv}
                        </span>
                      )}
                      {activeCredential?.maskedHint ? `· ${activeCredential.maskedHint}` : ''}
                    </span>
                  ) : activeVisualState === 'invalid' ? (
                    <span className="text-[12px] font-medium text-[var(--tone-rose)]">
                      {m.settings.invalid}
                      {activeCredential?.maskedHint ? ` · ${activeCredential.maskedHint}` : ''}
                    </span>
                  ) : activeVisualState === 'unverified' ? (
                    <span className="inline-flex items-center gap-1.5 text-[12px] font-medium text-[var(--tone-amber)]">
                      {activeCredential?.source === 'env' && (
                        <span className="rounded bg-[var(--surface-field)] px-1.5 py-0.5 text-[10.5px] font-medium text-[var(--ink-secondary)]">
                          {m.settings.fromEnv}
                        </span>
                      )}
                      <span>{m.settings.unverified}</span>
                      {activeCredential?.maskedHint ? `· ${activeCredential.maskedHint}` : ''}
                    </span>
                  ) : (
                    <span className="text-[12px] text-[var(--ink-muted)]">
                      {m.settings.notConfigured}
                    </span>
                  )}
                </div>

                {activeVisualState === 'invalid' && activeCredential?.lastError && (
                  <div
                    role="alert"
                    className="rounded-xl bg-[var(--tone-rose-soft)] px-3.5 py-2.5 text-[12px] leading-relaxed text-[var(--tone-rose)]"
                  >
                    {activeCredential.lastError}
                  </div>
                )}

                {activeCredential?.isLegacy && (
                  <div
                    role="status"
                    className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-[var(--tone-amber-soft)] px-3.5 py-2.5 text-[12px] text-[var(--tone-amber)]"
                  >
                    <span className="leading-relaxed">{m.settings.legacyHint}</span>
                    <div className="flex shrink-0 items-center gap-2">
                      <button
                        type="button"
                        disabled={fetchingModels}
                        onClick={() => void handleFetchModels()}
                        className="rounded-md bg-[var(--surface-field)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--ink-primary)] hover:bg-[var(--surface-active)] disabled:opacity-45 transition-colors cursor-pointer"
                      >
                        {m.settings.fetchModels}
                      </button>
                      <button
                        type="button"
                        disabled={busyKey || isVaultBlocked}
                        onClick={() => void handleClearCredential()}
                        className="rounded-md px-2 py-1 text-[11.5px] font-medium text-[var(--tone-rose)] hover:bg-[var(--tone-rose-soft)] disabled:opacity-45 transition-colors cursor-pointer"
                      >
                        {m.settings.clearCredential}
                      </button>
                    </div>
                  </div>
                )}

                <div className="flex flex-col gap-1.5">
                  <label className="text-[12px] font-medium text-[var(--ink-secondary)]">
                    {m.settings.baseUrlLabel}
                  </label>
                  <input
                    type="url"
                    autoComplete="off"
                    value={activeBaseUrlValue}
                    onChange={(e) =>
                      setUrlDrafts((prev) => ({
                        ...prev,
                        [activePreset.id]: e.target.value
                      }))
                    }
                    placeholder={activePreset.defaultBaseUrl || 'https://...'}
                    className={`w-full px-3 py-2 font-mono text-[12.5px] ${INPUT_FIELD_CLASS}`}
                  />
                </div>

                <div className="flex flex-col gap-1.5">
                  <label className="text-[12px] font-medium text-[var(--ink-secondary)]">
                    {m.settings.apiKeyLabel}
                  </label>
                  <input
                    type="password"
                    autoComplete="off"
                    disabled={isVaultBlocked}
                    value={activeKeyDraft}
                    onChange={(e) =>
                      setKeyDrafts((prev) => ({
                        ...prev,
                        [activePreset.id]: e.target.value
                      }))
                    }
                    placeholder={
                      activeCredential?.configured
                        ? m.settings.apiKeyPlaceholderRotate
                        : m.settings.apiKeyPlaceholderNew
                    }
                    className={`w-full px-3 py-2 font-mono text-[12.5px] ${INPUT_FIELD_CLASS}`}
                  />
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                  <button
                    type="button"
                    disabled={fetchingModels}
                    onClick={() => void handleFetchModels()}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--surface-field)] px-3 py-1.5 text-[12.5px] font-medium text-[var(--ink-primary)] hover:bg-[var(--surface-active)] disabled:opacity-45 transition-colors cursor-pointer"
                  >
                    <ArrowClockwise
                      size={13}
                      weight="regular"
                      className={fetchingModels ? 'animate-spin' : ''}
                      aria-hidden="true"
                    />
                    <span>
                      {fetchingModels ? m.settings.fetchingModels : m.settings.fetchModels}
                    </span>
                  </button>

                  <div className="flex items-center gap-2">
                    {activeCredential?.configured && (
                      <button
                        type="button"
                        disabled={busyKey || isVaultBlocked}
                        onClick={() => void handleClearCredential()}
                        className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-[12.5px] font-medium text-[var(--tone-rose)] hover:bg-[var(--tone-rose-soft)] disabled:opacity-45 transition-colors cursor-pointer"
                      >
                        <Trash size={13} weight="regular" aria-hidden="true" />
                        <span>{m.settings.clearCredential}</span>
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={
                        isVaultBlocked || busyKey || (!activeKeyDraft.trim() && !canUpdateBaseUrlOnly)
                      }
                      onClick={() => void handleSaveCredential()}
                      className="rounded-lg bg-[var(--accent)] px-3.5 py-1.5 text-[12.5px] font-medium text-[var(--accent-contrast)] hover:bg-[var(--accent-hover)] disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer"
                    >
                      {busyKey
                        ? m.common.saving
                        : canUpdateBaseUrlOnly
                          ? m.settings.updateBaseUrl
                          : m.settings.saveCredential}
                    </button>
                  </div>
                </div>

                {fetchStatusNote && (
                  <p className="text-[12px] text-[var(--ink-muted)]">{fetchStatusNote}</p>
                )}
              </section>
            </div>

            {/* Panel 2: Available Models (with inline 2nd-level drill-in) */}
            <div className="flex flex-col">
              <div className={FLAT_SECTION_HEADING_CLASS}>{m.settings.modelsListTitle}</div>
              <section className="flex flex-col gap-3 pt-3">
                {providerModelsList.length === 0 ? (
                  <p className="text-[12.5px] text-[var(--ink-muted)]">{m.settings.noModelsYet}</p>
                ) : (
                  <>
                    {providerModelsList.length > 6 && (
                      <div className="relative flex items-center">
                        <MagnifyingGlass
                          size={13}
                          weight="regular"
                          aria-hidden="true"
                          className="pointer-events-none absolute left-3 text-[var(--ink-muted)]"
                        />
                        <input
                          type="search"
                          value={modelSearchQuery}
                          onChange={(e) => setModelSearchQuery(e.target.value)}
                          placeholder={m.settings.searchModelsPlaceholder}
                          className={`w-full py-1.5 pl-8 pr-3 text-[12.5px] ${INPUT_FIELD_CLASS}`}
                        />
                      </div>
                    )}
                    <div className="flex flex-col divide-y divide-[var(--edge-whisper)]">
                      {filteredProviderModels.map((item) => {
                        const canRemove = Boolean(
                          onRemoveModel && configuredModelIds.has(item.modelId)
                        );
                        return (
                          <div
                            key={item.modelId}
                            className="-mx-2 flex items-center justify-between gap-3 rounded-lg px-2 py-2.5 hover:bg-[var(--surface-hover)] transition-colors"
                          >
                            <div className="min-w-0 flex-1 flex flex-col">
                              <span className="truncate text-[13px] font-medium text-[var(--ink-primary)]">
                                {item.displayName}
                              </span>
                              <span className="truncate font-mono text-[11px] text-[var(--ink-muted)] tabular-nums">
                                {item.modelId} · {formatCompactTokens(item.effectiveContextLimit)} /{' '}
                                {formatCompactTokens(item.maxContextWindow)}
                              </span>
                            </div>

                            <div className="flex shrink-0 items-center gap-2">
                              {canRemove && (
                                <button
                                  type="button"
                                  disabled={removingModelId === item.modelId}
                                  aria-label={m.settings.removeModel}
                                  title={m.settings.removeModel}
                                  onClick={() => void handleRemoveModel(item.modelId)}
                                  className="inline-flex h-7 w-7 items-center justify-center rounded-md text-[var(--ink-muted)] hover:bg-[var(--tone-rose-soft)] hover:text-[var(--tone-rose)] disabled:opacity-45 transition-colors cursor-pointer"
                                >
                                  <Trash size={13} weight="regular" aria-hidden="true" />
                                </button>
                              )}
                              <button
                                type="button"
                                aria-label={m.settings.modelSettingsTitle(item.displayName)}
                                title={m.settings.modelSettingsTitle(item.displayName)}
                                onClick={() =>
                                  onEditModel(
                                    activePreset
                                      ? {
                                          ...item,
                                          providerId: item.providerId ?? activePreset.id
                                        }
                                      : item
                                  )
                                }
                                className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-[var(--ink-muted)] hover:bg-[var(--surface-active)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
                              >
                                <SlidersHorizontal
                                  size={13}
                                  weight="regular"
                                  aria-hidden="true"
                                />
                                <CaretRight size={11} weight="bold" aria-hidden="true" />
                              </button>
                              <Switch
                                checked={item.enabled}
                                onCheckedChange={(checked) => void handleToggleModel(item, checked)}
                                ariaLabel={`${item.displayName} ${item.enabled ? m.common.enabled : m.common.disabled}`}
                              />
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </>
                )}

                <div className="flex items-center gap-2 border-t border-[var(--edge-whisper)] pt-3">
                  <input
                    type="text"
                    value={manualModelDraft}
                    onChange={(e) => setManualModelDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (
                        e.key === 'Enter' &&
                        !e.nativeEvent.isComposing &&
                        manualModelDraft.trim()
                      ) {
                        e.preventDefault();
                        void handleAddManualModel();
                      }
                    }}
                    placeholder={m.settings.manualModelPlaceholder}
                    className={`flex-1 min-w-0 px-3 py-1.5 font-mono text-[12.5px] ${INPUT_FIELD_CLASS}`}
                  />
                  <button
                    type="button"
                    disabled={!manualModelDraft.trim()}
                    onClick={() => void handleAddManualModel()}
                    className="shrink-0 rounded-lg bg-[var(--surface-field)] px-3 py-1.5 text-[12.5px] font-medium text-[var(--ink-primary)] hover:bg-[var(--surface-active)] disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer"
                  >
                    {m.settings.addManualModel}
                  </button>
                </div>
              </section>
            </div>
          </>
        )}

        {/* Universal Native Agents (1-Click Opt-In, Zero Cold Probing, Zero Protocol Jargon) */}
        {showAcpAgentDetail && (() => {
          const engineKey = selectedProvider;
          const isCustom = !activeAcpPreset;
          const agentId = activeAcpDescriptor?.id ?? activeAcpPreset?.id ?? '';
          const presetId: AcpPresetId | 'custom' = activeAcpPreset?.id ?? 'custom';
          const fallbackDisplayName =
            activeAcpDescriptor?.displayName ?? activeAcpPreset?.displayName ?? agentId;
          const description = activeAcpPreset
            ? zh
              ? activeAcpPreset.descriptionZh
              : activeAcpPreset.descriptionEn
            : activeAcpDescriptor?.description ||
              (zh
                ? '本机自定义命令行智能体，可在对话与多智能体协作中统一调度。'
                : 'Custom local CLI agent available across chat and multi-agent workflows.');
          const defaultCommand = activeAcpPreset?.defaultCommand ?? activeAcpDescriptor?.command ?? '';
          const defaultArgs = activeAcpPreset?.defaultArgs ?? activeAcpDescriptor?.args ?? [];
          const enabled = Boolean(activeAcpDescriptor?.enabled);
          const available = Boolean(activeAcpDescriptor?.available);
          const quotaExhausted = Boolean(activeAcpDescriptor?.quotaExhausted);
          const busy = busyAcpId === engineKey;

          const commandValue =
            acpCommandDrafts[engineKey] ?? activeAcpDescriptor?.command ?? defaultCommand;
          const argsValue =
            acpArgsDrafts[engineKey] ?? (activeAcpDescriptor?.args ?? defaultArgs).join(' ');
          const modelValue =
            acpModelDrafts[engineKey] ?? activeAcpDescriptor?.defaultModel ?? '';
          const nameValue = acpNameDrafts[engineKey] ?? fallbackDisplayName;
          const fallbackValue =
            acpFallbackDrafts[engineKey] ?? activeAcpDescriptor?.fallbackModelId ?? '';

          const runConfigure = (
            nextEnabled: boolean,
            probeNow: boolean,
            extra?: { fallbackModelOverride?: string; resetCommandDefaults?: boolean }
          ) =>
            handleConfigureAcpAction({
              engineKey,
              id: agentId,
              presetId,
              fallbackDisplayName,
              defaultCommand,
              defaultArgs,
              ...(activeAcpDescriptor ? { descriptor: activeAcpDescriptor } : {}),
              enabled: nextEnabled,
              probeNow,
              ...extra
            });

          return (
            <section
              key={engineKey}
              data-testid={`native-agent-panel-${agentId}`}
              className="flex flex-col gap-5"
            >
              {/* Header */}
              <div className="flex items-start justify-between gap-4 border-b border-[var(--edge-whisper)] pb-3">
                <div className="min-w-0 flex flex-col gap-1">
                  <div className="flex items-center gap-2">
                    <Terminal
                      size={15}
                      weight="regular"
                      className="shrink-0 text-[var(--ink-muted)]"
                      aria-hidden="true"
                    />
                    <h3 className="truncate text-[14px] font-semibold text-[var(--ink-primary)]">
                      {fallbackDisplayName}
                    </h3>
                  </div>
                  <p className="text-[12.5px] leading-relaxed text-[var(--ink-muted)]">
                    {description}
                  </p>
                </div>

                {!enabled ? (
                  <span className="shrink-0 text-[12px] text-[var(--ink-muted)]">
                    {zh ? '未启用' : 'Not enabled'}
                  </span>
                ) : quotaExhausted ? (
                  <span className="shrink-0 text-[12px] font-medium text-[var(--tone-amber)]">
                    {zh ? '配额已满' : 'Quota reached'}
                  </span>
                ) : available ? (
                  <span className="shrink-0 text-[12px] font-medium text-[var(--tone-emerald)]">
                    {zh ? '已启用 · 就绪' : 'Enabled · Ready'}
                  </span>
                ) : (
                  <span className="shrink-0 text-[12px] font-medium text-[var(--tone-amber)]">
                    {zh ? '未检测到命令' : 'Command not found'}
                  </span>
                )}
              </div>

              {/* 1-Click Opt-In or Enabled Control Strip */}
              {!enabled ? (
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <p className="text-[12.5px] text-[var(--ink-secondary)]">
                    {zh
                      ? '默认静默，不会在启动时扫描本机环境。点击下方按钮立即检测并启用。'
                      : 'Opt-in only — Fugue never probes your environment on startup. Click to detect and enable.'}
                  </p>
                  <button
                    type="button"
                    disabled={busy || !onConfigureAcpAgent}
                    onClick={() => void runConfigure(true, true)}
                    className="shrink-0 rounded-lg bg-[var(--accent)] px-4 py-2 text-[13px] font-medium text-[var(--accent-contrast)] hover:bg-[var(--accent-hover)] disabled:opacity-45 transition-colors cursor-pointer"
                  >
                    {busy ? m.settings.detecting : m.settings.detectAndEnable}
                  </button>
                </div>
              ) : (
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-2.5">
                    <Switch
                      checked={enabled}
                      disabled={busy || !onConfigureAcpAgent}
                      onCheckedChange={(checked) => void runConfigure(checked, false)}
                      ariaLabel={`${fallbackDisplayName} ${enabled ? m.common.enabled : m.common.disabled}`}
                    />
                    <span className="text-[13px] font-medium text-[var(--ink-primary)]">
                      {zh ? '已在对话与协作中启用' : 'Enabled for chat & swarms'}
                    </span>
                  </div>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={busy || !onConfigureAcpAgent}
                      onClick={() => void runConfigure(true, true)}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--surface-field)] px-3 py-1.5 text-[12.5px] font-medium text-[var(--ink-primary)] hover:bg-[var(--surface-active)] disabled:opacity-45 transition-colors cursor-pointer"
                    >
                      <ArrowClockwise
                        size={13}
                        weight="regular"
                        className={busy ? 'animate-spin' : ''}
                        aria-hidden="true"
                      />
                      <span>{busy ? m.settings.detecting : m.settings.recheckBridge}</span>
                    </button>

                    {isCustom && activeAcpDescriptor && onRemoveCustomAcpAgent && (
                      <button
                        type="button"
                        disabled={removingAcpId === activeAcpDescriptor.id}
                        onClick={() => void handleRemoveCustomAcp(activeAcpDescriptor)}
                        className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-[12.5px] font-medium text-[var(--tone-rose)] hover:bg-[var(--tone-rose-soft)] disabled:opacity-45 transition-colors cursor-pointer"
                      >
                        <Trash size={13} weight="regular" aria-hidden="true" />
                        <span>{zh ? '移除' : 'Remove'}</span>
                      </button>
                    )}
                  </div>
                </div>
              )}

              {/* Optional Diagnostic / Resolution Line */}
              {activeAcpDescriptor?.detail && (
                <p
                  className={`font-mono text-[11.5px] leading-relaxed ${
                    enabled && !available
                      ? 'text-[var(--tone-amber)]'
                      : 'text-[var(--ink-muted)]'
                  }`}
                >
                  {activeAcpDescriptor.detail}
                </p>
              )}

              {/* Quota Fallback Model (Hairline-Separated Flat Section) */}
              <div className="flex flex-col gap-3 border-t border-[var(--edge-whisper)] pt-4">
                <div className="flex flex-col gap-1.5">
                  <label className="text-[12px] font-medium text-[var(--ink-secondary)]">
                    {zh ? '配额耗尽自动回退模型' : 'Auto-fallback model when quota is reached'}
                  </label>
                  <SelectMenu
                    ariaLabel={
                      zh ? '配额耗尽自动回退模型' : 'Auto-fallback model when quota is reached'
                    }
                    value={fallbackValue}
                    options={[
                      { value: '', label: m.settings.clearFallback },
                      ...enabledNativeModels.map((item) => ({
                        value: item.modelId,
                        label: item.displayName,
                        description: item.modelId
                      }))
                    ]}
                    onChange={(nextFallback) => {
                      setAcpFallbackDrafts((prev) => ({
                        ...prev,
                        [engineKey]: nextFallback
                      }));
                      if (enabled && onConfigureAcpAgent) {
                        void runConfigure(true, false, { fallbackModelOverride: nextFallback });
                      }
                    }}
                  />
                  <p className="text-[11.5px] text-[var(--ink-muted)]">
                    {zh
                      ? '当原厂订阅额度达到上限或限流时，自动接力上下文切换至所选 API 模型继续执行。'
                      : 'When your subscription hits rate or quota limits, Fugue seamlessly hands off context to this API model.'}
                  </p>
                </div>
              </div>

              {/* Collapsed-by-Default Advanced Command Settings (Auto-Expanded for Custom Agents) */}
              <details
                open={acpAdvancedOpen[engineKey] ?? isCustom}
                onToggle={(e) => {
                  const nextOpen = e.currentTarget.open;
                  setAcpAdvancedOpen((prev) =>
                    prev[engineKey] === nextOpen ? prev : { ...prev, [engineKey]: nextOpen }
                  );
                }}
                className="group border-t border-[var(--edge-whisper)] pt-4"
              >
                <summary className="flex cursor-pointer list-none items-center gap-1.5 text-[12px] font-medium text-[var(--ink-muted)] hover:text-[var(--ink-primary)] transition-colors select-none">
                  <CaretRight
                    size={12}
                    weight="bold"
                    className="transition-transform group-open:rotate-90"
                    aria-hidden="true"
                  />
                  <span>{zh ? '高级命令配置' : 'Advanced command settings'}</span>
                </summary>

                <div className="mt-4 flex flex-col gap-3.5">
                  {isCustom && (
                    <div className="flex flex-col gap-1.5">
                      <label className="text-[12px] font-medium text-[var(--ink-secondary)]">
                        {zh ? '显示名称' : 'Display name'}
                      </label>
                      <input
                        type="text"
                        value={nameValue}
                        onChange={(e) =>
                          setAcpNameDrafts((prev) => ({
                            ...prev,
                            [engineKey]: e.target.value
                          }))
                        }
                        className={`w-full px-3 py-2 text-[12.5px] ${INPUT_FIELD_CLASS}`}
                      />
                    </div>
                  )}

                  <div className="flex flex-col gap-1.5">
                    <label className="text-[12px] font-medium text-[var(--ink-secondary)]">
                      {zh ? '启动命令' : 'Command'}
                    </label>
                    <input
                      type="text"
                      autoComplete="off"
                      value={commandValue}
                      onChange={(e) =>
                        setAcpCommandDrafts((prev) => ({
                          ...prev,
                          [engineKey]: e.target.value
                        }))
                      }
                      placeholder={defaultCommand || 'my-agent'}
                      className={`w-full px-3 py-2 font-mono text-[12.5px] ${INPUT_FIELD_CLASS}`}
                    />
                  </div>

                  <div className="flex flex-col gap-1.5">
                    <label className="text-[12px] font-medium text-[var(--ink-secondary)]">
                      {zh ? '启动参数' : 'Arguments'}
                    </label>
                    <input
                      type="text"
                      autoComplete="off"
                      value={argsValue}
                      onChange={(e) =>
                        setAcpArgsDrafts((prev) => ({
                          ...prev,
                          [engineKey]: e.target.value
                        }))
                      }
                      placeholder={defaultArgs.join(' ') || '--acp'}
                      className={`w-full px-3 py-2 font-mono text-[12.5px] ${INPUT_FIELD_CLASS}`}
                    />
                  </div>

                  <div className="flex flex-col gap-1.5">
                    <label className="text-[12px] font-medium text-[var(--ink-secondary)]">
                      {zh ? '默认模型（可选）' : 'Default model (optional)'}
                    </label>
                    <input
                      type="text"
                      autoComplete="off"
                      value={modelValue}
                      onChange={(e) =>
                        setAcpModelDrafts((prev) => ({
                          ...prev,
                          [engineKey]: e.target.value
                        }))
                      }
                      placeholder={zh ? '留空使用原厂默认模型' : 'Leave blank for native default'}
                      className={`w-full px-3 py-2 font-mono text-[12.5px] ${INPUT_FIELD_CLASS}`}
                    />
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                    {!isCustom ? (
                      <button
                        type="button"
                        disabled={busy || !onConfigureAcpAgent}
                        onClick={() =>
                          void runConfigure(enabled, enabled, { resetCommandDefaults: true })
                        }
                        className="rounded-lg px-2.5 py-1.5 text-[12px] font-medium text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] disabled:opacity-45 transition-colors cursor-pointer"
                      >
                        {zh ? '恢复默认命令' : 'Reset defaults'}
                      </button>
                    ) : (
                      <span />
                    )}

                    <div className="flex items-center gap-2">
                      {enabled && (
                        <button
                          type="button"
                          disabled={busy || !onConfigureAcpAgent}
                          onClick={() => void runConfigure(true, false)}
                          className="rounded-lg bg-[var(--surface-field)] px-3 py-1.5 text-[12.5px] font-medium text-[var(--ink-primary)] hover:bg-[var(--surface-active)] disabled:opacity-45 transition-colors cursor-pointer"
                        >
                          {m.settings.bridgeSaveConfig}
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={busy || !onConfigureAcpAgent}
                        onClick={() => void runConfigure(true, true)}
                        className="rounded-lg bg-[var(--accent)] px-3.5 py-1.5 text-[12.5px] font-medium text-[var(--accent-contrast)] hover:bg-[var(--accent-hover)] disabled:opacity-45 transition-colors cursor-pointer"
                      >
                        {busy
                          ? m.settings.detecting
                          : enabled
                            ? zh
                              ? '保存并重新检测'
                              : 'Save & verify'
                            : zh
                              ? '保存并启用'
                              : 'Save & enable'}
                      </button>
                    </div>
                  </div>
                </div>
              </details>
            </section>
          );
        })()}

        {/* Add Custom Native Agent Form */}
        {isCreatingCustomAcp && (
          <form
            onSubmit={(e) => void handleCreateCustomAcpSubmit(e)}
            data-testid="add-custom-native-agent-form"
            className="flex flex-col gap-4"
          >
            <div className="flex flex-col gap-1 border-b border-[var(--edge-whisper)] pb-3">
              <div className="flex items-center gap-2">
                <Plus
                  size={15}
                  weight="bold"
                  className="shrink-0 text-[var(--ink-muted)]"
                  aria-hidden="true"
                />
                <h3 className="text-[14px] font-semibold text-[var(--ink-primary)]">
                  {zh ? '添加自定义智能体' : 'Add Custom Native Agent'}
                </h3>
              </div>
              <p className="text-[12.5px] leading-relaxed text-[var(--ink-muted)]">
                {zh
                  ? '接入任意支持本地标准智能体通信的命令行工具，立即可在对话与协作中统一调度。'
                  : 'Connect any local CLI agent supporting standard agent stdio communication for unified chat and swarm orchestration.'}
              </p>
            </div>

            <div className="flex flex-col gap-1.5">
              <label className="text-[12px] font-medium text-[var(--ink-secondary)]">
                {zh ? '名称' : 'Display name'}
              </label>
              <input
                type="text"
                required
                value={newAcpName}
                onChange={(e) => setNewAcpName(e.target.value)}
                placeholder={zh ? '例如：我的本地代码智能体' : 'e.g. My Local Agent'}
                className={`w-full px-3 py-2 text-[12.5px] ${INPUT_FIELD_CLASS}`}
              />
            </div>

            <div className="flex flex-col gap-1.5">
              <label className="text-[12px] font-medium text-[var(--ink-secondary)]">
                {zh ? '启动命令' : 'Command'}
              </label>
              <input
                type="text"
                required
                autoComplete="off"
                value={newAcpCommand}
                onChange={(e) => setNewAcpCommand(e.target.value)}
                placeholder="my-agent"
                className={`w-full px-3 py-2 font-mono text-[12.5px] ${INPUT_FIELD_CLASS}`}
              />
            </div>

            <div className="flex flex-col gap-1.5">
              <label className="text-[12px] font-medium text-[var(--ink-secondary)]">
                {zh ? '启动参数（可选）' : 'Arguments (optional)'}
              </label>
              <input
                type="text"
                autoComplete="off"
                value={newAcpArgs}
                onChange={(e) => setNewAcpArgs(e.target.value)}
                placeholder="--acp"
                className={`w-full px-3 py-2 font-mono text-[12.5px] ${INPUT_FIELD_CLASS}`}
              />
            </div>

            <div className="flex flex-col gap-1.5">
              <label className="text-[12px] font-medium text-[var(--ink-secondary)]">
                {zh ? '默认模型（可选）' : 'Default model (optional)'}
              </label>
              <input
                type="text"
                autoComplete="off"
                value={newAcpModel}
                onChange={(e) => setNewAcpModel(e.target.value)}
                placeholder={zh ? '留空使用默认模型' : 'Leave blank for default'}
                className={`w-full px-3 py-2 font-mono text-[12.5px] ${INPUT_FIELD_CLASS}`}
              />
            </div>

            <div className="flex flex-col gap-1.5">
              <label className="text-[12px] font-medium text-[var(--ink-secondary)]">
                {zh ? '配额耗尽自动回退模型' : 'Auto-fallback model'}
              </label>
              <SelectMenu
                ariaLabel={zh ? '配额耗尽自动回退模型' : 'Auto-fallback model'}
                value={newAcpFallback}
                options={[
                  { value: '', label: m.settings.clearFallback },
                  ...enabledNativeModels.map((item) => ({
                    value: item.modelId,
                    label: item.displayName,
                    description: item.modelId
                  }))
                ]}
                onChange={setNewAcpFallback}
              />
            </div>

            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => selectProviderTab('acp:claude-code')}
                className="rounded-lg bg-[var(--surface-field)] px-3 py-1.5 text-[12.5px] font-medium text-[var(--ink-secondary)] hover:bg-[var(--surface-active)] transition-colors cursor-pointer"
              >
                {m.common.cancel}
              </button>
              <button
                type="submit"
                disabled={
                  busyAcpId === 'acp:new' ||
                  !onConfigureAcpAgent ||
                  !newAcpName.trim() ||
                  !newAcpCommand.trim()
                }
                className="rounded-lg bg-[var(--accent)] px-4 py-1.5 text-[12.5px] font-medium text-[var(--accent-contrast)] hover:bg-[var(--accent-hover)] disabled:opacity-40 transition-colors cursor-pointer"
              >
                {busyAcpId === 'acp:new'
                  ? m.settings.detecting
                  : zh
                    ? '检测并添加'
                    : 'Detect & add'}
              </button>
            </div>
          </form>
        )}

        {/* Opt-In Local CLI Bridges (Legacy Fallback when ACP props are not provided) */}
        {activeBridgeType && (
          <section className="flex flex-col gap-4">
            <div className="flex items-center justify-between gap-3 border-b border-[var(--edge-whisper)] pb-2.5">
              <div className="flex items-center gap-2">
                <Terminal
                  size={15}
                  weight="regular"
                  className="text-[var(--ink-muted)]"
                  aria-hidden="true"
                />
                <h3 className="text-[14px] font-semibold text-[var(--ink-primary)]">
                  {activeBridgeType === 'bridge:codex' ? 'Codex CLI' : 'OpenCode'}
                </h3>
              </div>
              {activeBridge?.enabled ? (
                <span
                  className={`text-[12px] font-medium ${
                    activeBridge.quotaExhausted
                      ? 'text-[var(--tone-amber)]'
                      : activeBridge.available
                        ? 'text-[var(--tone-emerald)]'
                        : 'text-[var(--tone-rose)]'
                  }`}
                >
                  {activeBridge.quotaExhausted
                    ? m.common.quotaExhausted
                    : activeBridge.available
                      ? m.common.ready
                      : m.common.unavailable}
                </span>
              ) : (
                <span className="text-[12px] text-[var(--ink-muted)]">{m.common.disabled}</span>
              )}
            </div>

            {!activeBridge?.enabled ? (
              <>
                <p className="text-[13px] leading-relaxed text-[var(--ink-secondary)]">
                  {m.settings.bridgeOptInDesc}
                </p>
                <div>
                  <button
                    type="button"
                    disabled={busyBridge}
                    onClick={() => void handleConfigureBridgeAction(activeBridgeType, true, true)}
                    className="rounded-lg bg-[var(--accent)] px-4 py-2 text-[13px] font-medium text-[var(--accent-contrast)] hover:bg-[var(--accent-hover)] disabled:opacity-45 transition-colors cursor-pointer"
                  >
                    {busyBridge ? m.settings.detecting : m.settings.detectAndEnable}
                  </button>
                </div>
              </>
            ) : (
              <>
                {activeBridge.detail && (
                  <p className="font-mono text-[12px] text-[var(--ink-muted)]">
                    {activeBridge.detail}
                  </p>
                )}

                {activeBridgeType === 'bridge:codex' ? (
                  <div className="flex flex-col gap-1.5">
                    <label className="text-[12px] font-medium text-[var(--ink-secondary)]">
                      {zh ? 'CLI 路径' : 'CLI Binary Path'}
                    </label>
                    <input
                      type="text"
                      autoComplete="off"
                      value={
                        bridgeBinaryPathDrafts[activeBridgeType] ??
                        activeBridge.binaryOrEndpoint ??
                        'codex'
                      }
                      onChange={(e) =>
                        setBridgeBinaryPathDrafts((prev) => ({
                          ...prev,
                          [activeBridgeType]: e.target.value
                        }))
                      }
                      placeholder="codex"
                      className={`w-full px-3 py-2 font-mono text-[12.5px] ${INPUT_FIELD_CLASS}`}
                    />
                  </div>
                ) : (
                  <div className="flex flex-col gap-1.5">
                    <label className="text-[12px] font-medium text-[var(--ink-secondary)]">
                      {m.settings.baseUrlLabel}
                    </label>
                    <input
                      type="url"
                      autoComplete="off"
                      value={
                        bridgeEndpointDrafts[activeBridgeType] ??
                        activeBridge.binaryOrEndpoint ??
                        'http://127.0.0.1:4096'
                      }
                      onChange={(e) =>
                        setBridgeEndpointDrafts((prev) => ({
                          ...prev,
                          [activeBridgeType]: e.target.value
                        }))
                      }
                      placeholder="http://127.0.0.1:4096"
                      className={`w-full px-3 py-2 font-mono text-[12.5px] ${INPUT_FIELD_CLASS}`}
                    />
                  </div>
                )}

                <div className="flex flex-col gap-1.5">
                  <label className="text-[12px] font-medium text-[var(--ink-secondary)]">
                    {m.settings.bridgeModelLabel}
                  </label>
                  <input
                    type="text"
                    value={
                      bridgeModelDrafts[activeBridgeType] ??
                      activeBridge.model ??
                      (activeBridgeType === 'bridge:codex' ? 'gpt-6.3-astra' : '')
                    }
                    onChange={(e) =>
                      setBridgeModelDrafts((prev) => ({
                        ...prev,
                        [activeBridgeType]: e.target.value
                      }))
                    }
                    className={`w-full px-3 py-2 font-mono text-[12.5px] ${INPUT_FIELD_CLASS}`}
                  />
                </div>

                <div className="flex flex-col gap-1.5">
                  <label className="text-[12px] font-medium text-[var(--ink-secondary)]">
                    {m.settings.bridgeEffortLabel}
                  </label>
                  <SelectMenu
                    ariaLabel={m.settings.bridgeEffortLabel}
                    value={
                      bridgeEffortDrafts[activeBridgeType] ??
                      normalizeReasoningEffort(activeBridge.reasoningEffort) ??
                      'default'
                    }
                    options={EFFORT_LEVELS.map((lvl) => ({
                      value: lvl,
                      label: formatEffortLabel(lvl, locale)
                    }))}
                    onChange={(nextEffort) =>
                      setBridgeEffortDrafts((prev) => ({
                        ...prev,
                        [activeBridgeType]: nextEffort
                      }))
                    }
                  />
                </div>

                <div className="flex flex-col gap-1.5">
                  <label className="text-[12px] font-medium text-[var(--ink-secondary)]">
                    {m.settings.bridgeFallbackLabel}
                  </label>
                  <SelectMenu
                    ariaLabel={m.settings.bridgeFallbackLabel}
                    value={
                      bridgeFallbackDrafts[activeBridgeType] ??
                      activeBridge.fallbackModelId ??
                      ''
                    }
                    options={[
                      { value: '', label: m.settings.clearFallback },
                      ...enabledNativeModels.map((item) => ({
                        value: item.modelId,
                        label: item.displayName,
                        description: item.modelId
                      }))
                    ]}
                    onChange={(nextFallback) =>
                      setBridgeFallbackDrafts((prev) => ({
                        ...prev,
                        [activeBridgeType]: nextFallback
                      }))
                    }
                  />
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={busyBridge}
                      onClick={() => void handleConfigureBridgeAction(activeBridgeType, true, true)}
                      className="rounded-lg bg-[var(--surface-field)] px-3 py-1.5 text-[12.5px] font-medium text-[var(--ink-primary)] hover:bg-[var(--surface-active)] disabled:opacity-45 transition-colors cursor-pointer"
                    >
                      {busyBridge ? m.settings.detecting : m.settings.recheckBridge}
                    </button>
                    <button
                      type="button"
                      disabled={busyBridge}
                      onClick={() =>
                        void handleConfigureBridgeAction(activeBridgeType, false, false)
                      }
                      className="rounded-lg px-2.5 py-1.5 text-[12.5px] font-medium text-[var(--tone-rose)] hover:bg-[var(--tone-rose-soft)] disabled:opacity-45 transition-colors cursor-pointer"
                    >
                      {m.common.disable}
                    </button>
                  </div>

                  <button
                    type="button"
                    disabled={busyBridge}
                    onClick={() => void handleConfigureBridgeAction(activeBridgeType, true, false)}
                    className="rounded-lg bg-[var(--accent)] px-3.5 py-1.5 text-[12.5px] font-medium text-[var(--accent-contrast)] hover:bg-[var(--accent-hover)] disabled:opacity-45 transition-colors cursor-pointer"
                  >
                    {m.settings.bridgeSaveConfig}
                  </button>
                </div>
              </>
            )}
          </section>
        )}

        {/* Official OAuth Placeholder */}
        {selectedProvider === 'oauth' && (
          <section className="flex flex-col gap-3">
            <div className="flex items-center justify-between gap-3 border-b border-[var(--edge-whisper)] pb-2.5">
              <div className="flex items-center gap-2">
                <Plug
                  size={15}
                  weight="regular"
                  className="text-[var(--ink-muted)]"
                  aria-hidden="true"
                />
                <h3 className="text-[14px] font-semibold text-[var(--ink-primary)]">
                  {m.settings.providerOauthName}
                </h3>
              </div>
              <span className="text-[12px] text-[var(--ink-muted)]">{m.common.comingSoon}</span>
            </div>
            <p className="text-[13px] leading-relaxed text-[var(--ink-secondary)]">
              {m.settings.providerOauthDesc}
            </p>
          </section>
        )}
      </div>
      </div>
    </div>
  );
}
