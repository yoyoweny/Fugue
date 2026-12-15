import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowCircleUp,
  ArrowClockwise,
  ArrowLeft,
  Books,
  CaretDown,
  CaretRight,
  Check,
  CircleNotch,
  Cpu,
  DownloadSimple,
  FolderOpen,
  HandPalm,
  Key,
  Lightning,
  MagnifyingGlass,
  Plug,
  Plugs,
  ShieldCheck,
  SlidersHorizontal,
  Terminal,
  Trash,
  WarningCircle,
  X
} from '@phosphor-icons/react';
import {
  clampSwarmMaxWorkers,
  computeDefaultEffectiveContextLimit,
  DEFAULT_EXECUTION_PERMISSION_POLICY,
  DEFAULT_GENERAL_USER_PREFERENCES,
  DEFAULT_SWARM_MAX_WORKERS,
  EXPLICIT_REASONING_EFFORTS,
  inferProviderAccountId,
  normalizeReasoningEffort,
  type BridgeConfigureRpcParams,
  type BridgeStatusSummary,
  type ExecutionPermissionMode,
  type ExecutionPermissionPolicy,
  type GeneralUserPreferences,
  type KnowledgeCollection,
  type KnowledgeDocumentMeta,
  type McpServerConfigItem,
  type McpServerRuntimeStatus,
  type McpServerTransport,
  type McpUpsertServerRpcParams,
  type ModelProfile,
  type ModelTrustDomain,
  type ModelUpdateConfigRpcParams,
  type PermissionsUpdatePolicyRpcParams,
  type PreferencesUpdateRpcParams,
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
import type { AppUpdateState } from '../services/updater-client';
import type { SendShortcutPreference, ThemePreference } from '../state/workbench-store';
import {
  KnowledgeManagerView,
  type CreateKbCollectionInput,
  type IngestKbDocumentInput
} from './KnowledgeManagerView';
import { formatCompactTokens, ModelConfigPanel } from './ModelConfigModal';
import { SegmentedControl } from './ui/SegmentedControl';
import { SelectMenu } from './ui/SelectMenu';
import { Switch } from './ui/Switch';

export type SettingsSection = 'general' | 'providers' | 'permissions' | 'mcp' | 'global-kb';

export interface SettingsDialogProps {
  open: boolean;
  /** When true, reserves top-left macOS Overlay traffic-light clearance inside the 40px drag strip. */
  macOverlay?: boolean;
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
  /** Optional catalog profiles used to enrich manual model additions with known limits/capabilities. */
  models?: ModelProfile[];
  configuredModels: ProviderModelConfigItem[];
  fetchedModelsByProvider: Partial<Record<ProviderFamily, ProviderFetchedModelItem[]>>;
  fetchedModelsByAccount?: Record<string, ProviderFetchedModelItem[]>;
  permissionPolicy?: ExecutionPermissionPolicy;
  generalPreferences?: GeneralUserPreferences;
  mcpServers?: McpServerConfigItem[];
  mcpStatuses?: McpServerRuntimeStatus[];
  dataDirPath?: string | null;
  updateState?: AppUpdateState;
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
  onUpdatePermissionPolicy?: (patch: PermissionsUpdatePolicyRpcParams) => Promise<void>;
  onUpdateGeneralPreferences?: (patch: PreferencesUpdateRpcParams) => Promise<void>;
  onUpsertMcpServer?: (server: McpUpsertServerRpcParams) => Promise<void>;
  onRemoveMcpServer?: (id: string) => Promise<void>;
  onTestMcpServer?: (id: string) => Promise<void | McpServerRuntimeStatus | undefined>;
  onRevealDataDir?: () => Promise<void>;
  onCheckForUpdate?: () => Promise<void>;
  onDownloadUpdate?: () => Promise<void>;
  onInstallUpdate?: () => Promise<void>;
  onSetAutoDownloadUpdates?: (enabled: boolean) => void;
  onInspectDocument: (docId: string) => void;
  onCreateKbCollection?: (input: CreateKbCollectionInput) => Promise<void>;
  onIngestKbDocument?: (input: IngestKbDocumentInput) => Promise<void>;
  onDeleteKbDocument?: (docId: string) => Promise<void>;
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

const EFFORT_LEVELS: readonly ReasoningEffortLevel[] = [
  'default',
  ...EXPLICIT_REASONING_EFFORTS
];

type CredentialVisualState = 'none' | 'verified' | 'unverified' | 'invalid';

function resolveCredentialVisualState(
  cred: ProviderCredentialStatus | undefined
): CredentialVisualState {
  if (!cred || !cred.configured || cred.source === 'none') {
    return 'none';
  }
  if (cred.verificationStatus === 'invalid') {
    return 'invalid';
  }
  if (cred.verificationStatus === 'verified') {
    return 'verified';
  }
  return 'unverified';
}

function inferManualDialect(
  modelId: string,
  baseUrl: string,
  fallback: ProviderDialect
): ProviderDialect {
  if (fallback === 'anthropic-messages' || fallback === 'gemini-native') {
    return fallback;
  }
  const lowerId = modelId.trim().toLowerCase();
  if (/(?:^|\/)deepseek/i.test(lowerId)) return 'deepseek-reasoning';
  if (/(?:^|\/)(?:qwen|qwq)/i.test(lowerId)) return 'qwen-compatible';
  if (/(?:^|\/)(?:glm|chatglm)/i.test(lowerId)) return 'glm-compatible';
  if (/(?:^|\/)(?:minimax|abab)/i.test(lowerId)) return 'minimax-compatible';

  const lowerUrl = baseUrl.trim().toLowerCase();
  if (lowerUrl.includes('deepseek')) return 'deepseek-reasoning';
  if (lowerUrl.includes('dashscope') || lowerUrl.includes('aliyuncs')) return 'qwen-compatible';
  if (lowerUrl.includes('bigmodel.cn') || lowerUrl.includes('zhipu')) return 'glm-compatible';
  if (lowerUrl.includes('minimax')) return 'minimax-compatible';
  return fallback;
}

function inferTrustDomainFromBaseUrl(baseUrl: string): ModelTrustDomain {
  const trimmed = baseUrl.trim();
  if (!trimmed) {
    return 'public_cloud';
  }
  try {
    const host = new URL(trimmed).hostname.toLowerCase();
    if (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '::1' ||
      host === '[::1]' ||
      host === '0.0.0.0' ||
      host.endsWith('.local')
    ) {
      return 'private_local';
    }
  } catch {
    // Non-URL string; keep public_cloud default.
  }
  return 'public_cloud';
}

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

function splitCommandArgs(raw: string): string[] {
  const args: string[] = [];
  let current = '';
  let quote: '"' | "'" | null = null;
  let escaping = false;

  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i]!;
    if (escaping) {
      current += ch;
      escaping = false;
      continue;
    }
    if (ch === '\\' && quote !== "'") {
      escaping = true;
      continue;
    }
    if (quote) {
      if (ch === quote) {
        quote = null;
      } else {
        current += ch;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (/\s/.test(ch)) {
      if (current.length > 0) {
        args.push(current);
        current = '';
      }
      continue;
    }
    current += ch;
  }

  if (escaping) {
    current += '\\';
  }
  if (current.length > 0) {
    args.push(current);
  }
  return args;
}

export function SettingsDialog({
  open,
  macOverlay = false,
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
  models,
  configuredModels,
  fetchedModelsByProvider,
  fetchedModelsByAccount,
  permissionPolicy,
  generalPreferences,
  mcpServers,
  mcpStatuses,
  dataDirPath,
  updateState,
  collections,
  documents,
  onClose,
  onChangeTheme,
  onChangeLocale,
  onChangeSendShortcut,
  onSaveCredential,
  onUpdateBaseUrl,
  onClearCredential,
  onFetchProviderModels,
  onUpdateModelConfig,
  onRemoveModel,
  onConfigureBridge,
  onUpdatePermissionPolicy,
  onUpdateGeneralPreferences,
  onUpsertMcpServer,
  onRemoveMcpServer,
  onTestMcpServer,
  onRevealDataDir,
  onCheckForUpdate,
  onDownloadUpdate,
  onInstallUpdate,
  onSetAutoDownloadUpdates,
  onInspectDocument,
  onCreateKbCollection,
  onIngestKbDocument,
  onDeleteKbDocument
}: SettingsDialogProps) {
  const m = getMessages(locale);
  const effectivePolicy = permissionPolicy ?? DEFAULT_EXECUTION_PERMISSION_POLICY;
  const effectiveGeneralPrefs: GeneralUserPreferences =
    generalPreferences ?? DEFAULT_GENERAL_USER_PREFERENCES;
  const effectiveMcpServers = mcpServers ?? [];
  const effectiveMcpStatuses = mcpStatuses ?? [];
  const effectiveUpdateState: AppUpdateState = updateState ?? {
    supported: false,
    currentVersion: '',
    status: 'idle',
    autoDownload: true
  };

  const [section, setSection] = useState<SettingsSection>(initialSection);
  const [selectedProvider, setSelectedProvider] = useState<ProviderSelectionId>('openai');
  const wasOpenRef = useRef(false);

  const [keyDrafts, setKeyDrafts] = useState<Record<string, string>>({});
  const [urlDrafts, setUrlDrafts] = useState<Record<string, string>>({});
  const [manualModelDraft, setManualModelDraft] = useState('');
  const [modelSearchQuery, setModelSearchQuery] = useState('');
  const [allowedPrefixDraft, setAllowedPrefixDraft] = useState('');
  const [deniedPatternDraft, setDeniedPatternDraft] = useState('');
  const [busyPermission, setBusyPermission] = useState(false);
  const [customInstructionsDraft, setCustomInstructionsDraft] = useState(
    effectiveGeneralPrefs.customInstructions
  );
  const [customInstructionsSaved, setCustomInstructionsSaved] = useState(false);
  const [busyPreferences, setBusyPreferences] = useState(false);
  const [busyRevealDataDir, setBusyRevealDataDir] = useState(false);
  const customInstructionsFocusedRef = useRef(false);
  const savedIndicatorTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [mcpNameDraft, setMcpNameDraft] = useState('');
  const [mcpTransportDraft, setMcpTransportDraft] = useState<McpServerTransport>('stdio');
  const [mcpCommandDraft, setMcpCommandDraft] = useState('');
  const [mcpArgsDraft, setMcpArgsDraft] = useState('');
  const [mcpUrlDraft, setMcpUrlDraft] = useState('');
  const [busyAddMcp, setBusyAddMcp] = useState(false);
  const [testingMcpId, setTestingMcpId] = useState<string | null>(null);
  const [removingMcpId, setRemovingMcpId] = useState<string | null>(null);
  const [togglingMcpId, setTogglingMcpId] = useState<string | null>(null);

  const [startingDownload, setStartingDownload] = useState(false);
  const [restartingUpdate, setRestartingUpdate] = useState(false);
  const [showReleaseNotes, setShowReleaseNotes] = useState(false);
  const [fetchStatusNote, setFetchStatusNote] = useState<string | null>(null);
  const [busyKey, setBusyKey] = useState(false);
  const [fetchingModels, setFetchingModels] = useState(false);
  const [removingModelId, setRemovingModelId] = useState<string | null>(null);
  const [busyBridge, setBusyBridge] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [editingModel, setEditingModel] = useState<ProviderModelConfigItem | null>(null);

  const [bridgeBinaryPathDrafts, setBridgeBinaryPathDrafts] = useState<Record<string, string>>({});
  const [bridgeEndpointDrafts, setBridgeEndpointDrafts] = useState<Record<string, string>>({});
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
    setEditingModel(null);
    setError(null);
    setFetchStatusNote(null);
    setManualModelDraft('');
    setModelSearchQuery('');
    setAllowedPrefixDraft('');
    setDeniedPatternDraft('');
    setCustomInstructionsDraft(effectiveGeneralPrefs.customInstructions);
    setCustomInstructionsSaved(false);
    setMcpNameDraft('');
    setMcpTransportDraft('stdio');
    setMcpCommandDraft('');
    setMcpArgsDraft('');
    setMcpUrlDraft('');
    setStartingDownload(false);
    setRestartingUpdate(false);
    setShowReleaseNotes(false);

    const normalizedInitial = initialProviderId?.trim().toLowerCase();
    if (isProviderSelectionId(normalizedInitial)) {
      setSelectedProvider(normalizedInitial);
      return;
    }

    if (initialSection === 'providers') {
      // 1. Prefer the first verified non-legacy API provider account
      for (const preset of API_PRESETS) {
        const cred = resolveCredentialForPreset(preset, providerAccounts, credentials);
        if (cred?.configured && cred.verificationStatus === 'verified' && !cred.isLegacy) {
          setSelectedProvider(preset.id);
          return;
        }
      }

      // 2. Otherwise fall back to the provider of the first enabled configured model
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

      // 3. Next prefer any configured non-legacy API provider account
      for (const preset of API_PRESETS) {
        const cred = resolveCredentialForPreset(preset, providerAccounts, credentials);
        if (cred?.configured && !cred.isLegacy) {
          setSelectedProvider(preset.id);
          return;
        }
      }

      // 4. Finally prefer an enabled CLI bridge before falling back to OpenAI
      const enabledBridge = bridges.find((b) => b.enabled);
      if (enabledBridge) {
        setSelectedProvider(enabledBridge.engineType);
      }
    }
  }, [open, initialSection, initialProviderId, configuredModels, providerAccounts, credentials, bridges]);

  useEffect(() => {
    if (!customInstructionsFocusedRef.current) {
      setCustomInstructionsDraft(effectiveGeneralPrefs.customInstructions);
    }
  }, [effectiveGeneralPrefs.customInstructions]);

  useEffect(() => {
    return () => {
      if (savedIndicatorTimerRef.current) {
        clearTimeout(savedIndicatorTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!open) {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) {
        return;
      }
      if (editingModel !== null) {
        event.preventDefault();
        setEditingModel(null);
      } else {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, editingModel, onClose]);

  const mcpStatusById = useMemo(() => {
    const map = new Map<string, McpServerRuntimeStatus>();
    for (const status of effectiveMcpStatuses) {
      map.set(status.id, status);
    }
    return map;
  }, [effectiveMcpStatuses]);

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
    setError(null);
    setFetchStatusNote(null);
    setManualModelDraft('');
    setModelSearchQuery('');
    setEditingModel(null);
    setSelectedProvider(nextId);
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

  const handleSaveCredential = async () => {
    if (!activePreset) return;
    const apiKey = activeKeyDraft.trim();
    if (!apiKey) {
      if (canUpdateBaseUrlOnly && onUpdateBaseUrl) {
        await handleUpdateBaseUrl();
      }
      return;
    }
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
      setUrlDrafts((prev) => {
        const next = { ...prev };
        delete next[activePreset.id];
        return next;
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyKey(false);
    }
  };

  const handleUpdateBaseUrl = async () => {
    if (!activePreset || !onUpdateBaseUrl) return;
    setError(null);
    setBusyKey(true);
    try {
      await onUpdateBaseUrl(activePreset.family, activeBaseUrlValue.trim(), activePreset.id);
      setUrlDrafts((prev) => {
        const next = { ...prev };
        delete next[activePreset.id];
        return next;
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyKey(false);
    }
  };

  const handleClearCredential = async () => {
    if (!activePreset) return;
    setError(null);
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
      if (!activeCredential?.configured && activeKeyDraft.trim()) {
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
        setError(m.settings.missingCredentialToggleWarn);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleRemoveModel = async (modelId: string) => {
    if (!onRemoveModel) return;
    setError(null);
    setRemovingModelId(modelId);
    try {
      await onRemoveModel(modelId);
      setEditingModel((prev) => (prev?.modelId === modelId ? null : prev));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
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

  const handleConfigureBridgeAction = async (
    engineType: 'bridge:codex' | 'bridge:opencode',
    enabled: boolean,
    probeNow: boolean
  ) => {
    setError(null);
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
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyBridge(false);
    }
  };

  const applyPermissionPatch = async (patch: PermissionsUpdatePolicyRpcParams) => {
    if (!onUpdatePermissionPolicy) {
      return;
    }
    setError(null);
    setBusyPermission(true);
    try {
      await onUpdatePermissionPolicy(patch);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyPermission(false);
    }
  };

  const handleAddAllowedPrefix = async () => {
    const next = allowedPrefixDraft.replace(/[\r\n]+/g, ' ').trim();
    if (!next) {
      return;
    }
    setAllowedPrefixDraft('');
    if (effectivePolicy.allowedCommandPrefixes.includes(next)) {
      return;
    }
    await applyPermissionPatch({
      allowedCommandPrefixes: [...effectivePolicy.allowedCommandPrefixes, next]
    });
  };

  const handleRemoveAllowedPrefix = async (prefix: string) => {
    await applyPermissionPatch({
      allowedCommandPrefixes: effectivePolicy.allowedCommandPrefixes.filter((item) => item !== prefix)
    });
  };

  const handleAddDeniedPattern = async () => {
    const noNewlines = deniedPatternDraft.replace(/[\r\n]+/g, ' ');
    const trimmed = noNewlines.trim();
    if (!trimmed) {
      return;
    }
    const next =
      noNewlines.endsWith(' ') && !noNewlines.startsWith(' ') ? `${trimmed} ` : trimmed;
    setDeniedPatternDraft('');
    if (effectivePolicy.deniedCommandPatterns.includes(next)) {
      return;
    }
    await applyPermissionPatch({
      deniedCommandPatterns: [...effectivePolicy.deniedCommandPatterns, next]
    });
  };

  const handleRemoveDeniedPattern = async (pattern: string) => {
    await applyPermissionPatch({
      deniedCommandPatterns: effectivePolicy.deniedCommandPatterns.filter((item) => item !== pattern)
    });
  };

  const handleResetDeniedPatterns = async () => {
    await applyPermissionPatch({
      deniedCommandPatterns: [...DEFAULT_EXECUTION_PERMISSION_POLICY.deniedCommandPatterns]
    });
  };

  const applyGeneralPreferencesPatch = async (
    patch: PreferencesUpdateRpcParams,
    options?: { showSavedIndicator?: boolean }
  ) => {
    if (!onUpdateGeneralPreferences) {
      return;
    }
    setError(null);
    setBusyPreferences(true);
    try {
      await onUpdateGeneralPreferences(patch);
      if (options?.showSavedIndicator) {
        setCustomInstructionsSaved(true);
        if (savedIndicatorTimerRef.current) {
          clearTimeout(savedIndicatorTimerRef.current);
        }
        savedIndicatorTimerRef.current = setTimeout(() => {
          setCustomInstructionsSaved(false);
        }, 2_200);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyPreferences(false);
    }
  };

  const handleSaveCustomInstructions = async () => {
    if (!onUpdateGeneralPreferences) {
      return;
    }
    if (customInstructionsDraft === effectiveGeneralPrefs.customInstructions) {
      return;
    }
    await applyGeneralPreferencesPatch(
      { customInstructions: customInstructionsDraft },
      { showSavedIndicator: true }
    );
  };

  const handleToggleDesktopNotifications = async (checked: boolean) => {
    if (
      checked &&
      typeof Notification !== 'undefined' &&
      Notification.permission === 'default' &&
      typeof Notification.requestPermission === 'function'
    ) {
      void Promise.resolve(Notification.requestPermission()).catch(() => undefined);
    }
    await applyGeneralPreferencesPatch({ desktopNotifications: checked });
  };

  const handleRevealDataDir = async () => {
    if (!onRevealDataDir || busyRevealDataDir) {
      return;
    }
    setError(null);
    setBusyRevealDataDir(true);
    try {
      await onRevealDataDir();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyRevealDataDir(false);
    }
  };

  const canSubmitAddMcp =
    Boolean(onUpsertMcpServer) &&
    !busyAddMcp &&
    mcpNameDraft.trim().length > 0 &&
    (mcpTransportDraft === 'stdio'
      ? mcpCommandDraft.trim().length > 0
      : mcpUrlDraft.trim().length > 0);

  const handleAddMcpServer = async () => {
    if (!onUpsertMcpServer || !canSubmitAddMcp) {
      return;
    }
    const name = mcpNameDraft.trim();
    setError(null);
    setBusyAddMcp(true);
    try {
      if (mcpTransportDraft === 'stdio') {
        const command = mcpCommandDraft.trim();
        const args = splitCommandArgs(mcpArgsDraft);
        await onUpsertMcpServer({
          name,
          transport: 'stdio',
          enabled: true,
          command,
          ...(args.length > 0 ? { args } : {})
        });
      } else {
        const url = mcpUrlDraft.trim();
        await onUpsertMcpServer({
          name,
          transport: 'http',
          enabled: true,
          url
        });
      }
      setMcpNameDraft('');
      setMcpCommandDraft('');
      setMcpArgsDraft('');
      setMcpUrlDraft('');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAddMcp(false);
    }
  };

  const handleToggleMcpServer = async (server: McpServerConfigItem, nextEnabled: boolean) => {
    if (!onUpsertMcpServer) {
      return;
    }
    setError(null);
    setTogglingMcpId(server.id);
    try {
      await onUpsertMcpServer({
        ...server,
        enabled: nextEnabled
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setTogglingMcpId(null);
    }
  };

  const handleTestMcpServer = async (id: string) => {
    if (!onTestMcpServer) {
      return;
    }
    setError(null);
    setTestingMcpId(id);
    try {
      await onTestMcpServer(id);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setTestingMcpId(null);
    }
  };

  const handleRemoveMcpServer = async (id: string) => {
    if (!onRemoveMcpServer) {
      return;
    }
    setError(null);
    setRemovingMcpId(id);
    try {
      await onRemoveMcpServer(id);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setRemovingMcpId(null);
    }
  };

  const handleCheckForUpdate = async () => {
    if (!onCheckForUpdate || effectiveUpdateState.status === 'checking') {
      return;
    }
    try {
      await onCheckForUpdate();
    } catch {
      // Updater state machine surfaces errors via updateState.error.
    }
  };

  const handleDownloadUpdate = async () => {
    if (!onDownloadUpdate || startingDownload) {
      return;
    }
    setStartingDownload(true);
    try {
      await onDownloadUpdate();
    } catch {
      // Updater state machine surfaces errors via updateState.error.
    } finally {
      setStartingDownload(false);
    }
  };

  const handleInstallUpdate = async () => {
    if (!onInstallUpdate || restartingUpdate) {
      return;
    }
    setRestartingUpdate(true);
    try {
      await onInstallUpdate();
    } catch {
      // Updater state machine surfaces errors via updateState.error / isReadOnlyVolume.
    } finally {
      setRestartingUpdate(false);
    }
  };

  const currentVersionBare = effectiveUpdateState.currentVersion.trim().replace(/^v/i, '');
  const latestVersionBare = (effectiveUpdateState.latestVersion ?? '').trim().replace(/^v/i, '');
  const releaseNotesText = effectiveUpdateState.releaseNotes?.trim() ?? '';
  const rawDownloadPercent =
    effectiveUpdateState.downloadProgress?.percent ??
    (effectiveUpdateState.downloadProgress?.total &&
    effectiveUpdateState.downloadProgress.total > 0
      ? (effectiveUpdateState.downloadProgress.downloaded /
          effectiveUpdateState.downloadProgress.total) *
        100
      : undefined);
  const downloadPercent =
    rawDownloadPercent !== undefined && Number.isFinite(rawDownloadPercent)
      ? Math.max(0, Math.min(100, Math.round(rawDownloadPercent)))
      : undefined;

  const permissionModeOptions: ReadonlyArray<{
    mode: ExecutionPermissionMode;
    icon: typeof ShieldCheck;
  }> = [
    { mode: 'auto', icon: ShieldCheck },
    { mode: 'ask', icon: HandPalm },
    { mode: 'full_auto', icon: Lightning }
  ];

  const zh = locale === 'zh-CN';
  const groupLabels = {
    back: zh ? '返回工作台' : 'Back',
    appearanceInteraction: zh ? '外观与交互' : 'Appearance & Interaction',
    conversationReasoning: zh ? '对话与推理' : 'Conversation & Reasoning',
    dataUpdates: zh ? '数据与更新' : 'Data & Updates',
    connectionCredentials: zh ? '连接凭证' : 'Connection & Credentials',
    executionMode: zh ? '执行模式' : 'Execution Mode',
    autoApprovalRules: zh ? '自动放行策略' : 'Automatic Approval Rules',
    commandRules: zh ? '命令规则' : 'Command Rules',
    configuredMcpServers: zh ? '已配置服务' : 'Configured Servers'
  };

  const resolveModelProviderLabel = (model: ProviderModelConfigItem): string => {
    const inferredId = inferProviderAccountId({
      provider: model.provider,
      providerId: model.providerId,
      dialect: model.dialect,
      baseUrl: model.baseUrl,
      modelId: model.modelId
    });
    const preset = API_PRESETS.find((item) => item.id === inferredId);
    if (preset) {
      return preset.id === 'custom' ? m.settings.providerCustomName : preset.label;
    }
    return activePreset
      ? activePreset.id === 'custom'
        ? m.settings.providerCustomName
        : activePreset.label
      : inferredId;
  };

  const navItems: { id: SettingsSection; label: string; icon: typeof SlidersHorizontal }[] = [
    { id: 'general', label: m.settings.navGeneral, icon: SlidersHorizontal },
    { id: 'providers', label: m.settings.navProviders, icon: Cpu },
    { id: 'permissions', label: m.settings.permissionsNav, icon: ShieldCheck },
    { id: 'mcp', label: m.settings.mcpNav, icon: Plugs },
    { id: 'global-kb', label: m.settings.navGlobalKb, icon: Books }
  ];

  if (!open) {
    return null;
  }

  const isInlineModelDetail = section === 'providers' && editingModel !== null;
  const contentMaxWidth =
    section === 'providers' || section === 'global-kb' ? 'max-w-[760px]' : 'max-w-[680px]';
  const flatSectionHeadingClass =
    'pb-2.5 border-b border-[var(--edge-whisper)] text-[12.5px] font-semibold text-[var(--ink-primary)]';
  const inputFieldClass =
    'rounded-lg bg-[var(--surface-field)] ring-1 ring-inset ring-[var(--edge-whisper)] focus:outline-none focus:ring-[var(--accent-focus-ring)] text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)]';
  const swarmMaxWorkersValue = String(
    clampSwarmMaxWorkers(effectiveGeneralPrefs.swarmMaxWorkers, DEFAULT_SWARM_MAX_WORKERS)
  ) as '3' | '4' | '5' | '6' | '7' | '8';

  return (
    <div
      role="region"
      aria-label={m.settings.title}
      className="fixed inset-0 z-40 grid h-[100dvh] grid-cols-[224px_minmax(0,1fr)] bg-[var(--surface-canvas)] text-[var(--ink-primary)]"
    >
      {/* Left 224px Quiet Rail fused cleanly with macOS traffic lights */}
      <aside className="flex min-h-0 flex-col border-r border-[var(--edge-whisper)] bg-[var(--surface-rail)] select-none">
        <div
          data-tauri-drag-region
          className={`flex h-[40px] shrink-0 items-center pr-3 ${macOverlay ? 'pl-[78px]' : 'pl-3'}`}
        >
          <button
            type="button"
            onClick={onClose}
            className="inline-flex h-7 items-center gap-1.5 whitespace-nowrap rounded-md px-2 text-[12.5px] font-medium text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
          >
            <ArrowLeft size={14} weight="regular" aria-hidden="true" />
            <span>{groupLabels.back}</span>
          </button>
        </div>

        <nav
          role="tablist"
          aria-label={m.settings.title}
          className="fg-scroll-contain flex flex-1 min-h-0 flex-col gap-1 overflow-y-auto px-3 pt-4 pb-5"
        >
          <div className="px-2.5 pb-1.5 text-[11.5px] font-medium text-[var(--ink-muted)]">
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
                onClick={() => {
                  setSection(id);
                  setEditingModel(null);
                }}
                className={`flex h-8 items-center gap-2.5 rounded-lg px-2.5 text-left text-[13px] transition-colors cursor-pointer ${
                  selected
                    ? 'bg-[var(--surface-active)] font-medium text-[var(--ink-primary)]'
                    : 'text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]'
                }`}
              >
                <Icon size={15} weight={selected ? 'fill' : 'regular'} aria-hidden="true" />
                <span className="truncate">{label}</span>
              </button>
            );
          })}
        </nav>
      </aside>

      {/* Right Airy Scrollable Canvas */}
      <div className="flex min-w-0 min-h-0 flex-col bg-[var(--surface-canvas)]">
        <div data-tauri-drag-region className="h-[40px] shrink-0" />

        <div className="fg-scroll-contain flex-1 min-h-0 overflow-y-auto px-8 pt-4 pb-16">
          {isInlineModelDetail && editingModel ? (
            <ModelConfigPanel
              locale={locale}
              model={editingModel}
              providerLabel={resolveModelProviderLabel(editingModel)}
              onBack={() => setEditingModel(null)}
              onSave={onUpdateModelConfig}
            />
          ) : (
            <div className={`mx-auto flex w-full flex-col gap-6 ${contentMaxWidth}`}>
              <header className="flex flex-col gap-1">
                <h1 className="text-[20px] font-semibold tracking-[-0.02em] text-[var(--ink-primary)]">
                  {section === 'general'
                    ? m.settings.navGeneral
                    : section === 'providers'
                      ? m.settings.navProviders
                      : section === 'permissions'
                        ? m.permissions.title
                        : section === 'mcp'
                          ? m.settings.mcpTitle
                          : m.settings.navGlobalKb}
                </h1>
                {section === 'permissions' && (
                  <p className="text-[13px] leading-relaxed text-[var(--ink-muted)]">
                    {m.permissions.subtitle}
                  </p>
                )}
                {section === 'mcp' && (
                  <p className="text-[13px] leading-relaxed text-[var(--ink-muted)]">
                    {m.settings.mcpSubtitle}
                  </p>
                )}
              </header>

              {notice && section === 'providers' && (
                <div
                  role="status"
                  className="rounded-xl bg-[var(--accent-soft)] px-4 py-3 text-[12.5px] text-[var(--accent-ink)]"
                >
                  {notice}
                </div>
              )}

              {error && (
                <div
                  role="alert"
                  className="rounded-xl bg-[var(--tone-rose-soft)] px-4 py-3 text-[12.5px] text-[var(--tone-rose)]"
                >
                  {error}
                </div>
              )}

              {/* General Section — Flat De-Boxed Sections (AGENTS.md Clean Flat UI Discipline) */}
              {section === 'general' && (
                <div className="flex flex-col gap-9">
                  {/* Group 1: Appearance & Interaction */}
                  <div className="flex flex-col">
                    <div className={flatSectionHeadingClass}>
                      {groupLabels.appearanceInteraction}
                    </div>
                    <div className="flex flex-col divide-y divide-[var(--edge-whisper)]">
                      <div className="flex flex-wrap items-center justify-between gap-4 py-3.5">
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

                      <div className="flex flex-wrap items-center justify-between gap-4 py-3.5">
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

                      <div className="flex flex-wrap items-center justify-between gap-4 py-3.5">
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
                  </div>

                  {/* Group 2: Conversation & Reasoning */}
                  <div className="flex flex-col">
                    <div className={flatSectionHeadingClass}>
                      {groupLabels.conversationReasoning}
                    </div>
                    <div className="flex flex-col divide-y divide-[var(--edge-whisper)]">
                      {/* Global Custom Instructions (no ugly native resize grippy) */}
                      <div className="flex flex-col gap-2.5 py-3.5">
                        <div className="flex items-start justify-between gap-3">
                          <div className="flex flex-col gap-0.5">
                            <span className="text-[13.5px] font-medium text-[var(--ink-primary)]">
                              {m.settings.customInstructionsLabel}
                            </span>
                            <span className="text-[12px] leading-relaxed text-[var(--ink-muted)]">
                              {m.settings.customInstructionsDesc}
                            </span>
                          </div>
                          {customInstructionsSaved && (
                            <span
                              role="status"
                              className="inline-flex shrink-0 items-center gap-1 rounded-md bg-[var(--tone-emerald-soft)] px-2 py-0.5 text-[11px] font-medium text-[var(--tone-emerald)]"
                            >
                              <Check size={11} weight="bold" aria-hidden="true" />
                              <span>{m.settings.customInstructionsSaved}</span>
                            </span>
                          )}
                        </div>
                        <textarea
                          rows={3}
                          value={customInstructionsDraft}
                          disabled={!onUpdateGeneralPreferences}
                          onFocus={() => {
                            customInstructionsFocusedRef.current = true;
                          }}
                          onBlur={() => {
                            customInstructionsFocusedRef.current = false;
                            void handleSaveCustomInstructions();
                          }}
                          onChange={(e) => {
                            setCustomInstructionsDraft(e.target.value);
                            if (customInstructionsSaved) {
                              setCustomInstructionsSaved(false);
                            }
                          }}
                          placeholder={m.settings.customInstructionsPlaceholder}
                          aria-label={m.settings.customInstructionsLabel}
                          className="min-h-[88px] max-h-[180px] w-full resize-none overflow-y-auto rounded-xl bg-[var(--surface-field)] px-3.5 py-2.5 text-[12.5px] leading-relaxed text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] ring-1 ring-inset ring-[var(--edge-whisper)] focus:outline-none focus:ring-[var(--accent-focus-ring)] disabled:opacity-55"
                        />
                      </div>

                      {/* Swarm Max Workers (3-8, on-demand spawning) */}
                      <div className="flex flex-wrap items-center justify-between gap-4 py-3.5">
                        <div className="min-w-0 flex flex-col gap-0.5">
                          <span className="text-[13.5px] font-medium text-[var(--ink-primary)]">
                            {locale === 'zh-CN' ? '蜂群并行上限' : 'Swarm Max Workers'}
                          </span>
                          <span className="text-[12px] leading-relaxed text-[var(--ink-muted)]">
                            {locale === 'zh-CN'
                              ? '按需派生并行子 Agent 的数量上限，仅在复杂任务需要时启用'
                              : 'Maximum parallel sub-agents spawned on demand for complex tasks.'}
                          </span>
                        </div>
                        <SegmentedControl
                          ariaLabel={locale === 'zh-CN' ? '蜂群并行上限' : 'Swarm Max Workers'}
                          value={swarmMaxWorkersValue}
                          options={[
                            { value: '3' as const, label: '3' },
                            { value: '4' as const, label: '4' },
                            { value: '5' as const, label: '5' },
                            { value: '6' as const, label: '6' },
                            { value: '7' as const, label: '7' },
                            { value: '8' as const, label: '8' }
                          ]}
                          onChange={(nextVal) =>
                            void applyGeneralPreferencesPatch({
                              swarmMaxWorkers: Number(nextVal)
                            })
                          }
                        />
                      </div>

                      {/* Default Expand Thinking */}
                      <div className="flex items-center justify-between gap-4 py-3.5">
                        <div className="min-w-0 flex flex-col gap-0.5">
                          <span className="text-[13.5px] font-medium text-[var(--ink-primary)]">
                            {m.settings.defaultExpandThinkingLabel}
                          </span>
                          <span className="text-[12px] leading-relaxed text-[var(--ink-muted)]">
                            {m.settings.defaultExpandThinkingDesc}
                          </span>
                        </div>
                        <Switch
                          checked={effectiveGeneralPrefs.defaultExpandThinking}
                          disabled={busyPreferences || !onUpdateGeneralPreferences}
                          ariaLabel={m.settings.defaultExpandThinkingLabel}
                          onCheckedChange={(checked) =>
                            void applyGeneralPreferencesPatch({ defaultExpandThinking: checked })
                          }
                        />
                      </div>

                      {/* Desktop Notifications */}
                      <div className="flex items-center justify-between gap-4 py-3.5">
                        <div className="min-w-0 flex flex-col gap-0.5">
                          <span className="text-[13.5px] font-medium text-[var(--ink-primary)]">
                            {m.settings.desktopNotificationsLabel}
                          </span>
                          <span className="text-[12px] leading-relaxed text-[var(--ink-muted)]">
                            {m.settings.desktopNotificationsDesc}
                          </span>
                        </div>
                        <Switch
                          checked={effectiveGeneralPrefs.desktopNotifications}
                          disabled={busyPreferences || !onUpdateGeneralPreferences}
                          ariaLabel={m.settings.desktopNotificationsLabel}
                          onCheckedChange={(checked) =>
                            void handleToggleDesktopNotifications(checked)
                          }
                        />
                      </div>
                    </div>
                  </div>

                  {/* Group 3: Data & Updates */}
                  <div className="flex flex-col">
                    <div className={flatSectionHeadingClass}>
                      {groupLabels.dataUpdates}
                    </div>
                    <div className="flex flex-col divide-y divide-[var(--edge-whisper)]">
                      {/* Data & Diagnostics */}
                      {(Boolean(dataDirPath) || Boolean(onRevealDataDir)) && (
                        <div className="flex flex-wrap items-center justify-between gap-4 py-3.5">
                          <div className="min-w-0 flex-1 flex flex-col gap-0.5">
                            <span className="text-[13.5px] font-medium text-[var(--ink-primary)]">
                              {m.settings.dataDirLabel}
                            </span>
                            {dataDirPath && (
                              <span
                                title={dataDirPath}
                                className="truncate font-mono text-[11.5px] text-[var(--ink-muted)]"
                              >
                                {dataDirPath}
                              </span>
                            )}
                          </div>
                          {onRevealDataDir && (
                            <button
                              type="button"
                              disabled={busyRevealDataDir}
                              onClick={() => void handleRevealDataDir()}
                              className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-[var(--surface-field)] px-3 py-1.5 text-[12.5px] font-medium text-[var(--ink-primary)] hover:bg-[var(--surface-active)] disabled:opacity-45 transition-colors cursor-pointer"
                            >
                              <FolderOpen size={13} weight="regular" aria-hidden="true" />
                              <span>{m.settings.revealDataDir}</span>
                            </button>
                          )}
                        </div>
                      )}

                      {/* Software Updates */}
                      <section
                        aria-label={m.updater.sectionTitle}
                        className="flex flex-col gap-3.5 py-4"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-4">
                          <div className="min-w-0 flex flex-col gap-0.5">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="text-[13.5px] font-medium text-[var(--ink-primary)]">
                                {m.updater.sectionTitle}
                              </span>
                              {currentVersionBare && (
                                <span className="rounded-md bg-[var(--surface-field)] px-1.5 py-0.5 font-mono text-[11px] font-medium text-[var(--ink-secondary)] tabular-nums">
                                  v{currentVersionBare}
                                </span>
                              )}
                            </div>

                            <div
                              role="status"
                              aria-live="polite"
                              className="text-[12px] leading-relaxed"
                            >
                              {!effectiveUpdateState.supported ? (
                                <span className="text-[var(--ink-muted)]">
                                  {m.updater.unavailableInWeb}
                                </span>
                              ) : effectiveUpdateState.status === 'checking' ? (
                                <span className="text-[var(--ink-muted)]">{m.updater.checking}</span>
                              ) : effectiveUpdateState.status === 'up-to-date' ? (
                                <span className="inline-flex items-center gap-1 text-[var(--tone-emerald)]">
                                  <Check size={13} weight="bold" aria-hidden="true" />
                                  <span>{m.updater.upToDate}</span>
                                </span>
                              ) : effectiveUpdateState.status === 'available' ? (
                                <span className="font-medium text-[var(--accent-ink)]">
                                  {m.updater.available(latestVersionBare || currentVersionBare)}
                                </span>
                              ) : effectiveUpdateState.status === 'downloading' ? (
                                <span className="font-medium text-[var(--accent-ink)] tabular-nums">
                                  {m.updater.downloading(
                                    latestVersionBare || currentVersionBare,
                                    downloadPercent
                                  )}
                                </span>
                              ) : effectiveUpdateState.status === 'ready' ? (
                                <span className="inline-flex items-center gap-1 font-medium text-[var(--tone-emerald)]">
                                  <ArrowCircleUp size={13} weight="fill" aria-hidden="true" />
                                  <span>
                                    {m.updater.readyTitle(latestVersionBare || currentVersionBare)}
                                  </span>
                                </span>
                              ) : currentVersionBare ? (
                                <span className="text-[var(--ink-muted)]">
                                  {m.updater.currentVersion(currentVersionBare)}
                                </span>
                              ) : null}
                            </div>
                          </div>

                          {effectiveUpdateState.supported && (
                            <div className="shrink-0">
                              {effectiveUpdateState.status === 'ready' ? (
                                <button
                                  type="button"
                                  disabled={restartingUpdate || !onInstallUpdate}
                                  onClick={() => void handleInstallUpdate()}
                                  className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--accent)] px-3.5 py-1.5 text-[12.5px] font-medium text-[var(--accent-contrast)] hover:bg-[var(--accent-hover)] disabled:opacity-45 disabled:cursor-not-allowed transition-colors cursor-pointer"
                                >
                                  <ArrowClockwise
                                    size={13}
                                    weight="regular"
                                    className={restartingUpdate ? 'animate-spin' : ''}
                                    aria-hidden="true"
                                  />
                                  <span>
                                    {restartingUpdate
                                      ? m.updater.restarting
                                      : m.updater.restartToUpdate}
                                  </span>
                                </button>
                              ) : effectiveUpdateState.status === 'available' ? (
                                <button
                                  type="button"
                                  disabled={startingDownload || !onDownloadUpdate}
                                  onClick={() => void handleDownloadUpdate()}
                                  className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--accent)] px-3.5 py-1.5 text-[12.5px] font-medium text-[var(--accent-contrast)] hover:bg-[var(--accent-hover)] disabled:opacity-45 disabled:cursor-not-allowed transition-colors cursor-pointer"
                                >
                                  <DownloadSimple size={13} weight="bold" aria-hidden="true" />
                                  <span>{m.updater.downloadNow}</span>
                                </button>
                              ) : effectiveUpdateState.status === 'downloading' ? (
                                <span className="inline-flex h-7 w-7 items-center justify-center text-[var(--accent-ink)]">
                                  <ArrowClockwise
                                    size={14}
                                    weight="regular"
                                    className="animate-spin"
                                    aria-hidden="true"
                                  />
                                </span>
                              ) : (
                                <button
                                  type="button"
                                  disabled={
                                    effectiveUpdateState.status === 'checking' || !onCheckForUpdate
                                  }
                                  onClick={() => void handleCheckForUpdate()}
                                  className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--surface-field)] px-3 py-1.5 text-[12.5px] font-medium text-[var(--ink-primary)] hover:bg-[var(--surface-active)] disabled:opacity-45 disabled:cursor-not-allowed transition-colors cursor-pointer"
                                >
                                  <ArrowClockwise
                                    size={13}
                                    weight="regular"
                                    className={
                                      effectiveUpdateState.status === 'checking'
                                        ? 'animate-spin'
                                        : ''
                                    }
                                    aria-hidden="true"
                                  />
                                  <span>
                                    {effectiveUpdateState.status === 'checking'
                                      ? m.updater.checking
                                      : m.updater.checkNow}
                                  </span>
                                </button>
                              )}
                            </div>
                          )}
                        </div>

                        {effectiveUpdateState.supported &&
                          effectiveUpdateState.status === 'downloading' && (
                            <div
                              role="progressbar"
                              aria-valuemin={0}
                              aria-valuemax={100}
                              aria-valuenow={downloadPercent}
                              aria-label={m.updater.downloading(
                                latestVersionBare || currentVersionBare,
                                downloadPercent
                              )}
                              className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--surface-field)]"
                            >
                              {downloadPercent !== undefined ? (
                                <div
                                  className="h-full rounded-full bg-[var(--accent)] transition-[width] duration-200 ease-out"
                                  style={{ width: `${downloadPercent}%` }}
                                />
                              ) : (
                                <div className="h-full w-1/3 rounded-full bg-[var(--accent)] animate-pulse" />
                              )}
                            </div>
                          )}

                        {effectiveUpdateState.supported && effectiveUpdateState.isReadOnlyVolume && (
                          <div
                            role="alert"
                            className="flex items-start gap-2 rounded-xl bg-[var(--tone-amber-soft)] px-3.5 py-2.5 text-[12px] leading-relaxed text-[var(--tone-amber)]"
                          >
                            <WarningCircle
                              size={15}
                              weight="fill"
                              className="mt-0.5 shrink-0"
                              aria-hidden="true"
                            />
                            <span>{m.updater.readOnlyVolumeHint}</span>
                          </div>
                        )}

                        {effectiveUpdateState.supported &&
                          effectiveUpdateState.status === 'error' &&
                          !effectiveUpdateState.isReadOnlyVolume &&
                          effectiveUpdateState.error && (
                            <div
                              role="alert"
                              className="flex items-start gap-2 rounded-xl bg-[var(--tone-rose-soft)] px-3.5 py-2.5 text-[12px] leading-relaxed text-[var(--tone-rose)]"
                            >
                              <WarningCircle
                                size={15}
                                weight="fill"
                                className="mt-0.5 shrink-0"
                                aria-hidden="true"
                              />
                              <span className="min-w-0 break-words">
                                {effectiveUpdateState.error}
                              </span>
                            </div>
                          )}

                        {effectiveUpdateState.supported && releaseNotesText.length > 0 && (
                          <div className="flex flex-col gap-2">
                            <button
                              type="button"
                              aria-expanded={showReleaseNotes}
                              onClick={() => setShowReleaseNotes((prev) => !prev)}
                              className="inline-flex w-fit items-center gap-1.5 rounded-md py-0.5 text-[12px] font-medium text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
                            >
                              {showReleaseNotes ? (
                                <CaretDown size={12} weight="bold" aria-hidden="true" />
                              ) : (
                                <CaretRight size={12} weight="bold" aria-hidden="true" />
                              )}
                              <span>{m.updater.releaseNotes}</span>
                              {latestVersionBare && (
                                <span className="font-mono text-[11px] text-[var(--ink-muted)]">
                                  v{latestVersionBare}
                                </span>
                              )}
                            </button>
                            {showReleaseNotes && (
                              <div className="max-h-44 overflow-y-auto whitespace-pre-wrap break-words rounded-xl bg-[var(--surface-field)] px-3.5 py-2.5 text-[12px] leading-relaxed text-[var(--ink-secondary)]">
                                {releaseNotesText}
                              </div>
                            )}
                          </div>
                        )}
                      </section>

                      {effectiveUpdateState.supported && (
                        <div className="flex items-center justify-between gap-4 py-4">
                          <div className="min-w-0 flex flex-col gap-0.5">
                            <span className="text-[13.5px] font-medium text-[var(--ink-primary)]">
                              {m.updater.autoDownloadLabel}
                            </span>
                            <span className="text-[12px] leading-relaxed text-[var(--ink-muted)]">
                              {m.updater.autoDownloadDesc}
                            </span>
                          </div>
                          <Switch
                            checked={effectiveUpdateState.autoDownload}
                            disabled={!onSetAutoDownloadUpdates}
                            ariaLabel={m.updater.autoDownloadLabel}
                            onCheckedChange={(checked) => onSetAutoDownloadUpdates?.(checked)}
                          />
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              )}

              {/* Unified Model Providers — Airy Master-Detail with Grouped Hairline Surfaces */}
              {section === 'providers' && (
                <div className="grid grid-cols-[164px_minmax(0,1fr)] items-start gap-6">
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
                        const visualState = resolveCredentialVisualState(cred);
                        const display =
                          preset.id === 'custom' ? m.settings.providerCustomName : preset.label;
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
                      })}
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
                          <div className={flatSectionHeadingClass}>
                            {groupLabels.connectionCredentials}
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
                                  {activeCredential?.maskedHint
                                    ? `· ${activeCredential.maskedHint}`
                                    : ''}
                                </span>
                              ) : activeVisualState === 'invalid' ? (
                                <span className="text-[12px] font-medium text-[var(--tone-rose)]">
                                  {m.settings.invalid}
                                  {activeCredential?.maskedHint
                                    ? ` · ${activeCredential.maskedHint}`
                                    : ''}
                                </span>
                              ) : activeVisualState === 'unverified' ? (
                                <span className="inline-flex items-center gap-1.5 text-[12px] font-medium text-[var(--tone-amber)]">
                                  {activeCredential?.source === 'env' && (
                                    <span className="rounded bg-[var(--surface-field)] px-1.5 py-0.5 text-[10.5px] font-medium text-[var(--ink-secondary)]">
                                      {m.settings.fromEnv}
                                    </span>
                                  )}
                                  <span>{m.settings.unverified}</span>
                                  {activeCredential?.maskedHint
                                    ? `· ${activeCredential.maskedHint}`
                                    : ''}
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
                                    disabled={busyKey}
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
                                className={`w-full px-3 py-2 font-mono text-[12.5px] ${inputFieldClass}`}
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
                                className={`w-full px-3 py-2 font-mono text-[12.5px] ${inputFieldClass}`}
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
                                  {fetchingModels
                                    ? m.settings.fetchingModels
                                    : m.settings.fetchModels}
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
                                  disabled={
                                    busyKey || (!activeKeyDraft.trim() && !canUpdateBaseUrlOnly)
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
                              <p className="text-[12px] text-[var(--ink-muted)]">
                                {fetchStatusNote}
                              </p>
                            )}
                          </section>
                        </div>

                        {/* Panel 2: Available Models (with inline 2nd-level drill-in) */}
                        <div className="flex flex-col">
                          <div className={flatSectionHeadingClass}>
                            {m.settings.modelsListTitle}
                          </div>
                          <section className="flex flex-col gap-3 pt-3">
                            {providerModelsList.length === 0 ? (
                              <p className="text-[12.5px] text-[var(--ink-muted)]">
                                {m.settings.noModelsYet}
                              </p>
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
                                      className={`w-full py-1.5 pl-8 pr-3 text-[12.5px] ${inputFieldClass}`}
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
                                            {item.modelId} ·{' '}
                                            {formatCompactTokens(item.effectiveContextLimit)} /{' '}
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
                                            aria-label={m.settings.modelSettingsTitle(
                                              item.displayName
                                            )}
                                            title={m.settings.modelSettingsTitle(item.displayName)}
                                            onClick={() =>
                                              setEditingModel(
                                                activePreset
                                                  ? {
                                                      ...item,
                                                      providerId:
                                                        item.providerId ?? activePreset.id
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
                                            <CaretRight
                                              size={11}
                                              weight="bold"
                                              aria-hidden="true"
                                            />
                                          </button>
                                          <Switch
                                            checked={item.enabled}
                                            onCheckedChange={(checked) =>
                                              void handleToggleModel(item, checked)
                                            }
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
                                className={`flex-1 min-w-0 px-3 py-1.5 font-mono text-[12.5px] ${inputFieldClass}`}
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

                    {/* Opt-In Local CLI Bridges (Strict Zero Unsolicited Probing) */}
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

                            {activeBridgeType === 'bridge:codex' ? (
                              <div className="flex flex-col gap-1.5">
                                <label className="text-[12px] font-medium text-[var(--ink-secondary)]">
                                  {locale === 'zh-CN' ? 'CLI 路径' : 'CLI Binary Path'}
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
                                  className={`w-full px-3 py-2 font-mono text-[12.5px] ${inputFieldClass}`}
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
                                  className={`w-full px-3 py-2 font-mono text-[12.5px] ${inputFieldClass}`}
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
                                className={`w-full px-3 py-2 font-mono text-[12.5px] ${inputFieldClass}`}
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

              {/* Permissions & Execution Safety — Flat De-Boxed Sections */}
              {section === 'permissions' && (
                <div className="flex flex-col gap-9">
                  {/* Group 1: Execution Mode */}
                  <div className="flex flex-col">
                    <div className={flatSectionHeadingClass}>
                      {groupLabels.executionMode}
                    </div>
                    <div className="flex flex-col gap-3 pt-4">
                      <div
                        role="radiogroup"
                        aria-label={m.permissions.defaultModeLabel}
                        className="grid grid-cols-1 gap-2.5 sm:grid-cols-3"
                      >
                        {permissionModeOptions.map(({ mode, icon: ModeIcon }) => {
                          const selected = effectivePolicy.mode === mode;
                          const copy = m.permissions.modes[mode];
                          return (
                            <button
                              key={mode}
                              type="button"
                              role="radio"
                              aria-checked={selected}
                              disabled={busyPermission}
                              onClick={() => void applyPermissionPatch({ mode })}
                              className={`flex flex-col items-start gap-1.5 rounded-xl p-3.5 text-left transition-colors cursor-pointer disabled:opacity-60 ${
                                selected
                                  ? 'bg-[var(--surface-active)] ring-1 ring-inset ring-[var(--edge-subtle)]'
                                  : 'bg-[var(--surface-field)] hover:bg-[var(--surface-hover)]'
                              }`}
                            >
                              <div className="flex items-center gap-1.5">
                                <ModeIcon
                                  size={15}
                                  weight={selected ? 'fill' : 'regular'}
                                  aria-hidden="true"
                                  className={
                                    mode === 'full_auto'
                                      ? 'text-[var(--tone-amber)]'
                                      : selected
                                        ? 'text-[var(--ink-primary)]'
                                        : 'text-[var(--ink-muted)]'
                                  }
                                />
                                <span className="text-[13px] font-medium text-[var(--ink-primary)]">
                                  {copy.label}
                                </span>
                              </div>
                              <span className="text-[11.5px] leading-relaxed text-[var(--ink-muted)]">
                                {copy.description}
                              </span>
                            </button>
                          );
                        })}
                      </div>

                      {effectivePolicy.mode === 'full_auto' && (
                        <div
                          role="status"
                          className="rounded-xl bg-[var(--tone-amber-soft)] px-3.5 py-2.5 text-[12px] leading-relaxed text-[var(--tone-amber)]"
                        >
                          {m.permissions.fullAutoCaution}
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Group 2: Automatic Approval Rules */}
                  <div className="flex flex-col">
                    <div className={flatSectionHeadingClass}>
                      {groupLabels.autoApprovalRules}
                    </div>
                    <div className="flex flex-col divide-y divide-[var(--edge-whisper)]">
                      <div className="flex items-center justify-between gap-4 py-3.5">
                        <div className="min-w-0 flex flex-col gap-0.5">
                          <span className="text-[13.5px] font-medium text-[var(--ink-primary)]">
                            {m.permissions.workspaceWriteLabel}
                          </span>
                          <span className="text-[12px] leading-relaxed text-[var(--ink-muted)]">
                            {effectivePolicy.mode === 'ask'
                              ? m.permissions.workspaceWriteDisabledAsk
                              : effectivePolicy.mode === 'full_auto'
                                ? m.permissions.workspaceWriteDisabledFull
                                : m.permissions.workspaceWriteDesc}
                          </span>
                        </div>
                        <Switch
                          checked={
                            effectivePolicy.mode === 'ask'
                              ? false
                              : effectivePolicy.mode === 'full_auto'
                                ? true
                                : effectivePolicy.workspaceWritePolicy === 'auto'
                          }
                          disabled={busyPermission || effectivePolicy.mode !== 'auto'}
                          ariaLabel={m.permissions.workspaceWriteLabel}
                          onCheckedChange={(checked) =>
                            void applyPermissionPatch({
                              workspaceWritePolicy: checked ? 'auto' : 'ask'
                            })
                          }
                        />
                      </div>

                      <div className="flex items-center justify-between gap-4 py-4">
                        <div className="min-w-0 flex flex-col gap-0.5">
                          <span className="text-[13.5px] font-medium text-[var(--ink-primary)]">
                            {m.permissions.safeShellLabel}
                          </span>
                          <span className="text-[12px] leading-relaxed text-[var(--ink-muted)]">
                            {effectivePolicy.mode === 'ask'
                              ? m.permissions.safeShellDisabledAsk
                              : effectivePolicy.mode === 'full_auto'
                                ? m.permissions.safeShellDisabledFull
                                : m.permissions.safeShellDesc}
                          </span>
                        </div>
                        <Switch
                          checked={
                            effectivePolicy.mode === 'ask'
                              ? false
                              : effectivePolicy.mode === 'full_auto'
                                ? true
                                : effectivePolicy.allowSafeReadOnlyShell
                          }
                          disabled={busyPermission || effectivePolicy.mode !== 'auto'}
                          ariaLabel={m.permissions.safeShellLabel}
                          onCheckedChange={(checked) =>
                            void applyPermissionPatch({ allowSafeReadOnlyShell: checked })
                          }
                        />
                      </div>
                    </div>
                  </div>

                  {/* Group 3: Command Rules */}
                  <div className="flex flex-col">
                    <div className={flatSectionHeadingClass}>
                      {groupLabels.commandRules}
                    </div>
                    <div className="flex flex-col divide-y divide-[var(--edge-whisper)]">
                      <div className="flex flex-col gap-2.5 py-3.5">
                        <div className="flex flex-col gap-0.5">
                          <span className="text-[13.5px] font-medium text-[var(--ink-primary)]">
                            {m.permissions.allowedPrefixesLabel}
                          </span>
                          <span className="text-[12px] leading-relaxed text-[var(--ink-muted)]">
                            {m.permissions.allowedPrefixesDesc}
                          </span>
                        </div>

                        {effectivePolicy.allowedCommandPrefixes.length === 0 ? (
                          <span className="text-[12px] text-[var(--ink-muted)]">
                            {m.permissions.allowedPrefixesEmpty}
                          </span>
                        ) : (
                          <div className="flex flex-wrap gap-1.5">
                            {effectivePolicy.allowedCommandPrefixes.map((prefix) => (
                              <span
                                key={prefix}
                                className="inline-flex max-w-full items-center gap-1 rounded-lg bg-[var(--surface-field)] py-1 pl-2.5 pr-1.5 font-mono text-[11.5px] text-[var(--ink-primary)]"
                              >
                                <span className="min-w-0 truncate whitespace-nowrap">{prefix}</span>
                                <button
                                  type="button"
                                  disabled={busyPermission}
                                  aria-label={`${m.permissions.removeRule}: ${prefix}`}
                                  title={m.permissions.removeRule}
                                  onClick={() => void handleRemoveAllowedPrefix(prefix)}
                                  className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded text-[var(--ink-muted)] hover:bg-[var(--surface-active)] hover:text-[var(--ink-primary)] disabled:opacity-45 transition-colors cursor-pointer"
                                >
                                  <X size={11} weight="bold" aria-hidden="true" />
                                </button>
                              </span>
                            ))}
                          </div>
                        )}

                        <div className="flex items-center gap-2 pt-0.5">
                          <input
                            type="text"
                            value={allowedPrefixDraft}
                            onChange={(e) => setAllowedPrefixDraft(e.target.value)}
                            onKeyDown={(e) => {
                              if (
                                e.key === 'Enter' &&
                                !e.nativeEvent.isComposing &&
                                allowedPrefixDraft.trim()
                              ) {
                                e.preventDefault();
                                void handleAddAllowedPrefix();
                              }
                            }}
                            placeholder={m.permissions.allowedPrefixesPlaceholder}
                            className={`flex-1 min-w-0 px-3 py-1.5 font-mono text-[12.5px] ${inputFieldClass}`}
                          />
                          <button
                            type="button"
                            disabled={busyPermission || !allowedPrefixDraft.trim()}
                            onClick={() => void handleAddAllowedPrefix()}
                            className="shrink-0 rounded-lg bg-[var(--surface-field)] px-3 py-1.5 text-[12.5px] font-medium text-[var(--ink-primary)] hover:bg-[var(--surface-active)] disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer"
                          >
                            {m.permissions.addRule}
                          </button>
                        </div>
                      </div>

                      <div className="flex flex-col gap-2.5 py-4">
                        <div className="flex items-start justify-between gap-3">
                          <div className="min-w-0 flex flex-col gap-0.5">
                            <span className="text-[13.5px] font-medium text-[var(--ink-primary)]">
                              {m.permissions.deniedPatternsLabel}
                            </span>
                            <span className="text-[12px] leading-relaxed text-[var(--ink-muted)]">
                              {m.permissions.deniedPatternsDesc}
                            </span>
                          </div>
                          <button
                            type="button"
                            disabled={busyPermission}
                            onClick={() => void handleResetDeniedPatterns()}
                            className="shrink-0 rounded-lg px-2.5 py-1 text-[12px] font-medium text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] disabled:opacity-45 transition-colors cursor-pointer"
                          >
                            {m.permissions.resetDefaults}
                          </button>
                        </div>

                        {effectivePolicy.deniedCommandPatterns.length === 0 ? (
                          <span className="text-[12px] text-[var(--ink-muted)]">
                            {m.permissions.deniedPatternsEmpty}
                          </span>
                        ) : (
                          <div className="flex flex-wrap gap-1.5">
                            {effectivePolicy.deniedCommandPatterns.map((pattern) => (
                              <span
                                key={pattern}
                                className="inline-flex max-w-full items-center gap-1 rounded-lg bg-[var(--tone-rose-soft)] py-1 pl-2.5 pr-1.5 font-mono text-[11.5px] text-[var(--tone-rose)]"
                              >
                                <span className="min-w-0 truncate whitespace-nowrap">
                                  {pattern}
                                </span>
                                <button
                                  type="button"
                                  disabled={busyPermission}
                                  aria-label={`${m.permissions.removeRule}: ${pattern}`}
                                  title={m.permissions.removeRule}
                                  onClick={() => void handleRemoveDeniedPattern(pattern)}
                                  className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded text-[var(--tone-rose)] hover:bg-[var(--tone-rose-soft)] disabled:opacity-45 transition-colors cursor-pointer"
                                >
                                  <X size={11} weight="bold" aria-hidden="true" />
                                </button>
                              </span>
                            ))}
                          </div>
                        )}

                        <div className="flex items-center gap-2 pt-0.5">
                          <input
                            type="text"
                            value={deniedPatternDraft}
                            onChange={(e) => setDeniedPatternDraft(e.target.value)}
                            onKeyDown={(e) => {
                              if (
                                e.key === 'Enter' &&
                                !e.nativeEvent.isComposing &&
                                deniedPatternDraft.trim()
                              ) {
                                e.preventDefault();
                                void handleAddDeniedPattern();
                              }
                            }}
                            placeholder={m.permissions.deniedPatternsPlaceholder}
                            className={`flex-1 min-w-0 px-3 py-1.5 font-mono text-[12.5px] ${inputFieldClass}`}
                          />
                          <button
                            type="button"
                            disabled={busyPermission || !deniedPatternDraft.trim()}
                            onClick={() => void handleAddDeniedPattern()}
                            className="shrink-0 rounded-lg bg-[var(--surface-field)] px-3 py-1.5 text-[12.5px] font-medium text-[var(--ink-primary)] hover:bg-[var(--surface-active)] disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer"
                          >
                            {m.permissions.addRule}
                          </button>
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {/* MCP Tool Extensions — Flat De-Boxed Sections */}
              {section === 'mcp' && (
                <div className="flex flex-col gap-9">
                  {/* Group 1: Configured Servers */}
                  <div className="flex flex-col">
                    <div className={flatSectionHeadingClass}>
                      {groupLabels.configuredMcpServers}
                    </div>
                    <div>
                      {effectiveMcpServers.length === 0 ? (
                        <div className="flex flex-col items-center justify-center gap-1.5 py-9 text-center">
                          <Plugs
                            size={18}
                            weight="regular"
                            className="text-[var(--ink-muted)]"
                            aria-hidden="true"
                          />
                          <span className="text-[13px] font-medium text-[var(--ink-primary)]">
                            {m.settings.mcpEmpty}
                          </span>
                          <span className="max-w-[420px] text-[12px] leading-relaxed text-[var(--ink-muted)]">
                            {m.settings.mcpEmptyHint}
                          </span>
                        </div>
                      ) : (
                        <div className="flex flex-col divide-y divide-[var(--edge-whisper)]">
                          {effectiveMcpServers.map((server) => {
                            const status = mcpStatusById.get(server.id);
                            const isTesting = testingMcpId === server.id;
                            const isRemoving = removingMcpId === server.id;
                            const isToggling = togglingMcpId === server.id;
                            const endpointSummary =
                              server.transport === 'stdio'
                                ? [server.command ?? '', ...(server.args ?? [])]
                                    .filter((part) => part.length > 0)
                                    .join(' ')
                                : (server.url ?? '');

                            return (
                              <div
                                key={server.id}
                                className="flex flex-wrap items-center justify-between gap-4 py-4"
                              >
                                <div className="min-w-0 flex-1 flex flex-col gap-1">
                                  <div className="flex flex-wrap items-center gap-2">
                                    <span className="truncate text-[13px] font-medium text-[var(--ink-primary)]">
                                      {server.name}
                                    </span>
                                    <span className="rounded bg-[var(--surface-field)] px-1.5 py-0.5 font-mono text-[10.5px] uppercase text-[var(--ink-secondary)]">
                                      {server.transport}
                                    </span>
                                    {status?.connected ? (
                                      <span
                                        title={status.toolNames.join(', ') || undefined}
                                        className="inline-flex items-center gap-1.5 text-[11.5px] font-medium text-[var(--tone-emerald)]"
                                      >
                                        <span
                                          className="fg-dot"
                                          data-state="WORKING"
                                          aria-hidden="true"
                                        />
                                        <span>{m.settings.mcpConnected(status.toolCount)}</span>
                                      </span>
                                    ) : status?.lastError ? (
                                      <span
                                        title={status.lastError}
                                        className="inline-flex min-w-0 items-center gap-1.5 text-[11.5px] font-medium text-[var(--tone-rose)]"
                                      >
                                        <span
                                          className="fg-dot"
                                          data-state="PAUSED"
                                          aria-hidden="true"
                                        />
                                        <span className="max-w-[240px] truncate">
                                          {m.settings.mcpFailed} · {status.lastError}
                                        </span>
                                      </span>
                                    ) : (
                                      <span className="text-[11.5px] text-[var(--ink-muted)]">
                                        {m.settings.mcpNotTested}
                                      </span>
                                    )}
                                  </div>
                                  {endpointSummary && (
                                    <span
                                      title={endpointSummary}
                                      className="truncate font-mono text-[11.5px] text-[var(--ink-muted)]"
                                    >
                                      {endpointSummary}
                                    </span>
                                  )}
                                </div>

                                <div className="flex shrink-0 items-center gap-2">
                                  <button
                                    type="button"
                                    disabled={isTesting || !onTestMcpServer}
                                    onClick={() => void handleTestMcpServer(server.id)}
                                    className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--surface-field)] px-2.5 py-1 text-[12px] font-medium text-[var(--ink-primary)] hover:bg-[var(--surface-active)] disabled:opacity-45 disabled:cursor-not-allowed transition-colors cursor-pointer"
                                  >
                                    {isTesting && (
                                      <CircleNotch
                                        size={12}
                                        weight="bold"
                                        className="animate-spin"
                                        aria-hidden="true"
                                      />
                                    )}
                                    <span>
                                      {isTesting ? m.settings.mcpTesting : m.settings.mcpTest}
                                    </span>
                                  </button>

                                  <button
                                    type="button"
                                    disabled={isRemoving || !onRemoveMcpServer}
                                    aria-label={`${m.common.delete} ${server.name}`}
                                    title={m.common.delete}
                                    onClick={() => void handleRemoveMcpServer(server.id)}
                                    className="inline-flex h-7 w-7 items-center justify-center rounded-md text-[var(--ink-muted)] hover:bg-[var(--tone-rose-soft)] hover:text-[var(--tone-rose)] disabled:opacity-45 transition-colors cursor-pointer"
                                  >
                                    <Trash size={13} weight="regular" aria-hidden="true" />
                                  </button>

                                  <Switch
                                    checked={server.enabled}
                                    disabled={isToggling || !onUpsertMcpServer}
                                    ariaLabel={`${server.name} ${server.enabled ? m.common.enabled : m.common.disabled}`}
                                    onCheckedChange={(checked) =>
                                      void handleToggleMcpServer(server, checked)
                                    }
                                  />
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Group 2: Add Server */}
                  <div className="flex flex-col">
                    <div className={flatSectionHeadingClass}>
                      {m.settings.mcpAddServer}
                    </div>
                    <div className="flex flex-col gap-3.5 pt-4">
                      <div className="grid grid-cols-[minmax(0,1fr)_148px] items-end gap-2.5">
                        <label className="flex min-w-0 flex-col gap-1">
                          <span className="text-[12px] font-medium text-[var(--ink-secondary)]">
                            {m.settings.mcpName}
                          </span>
                          <input
                            type="text"
                            value={mcpNameDraft}
                            onChange={(e) => setMcpNameDraft(e.target.value)}
                            placeholder={m.settings.mcpNamePlaceholder}
                            className={`w-full px-3 py-1.5 text-[12.5px] ${inputFieldClass}`}
                          />
                        </label>

                        <div className="flex flex-col gap-1">
                          <span className="text-[12px] font-medium text-[var(--ink-secondary)]">
                            {m.settings.mcpTransport}
                          </span>
                          <SegmentedControl
                            ariaLabel={m.settings.mcpTransport}
                            value={mcpTransportDraft}
                            options={[
                              { value: 'stdio' as const, label: 'stdio' },
                              { value: 'http' as const, label: 'HTTP' }
                            ]}
                            onChange={setMcpTransportDraft}
                            fullWidth
                          />
                        </div>
                      </div>

                      {mcpTransportDraft === 'stdio' ? (
                        <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,2fr)] gap-2.5">
                          <label className="flex min-w-0 flex-col gap-1">
                            <span className="text-[12px] font-medium text-[var(--ink-secondary)]">
                              {m.settings.mcpCommand}
                            </span>
                            <input
                              type="text"
                              value={mcpCommandDraft}
                              onChange={(e) => setMcpCommandDraft(e.target.value)}
                              placeholder={m.settings.mcpCommandPlaceholder}
                              className={`w-full px-3 py-1.5 font-mono text-[12.5px] ${inputFieldClass}`}
                            />
                          </label>
                          <label className="flex min-w-0 flex-col gap-1">
                            <span className="text-[12px] font-medium text-[var(--ink-secondary)]">
                              {m.settings.mcpArgs}
                            </span>
                            <input
                              type="text"
                              value={mcpArgsDraft}
                              onChange={(e) => setMcpArgsDraft(e.target.value)}
                              onKeyDown={(e) => {
                                if (
                                  e.key === 'Enter' &&
                                  !e.nativeEvent.isComposing &&
                                  canSubmitAddMcp
                                ) {
                                  e.preventDefault();
                                  void handleAddMcpServer();
                                }
                              }}
                              placeholder={m.settings.mcpArgsPlaceholder}
                              className={`w-full px-3 py-1.5 font-mono text-[12.5px] ${inputFieldClass}`}
                            />
                          </label>
                        </div>
                      ) : (
                        <label className="flex flex-col gap-1">
                          <span className="text-[12px] font-medium text-[var(--ink-secondary)]">
                            {m.settings.mcpUrl}
                          </span>
                          <input
                            type="url"
                            value={mcpUrlDraft}
                            onChange={(e) => setMcpUrlDraft(e.target.value)}
                            onKeyDown={(e) => {
                              if (
                                e.key === 'Enter' &&
                                !e.nativeEvent.isComposing &&
                                canSubmitAddMcp
                              ) {
                                e.preventDefault();
                                void handleAddMcpServer();
                              }
                            }}
                            placeholder={m.settings.mcpUrlPlaceholder}
                            className={`w-full px-3 py-1.5 font-mono text-[12.5px] ${inputFieldClass}`}
                          />
                        </label>
                      )}

                      <div className="flex justify-end pt-1">
                        <button
                          type="button"
                          disabled={!canSubmitAddMcp}
                          onClick={() => void handleAddMcpServer()}
                          className="rounded-lg bg-[var(--accent)] px-3.5 py-1.5 text-[12.5px] font-medium text-[var(--accent-contrast)] hover:bg-[var(--accent-hover)] disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer"
                        >
                          {busyAddMcp ? m.common.saving : m.settings.mcpAddServer}
                        </button>
                      </div>
                    </div>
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
                  onCreateCollection={onCreateKbCollection}
                  onIngestDocument={onIngestKbDocument}
                  onDeleteDocument={onDeleteKbDocument}
                />
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
