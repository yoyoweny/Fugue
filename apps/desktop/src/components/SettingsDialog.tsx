import { useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  Books,
  Cpu,
  Plugs,
  ShieldCheck,
  SlidersHorizontal,
  Sparkle
} from '@phosphor-icons/react';
import {
  inferProviderAccountId,
  type AcpAgentDescriptor,
  type AcpConfigureAgentRpcParams,
  type AcpConfigureAgentRpcResult,
  type BridgeConfigureRpcParams,
  type BridgeStatusSummary,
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
  type UpdateChannel
} from '@fugue/protocol';
import {
  getMessages,
  type EffectiveLocale,
  type LocalePreference
} from '../i18n';
import type { AppUpdateState } from '../services/updater-client';
import type { SendShortcutPreference, ThemePreference } from '../state/workbench-store';
import {
  KnowledgeManagerView,
  type CreateKbCollectionInput,
  type IngestKbDocumentInput,
  type IngestKbFileInput
} from './KnowledgeManagerView';
import { ModelConfigPanel } from './ModelConfigModal';
import { GeneralSettingsPanel } from './settings/GeneralSettingsPanel';
import { McpSettingsPanel } from './settings/McpSettingsPanel';
import { PermissionsSettingsPanel } from './settings/PermissionsSettingsPanel';
import { ProvidersSettingsPanel } from './settings/ProvidersSettingsPanel';
import { SkillsSettingsPanel } from './settings/SkillsSettingsPanel';
import {
  API_PRESETS,
  isProviderSelectionId,
  resolveCredentialForPreset,
  type ProviderSelectionId
} from './settings/shared';

export type SettingsSection = 'general' | 'providers' | 'permissions' | 'mcp' | 'skills' | 'global-kb';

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
  vaultState,
  vaultError,
  onRestartDaemon,
  bridges,
  acpAgents,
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
  updateChannel,
  activeProjectId,
  activeProjectName,
  skills,
  globalMemory,
  projectMemory,
  globalMemoryPath,
  projectMemoryPath,
  skillsLoading,
  collections,
  documents,
  kbEmbeddingConfig,
  kbEmbeddingStatus,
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
  onConfigureAcpAgent,
  onRemoveCustomAcpAgent,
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
  onChangeUpdateChannel,
  onRefreshSkills,
  onGetSkill,
  onUpsertSkill,
  onToggleSkill,
  onDeleteSkill,
  onImportExternalSkills,
  onUpdateMemory,
  onInspectDocument,
  onCreateKbCollection,
  onIngestKbDocument,
  onIngestKbFile,
  onUpdateKbEmbeddingConfig,
  onDeleteKbDocument
}: SettingsDialogProps) {
  const m = getMessages(locale);
  const zh = locale === 'zh-CN';

  const [section, setSection] = useState<SettingsSection>(initialSection);
  const [selectedProvider, setSelectedProvider] = useState<ProviderSelectionId>('openai');
  const [editingModel, setEditingModel] = useState<ProviderModelConfigItem | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [resetNonce, setResetNonce] = useState(0);
  const wasOpenRef = useRef(false);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    const justOpened = open && !wasOpenRef.current;
    wasOpenRef.current = open;
    if (!justOpened) {
      return;
    }

    setSection(initialSection);
    setEditingModel(null);
    setError(null);
    setResetNonce((n) => n + 1);

    const normalizedInitial = initialProviderId?.trim().toLowerCase();
    const useNativeAgents = Boolean(onConfigureAcpAgent || (acpAgents && acpAgents.length > 0));
    if (normalizedInitial && useNativeAgents) {
      if (normalizedInitial === 'bridge:codex') {
        setSelectedProvider('acp:codex');
        return;
      }
      if (normalizedInitial === 'bridge:opencode') {
        setSelectedProvider('acp:opencode');
        return;
      }
    }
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

      // 4. Finally prefer an enabled Native Agent (ACP) or legacy CLI bridge before OpenAI
      const enabledAcp = acpAgents?.find((a) => a.enabled);
      if (enabledAcp && isProviderSelectionId(enabledAcp.engineType)) {
        setSelectedProvider(enabledAcp.engineType);
        return;
      }
      const enabledBridge = bridges.find((b) => b.enabled);
      if (enabledBridge) {
        setSelectedProvider(enabledBridge.engineType);
      }
    }
  }, [
    open,
    initialSection,
    initialProviderId,
    configuredModels,
    providerAccounts,
    credentials,
    bridges,
    acpAgents,
    onConfigureAcpAgent
  ]);

  useEffect(() => {
    if (!open) {
      const prev = previousFocusRef.current;
      previousFocusRef.current = null;
      if (prev && prev.isConnected) {
        prev.focus();
      }
      return;
    }

    previousFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;

    const frameId = window.requestAnimationFrame(() => {
      const container = dialogRef.current;
      if (!container) {
        return;
      }
      if (container.contains(document.activeElement)) {
        return;
      }
      const firstFocusable = container.querySelector<HTMLElement>(
        'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
      );
      (firstFocusable ?? container).focus();
    });

    const getFocusableElements = (root: HTMLElement): HTMLElement[] =>
      Array.from(
        root.querySelectorAll<HTMLElement>(
          'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
        )
      ).filter((el) => el.offsetParent !== null && !el.hasAttribute('aria-hidden'));

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing) {
        return;
      }
      if (event.key === 'Escape' && !event.defaultPrevented) {
        if (editingModel !== null) {
          event.preventDefault();
          event.stopPropagation();
          setEditingModel(null);
        } else {
          event.preventDefault();
          event.stopPropagation();
          onClose();
        }
        return;
      }

      if (event.key === 'Tab') {
        const container = dialogRef.current;
        if (!container) {
          return;
        }
        const activeEl = document.activeElement as HTMLElement | null;
        if (activeEl?.closest('[data-fg-select-portal="true"]')) {
          return;
        }
        const focusables = getFocusableElements(container);
        if (focusables.length === 0) {
          event.preventDefault();
          container.focus();
          return;
        }
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (!activeEl || !container.contains(activeEl)) {
          event.preventDefault();
          (event.shiftKey ? last : first)?.focus();
          return;
        }
        if (event.shiftKey && activeEl === first) {
          event.preventDefault();
          last?.focus();
        } else if (!event.shiftKey && activeEl === last) {
          event.preventDefault();
          first?.focus();
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown, true);
    return () => {
      window.cancelAnimationFrame(frameId);
      window.removeEventListener('keydown', handleKeyDown, true);
    };
  }, [open, editingModel, onClose]);

  const activePreset = API_PRESETS.find((p) => p.id === selectedProvider);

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
    { id: 'skills', label: zh ? '技能与记忆' : 'Skills & Memory', icon: Sparkle },
    { id: 'global-kb', label: m.settings.navGlobalKb, icon: Books }
  ];

  if (!open) {
    return null;
  }

  const isInlineModelDetail = section === 'providers' && editingModel !== null;
  const contentMaxWidth =
    section === 'providers' || section === 'global-kb' || section === 'skills'
      ? 'max-w-[760px]'
      : 'max-w-[680px]';

  return (
    <div
      ref={dialogRef}
      role="dialog"
      aria-modal="true"
      aria-label={m.settings.title}
      tabIndex={-1}
      onKeyDown={(event) => event.stopPropagation()}
      className="fixed inset-0 z-40 grid h-[100dvh] grid-cols-[224px_minmax(0,1fr)] bg-[var(--surface-canvas)] text-[var(--ink-primary)] outline-none"
    >
      {/* Left 224px Quiet Rail fused cleanly with macOS traffic lights */}
      <aside className="flex min-h-0 flex-col border-r border-[var(--edge-whisper)] bg-[var(--surface-rail)] select-none">
        <div
          className={`fg-drag-region flex h-[40px] shrink-0 items-center pr-3 ${macOverlay ? 'pl-[78px]' : 'pl-3'}`}
        >
          <button
            type="button"
            onClick={onClose}
            className="fg-no-drag inline-flex h-7 items-center gap-1.5 whitespace-nowrap rounded-md px-2 text-[12.5px] font-medium text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
          >
            <ArrowLeft size={14} weight="regular" aria-hidden="true" />
            <span>{zh ? '返回工作台' : 'Back'}</span>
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
                  setError(null);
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
        <div className="fg-drag-region h-[40px] shrink-0" />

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
                          : section === 'skills'
                            ? zh
                              ? '技能与记忆'
                              : 'Skills & Memory'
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
                {section === 'skills' && (
                  <p className="text-[13px] leading-relaxed text-[var(--ink-muted)]">
                    {zh
                      ? '管理全局与项目级 SKILL.md 工作流技能及持久 MEMORY.md 经验记忆。'
                      : 'Manage global and project SKILL.md workflows alongside persistent MEMORY.md rules.'}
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

              {section === 'general' && (
                <GeneralSettingsPanel
                  locale={locale}
                  resetNonce={resetNonce}
                  themePreference={themePreference}
                  localePreference={localePreference}
                  sendShortcut={sendShortcut}
                  generalPreferences={generalPreferences}
                  dataDirPath={dataDirPath}
                  updateState={updateState}
                  updateChannel={updateChannel}
                  onChangeTheme={onChangeTheme}
                  onChangeLocale={onChangeLocale}
                  onChangeSendShortcut={onChangeSendShortcut}
                  onUpdateGeneralPreferences={onUpdateGeneralPreferences}
                  onRevealDataDir={onRevealDataDir}
                  onCheckForUpdate={onCheckForUpdate}
                  onDownloadUpdate={onDownloadUpdate}
                  onInstallUpdate={onInstallUpdate}
                  onSetAutoDownloadUpdates={onSetAutoDownloadUpdates}
                  onChangeUpdateChannel={onChangeUpdateChannel}
                  onError={setError}
                />
              )}

              {section === 'providers' && (
                <ProvidersSettingsPanel
                  locale={locale}
                  resetNonce={resetNonce}
                  selectedProvider={selectedProvider}
                  onSelectProvider={(nextId) => {
                    setEditingModel(null);
                    setSelectedProvider(nextId);
                  }}
                  credentials={credentials}
                  providerAccounts={providerAccounts}
                  vaultState={vaultState}
                  vaultError={vaultError}
                  onRestartDaemon={onRestartDaemon}
                  bridges={bridges}
                  acpAgents={acpAgents}
                  models={models}
                  configuredModels={configuredModels}
                  fetchedModelsByProvider={fetchedModelsByProvider}
                  fetchedModelsByAccount={fetchedModelsByAccount}
                  onSaveCredential={onSaveCredential}
                  onUpdateBaseUrl={onUpdateBaseUrl}
                  onClearCredential={onClearCredential}
                  onFetchProviderModels={onFetchProviderModels}
                  onUpdateModelConfig={onUpdateModelConfig}
                  onRemoveModel={onRemoveModel}
                  onConfigureBridge={onConfigureBridge}
                  onConfigureAcpAgent={onConfigureAcpAgent}
                  onRemoveCustomAcpAgent={onRemoveCustomAcpAgent}
                  onEditModel={setEditingModel}
                  onModelRemoved={(modelId) =>
                    setEditingModel((prev) => (prev?.modelId === modelId ? null : prev))
                  }
                  onError={setError}
                />
              )}

              {section === 'permissions' && (
                <PermissionsSettingsPanel
                  locale={locale}
                  resetNonce={resetNonce}
                  permissionPolicy={permissionPolicy}
                  onUpdatePermissionPolicy={onUpdatePermissionPolicy}
                  onError={setError}
                />
              )}

              {section === 'mcp' && (
                <McpSettingsPanel
                  locale={locale}
                  resetNonce={resetNonce}
                  mcpServers={mcpServers}
                  mcpStatuses={mcpStatuses}
                  onUpsertMcpServer={onUpsertMcpServer}
                  onRemoveMcpServer={onRemoveMcpServer}
                  onTestMcpServer={onTestMcpServer}
                  onError={setError}
                />
              )}

              {section === 'skills' && (
                <SkillsSettingsPanel
                  locale={locale}
                  resetNonce={resetNonce}
                  activeProjectId={activeProjectId}
                  activeProjectName={activeProjectName}
                  skills={skills}
                  globalMemory={globalMemory}
                  projectMemory={projectMemory}
                  globalMemoryPath={globalMemoryPath}
                  projectMemoryPath={projectMemoryPath}
                  loading={skillsLoading}
                  onRefreshSkills={onRefreshSkills}
                  onGetSkill={onGetSkill}
                  onUpsertSkill={onUpsertSkill}
                  onToggleSkill={onToggleSkill}
                  onDeleteSkill={onDeleteSkill}
                  onImportExternal={onImportExternalSkills}
                  onUpdateMemory={onUpdateMemory}
                  onError={setError}
                />
              )}

              {section === 'global-kb' && (
                <KnowledgeManagerView
                  locale={locale}
                  scopeMode="global"
                  collections={collections}
                  documents={documents}
                  embeddingConfig={kbEmbeddingConfig}
                  embeddingStatus={kbEmbeddingStatus}
                  providerAccounts={providerAccounts ?? credentials}
                  onInspectDocument={onInspectDocument}
                  onCreateCollection={onCreateKbCollection}
                  onIngestDocument={onIngestKbDocument}
                  onIngestFile={onIngestKbFile}
                  onUpdateEmbeddingConfig={onUpdateKbEmbeddingConfig}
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
