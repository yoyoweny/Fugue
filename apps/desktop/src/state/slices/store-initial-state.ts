import { pickDefaultReadyEngine } from '@fugue/client-core';
import {
  DEFAULT_EMBEDDING_PROVIDER_CONFIG,
  inferProviderAccountId,
  type AgentEngineType
} from '@fugue/protocol';
import { isDesktopShell } from '../../services/desktop-bridge';
import {
  browserCloseTabs,
  ptyKillPrefix,
  ptyKillSessions
} from '../../services/native-workbench-client';
import type { UpdaterClient } from '../../services/updater-client';
import { createDemoWorkbenchSnapshot } from '../demo-fixtures';
import { createEmptyWorkbenchDataset } from '../empty-dataset';
import {
  defaultKbEmbeddingStatus,
  sortInspectorTurnsDesc
} from '../helpers/interaction-and-utils';
import { groupMessagesByAgent } from '../helpers/message-hydration';
import {
  cloneGeneralPreferences,
  clonePermissionPolicy,
  mergeReasoningEffortsFromAgents,
  readStoredBooleanPreference,
  readStoredPinnedAgentIds,
  readStoredPreference,
  readStoredReasoningMap,
  readStoredRightPanelWidth,
  readStoredTurnVersions,
  STORAGE_KEYS,
  VALID_LOCALES,
  VALID_SHORTCUTS,
  VALID_THEMES,
  type LocalePreference,
  type SendShortcutPreference,
  type ThemePreference
} from '../helpers/preferences-storage';
import {
  defaultAcpAgentDescriptors,
  defaultCloudConnectionStatus,
  defaultDisabledBridgeStatuses,
  deriveAccountsFromFamilyCredentials
} from '../helpers/provider-defaults';
import { readWorkspaceSnapshot } from '../snapshot/persistence';
import type { StorageLike } from '../snapshot/types';
import type { WorkbenchDataset } from '../workbench-types';
import { deriveAcpHealthMap } from './acp-slice';
import {
  GENERAL_PROJECT_ID,
  type NativeResourceCleanupPayload,
  type WorkbenchState,
  type WorkbenchStoreOptions
} from './types';

function isVitestRuntime(): boolean {
  const proc = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process;
  return proc?.env?.VITEST === 'true';
}

export async function defaultCleanupNativeResources({
  browserTabIds,
  ptySessionIds,
  ptyPrefixes
}: NativeResourceCleanupPayload): Promise<void> {
  const tasks: Array<Promise<void>> = [];
  if (browserTabIds.length > 0) {
    tasks.push(browserCloseTabs(browserTabIds));
  }
  if (ptySessionIds.length > 0) {
    tasks.push(ptyKillSessions(ptySessionIds));
  }
  for (const prefix of ptyPrefixes ?? []) {
    tasks.push(ptyKillPrefix(prefix));
  }
  if (tasks.length > 0) {
    await Promise.allSettled(tasks);
  }
}

export function buildInitialWorkbenchState(
  initialDataset: WorkbenchDataset | undefined,
  options: WorkbenchStoreOptions | undefined,
  updaterClient: UpdaterClient,
  snapshotStorage: StorageLike | undefined
): WorkbenchState {
  const inDesktop = isDesktopShell();
  const initialSnapshot = readWorkspaceSnapshot(snapshotStorage);
  const useDemoFallback =
    !initialDataset &&
    !inDesktop &&
    (options?.demoMode === true || (options?.demoMode !== false && isVitestRuntime()));
  const dataset =
    initialDataset ??
    (useDemoFallback ? createDemoWorkbenchSnapshot() : createEmptyWorkbenchDataset());
  const initialConnectionMode: WorkbenchState['connectionMode'] =
    !initialDataset && inDesktop ? 'connecting' : 'demo';

  const visibleProjects = dataset.projects.filter((p) => p.projectId !== GENERAL_PROJECT_ID);
  const firstProject = visibleProjects[0];
  const firstAgent =
    dataset.agents.find((a) => a.projectId === firstProject?.projectId) ?? dataset.agents[0];
  const latestTurn = sortInspectorTurnsDesc(
    dataset.inspectorTurns.filter((t) => t.agentId === firstAgent?.agentId)
  )[0];
  const acpAgents = defaultAcpAgentDescriptors();
  const initialMessagesByAgent = groupMessagesByAgent(dataset.messages);

  return {
    ...dataset,
    projects: visibleProjects,
    bridgeStatuses:
      dataset.bridgeStatuses.length > 0
        ? dataset.bridgeStatuses
        : defaultDisabledBridgeStatuses(),
    permissionPolicy: clonePermissionPolicy(dataset.permissionPolicy),
    configuredModels: dataset.configuredModels ?? [],
    connectionMode: initialConnectionMode,
    connectionNote: 'Initializing Fugue Workbench...',
    streamStatus: 'closed',
    lastSeenSeqByProject: {},
    activeProjectId:
      firstAgent?.projectId === GENERAL_PROJECT_ID ? '' : (firstProject?.projectId ?? ''),
    activeAgentId: firstAgent?.agentId ?? '',
    newChatDraft: null,
    projectGitById: {},
    projectGitLoadingById: {},
    activeMainView: 'chat',
    activeTab: 'chat',
    sidebarOpen: initialSnapshot?.sidebarOpen ?? true,
    inspectorOpen: false,
    rightPanelTab: firstAgent?.projectId === GENERAL_PROJECT_ID ? 'inspector' : 'diff',
    rightPanelWidth: readStoredRightPanelWidth(),
    themePreference: readStoredPreference<ThemePreference>(
      STORAGE_KEYS.theme,
      VALID_THEMES,
      'system'
    ),
    localePreference: readStoredPreference<LocalePreference>(
      STORAGE_KEYS.locale,
      VALID_LOCALES,
      'system'
    ),
    sendShortcut: readStoredPreference<SendShortcutPreference>(
      STORAGE_KEYS.sendShortcut,
      VALID_SHORTCUTS,
      'enter'
    ),
    reasoningEffortByAgent: mergeReasoningEffortsFromAgents(
      readStoredReasoningMap(),
      dataset.agents
    ),
    executionModeByAgent: {},
    agentActivityById: {},
    providerAccounts: deriveAccountsFromFamilyCredentials(dataset.providerCredentials),
    vaultState: 'ready',
    fetchedModelsByProvider: {},
    fetchedModelsByAccount: {},
    projectSettingsProjectId: null,
    selectedInspectorTurnId: latestTurn?.id,
    systemAlerts: [],
    activeCitation: null,
    updateState: {
      supported: updaterClient.supported,
      currentVersion: '',
      status: 'idle',
      autoDownload: readStoredBooleanPreference(STORAGE_KEYS.autoDownloadUpdates, true)
    },
    updateNotice: null,
    diffUndoToast: null,
    kbEmbeddingConfig: { ...DEFAULT_EMBEDDING_PROVIDER_CONFIG },
    kbEmbeddingStatus: defaultKbEmbeddingStatus(),
    generalPreferences: cloneGeneralPreferences(),
    mcpServers: [],
    mcpStatuses: [],
    acpAgents,
    acpHealthById: deriveAcpHealthMap(acpAgents),
    acpHandleStateByAgent: {},
    acpScanning: false,
    acpScanSummary: null,
    ...(initialSnapshot?.lastSelectedEngine !== undefined
      ? { lastSelectedEngine: initialSnapshot.lastSelectedEngine }
      : {}),
    cloudStatus: defaultCloudConnectionStatus(),
    remoteTargetByKey: {},
    workspaceGitDiffByAgent: {},
    workspaceTreeByAgent: {},
    sideChatByAgent: {},
    sideChatBusyByAgent: {},
    pendingComposerInsert: null,
    draftsByKey: initialSnapshot?.draftsByKey ?? {},
    unsentAttachmentsByKey: initialSnapshot?.unsentAttachmentsByKey ?? {},
    unsentChipsByKey: {},
    previousDraftByAgent: {},
    composerFocusNonce: 0,
    pinnedAgentIds: readStoredPinnedAgentIds(),
    pinnedProjectIds: initialSnapshot?.pinnedProjectIds ?? [],
    collapsedProjectIds: initialSnapshot?.collapsedProjects ?? [],
    unreadAgentIds: initialSnapshot?.unreadAgentIds ?? [],
    scrollTopByAgent: initialSnapshot?.scrollTopByAgent ?? {},
    activePlanByAgent: {},
    skills: [],
    globalMemory: '',
    projectMemoryByProjectId: {},
    projectMemoryPathByProjectId: {},
    pendingChoicesByAgent: {},
    resolvedChoicesByCallId: {},
    previewUrlByAgent: {},
    swarmSessionsByAgent: {},
    swarmWorkerMessagesByAgent: {},
    swarmModeByAgent: {},
    workbenchTabsByAgent: initialSnapshot?.workbenchTabsByAgent ?? {},
    activeWorkbenchTabIdByAgent: initialSnapshot?.activeWorkbenchTabIdByAgent ?? {},
    messagesByAgent: initialMessagesByAgent,
    messagesByAgentId: initialMessagesByAgent,
    historyPaginationByAgent: {},
    queuedFollowupsByAgent: {},
    turnVersionsByKey: readStoredTurnVersions(),
    lastPeerJumpBack: null,
    dismissedRelayDeviceIds: []
  };
}

export function preferChineseLocaleFromState(state: WorkbenchState): boolean {
  if (state.localePreference === 'zh-CN') {
    return true;
  }
  if (state.localePreference === 'en') {
    return false;
  }
  if (typeof navigator !== 'undefined' && typeof navigator.language === 'string') {
    return navigator.language.toLowerCase().startsWith('zh');
  }
  return false;
}

export function getDefaultChatTitleFromState(state: WorkbenchState): string {
  return preferChineseLocaleFromState(state) ? '新对话' : 'New Chat';
}

export function resolveDefaultAgentSpecFromState(
  state: WorkbenchState
): { engineType: AgentEngineType; modelId: string } {
  const configuredDirectModels = state.configuredModels.filter((item) => item.enabled);
  const picked = pickDefaultReadyEngine({
    acpAgents: state.acpAgents.map((agent) => ({
      engineType: agent.engineType,
      displayName: agent.displayName,
      enabled: agent.enabled,
      available: agent.available,
      quotaExhausted: agent.quotaExhausted,
      ...(agent.defaultModel !== undefined ? { defaultModel: agent.defaultModel } : {})
    })),
    directModels: configuredDirectModels.map((item) => {
      const accountId = inferProviderAccountId({
        providerId: item.providerId,
        provider: item.provider,
        dialect: item.dialect,
        baseUrl: item.baseUrl
      });
      const acct = state.providerAccounts.find((a) => a.providerId === accountId);
      const cred = state.providerCredentials.find((c) => c.provider === item.provider);
      const providerConfigured = Boolean(acct?.configured || cred?.configured);
      return {
        modelId: item.modelId,
        displayName: item.displayName,
        enabled: item.enabled,
        providerConfigured
      };
    }),
    ...(state.lastSelectedEngine !== undefined
      ? { preferredEngine: state.lastSelectedEngine }
      : {})
  });
  if (picked && (picked.engineType !== 'native' || state.lastSelectedEngine?.engineType === 'native')) {
    return {
      engineType: picked.engineType,
      modelId: picked.modelId?.trim() || picked.engineType
    };
  }

  const codexBridge = state.bridgeStatuses.find(
    (bridge) =>
      bridge.engineType === 'bridge:codex' &&
      bridge.enabled &&
      bridge.available &&
      !bridge.quotaExhausted
  );
  if (codexBridge) {
    return {
      engineType: 'bridge:codex',
      modelId: codexBridge.model?.trim() || 'gpt-6.3-astra'
    };
  }

  if (picked) {
    return {
      engineType: picked.engineType,
      modelId: picked.modelId?.trim() || picked.engineType
    };
  }

  const enabledModel = state.configuredModels.find((model) => model.enabled);
  if (enabledModel) {
    return { engineType: 'native', modelId: enabledModel.modelId };
  }

  const configuredAccountIds = new Set(
    state.providerAccounts
      .filter((acct) => acct.configured && acct.providerId)
      .map((acct) => acct.providerId as string)
  );
  const configuredAccountModel = state.models.find((model) =>
    configuredAccountIds.has(
      inferProviderAccountId({
        provider: model.provider,
        providerId: model.providerId,
        dialect: model.dialect,
        baseUrl: model.baseUrl,
        modelId: model.id
      })
    )
  );
  if (configuredAccountModel) {
    return { engineType: 'native', modelId: configuredAccountModel.id };
  }

  const configuredProviders = new Set(
    state.providerCredentials.filter((cred) => cred.configured).map((cred) => cred.provider)
  );
  const configuredNativeModel = state.models.find((model) =>
    configuredProviders.has(model.provider)
  );
  if (configuredNativeModel) {
    return { engineType: 'native', modelId: configuredNativeModel.id };
  }

  const fallbackModel = state.models.find((model) => model.id === 'gpt-4.1') ?? state.models[0];
  return {
    engineType: 'native',
    modelId: fallbackModel?.id ?? 'gpt-4.1'
  };
}
