import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowClockwise,
  Books,
  Cpu,
  GearSix,
  Key,
  Plug,
  SlidersHorizontal,
  Terminal,
  Trash,
  X
} from '@phosphor-icons/react';
import {
  inferProviderAccountId,
  normalizeReasoningEffort,
  type BridgeConfigureRpcParams,
  type BridgeStatusSummary,
  type KnowledgeCollection,
  type KnowledgeDocumentMeta,
  type ModelUpdateConfigRpcParams,
  type ProviderCredentialStatus,
  type ProviderDialect,
  type ProviderFamily,
  type ProviderFetchedModelItem,
  type ProviderFetchModelsRpcResult,
  type ProviderModelConfigItem,
  type ReasoningEffortLevel
} from '@fugue/protocol';
import {
  formatEffortLabel,
  getMessages,
  type EffectiveLocale,
  type LocalePreference
} from '../i18n';
import type { SendShortcutPreference, ThemePreference } from '../state/workbench-store';
import { KnowledgeManagerView } from './KnowledgeManagerView';
import { ModelConfigModal } from './ModelConfigModal';
import { DialogShell } from './ui/DialogShell';
import { SegmentedControl } from './ui/SegmentedControl';
import { SelectMenu } from './ui/SelectMenu';
import { Switch } from './ui/Switch';

export type SettingsSection = 'general' | 'providers' | 'global-kb';

export interface SettingsDialogProps {
  open: boolean;
  initialSection?: SettingsSection;
  initialProviderId?: string | null;
  notice?: string | null;
  locale: EffectiveLocale;
  themePreference: ThemePreference;
  localePreference: LocalePreference;
  sendShortcut: SendShortcutPreference;
  credentials: ProviderCredentialStatus[];
  providerAccounts?: ProviderCredentialStatus[];
  bridges: BridgeStatusSummary[];
  configuredModels: ProviderModelConfigItem[];
  fetchedModelsByProvider: Partial<Record<ProviderFamily, ProviderFetchedModelItem[]>>;
  fetchedModelsByAccount?: Record<string, ProviderFetchedModelItem[]>;
  collections: KnowledgeCollection[];
  documents: KnowledgeDocumentMeta[];
  onClose: () => void;
  onChangeTheme: (pref: ThemePreference) => void;
  onChangeLocale: (pref: LocalePreference) => void;
  onChangeSendShortcut: (pref: SendShortcutPreference) => void;
  onSaveCredential: (
    provider: ProviderFamily,
    apiKey: string,
    baseUrl?: string,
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
  onConfigureBridge: (params: BridgeConfigureRpcParams) => Promise<BridgeStatusSummary>;
  onInspectDocument: (docId: string) => void;
}

type ProviderSelectionId =
  | 'openai'
  | 'deepseek'
  | 'anthropic'
  | 'gemini'
  | 'custom'
  | 'bridge:codex'
  | 'bridge:opencode'
  | 'oauth';

interface ApiProviderPreset {
  id: 'openai' | 'deepseek' | 'anthropic' | 'gemini' | 'custom';
  label: string;
  family: ProviderFamily;
  dialect: ProviderDialect;
  defaultBaseUrl: string;
}

const API_PRESETS: readonly ApiProviderPreset[] = [
  {
    id: 'openai',
    label: 'OpenAI',
    family: 'openai-compat',
    dialect: 'openai-standard',
    defaultBaseUrl: 'https://api.openai.com/v1'
  },
  {
    id: 'deepseek',
    label: 'DeepSeek',
    family: 'openai-compat',
    dialect: 'deepseek-reasoning',
    defaultBaseUrl: 'https://api.deepseek.com/v1'
  },
  {
    id: 'anthropic',
    label: 'Anthropic Claude',
    family: 'anthropic',
    dialect: 'anthropic-messages',
    defaultBaseUrl: 'https://api.anthropic.com/v1'
  },
  {
    id: 'gemini',
    label: 'Google Gemini',
    family: 'gemini',
    dialect: 'gemini-native',
    defaultBaseUrl: 'https://generativelanguage.googleapis.com/v1beta'
  },
  {
    id: 'custom',
    label: '',
    family: 'openai-compat',
    dialect: 'openai-standard',
    defaultBaseUrl: ''
  }
];

const EFFORT_LEVELS: readonly ReasoningEffortLevel[] = ['default', 'low', 'medium', 'high', 'max'];

const VALID_PROVIDER_SELECTIONS: ReadonlySet<string> = new Set<ProviderSelectionId>([
  'openai',
  'deepseek',
  'anthropic',
  'gemini',
  'custom',
  'bridge:codex',
  'bridge:opencode',
  'oauth'
]);

function isProviderSelectionId(value: string | null | undefined): value is ProviderSelectionId {
  return typeof value === 'string' && VALID_PROVIDER_SELECTIONS.has(value);
}

function resolveCredentialForPreset(
  preset: ApiProviderPreset,
  providerAccounts: readonly ProviderCredentialStatus[] | undefined,
  legacyCredentials: readonly ProviderCredentialStatus[]
): ProviderCredentialStatus | undefined {
  if (providerAccounts && providerAccounts.length > 0) {
    return providerAccounts.find((account) => account.providerId === preset.id);
  }
  const familyCred = legacyCredentials.find((c) => c.provider === preset.family);
  if (!familyCred) {
    return undefined;
  }
  if (preset.family !== 'openai-compat') {
    return familyCred;
  }
  if (!familyCred.configured) {
    return undefined;
  }
  const inferred = inferProviderAccountId({
    provider: familyCred.provider,
    providerId: familyCred.providerId,
    baseUrl: familyCred.baseUrl
  });
  return inferred === preset.id ? familyCred : undefined;
}

export function SettingsDialog({
  open,
  initialSection = 'general',
  initialProviderId = null,
  notice = null,
  locale,
  themePreference,
  localePreference,
  sendShortcut,
  credentials,
  providerAccounts,
  bridges,
  configuredModels,
  fetchedModelsByProvider,
  fetchedModelsByAccount,
  collections,
  documents,
  onClose,
  onChangeTheme,
  onChangeLocale,
  onChangeSendShortcut,
  onSaveCredential,
  onClearCredential,
  onFetchProviderModels,
  onUpdateModelConfig,
  onConfigureBridge,
  onInspectDocument
}: SettingsDialogProps) {
  const m = getMessages(locale);

  const [section, setSection] = useState<SettingsSection>(initialSection);
  const [selectedProvider, setSelectedProvider] = useState<ProviderSelectionId>('openai');
  const wasOpenRef = useRef(false);

  const [keyDrafts, setKeyDrafts] = useState<Record<string, string>>({});
  const [urlDrafts, setUrlDrafts] = useState<Record<string, string>>({});
  const [manualModelDraft, setManualModelDraft] = useState('');
  const [fetchStatusNote, setFetchStatusNote] = useState<string | null>(null);
  const [busyKey, setBusyKey] = useState(false);
  const [fetchingModels, setFetchingModels] = useState(false);
  const [busyBridge, setBusyBridge] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [editingModel, setEditingModel] = useState<ProviderModelConfigItem | null>(null);

  const [bridgeModelDrafts, setBridgeModelDrafts] = useState<Record<string, string>>({});
  const [bridgeEffortDrafts, setBridgeEffortDrafts] = useState<Record<string, ReasoningEffortLevel>>({});
  const [bridgeFallbackDrafts, setBridgeFallbackDrafts] = useState<Record<string, string>>({});

  useEffect(() => {
    const justOpened = open && !wasOpenRef.current;
    wasOpenRef.current = open;
    if (!justOpened) {
      return;
    }

    setSection(initialSection);
    setError(null);
    setFetchStatusNote(null);

    const normalizedInitial = initialProviderId?.trim().toLowerCase();
    if (isProviderSelectionId(normalizedInitial)) {
      setSelectedProvider(normalizedInitial);
      return;
    }

    if (initialSection === 'providers') {
      for (const cfg of configuredModels) {
        if (!cfg.enabled) {
          continue;
        }
        const inferred = inferProviderAccountId({
          provider: cfg.provider,
          providerId: cfg.providerId,
          dialect: cfg.dialect,
          baseUrl: cfg.baseUrl,
          modelId: cfg.modelId
        });
        if (isProviderSelectionId(inferred)) {
          setSelectedProvider(inferred);
          return;
        }
        if (cfg.provider === 'openai-compat') {
          setSelectedProvider('custom');
          return;
        }
      }
    }
  }, [open, initialSection, initialProviderId, configuredModels]);

  const activePreset = API_PRESETS.find((p) => p.id === selectedProvider);
  const activeCredential = activePreset
    ? resolveCredentialForPreset(activePreset, providerAccounts, credentials)
    : undefined;

  const activeBaseUrlValue = activePreset
    ? (urlDrafts[activePreset.id] ?? activeCredential?.baseUrl ?? activePreset.defaultBaseUrl)
    : '';
  const activeKeyDraft = activePreset ? (keyDrafts[activePreset.id] ?? '') : '';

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

  const enabledNativeModels = useMemo(
    () => configuredModels.filter((item) => item.enabled),
    [configuredModels]
  );

  const handleSaveCredential = async () => {
    if (!activePreset) return;
    const apiKey = activeKeyDraft.trim();
    if (!apiKey) return;
    setError(null);
    setBusyKey(true);
    try {
      await onSaveCredential(
        activePreset.family,
        apiKey,
        activeBaseUrlValue.trim() || undefined,
        activePreset.id
      );
      setKeyDrafts((prev) => ({ ...prev, [activePreset.id]: '' }));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyKey(false);
    }
  };

  const handleClearCredential = async () => {
    if (!activePreset) return;
    setError(null);
    setBusyKey(true);
    try {
      await onClearCredential(activePreset.family, activePreset.id);
      setKeyDrafts((prev) => ({ ...prev, [activePreset.id]: '' }));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyKey(false);
    }
  };

  const handleFetchModels = async () => {
    if (!activePreset) return;
    const enteredKey = activeKeyDraft.trim();
    setError(null);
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
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setFetchingModels(false);
    }
  };

  const handleToggleModel = async (item: ProviderModelConfigItem, nextEnabled: boolean) => {
    setError(null);
    try {
      if (nextEnabled && !activeCredential?.configured && activeKeyDraft.trim() && activePreset) {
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
        maxOutputTokens: item.maxOutputTokens,
        trustDomain: item.trustDomain,
        ...(item.thinkingSupport !== undefined ? { thinkingSupport: item.thinkingSupport } : {}),
        ...(item.supportedReasoningEfforts !== undefined
          ? { supportedReasoningEfforts: [...item.supportedReasoningEfforts] }
          : {}),
        ...(item.defaultReasoningEffort !== undefined
          ? { defaultReasoningEffort: item.defaultReasoningEffort }
          : {}),
        ...(targetBaseUrl ? { baseUrl: targetBaseUrl } : {})
      });
      if (nextEnabled && !activeCredential?.configured && !activeKeyDraft.trim()) {
        setError(m.settings.missingCredentialToggleWarn);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleAddManualModel = async () => {
    if (!activePreset) return;
    const modelId = manualModelDraft.trim();
    if (!modelId) return;
    setError(null);
    try {
      await onUpdateModelConfig({
        modelId,
        enabled: true,
        displayName: modelId,
        provider: activePreset.family,
        providerId: activePreset.id,
        dialect: activePreset.dialect,
        maxContextWindow: 128_000,
        effectiveContextLimit: 96_000,
        maxOutputTokens: 8_192,
        trustDomain: 'public_cloud',
        ...(activeBaseUrlValue.trim() ? { baseUrl: activeBaseUrlValue.trim() } : {})
      });
      setManualModelDraft('');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const activeBridgeType =
    selectedProvider === 'bridge:codex' || selectedProvider === 'bridge:opencode'
      ? selectedProvider
      : null;
  const activeBridge = activeBridgeType
    ? bridges.find((b) => b.engineType === activeBridgeType)
    : undefined;

  const handleConfigureBridgeAction = async (
    engineType: 'bridge:codex' | 'bridge:opencode',
    enabled: boolean,
    probeNow: boolean
  ) => {
    setError(null);
    setBusyBridge(true);
    try {
      const modelDraft = bridgeModelDrafts[engineType] ?? activeBridge?.model;
      const effortDraft =
        bridgeEffortDrafts[engineType] ??
        normalizeReasoningEffort(activeBridge?.reasoningEffort) ??
        'default';
      const fallbackDraft =
        bridgeFallbackDrafts[engineType] ?? activeBridge?.fallbackModelId ?? '';

      await onConfigureBridge({
        engineType,
        enabled,
        probeNow,
        ...(modelDraft?.trim() ? { model: modelDraft.trim() } : {}),
        reasoningEffort: effortDraft,
        ...(fallbackDraft ? { fallbackModelId: fallbackDraft } : {})
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyBridge(false);
    }
  };

  const navItems: { id: SettingsSection; label: string; icon: typeof SlidersHorizontal }[] = [
    { id: 'general', label: m.settings.navGeneral, icon: SlidersHorizontal },
    { id: 'providers', label: m.settings.navProviders, icon: Cpu },
    { id: 'global-kb', label: m.settings.navGlobalKb, icon: Books }
  ];

  return (
    <>
      <DialogShell
        open={open}
        onOpenChange={(next) => {
          if (!next) onClose();
        }}
        title={m.settings.title}
        closeLabel={m.common.close}
        size="wide"
        hideHeader
      >
        <div className="grid h-full min-h-0 grid-cols-[192px_minmax(0,1fr)]">
          {/* Seamless Left Settings Rail (luminance separation, zero border) */}
          <nav
            role="tablist"
            aria-label={m.settings.title}
            className="flex flex-col gap-1 bg-[var(--surface-rail)] px-3 py-5"
          >
            <div className="px-2.5 pb-3 text-[13px] font-semibold tracking-[-0.01em] text-[var(--ink-primary)]">
              {m.settings.title}
            </div>
            {navItems.map(({ id, label, icon: Icon }) => {
              const selected = section === id;
              return (
                <button
                  key={id}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  onClick={() => setSection(id)}
                  className={`flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-[13px] transition-colors cursor-pointer ${
                    selected
                      ? 'bg-[var(--surface-active)] font-medium text-[var(--ink-primary)]'
                      : 'text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]'
                  }`}
                >
                  <Icon size={15} weight={selected ? 'fill' : 'regular'} aria-hidden="true" />
                  <span>{label}</span>
                </button>
              );
            })}
          </nav>

          {/* Flat Right Detail Workspace */}
          <div className="flex min-w-0 min-h-0 flex-col bg-[var(--surface-elevated)]">
            <div className="flex items-center justify-between px-7 pt-5 pb-3 shrink-0">
              <h2 className="text-[15px] font-semibold tracking-[-0.01em] text-[var(--ink-primary)]">
                {section === 'general'
                  ? m.settings.navGeneral
                  : section === 'providers'
                    ? m.settings.navProviders
                    : m.settings.navGlobalKb}
              </h2>
              <button
                type="button"
                aria-label={m.common.close}
                onClick={onClose}
                className="inline-flex h-7 w-7 items-center justify-center rounded-md text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
              >
                <X size={15} weight="regular" aria-hidden="true" />
              </button>
            </div>

            <div className="flex-1 min-h-0 overflow-y-auto px-7 pb-7 pt-2 flex flex-col gap-5">
              {notice && section === 'providers' && (
                <div
                  role="status"
                  className="rounded-xl bg-[var(--accent-soft)] px-3.5 py-2.5 text-[12.5px] text-[var(--accent)]"
                >
                  {notice}
                </div>
              )}

              {error && (
                <div
                  role="alert"
                  className="rounded-xl bg-[var(--tone-rose-soft)] px-3.5 py-2.5 text-[12.5px] text-[var(--tone-rose)]"
                >
                  {error}
                </div>
              )}

              {/* General Section — Flat Borderless Rows */}
              {section === 'general' && (
                <div className="flex flex-col divide-y divide-[var(--edge-whisper)]">
                  <div className="flex flex-wrap items-center justify-between gap-4 py-4 first:pt-1">
                    <div className="flex flex-col gap-0.5">
                      <span className="text-[13.5px] font-medium text-[var(--ink-primary)]">
                        {m.settings.appearanceLabel}
                      </span>
                      <span className="text-[12px] text-[var(--ink-muted)]">
                        {m.settings.appearanceHint}
                      </span>
                    </div>
                    <SegmentedControl
                      ariaLabel={m.settings.appearanceLabel}
                      value={themePreference}
                      options={[
                        { value: 'system' as const, label: m.settings.themeSystem },
                        { value: 'light' as const, label: m.settings.themeLight },
                        { value: 'dark' as const, label: m.settings.themeDark }
                      ]}
                      onChange={onChangeTheme}
                    />
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-4 py-4">
                    <div className="flex flex-col gap-0.5">
                      <span className="text-[13.5px] font-medium text-[var(--ink-primary)]">
                        {m.settings.languageLabel}
                      </span>
                      <span className="text-[12px] text-[var(--ink-muted)]">
                        {m.settings.languageHint}
                      </span>
                    </div>
                    <SegmentedControl
                      ariaLabel={m.settings.languageLabel}
                      value={localePreference}
                      options={[
                        { value: 'system' as const, label: m.settings.langSystem },
                        { value: 'zh-CN' as const, label: m.settings.langZh },
                        { value: 'en' as const, label: m.settings.langEn }
                      ]}
                      onChange={onChangeLocale}
                    />
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-4 py-4">
                    <div className="flex flex-col gap-0.5">
                      <span className="text-[13.5px] font-medium text-[var(--ink-primary)]">
                        {m.settings.sendKeyLabel}
                      </span>
                      <span className="text-[12px] text-[var(--ink-muted)]">
                        {m.settings.sendKeyHint}
                      </span>
                    </div>
                    <SegmentedControl
                      ariaLabel={m.settings.sendKeyLabel}
                      value={sendShortcut}
                      options={[
                        { value: 'enter' as const, label: m.settings.sendEnterShort },
                        { value: 'mod-enter' as const, label: m.settings.sendModEnterShort }
                      ]}
                      onChange={onChangeSendShortcut}
                    />
                  </div>
                </div>
              )}

              {/* Unified Model Providers — Flat Master-Detail (ZERO nested card cages) */}
              {section === 'providers' && (
                <div className="grid grid-cols-[172px_minmax(0,1fr)] gap-7 min-h-0">
                  {/* Provider Directory */}
                  <div className="flex flex-col gap-4">
                    <div className="flex flex-col gap-0.5">
                      <div className="px-2 pb-1 text-[11px] font-medium text-[var(--ink-muted)]">
                        {m.settings.providersGroupApi}
                      </div>
                      {API_PRESETS.map((preset) => {
                        const cred = resolveCredentialForPreset(
                          preset,
                          providerAccounts,
                          credentials
                        );
                        const presetConfigured = Boolean(cred?.configured);
                        const display =
                          preset.id === 'custom' ? m.settings.providerCustomName : preset.label;
                        const selected = selectedProvider === preset.id;
                        return (
                          <button
                            key={preset.id}
                            type="button"
                            aria-selected={selected}
                            onClick={() => {
                              setError(null);
                              setFetchStatusNote(null);
                              setSelectedProvider(preset.id);
                            }}
                            className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12.5px] transition-colors cursor-pointer ${
                              selected
                                ? 'bg-[var(--surface-active)] font-medium text-[var(--ink-primary)]'
                                : 'text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]'
                            }`}
                          >
                            <span className="truncate">{display}</span>
                            {presetConfigured && (
                              <span className="fg-dot" data-state="WORKING" aria-hidden="true" />
                            )}
                          </button>
                        );
                      })}
                    </div>

                    <div className="flex flex-col gap-0.5">
                      <div className="px-2 pb-1 text-[11px] font-medium text-[var(--ink-muted)]">
                        {m.settings.providersGroupCli}
                      </div>
                      {(['bridge:codex', 'bridge:opencode'] as const).map((engineType) => {
                        const bridge = bridges.find((b) => b.engineType === engineType);
                        const label = engineType === 'bridge:codex' ? 'Codex CLI' : 'OpenCode';
                        const selected = selectedProvider === engineType;
                        return (
                          <button
                            key={engineType}
                            type="button"
                            aria-selected={selected}
                            onClick={() => {
                              setError(null);
                              setFetchStatusNote(null);
                              setSelectedProvider(engineType);
                            }}
                            className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12.5px] transition-colors cursor-pointer ${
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
                      })}
                    </div>

                    <div className="flex flex-col gap-0.5">
                      <div className="px-2 pb-1 text-[11px] font-medium text-[var(--ink-muted)]">
                        {m.settings.providersGroupOauth}
                      </div>
                      <button
                        type="button"
                        aria-selected={selectedProvider === 'oauth'}
                        onClick={() => {
                          setError(null);
                          setFetchStatusNote(null);
                          setSelectedProvider('oauth');
                        }}
                        className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12.5px] transition-colors cursor-pointer ${
                          selectedProvider === 'oauth'
                            ? 'bg-[var(--surface-active)] font-medium text-[var(--ink-primary)]'
                            : 'text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]'
                        }`}
                      >
                        <span className="truncate">{m.settings.providerOauthName}</span>
                      </button>
                    </div>
                  </div>

                  {/* Provider Detail — Pure Open Typographic Flow */}
                  <div className="flex min-w-0 flex-col gap-6">
                    {activePreset && (
                      <>
                        <section className="flex flex-col gap-4">
                          <div className="flex items-center justify-between gap-3">
                            <div className="flex items-center gap-2">
                              <Key size={15} weight="regular" className="text-[var(--ink-muted)]" aria-hidden="true" />
                              <h3 className="text-[14px] font-semibold text-[var(--ink-primary)]">
                                {activePreset.id === 'custom'
                                  ? m.settings.providerCustomName
                                  : activePreset.label}
                              </h3>
                            </div>
                            {activeCredential?.configured ? (
                              <span className="text-[12px] font-medium text-[var(--tone-emerald)]">
                                {m.settings.configured}
                                {activeCredential.maskedHint ? ` · ${activeCredential.maskedHint}` : ''}
                              </span>
                            ) : (
                              <span className="text-[12px] text-[var(--ink-muted)]">
                                {m.settings.notConfigured}
                              </span>
                            )}
                          </div>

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
                              className="w-full rounded-lg bg-[var(--surface-field)] px-3 py-2 font-mono text-[12.5px] text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)]"
                            />
                          </div>

                          <div className="flex flex-col gap-1.5">
                            <label className="text-[12px] font-medium text-[var(--ink-secondary)]">
                              {m.settings.apiKeyLabel}
                            </label>
                            <input
                              type="password"
                              autoComplete="off"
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
                              className="w-full rounded-lg bg-[var(--surface-field)] px-3 py-2 font-mono text-[12.5px] text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)]"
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
                                  disabled={busyKey}
                                  onClick={() => void handleClearCredential()}
                                  className="inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-[12.5px] font-medium text-[var(--tone-rose)] hover:bg-[var(--tone-rose-soft)] disabled:opacity-45 transition-colors cursor-pointer"
                                >
                                  <Trash size={13} weight="regular" aria-hidden="true" />
                                  <span>{m.settings.clearCredential}</span>
                                </button>
                              )}
                              <button
                                type="button"
                                disabled={busyKey || !activeKeyDraft.trim()}
                                onClick={() => void handleSaveCredential()}
                                className="rounded-lg bg-[var(--accent)] px-3.5 py-1.5 text-[12.5px] font-medium text-[var(--accent-contrast)] hover:bg-[var(--accent-hover)] disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer"
                              >
                                {busyKey ? m.common.saving : m.settings.saveCredential}
                              </button>
                            </div>
                          </div>

                          {fetchStatusNote && (
                            <p className="text-[12px] text-[var(--ink-muted)]">{fetchStatusNote}</p>
                          )}
                        </section>

                        <div className="h-px bg-[var(--edge-whisper)]" />

                        {/* Flat Borderless Models List */}
                        <section className="flex flex-col gap-3">
                          <h4 className="text-[12.5px] font-semibold text-[var(--ink-primary)]">
                            {m.settings.modelsListTitle}
                          </h4>

                          {providerModelsList.length === 0 ? (
                            <p className="text-[12.5px] text-[var(--ink-muted)]">
                              {m.settings.noModelsYet}
                            </p>
                          ) : (
                            <div className="flex flex-col gap-0.5">
                              {providerModelsList.map((item) => (
                                <div
                                  key={item.modelId}
                                  className="flex items-center justify-between gap-3 rounded-lg px-2.5 py-2 hover:bg-[var(--surface-hover)] transition-colors"
                                >
                                  <div className="min-w-0 flex-1 flex flex-col">
                                    <span className="truncate text-[13px] font-medium text-[var(--ink-primary)]">
                                      {item.displayName}
                                    </span>
                                    <span className="truncate font-mono text-[11px] text-[var(--ink-muted)]">
                                      {item.modelId} · {Math.round(item.maxContextWindow / 1000)}K
                                    </span>
                                  </div>

                                  <div className="flex shrink-0 items-center gap-2.5">
                                    <button
                                      type="button"
                                      aria-label={m.settings.modelSettingsTitle(item.displayName)}
                                      title={m.settings.modelSettingsTitle(item.displayName)}
                                      onClick={() =>
                                        setEditingModel(
                                          activePreset
                                            ? { ...item, providerId: item.providerId ?? activePreset.id }
                                            : item
                                        )
                                      }
                                      className="inline-flex h-7 w-7 items-center justify-center rounded-md text-[var(--ink-muted)] hover:bg-[var(--surface-active)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
                                    >
                                      <GearSix size={14} weight="regular" aria-hidden="true" />
                                    </button>
                                    <Switch
                                      checked={item.enabled}
                                      onCheckedChange={(checked) => void handleToggleModel(item, checked)}
                                      ariaLabel={`${item.displayName} ${item.enabled ? m.common.enabled : m.common.disabled}`}
                                    />
                                  </div>
                                </div>
                              ))}
                            </div>
                          )}

                          <div className="flex items-center gap-2 pt-1">
                            <input
                              type="text"
                              value={manualModelDraft}
                              onChange={(e) => setManualModelDraft(e.target.value)}
                              placeholder={m.settings.manualModelPlaceholder}
                              className="flex-1 min-w-0 rounded-lg bg-[var(--surface-field)] px-3 py-1.5 font-mono text-[12.5px] text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)]"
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
                      </>
                    )}

                    {/* Opt-In Local CLI Bridges (Strict Zero Unsolicited Probing) */}
                    {activeBridgeType && (
                      <section className="flex flex-col gap-4">
                        <div className="flex items-center justify-between gap-3">
                          <div className="flex items-center gap-2">
                            <Terminal size={15} weight="regular" className="text-[var(--ink-muted)]" aria-hidden="true" />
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
                            <span className="text-[12px] text-[var(--ink-muted)]">
                              {m.common.disabled}
                            </span>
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
                                onClick={() =>
                                  void handleConfigureBridgeAction(activeBridgeType, true, true)
                                }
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
                                className="w-full rounded-lg bg-[var(--surface-field)] px-3 py-2 font-mono text-[12.5px] text-[var(--ink-primary)]"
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
                                  { value: '', label: m.settings.bridgeFallbackNone },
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
                                  onClick={() =>
                                    void handleConfigureBridgeAction(activeBridgeType, true, true)
                                  }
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
                                onClick={() =>
                                  void handleConfigureBridgeAction(activeBridgeType, true, false)
                                }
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
                        <div className="flex items-center justify-between gap-3">
                          <div className="flex items-center gap-2">
                            <Plug size={15} weight="regular" className="text-[var(--ink-muted)]" aria-hidden="true" />
                            <h3 className="text-[14px] font-semibold text-[var(--ink-primary)]">
                              {m.settings.providerOauthName}
                            </h3>
                          </div>
                          <span className="text-[12px] text-[var(--ink-muted)]">
                            {m.common.comingSoon}
                          </span>
                        </div>
                        <p className="text-[13px] leading-relaxed text-[var(--ink-secondary)]">
                          {m.settings.providerOauthDesc}
                        </p>
                      </section>
                    )}
                  </div>
                </div>
              )}

              {/* Global Knowledge Base */}
              {section === 'global-kb' && (
                <KnowledgeManagerView
                  locale={locale}
                  scopeMode="global"
                  collections={collections}
                  documents={documents}
                  onInspectDocument={onInspectDocument}
                />
              )}
            </div>
          </div>
        </div>
      </DialogShell>

      <ModelConfigModal
        locale={locale}
        model={editingModel}
        onClose={() => setEditingModel(null)}
        onSave={onUpdateModelConfig}
      />
    </>
  );
}
