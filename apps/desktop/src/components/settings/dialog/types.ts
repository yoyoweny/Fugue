import { DEFAULT_ACP_ENGINE_PRIORITY } from '@fugue/client-core';
import {
  inferProviderAccountId,
  type AcpAgentDescriptor,
  type AcpConfigureAgentRpcParams,
  type AcpConfigureAgentRpcResult,
  type AcpInstallAgentRpcParams,
  type AcpRegistryMirrorId,
  type AcpUninstallAgentRpcParams,
  type AcpUpdateAgentRpcParams,
  type BridgeConfigureRpcParams,
  type BridgeStatusSummary,
  type DiagnosticsExportBundleRpcResult,
  type EmbeddingProviderConfig,
  type ExecutionPermissionPolicy,
  type GeneralUserPreferences,
  type KbEmbeddingActiveStatus,
  type KbIngestFileRpcResult,
  type KbUpdateEmbeddingConfigRpcParams,
  type KbUpdateEmbeddingConfigRpcResult,
  type KnowledgeCollection,
  type KnowledgeDocumentMeta,
  type McpServerConfigItem,
  type McpServerRuntimeStatus,
  type McpUpsertServerRpcParams,
  type MemoryUpdateRpcParams,
  type MemoryUpdateRpcResult,
  type ModelProfile,
  type ModelUpdateConfigRpcParams,
  type PermissionsUpdatePolicyRpcParams,
  type PreferencesUpdateRpcParams,
  type ProviderCredentialStatus,
  type ProviderFamily,
  type ProviderFetchedModelItem,
  type ProviderFetchModelsRpcResult,
  type ProviderModelConfigItem,
  type ProviderVaultState,
  type SkillDetail,
  type SkillSummary,
  type SkillsDeleteRpcParams,
  type SkillsImportExternalRpcParams,
  type SkillsImportExternalRpcResult,
  type SkillsListRpcResult,
  type SkillsToggleRpcParams,
  type SkillsUpsertRpcParams,
  type SystemClearCachesRpcResult,
  type SystemStorageStatsRpcResult,
  type UpdateChannel
} from '@fugue/protocol';
import { getMessages, type EffectiveLocale, type LocalePreference } from '../../../i18n';
import type { AppUpdateState } from '../../../services/updater-client';
import type {
  AcpPresetHealthView,
  SendShortcutPreference,
  ThemePreference
} from '../../../state/workbench-store';
import type {
  CreateKbCollectionInput,
  IngestKbDocumentInput,
  IngestKbFileInput
} from '../../KnowledgeManagerView';
import {
  API_PRESETS,
  isProviderSelectionId,
  resolveCredentialForPreset,
  type ProviderSelectionId
} from '../shared';

export type CanonicalSettingsSection =
  | 'general'
  | 'models'
  | 'permissions'
  | 'skills-kb'
  | 'advanced';

export type SettingsSection =
  | CanonicalSettingsSection
  | 'providers'
  | 'mcp'
  | 'skills'
  | 'global-kb';

export function normalizeSettingsSection(
  section: SettingsSection | undefined
): CanonicalSettingsSection {
  switch (section) {
    case 'models':
    case 'providers':
      return 'models';
    case 'permissions':
      return 'permissions';
    case 'skills-kb':
    case 'skills':
    case 'global-kb':
      return 'skills-kb';
    case 'advanced':
    case 'mcp':
      return 'advanced';
    case 'general':
    default:
      return 'general';
  }
}

export function resolveSkillsKbSubTab(
  section: SettingsSection | undefined
): 'skills' | 'knowledge' {
  return section === 'global-kb' ? 'knowledge' : 'skills';
}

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
  vaultState?: ProviderVaultState;
  vaultError?: string | null;
  onRestartDaemon?: () => Promise<void> | void;
  bridges: BridgeStatusSummary[];
  acpAgents?: readonly AcpAgentDescriptor[];
  acpHealthById?: Readonly<Record<string, AcpPresetHealthView>>;
  acpScanning?: boolean;
  onScanLocalAcpAgents?: () => Promise<void> | void;
  developerDiagnosticsEnabled?: boolean;
  onToggleDeveloperDiagnostics?: (enabled: boolean) => void;
  labsSwarmEnabled?: boolean;
  onToggleLabsSwarm?: (enabled: boolean) => void;
  directoryGrants?: readonly string[];
  onRevokeDirectoryGrant?: (dirPath: string) => void;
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
  updateChannel?: UpdateChannel;
  activeProjectId?: string;
  activeProjectName?: string;
  skills?: readonly SkillSummary[];
  globalMemory?: string;
  projectMemory?: string;
  globalMemoryPath?: string;
  projectMemoryPath?: string;
  skillsLoading?: boolean;
  collections: KnowledgeCollection[];
  documents: KnowledgeDocumentMeta[];
  kbEmbeddingConfig?: EmbeddingProviderConfig;
  kbEmbeddingStatus?: KbEmbeddingActiveStatus;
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
  onConfigureAcpAgent?: (
    params: AcpConfigureAgentRpcParams
  ) => Promise<AcpAgentDescriptor | AcpConfigureAgentRpcResult | void>;
  onRemoveCustomAcpAgent?: (id: string) => Promise<boolean | void>;
  onInstallAcpAgent?: (params: AcpInstallAgentRpcParams) => Promise<unknown>;
  onUpdateAcpAgent?: (params: AcpUpdateAgentRpcParams) => Promise<unknown>;
  onUninstallAcpAgent?: (params: AcpUninstallAgentRpcParams) => Promise<unknown>;
  onCancelAcpAgentTask?: (id: string) => Promise<unknown>;
  onCheckAcpAgentUpdates?: () => Promise<unknown>;
  onSetAcpRegistryMirror?: (mirror: AcpRegistryMirrorId) => Promise<unknown>;
  onUpdatePermissionPolicy?: (patch: PermissionsUpdatePolicyRpcParams) => Promise<void>;
  onUpdateGeneralPreferences?: (patch: PreferencesUpdateRpcParams) => Promise<void>;
  onExportDiagnosticsBundle?: () => Promise<DiagnosticsExportBundleRpcResult>;
  onUpsertMcpServer?: (server: McpUpsertServerRpcParams) => Promise<void>;
  onRemoveMcpServer?: (id: string) => Promise<void>;
  onTestMcpServer?: (id: string) => Promise<void | McpServerRuntimeStatus | undefined>;
  onRevealDataDir?: () => Promise<void>;
  onGetStorageStats?: () => Promise<SystemStorageStatsRpcResult>;
  onClearSafeCaches?: () => Promise<SystemClearCachesRpcResult>;
  onCheckForUpdate?: () => Promise<void>;
  onDownloadUpdate?: () => Promise<void>;
  onInstallUpdate?: () => Promise<void>;
  onSetAutoDownloadUpdates?: (enabled: boolean) => void;
  onChangeUpdateChannel?: (channel: UpdateChannel) => Promise<void> | void;
  onRefreshSkills?: (projectId?: string) => Promise<SkillsListRpcResult | void>;
  onGetSkill?: (id: string, projectId?: string) => Promise<SkillDetail | null>;
  onUpsertSkill?: (params: SkillsUpsertRpcParams) => Promise<SkillDetail | void>;
  onToggleSkill?: (params: SkillsToggleRpcParams) => Promise<void>;
  onDeleteSkill?: (params: SkillsDeleteRpcParams) => Promise<void>;
  onImportExternalSkills?: (
    params?: SkillsImportExternalRpcParams
  ) => Promise<SkillsImportExternalRpcResult | void>;
  onUpdateMemory?: (params: MemoryUpdateRpcParams) => Promise<MemoryUpdateRpcResult | void>;
  onInspectDocument: (docId: string) => void;
  onCreateKbCollection?: (input: CreateKbCollectionInput) => Promise<KnowledgeCollection | void>;
  onIngestKbDocument?: (input: IngestKbDocumentInput) => Promise<void>;
  onIngestKbFile?: (input: IngestKbFileInput) => Promise<KbIngestFileRpcResult | void>;
  onUpdateKbEmbeddingConfig?: (
    params: KbUpdateEmbeddingConfigRpcParams
  ) => Promise<KbUpdateEmbeddingConfigRpcResult | void>;
  onDeleteKbDocument?: (docId: string) => Promise<void>;
}

export function resolveInitialProviderSelection(options: {
  initialSection: CanonicalSettingsSection;
  initialProviderId: string | null;
  configuredModels: readonly ProviderModelConfigItem[];
  providerAccounts?: readonly ProviderCredentialStatus[];
  credentials: readonly ProviderCredentialStatus[];
  bridges: readonly BridgeStatusSummary[];
  acpAgents?: readonly AcpAgentDescriptor[];
  hasAcpConfigHandler: boolean;
}): ProviderSelectionId {
  const {
    initialSection,
    initialProviderId,
    configuredModels,
    providerAccounts,
    credentials,
    bridges,
    acpAgents,
    hasAcpConfigHandler
  } = options;

  const normalizedInitial = initialProviderId?.trim().toLowerCase();
  const useNativeAgents = Boolean(hasAcpConfigHandler || (acpAgents && acpAgents.length > 0));
  if (normalizedInitial && useNativeAgents) {
    if (normalizedInitial === 'bridge:codex') return 'acp:codex';
    if (normalizedInitial === 'bridge:opencode') return 'acp:opencode';
  }
  if (normalizedInitial && normalizedInitial !== 'oauth' && isProviderSelectionId(normalizedInitial)) {
    return normalizedInitial;
  }

  if (initialSection !== 'models') {
    return useNativeAgents ? 'acp:dsh' : 'openai';
  }

  // ACP-First selection priority: ready local agents (`DSH -> Claude Code -> Codex -> Gemini -> OpenCode`),
  // then configured/verified API providers, then DSH preset on fresh ACP-first setups.
  if (useNativeAgents && acpAgents && acpAgents.length > 0) {
    for (const priorityEngine of DEFAULT_ACP_ENGINE_PRIORITY) {
      const readyMatch = acpAgents.find(
        (a) => a.engineType === priorityEngine && a.enabled && a.available
      );
      if (readyMatch && isProviderSelectionId(readyMatch.engineType)) {
        return readyMatch.engineType;
      }
    }
    const anyReadyAcp = acpAgents.find((a) => a.enabled && a.available);
    if (anyReadyAcp && isProviderSelectionId(anyReadyAcp.engineType)) {
      return anyReadyAcp.engineType;
    }
  }

  for (const preset of API_PRESETS) {
    const cred = resolveCredentialForPreset(preset, providerAccounts, credentials);
    if (cred?.configured && cred.verificationStatus === 'verified' && !cred.isLegacy) {
      return preset.id;
    }
  }

  for (const cfg of configuredModels) {
    if (!cfg.enabled) continue;
    const inferred = inferProviderAccountId({
      provider: cfg.provider,
      providerId: cfg.providerId,
      dialect: cfg.dialect,
      baseUrl: cfg.baseUrl,
      modelId: cfg.modelId
    });
    if (isProviderSelectionId(inferred) && inferred !== 'oauth') {
      return inferred;
    }
    if (cfg.provider === 'openai-compat') {
      return 'custom';
    }
  }

  for (const preset of API_PRESETS) {
    const cred = resolveCredentialForPreset(preset, providerAccounts, credentials);
    if (cred?.configured && !cred.isLegacy) {
      return preset.id;
    }
  }

  const enabledAcp = acpAgents?.find((a) => a.enabled);
  if (enabledAcp && isProviderSelectionId(enabledAcp.engineType)) {
    return enabledAcp.engineType;
  }

  const enabledBridge = bridges.find((b) => b.enabled);
  if (enabledBridge) {
    return enabledBridge.engineType;
  }

  return useNativeAgents ? 'acp:dsh' : 'openai';
}

export function resolveModelProviderLabel(
  model: ProviderModelConfigItem,
  selectedProvider: ProviderSelectionId,
  locale: EffectiveLocale
): string {
  const m = getMessages(locale);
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
  const activePreset = API_PRESETS.find((item) => item.id === selectedProvider);
  if (activePreset) {
    return activePreset.id === 'custom' ? m.settings.providerCustomName : activePreset.label;
  }
  return inferredId;
}
