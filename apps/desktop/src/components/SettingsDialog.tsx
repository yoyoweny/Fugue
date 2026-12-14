import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type DialogHTMLAttributes
} from 'react';
import type {
  BridgeConfigureRpcParams,
  BridgeStatusSummary,
  KnowledgeCollection,
  KnowledgeDocumentMeta,
  ModelUpdateConfigRpcParams,
  ProviderCredentialStatus,
  ProviderDialect,
  ProviderFamily,
  ProviderFetchedModelItem,
  ProviderFetchModelsRpcResult,
  ProviderModelConfigItem,
  ReasoningEffortLevel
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

export interface SettingsDialogProps {
  open: boolean;
  locale: EffectiveLocale;
  themePreference: ThemePreference;
  localePreference: LocalePreference;
  sendShortcut: SendShortcutPreference;
  credentials: ProviderCredentialStatus[];
  bridges: BridgeStatusSummary[];
  configuredModels: ProviderModelConfigItem[];
  fetchedModelsByProvider: Partial<Record<ProviderFamily, ProviderFetchedModelItem[]>>;
  collections: KnowledgeCollection[];
  documents: KnowledgeDocumentMeta[];
  onClose: () => void;
  onChangeTheme: (pref: ThemePreference) => void;
  onChangeLocale: (pref: LocalePreference) => void;
  onChangeSendShortcut: (pref: SendShortcutPreference) => void;
  onSaveCredential: (provider: ProviderFamily, apiKey: string, baseUrl?: string) => Promise<void>;
  onClearCredential: (provider: ProviderFamily) => Promise<void>;
  onFetchProviderModels: (
    provider: ProviderFamily,
    apiKey?: string,
    baseUrl?: string
  ) => Promise<ProviderFetchModelsRpcResult>;
  onUpdateModelConfig: (params: ModelUpdateConfigRpcParams) => Promise<void>;
  onConfigureBridge: (params: BridgeConfigureRpcParams) => Promise<BridgeStatusSummary>;
  onInspectDocument: (docId: string) => void;
}

type SettingsSection = 'general' | 'providers' | 'global-kb';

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

const EFFORT_LEVELS: readonly ReasoningEffortLevel[] = ['auto', 'low', 'medium', 'high', 'max'];

export function SettingsDialog({
  open,
  locale,
  themePreference,
  localePreference,
  sendShortcut,
  credentials,
  bridges,
  configuredModels,
  fetchedModelsByProvider,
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
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();

  const [section, setSection] = useState<SettingsSection>('general');
  const [selectedProvider, setSelectedProvider] = useState<ProviderSelectionId>('openai');

  const [keyDrafts, setKeyDrafts] = useState<Record<string, string>>({});
  const [urlDrafts, setUrlDrafts] = useState<Record<string, string>>({});
  const [manualModelDraft, setManualModelDraft] = useState('');
  const [fetchStatusNote, setFetchStatusNote] = useState<string | null>(null);
  const [busyKey, setBusyKey] = useState(false);
  const [fetchingModels, setFetchingModels] = useState(false);
  const [busyBridge, setBusyBridge] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [editingModel, setEditingModel] = useState<ProviderModelConfigItem | null>(null);

  // Local bridge draft controls
  const [bridgeModelDrafts, setBridgeModelDrafts] = useState<Record<string, string>>({});
  const [bridgeEffortDrafts, setBridgeEffortDrafts] = useState<Record<string, ReasoningEffortLevel>>({});
  const [bridgeFallbackDrafts, setBridgeFallbackDrafts] = useState<Record<string, string>>({});

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) {
      return;
    }
    if (open && !dialog.open) {
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) {
      return;
    }
    const handleClose = () => {
      dialog.returnValue = '';
      onClose();
    };
    dialog.addEventListener('close', handleClose);

    if (!('closedBy' in HTMLDialogElement.prototype)) {
      const isTopMost = () => {
        const openDialogs = document.querySelectorAll('dialog[open]');
        return openDialogs[openDialogs.length - 1] === dialog;
      };
      const isOutside = (e: PointerEvent) => {
        const r = dialog.getBoundingClientRect();
        return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
      };
      let pressedOutside = false;
      const onPointerDown = (e: PointerEvent) => {
        pressedOutside = isTopMost() && isOutside(e);
      };
      const onPointerUp = (e: PointerEvent) => {
        if (pressedOutside && isTopMost() && isOutside(e)) {
          dialog.close();
        }
        pressedOutside = false;
      };
      dialog.addEventListener('pointerdown', onPointerDown);
      dialog.addEventListener('pointerup', onPointerUp);
      return () => {
        dialog.removeEventListener('close', handleClose);
        dialog.removeEventListener('pointerdown', onPointerDown);
        dialog.removeEventListener('pointerup', onPointerUp);
      };
    }

    return () => {
      dialog.removeEventListener('close', handleClose);
    };
  }, [onClose]);

  const activePreset = API_PRESETS.find((p) => p.id === selectedProvider);
  const activeCredential = activePreset
    ? credentials.find((c) => c.provider === activePreset.family)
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
    const fetched = fetchedModelsByProvider[activePreset.family] ?? [];
    for (const item of fetched) {
      merged.set(item.id, {
        modelId: item.id,
        displayName: item.displayName,
        provider: item.provider,
        dialect: item.dialect,
        enabled: false,
        maxContextWindow: item.maxContextWindow,
        effectiveContextLimit: item.effectiveContextLimit,
        maxOutputTokens: item.maxOutputTokens,
        trustDomain: 'public_cloud',
        ...(activeBaseUrlValue.trim() ? { baseUrl: activeBaseUrlValue.trim() } : {})
      });
    }
    for (const cfg of configuredModels) {
      if (cfg.provider === activePreset.family) {
        merged.set(cfg.modelId, cfg);
      }
    }
    return Array.from(merged.values());
  }, [activePreset, fetchedModelsByProvider, configuredModels, activeBaseUrlValue]);

  const enabledNativeModels = useMemo(
    () => configuredModels.filter((item) => item.enabled),
    [configuredModels]
  );

  const handleSaveCredential = async () => {
    if (!activePreset) {
      return;
    }
    const apiKey = activeKeyDraft.trim();
    if (!apiKey) {
      return;
    }
    setError(null);
    setBusyKey(true);
    try {
      await onSaveCredential(
        activePreset.family,
        apiKey,
        activeBaseUrlValue.trim() || undefined
      );
      setKeyDrafts((prev) => ({ ...prev, [activePreset.id]: '' }));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyKey(false);
    }
  };

  const handleClearCredential = async () => {
    if (!activePreset) {
      return;
    }
    setError(null);
    setBusyKey(true);
    try {
      await onClearCredential(activePreset.family);
      setKeyDrafts((prev) => ({ ...prev, [activePreset.id]: '' }));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyKey(false);
    }
  };

  const handleFetchModels = async () => {
    if (!activePreset) {
      return;
    }
    setError(null);
    setFetchStatusNote(null);
    setFetchingModels(true);
    try {
      const result = await onFetchProviderModels(
        activePreset.family,
        activeKeyDraft.trim() || undefined,
        activeBaseUrlValue.trim() || undefined
      );
      setFetchStatusNote(
        result.warning ?? m.settings.fetchSuccess(result.models.length, result.source)
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setFetchingModels(false);
    }
  };

  const handleToggleModel = async (item: ProviderModelConfigItem) => {
    setError(null);
    try {
      await onUpdateModelConfig({
        modelId: item.modelId,
        enabled: !item.enabled,
        displayName: item.displayName,
        provider: item.provider,
        dialect: item.dialect,
        maxContextWindow: item.maxContextWindow,
        effectiveContextLimit: item.effectiveContextLimit,
        maxOutputTokens: item.maxOutputTokens,
        trustDomain: item.trustDomain,
        ...(item.baseUrl ? { baseUrl: item.baseUrl } : {})
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleAddManualModel = async () => {
    if (!activePreset) {
      return;
    }
    const modelId = manualModelDraft.trim();
    if (!modelId) {
      return;
    }
    setError(null);
    try {
      await onUpdateModelConfig({
        modelId,
        enabled: true,
        displayName: modelId,
        provider: activePreset.family,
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
        ((activeBridge?.reasoningEffort as ReasoningEffortLevel | undefined) ?? 'auto');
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

  return (
    <>
      <dialog
        ref={dialogRef}
        className="fg-dialog fg-dialog-wide"
        aria-labelledby={titleId}
        {...({ closedby: 'any' } as unknown as DialogHTMLAttributes<HTMLDialogElement>)}
      >
        {open && (
          <>
            <div className="fg-dialog-header">
              <h1 id={titleId} className="fg-dialog-title">
                {m.settings.title}
              </h1>
              <form method="dialog">
                <button
                  type="submit"
                  className="fg-icon-btn"
                  value="close"
                  aria-label={m.common.close}
                  autoFocus
                >
                  ✕
                </button>
              </form>
            </div>

            <div className="fg-settings-layout">
              <nav className="fg-settings-nav" role="tablist" aria-label={m.settings.title}>
                <button
                  type="button"
                  role="tab"
                  className="fg-settings-nav-btn"
                  aria-selected={section === 'general'}
                  onClick={() => setSection('general')}
                >
                  {m.settings.navGeneral}
                </button>
                <button
                  type="button"
                  role="tab"
                  className="fg-settings-nav-btn"
                  aria-selected={section === 'providers'}
                  onClick={() => setSection('providers')}
                >
                  {m.settings.navProviders}
                </button>
                <button
                  type="button"
                  role="tab"
                  className="fg-settings-nav-btn"
                  aria-selected={section === 'global-kb'}
                  onClick={() => setSection('global-kb')}
                >
                  {m.settings.navGlobalKb}
                </button>
              </nav>

              <div className="fg-settings-content">
                {error && (
                  <div role="alert" className="fg-error-banner">
                    {error}
                  </div>
                )}

                {section === 'general' && (
                  <>
                    <div className="fg-setting-row">
                      <div className="fg-stack-sm" style={{ gap: '2px' }}>
                        <strong style={{ fontSize: '13.5px' }}>{m.settings.appearanceLabel}</strong>
                        <span className="fg-muted">{m.settings.appearanceHint}</span>
                      </div>
                      <div className="fg-segmented" role="group" aria-label={m.settings.appearanceLabel}>
                        {(
                          [
                            { id: 'system', label: m.settings.themeSystem },
                            { id: 'light', label: m.settings.themeLight },
                            { id: 'dark', label: m.settings.themeDark }
                          ] as const
                        ).map((opt) => (
                          <button
                            key={opt.id}
                            type="button"
                            className="fg-seg-btn"
                            aria-selected={themePreference === opt.id}
                            onClick={() => onChangeTheme(opt.id)}
                          >
                            {opt.label}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="fg-setting-row">
                      <div className="fg-stack-sm" style={{ gap: '2px' }}>
                        <strong style={{ fontSize: '13.5px' }}>{m.settings.languageLabel}</strong>
                        <span className="fg-muted">{m.settings.languageHint}</span>
                      </div>
                      <div className="fg-segmented" role="group" aria-label={m.settings.languageLabel}>
                        {(
                          [
                            { id: 'system', label: m.settings.langSystem },
                            { id: 'zh-CN', label: m.settings.langZh },
                            { id: 'en', label: m.settings.langEn }
                          ] as const
                        ).map((opt) => (
                          <button
                            key={opt.id}
                            type="button"
                            className="fg-seg-btn"
                            aria-selected={localePreference === opt.id}
                            onClick={() => onChangeLocale(opt.id)}
                          >
                            {opt.label}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="fg-setting-row" style={{ borderBlockEnd: 0 }}>
                      <div className="fg-stack-sm" style={{ gap: '2px' }}>
                        <strong style={{ fontSize: '13.5px' }}>{m.settings.sendKeyLabel}</strong>
                        <span className="fg-muted">{m.settings.sendKeyHint}</span>
                      </div>
                      <select
                        className="fg-select"
                        aria-label={m.settings.sendKeyLabel}
                        value={sendShortcut}
                        onChange={(e) => onChangeSendShortcut(e.target.value as SendShortcutPreference)}
                      >
                        <option value="enter">{m.settings.sendEnter}</option>
                        <option value="mod-enter">{m.settings.sendModEnter}</option>
                      </select>
                    </div>
                  </>
                )}

                {section === 'providers' && (
                  <div className="fg-providers-layout">
                    {/* Unified Provider Directory */}
                    <div className="fg-provider-list">
                      <div>
                        <div className="fg-provider-group-label">{m.settings.providersGroupApi}</div>
                        {API_PRESETS.map((preset) => {
                          const cred = credentials.find((c) => c.provider === preset.family);
                          const display =
                            preset.id === 'custom' ? m.settings.providerCustomName : preset.label;
                          return (
                            <button
                              key={preset.id}
                              type="button"
                              className="fg-provider-item"
                              aria-selected={selectedProvider === preset.id}
                              onClick={() => {
                                setError(null);
                                setFetchStatusNote(null);
                                setSelectedProvider(preset.id);
                              }}
                            >
                              <span>{display}</span>
                              {cred?.configured && (
                                <span className="fg-dot" data-state="WORKING" aria-hidden="true" />
                              )}
                            </button>
                          );
                        })}
                      </div>

                      <div>
                        <div className="fg-provider-group-label">{m.settings.providersGroupCli}</div>
                        {(['bridge:codex', 'bridge:opencode'] as const).map((engineType) => {
                          const bridge = bridges.find((b) => b.engineType === engineType);
                          const label = engineType === 'bridge:codex' ? 'Codex CLI' : 'OpenCode';
                          return (
                            <button
                              key={engineType}
                              type="button"
                              className="fg-provider-item"
                              aria-selected={selectedProvider === engineType}
                              onClick={() => {
                                setError(null);
                                setFetchStatusNote(null);
                                setSelectedProvider(engineType);
                              }}
                            >
                              <span>{label}</span>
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

                      <div>
                        <div className="fg-provider-group-label">{m.settings.providersGroupOauth}</div>
                        <button
                          type="button"
                          className="fg-provider-item"
                          aria-selected={selectedProvider === 'oauth'}
                          onClick={() => {
                            setError(null);
                            setFetchStatusNote(null);
                            setSelectedProvider('oauth');
                          }}
                        >
                          <span>{m.settings.providerOauthName}</span>
                        </button>
                      </div>
                    </div>

                    {/* Provider Detail Pane */}
                    <div className="fg-stack-md">
                      {activePreset && (
                        <>
                          <div className="fg-panel-card">
                            <div className="fg-row" style={{ justifyContent: 'space-between' }}>
                              <strong style={{ fontSize: '14px' }}>
                                {activePreset.id === 'custom'
                                  ? m.settings.providerCustomName
                                  : activePreset.label}
                              </strong>
                              {activeCredential?.configured ? (
                                <span className="fg-subtle-tag" data-tone="emerald">
                                  {m.settings.configured}
                                  {activeCredential.maskedHint
                                    ? ` · ${activeCredential.maskedHint}`
                                    : ''}
                                </span>
                              ) : (
                                <span className="fg-subtle-tag">{m.settings.notConfigured}</span>
                              )}
                            </div>

                            <div className="fg-stack-sm">
                              <label style={{ fontSize: '12px', fontWeight: 540 }}>
                                {m.settings.baseUrlLabel}
                              </label>
                              <input
                                type="url"
                                autoComplete="off"
                                className="fg-input mono"
                                value={activeBaseUrlValue}
                                onChange={(e) =>
                                  setUrlDrafts((prev) => ({
                                    ...prev,
                                    [activePreset.id]: e.target.value
                                  }))
                                }
                                placeholder={activePreset.defaultBaseUrl || 'https://...'}
                              />
                            </div>

                            <div className="fg-stack-sm">
                              <label style={{ fontSize: '12px', fontWeight: 540 }}>
                                {m.settings.apiKeyLabel}
                              </label>
                              <input
                                type="password"
                                autoComplete="off"
                                className="fg-input mono"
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
                              />
                            </div>

                            <div className="fg-row" style={{ justifyContent: 'space-between' }}>
                              <button
                                type="button"
                                className="fg-btn fg-btn-sm"
                                disabled={fetchingModels}
                                onClick={() => void handleFetchModels()}
                              >
                                {fetchingModels
                                  ? m.settings.fetchingModels
                                  : m.settings.fetchModels}
                              </button>

                              <div className="fg-row" style={{ gap: '6px' }}>
                                {activeCredential?.configured && (
                                  <button
                                    type="button"
                                    className="fg-btn fg-btn-sm fg-btn-danger"
                                    disabled={busyKey}
                                    onClick={() => void handleClearCredential()}
                                  >
                                    {m.settings.clearCredential}
                                  </button>
                                )}
                                <button
                                  type="button"
                                  className="fg-btn fg-btn-sm fg-btn-primary"
                                  disabled={busyKey || !activeKeyDraft.trim()}
                                  onClick={() => void handleSaveCredential()}
                                >
                                  {busyKey ? m.common.saving : m.settings.saveCredential}
                                </button>
                              </div>
                            </div>

                            {fetchStatusNote && (
                              <span className="fg-muted" style={{ fontSize: '12px' }}>
                                {fetchStatusNote}
                              </span>
                            )}
                          </div>

                          <div className="fg-panel-card">
                            <strong style={{ fontSize: '13px' }}>{m.settings.modelsListTitle}</strong>

                            {providerModelsList.length === 0 ? (
                              <p className="fg-muted">{m.settings.noModelsYet}</p>
                            ) : (
                              <div className="fg-stack-sm">
                                {providerModelsList.map((item) => (
                                  <div key={item.modelId} className="fg-model-row">
                                    <div
                                      className="fg-stack-sm"
                                      style={{ gap: '1px', minWidth: 0, flex: 1 }}
                                    >
                                      <strong
                                        style={{
                                          fontSize: '12.5px',
                                          overflow: 'hidden',
                                          textOverflow: 'ellipsis',
                                          whiteSpace: 'nowrap'
                                        }}
                                      >
                                        {item.displayName}
                                      </strong>
                                      <span className="fg-muted mono" style={{ fontSize: '11px' }}>
                                        {item.modelId} ·{' '}
                                        {Math.round(item.maxContextWindow / 1000)}K
                                      </span>
                                    </div>

                                    <div className="fg-row" style={{ gap: '8px', flexWrap: 'nowrap' }}>
                                      <button
                                        type="button"
                                        className="fg-icon-btn"
                                        style={{ minBlockSize: '26px', minInlineSize: '26px' }}
                                        aria-label={m.settings.modelSettingsTitle(item.displayName)}
                                        title={m.settings.modelSettingsTitle(item.displayName)}
                                        onClick={() => setEditingModel(item)}
                                      >
                                        <svg
                                          width="13"
                                          height="13"
                                          viewBox="0 0 16 16"
                                          fill="none"
                                          aria-hidden="true"
                                        >
                                          <circle
                                            cx="8"
                                            cy="8"
                                            r="2.2"
                                            stroke="currentColor"
                                            strokeWidth="1.3"
                                          />
                                          <path
                                            d="M8 2V3.2M8 12.8V14M14 8H12.8M3.2 8H2M12.24 3.76L11.39 4.61M4.61 11.39L3.76 12.24M12.24 12.24L11.39 11.39M4.61 4.61L3.76 3.76"
                                            stroke="currentColor"
                                            strokeWidth="1.3"
                                            strokeLinecap="round"
                                          />
                                        </svg>
                                      </button>

                                      <button
                                        type="button"
                                        role="switch"
                                        className="fg-switch"
                                        aria-checked={item.enabled}
                                        aria-label={`${item.displayName} ${item.enabled ? m.common.enabled : m.common.disabled}`}
                                        onClick={() => void handleToggleModel(item)}
                                      >
                                        <span className="fg-switch-thumb" aria-hidden="true" />
                                      </button>
                                    </div>
                                  </div>
                                ))}
                              </div>
                            )}

                            <div className="fg-row" style={{ gap: '6px' }}>
                              <input
                                type="text"
                                className="fg-input mono"
                                style={{ flex: 1, minInlineSize: '180px' }}
                                value={manualModelDraft}
                                onChange={(e) => setManualModelDraft(e.target.value)}
                                placeholder={m.settings.manualModelPlaceholder}
                              />
                              <button
                                type="button"
                                className="fg-btn fg-btn-sm"
                                disabled={!manualModelDraft.trim()}
                                onClick={() => void handleAddManualModel()}
                              >
                                {m.settings.addManualModel}
                              </button>
                            </div>
                          </div>
                        </>
                      )}

                      {activeBridgeType && (
                        <div className="fg-panel-card">
                          <div className="fg-row" style={{ justifyContent: 'space-between' }}>
                            <strong style={{ fontSize: '14px' }}>
                              {activeBridgeType === 'bridge:codex' ? 'Codex CLI' : 'OpenCode'}
                            </strong>
                            {activeBridge?.enabled ? (
                              <span
                                className="fg-subtle-tag"
                                data-tone={
                                  activeBridge.quotaExhausted
                                    ? 'amber'
                                    : activeBridge.available
                                      ? 'emerald'
                                      : 'rose'
                                }
                              >
                                {activeBridge.quotaExhausted
                                  ? m.common.quotaExhausted
                                  : activeBridge.available
                                    ? m.common.ready
                                    : m.common.unavailable}
                              </span>
                            ) : (
                              <span className="fg-subtle-tag">{m.common.disabled}</span>
                            )}
                          </div>

                          {!activeBridge?.enabled ? (
                            <>
                              <p className="fg-secondary">{m.settings.bridgeOptInDesc}</p>
                              <div>
                                <button
                                  type="button"
                                  className="fg-btn fg-btn-primary"
                                  disabled={busyBridge}
                                  onClick={() =>
                                    void handleConfigureBridgeAction(activeBridgeType, true, true)
                                  }
                                >
                                  {busyBridge
                                    ? m.settings.detecting
                                    : m.settings.detectAndEnable}
                                </button>
                              </div>
                            </>
                          ) : (
                            <>
                              {activeBridge.detail && (
                                <p className="fg-muted">{activeBridge.detail}</p>
                              )}

                              <div className="fg-stack-sm">
                                <label style={{ fontSize: '12px', fontWeight: 540 }}>
                                  {m.settings.bridgeModelLabel}
                                </label>
                                <input
                                  type="text"
                                  className="fg-input mono"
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
                                />
                              </div>

                              <div className="fg-stack-sm">
                                <label style={{ fontSize: '12px', fontWeight: 540 }}>
                                  {m.settings.bridgeEffortLabel}
                                </label>
                                <select
                                  className="fg-select"
                                  value={
                                    bridgeEffortDrafts[activeBridgeType] ??
                                    ((activeBridge.reasoningEffort as ReasoningEffortLevel) || 'auto')
                                  }
                                  onChange={(e) =>
                                    setBridgeEffortDrafts((prev) => ({
                                      ...prev,
                                      [activeBridgeType]: e.target.value as ReasoningEffortLevel
                                    }))
                                  }
                                >
                                  {EFFORT_LEVELS.map((level) => (
                                    <option key={level} value={level}>
                                      {formatEffortLabel(level, locale)}
                                    </option>
                                  ))}
                                </select>
                              </div>

                              <div className="fg-stack-sm">
                                <label style={{ fontSize: '12px', fontWeight: 540 }}>
                                  {m.settings.bridgeFallbackLabel}
                                </label>
                                <select
                                  className="fg-select"
                                  value={
                                    bridgeFallbackDrafts[activeBridgeType] ??
                                    activeBridge.fallbackModelId ??
                                    ''
                                  }
                                  onChange={(e) =>
                                    setBridgeFallbackDrafts((prev) => ({
                                      ...prev,
                                      [activeBridgeType]: e.target.value
                                    }))
                                  }
                                >
                                  <option value="">{m.settings.bridgeFallbackNone}</option>
                                  {enabledNativeModels.map((item) => (
                                    <option key={item.modelId} value={item.modelId}>
                                      {item.displayName} ({item.modelId})
                                    </option>
                                  ))}
                                </select>
                              </div>

                              <div className="fg-row" style={{ justifyContent: 'space-between' }}>
                                <div className="fg-row" style={{ gap: '6px' }}>
                                  <button
                                    type="button"
                                    className="fg-btn fg-btn-sm"
                                    disabled={busyBridge}
                                    onClick={() =>
                                      void handleConfigureBridgeAction(activeBridgeType, true, true)
                                    }
                                  >
                                    {m.settings.recheckBridge}
                                  </button>
                                  <button
                                    type="button"
                                    className="fg-btn fg-btn-sm fg-btn-danger"
                                    disabled={busyBridge}
                                    onClick={() =>
                                      void handleConfigureBridgeAction(
                                        activeBridgeType,
                                        false,
                                        false
                                      )
                                    }
                                  >
                                    {m.common.disable}
                                  </button>
                                </div>

                                <button
                                  type="button"
                                  className="fg-btn fg-btn-sm fg-btn-primary"
                                  disabled={busyBridge}
                                  onClick={() =>
                                    void handleConfigureBridgeAction(activeBridgeType, true, false)
                                  }
                                >
                                  {m.settings.bridgeSaveConfig}
                                </button>
                              </div>
                            </>
                          )}
                        </div>
                      )}

                      {selectedProvider === 'oauth' && (
                        <div className="fg-panel-card">
                          <div className="fg-row" style={{ justifyContent: 'space-between' }}>
                            <strong style={{ fontSize: '14px' }}>{m.settings.providerOauthName}</strong>
                            <span className="fg-subtle-tag">{m.common.comingSoon}</span>
                          </div>
                          <p className="fg-secondary">{m.settings.providerOauthDesc}</p>
                        </div>
                      )}
                    </div>
                  </div>
                )}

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
          </>
        )}
      </dialog>

      <ModelConfigModal
        locale={locale}
        model={editingModel}
        onClose={() => setEditingModel(null)}
        onSave={onUpdateModelConfig}
      />
    </>
  );
}
