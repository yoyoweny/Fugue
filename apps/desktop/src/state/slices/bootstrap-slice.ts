import type {
  KnowledgeCollection,
  ProviderListCredentialsRpcResult,
  ProviderVaultState
} from '@fugue/protocol';
import {
  DaemonGatewayClient,
  resolveDaemonConnection,
  restartDaemonConnection,
  type DaemonConnectionInfo
} from '../../services/daemon-client';
import { isDesktopShell } from '../../services/desktop-bridge';
import { defaultKbEmbeddingResult } from '../helpers/interaction-and-utils';
import {
  cloneGeneralPreferences,
  clonePermissionPolicy,
  mergeReasoningEffortsFromAgents,
  setOwnRecordValue
} from '../helpers/preferences-storage';
import { syncDesktopDiagnosticsEnabled } from '../../services/desktop-diagnostics';
import {
  defaultAcpAgentDescriptors,
  defaultCloudConnectionStatus,
  defaultDisabledBridgeStatuses,
  defaultProviderAccounts,
  defaultProviderCredentials,
  deriveAccountsFromFamilyCredentials
} from '../helpers/provider-defaults';
import { readWorkspaceSnapshot } from '../snapshot/persistence';
import { resolveRestoredSessionTarget } from '../snapshot/reconcile';
import { runPostBootstrapConvergence } from './acp-scan-ops';
import { deriveAcpHealthMap } from './acp-slice';
import { syncCloudNow } from './cloud-sync-slice';
import type { WorkbenchStoreContext } from './context';
import {
  connectionGenerationByCtx,
  nextConnectionGeneration,
  rebindDaemonConnection,
  verifyOrRebindDaemonConnection
} from './daemon-rebind';
import { GENERAL_PROJECT_ID } from './types';

export { rebindDaemonConnection, verifyOrRebindDaemonConnection };

export async function bootstrap(ctx: WorkbenchStoreContext): Promise<void> {
  ctx.setDisposed(false);
  ctx.resetConnectionTransport();
  const gen = nextConnectionGeneration(ctx);
  ctx.setState((prev) => ({
    ...prev,
    connectionMode: 'connecting',
    connectionNote: 'Checking local Fugue engine connection...'
  }));

  const updaterInitPromise = ctx.initUpdaterOnBootstrap();

  const resolved = await resolveDaemonConnection();
  if (ctx.isDisposed() || connectionGenerationByCtx.get(ctx) !== gen) return;
  if (resolved.mode === 'demo') {
    await updaterInitPromise;
    if (ctx.isDisposed() || connectionGenerationByCtx.get(ctx) !== gen) return;
    ctx.setState((prev) => ({ ...prev, connectionMode: 'demo', connectionNote: resolved.reason, streamStatus: 'closed' }));
    return;
  }

  if (resolved.mode === 'error') {
    await updaterInitPromise;
    if (ctx.isDisposed() || connectionGenerationByCtx.get(ctx) !== gen) return;
    ctx.setState((prev) => ({ ...prev, connectionMode: 'error', connectionNote: resolved.reason, streamStatus: 'error' }));
    return;
  }

  const client = new DaemonGatewayClient({
    baseUrl: resolved.connection.baseUrl,
    daemonToken: resolved.connection.daemonToken
  });
  await Promise.all([
    updaterInitPromise,
    hydrateLiveSession(ctx, client, resolved.connection, resolved.source)
  ]);
}

export async function restartDaemon(ctx: WorkbenchStoreContext): Promise<void> {
  if (ctx.isDisposed()) return;
  ctx.resetConnectionTransport();
  const gen = nextConnectionGeneration(ctx);
  ctx.setState((prev) => ({
    ...prev,
    connectionMode: 'connecting',
    connectionNote: 'Restarting local Fugue engine...'
  }));

  const resolved = await restartDaemonConnection();
  if (ctx.isDisposed() || connectionGenerationByCtx.get(ctx) !== gen) return;
  if (resolved.mode === 'demo') {
    ctx.setState((prev) => ({ ...prev, connectionMode: 'demo', connectionNote: resolved.reason, streamStatus: 'closed' }));
    return;
  }

  if (resolved.mode === 'error') {
    ctx.setState((prev) => ({ ...prev, connectionMode: 'error', connectionNote: resolved.reason, streamStatus: 'error' }));
    return;
  }

  const client = new DaemonGatewayClient({
    baseUrl: resolved.connection.baseUrl,
    daemonToken: resolved.connection.daemonToken
  });
  await hydrateLiveSession(ctx, client, resolved.connection, resolved.source);
}

export async function hydrateLiveSession(
  ctx: WorkbenchStoreContext,
  client: DaemonGatewayClient,
  connection: DaemonConnectionInfo,
  source: 'desktop-ipc' | 'env'
): Promise<void> {
  if (ctx.isDisposed()) return;
  ctx.setClient(client);
  ctx.setLiveSessionBootstrappedAt(Date.now());
  const isStale = () => ctx.isDisposed() || ctx.getClient() !== client;

  try {
    await client.ping();
    if (isStale()) return;
    const currentState = ctx.getState();
    const [
      rawProjects,
      standaloneAgents,
      modelRes,
      configuredModelsRes,
      credRes,
      bridgeRes,
      acpAgentsRes,
      cloudStatusRes,
      globalKbCollections,
      permissionRes,
      generalPrefsRes,
      mcpServersRes,
      kbEmbeddingRes
    ] = await Promise.all([
      client.listProjects(),
      client.listAgents(GENERAL_PROJECT_ID).catch(() => []),
      client.listModelProfiles().catch(() => ({ models: currentState.models })),
      client.listConfiguredModels().catch(() => ({ models: [] })),
      client.listProviderCredentials().catch(
        (): ProviderListCredentialsRpcResult => ({ credentials: defaultProviderCredentials(), accounts: defaultProviderAccounts() })
      ),
      client.listBridgeStatus().catch(() => ({ bridges: defaultDisabledBridgeStatuses() })),
      // Option A zero-unsolicited-probe: never spawn local CLI probes on initial boot hydration.
      client.listAcpAgents({ probeNow: false }).catch(() => ({ agents: defaultAcpAgentDescriptors() })),
      client.getCloudStatus().catch(() => ({ status: defaultCloudConnectionStatus() })),
      client.listKbCollections({ scope: 'global' }).catch(() => []),
      client.getPermissionPolicy().catch(() => ({ policy: clonePermissionPolicy(currentState.permissionPolicy) })),
      client.getGeneralPreferences().catch(() => ({ preferences: cloneGeneralPreferences(currentState.generalPreferences) })),
      client.listMcpServers().catch(() => ({ servers: [], statuses: [] })),
      client.getKbEmbeddingConfig().catch(() => defaultKbEmbeddingResult())
    ]);
    if (isStale()) return;

    const projects = rawProjects.filter((p) => p.projectId !== GENERAL_PROJECT_ID);
    const seededProjectCursors: Record<string, number> = {};
    for (const project of rawProjects) {
      const seq = project.lastEventSeq;
      if (typeof seq === 'number' && Number.isFinite(seq) && seq > 0) {
        const cleanSeq = Math.floor(seq);
        setOwnRecordValue(seededProjectCursors, project.projectId, cleanSeq);
        const prevSeq = ctx.latestSeqByProject.get(project.projectId) ?? 0;
        if (cleanSeq > prevSeq) {
          ctx.latestSeqByProject.set(project.projectId, cleanSeq);
        }
      }
    }

    const bridgeStatuses =
      bridgeRes.bridges.length > 0 ? bridgeRes.bridges : defaultDisabledBridgeStatuses();
    const acpAgents =
      Array.isArray(acpAgentsRes?.agents) && acpAgentsRes.agents.length > 0
        ? acpAgentsRes.agents
        : defaultAcpAgentDescriptors();
    const cloudStatus =
      cloudStatusRes?.status && typeof cloudStatusRes.status === 'object'
        ? {
            ...defaultCloudConnectionStatus(),
            ...cloudStatusRes.status,
            devices: Array.isArray(cloudStatusRes.status.devices)
              ? cloudStatusRes.status.devices
              : [],
            availableOAuthProviders: Array.isArray(cloudStatusRes.status.availableOAuthProviders)
              ? cloudStatusRes.status.availableOAuthProviders
              : defaultCloudConnectionStatus().availableOAuthProviders
          }
        : defaultCloudConnectionStatus();
    const permissionPolicy = clonePermissionPolicy(permissionRes.policy);
    const generalPreferences = cloneGeneralPreferences(generalPrefsRes.preferences);
    if (typeof generalPreferences.anonymousDiagnosticsEnabled === 'boolean') {
      syncDesktopDiagnosticsEnabled(generalPreferences.anonymousDiagnosticsEnabled);
    }
    const kbEmbedding =
      kbEmbeddingRes &&
      typeof kbEmbeddingRes === 'object' &&
      kbEmbeddingRes.config &&
      kbEmbeddingRes.status
        ? kbEmbeddingRes
        : defaultKbEmbeddingResult();
    const providerCredentials =
      credRes.credentials.length > 0 ? credRes.credentials : defaultProviderCredentials();
    const providerAccounts =
      credRes.accounts && credRes.accounts.length > 0
        ? credRes.accounts
        : deriveAccountsFromFamilyCredentials(providerCredentials);
    const resolvedVaultState: ProviderVaultState =
      credRes.vaultState ??
      providerAccounts.find((a) => a.vaultState)?.vaultState ??
      providerCredentials.find((c) => c.vaultState)?.vaultState ??
      'ready';
    const resolvedVaultError = credRes.vaultError;

    const projectAgentsLists =
      projects.length > 0
        ? await Promise.all(projects.map((p) => client.listAgents(p.projectId).catch(() => [])))
        : [];
    if (isStale()) return;
    const allAgents = [...standaloneAgents, ...projectAgentsLists.flat()];
    const restored = resolveRestoredSessionTarget(
      readWorkspaceSnapshot(ctx.snapshotStorage),
      projects,
      allAgents,
      GENERAL_PROJECT_ID
    );
    const restoredAgent = restored.activeAgentId
      ? allAgents.find((a) => a.agentId === restored.activeAgentId)
      : undefined;

    const targetProjectForAux =
      projects.length > 0
        ? (projects.find((p) => p.projectId === restored.activeProjectId) ?? projects[0])
        : undefined;

    let collabGroups: Awaited<ReturnType<DaemonGatewayClient['listCollabGroups']>> = [];
    let collabMembers: Awaited<ReturnType<DaemonGatewayClient['listCollabMembers']>> = [];
    let tasks: Awaited<ReturnType<DaemonGatewayClient['listGroupTasks']>> = [];
    let boardMessages: Awaited<ReturnType<DaemonGatewayClient['listBoardMessages']>> = [];
    let kbCollections: KnowledgeCollection[] = globalKbCollections;

    if (targetProjectForAux) {
      const [groups, projectKbCols] = await Promise.all([
        client.listCollabGroups(targetProjectForAux.projectId).catch(() => []),
        client.listKbCollections({ projectId: targetProjectForAux.projectId }).catch(() => [])
      ]);
      if (isStale()) return;
      collabGroups = groups;
      const mergedMap = new Map<string, KnowledgeCollection>();
      for (const col of [...globalKbCollections, ...projectKbCols]) {
        mergedMap.set(col.collectionId, col);
      }
      kbCollections = Array.from(mergedMap.values());

      const [memberLists, taskLists, boardLists] = await Promise.all([
        Promise.all(collabGroups.map((g) => client.listCollabMembers(g.groupId).catch(() => []))),
        Promise.all(collabGroups.map((g) => client.listGroupTasks(g.groupId).catch(() => []))),
        Promise.all(
          collabGroups.map((g) => client.listBoardMessages({ groupId: g.groupId, limit: 100 }).catch(() => []))
        )
      ]);
      if (isStale()) return;
      collabMembers = memberLists.flat();
      tasks = taskLists.flat();
      boardMessages = boardLists.flat();
    }

    const kbDocLists = await Promise.all(
      kbCollections.map((c) => client.listKbDocuments({ collectionId: c.collectionId }).catch(() => []))
    );
    if (isStale()) return;

    const initialStreamProjectId =
      restoredAgent?.projectId ?? targetProjectForAux?.projectId ?? GENERAL_PROJECT_ID;

    ctx.setState((prev) => ({
      ...prev,
      connectionMode: 'live',
      daemonInfo: connection,
      systemAlerts: prev.systemAlerts.filter(
        (alert) => alert.id !== 'daemon-recovery' && alert.id !== 'history-error'
      ),
      connectionNote:
        projects.length === 0
          ? `Connected to local engine on 127.0.0.1:${connection.port}`
          : `Local engine authenticated on 127.0.0.1:${connection.port}`,
      lastSeenSeqByProject: { ...prev.lastSeenSeqByProject, ...seededProjectCursors },
      projects,
      agents: allAgents,
      collabGroups,
      collabMembers,
      tasks,
      boardMessages,
      messages: [],
      diffs: [],
      approvals: [],
      inspectorTurns: [],
      compactions: [],
      agentActivityById: {},
      pendingChoicesByAgent: {},
      resolvedChoicesByCallId: {},
      previewUrlByAgent: {},
      swarmSessionsByAgent: {},
      swarmWorkerMessagesByAgent: {},
      activePlanByAgent: {},
      workbenchTabsByAgent: restored.workbenchTabsByAgent,
      activeWorkbenchTabIdByAgent: restored.activeWorkbenchTabIdByAgent,
      draftsByKey: restored.draftsByKey,
      unsentAttachmentsByKey: restored.unsentAttachmentsByKey,
      scrollTopByAgent: restored.scrollTopByAgent,
      sidebarOpen: restored.sidebarOpen,
      collapsedProjectIds: restored.collapsedProjects,
      pinnedProjectIds: restored.pinnedProjectIds,
      unreadAgentIds: restored.unreadAgentIds,
      models: modelRes.models.length > 0 ? modelRes.models : prev.models,
      configuredModels: configuredModelsRes.models,
      fetchedModelsByProvider: {},
      fetchedModelsByAccount: {},
      providerCredentials,
      providerAccounts,
      vaultState: resolvedVaultState,
      vaultError: resolvedVaultError,
      bridgeStatuses,
      acpAgents,
      acpHealthById: deriveAcpHealthMap(acpAgents),
      acpHandleStateByAgent: {},
      acpScanning: false,
      acpScanSummary: null,
      ...(restored.lastSelectedEngine !== undefined
        ? { lastSelectedEngine: restored.lastSelectedEngine }
        : {}),
      cloudStatus,
      permissionPolicy,
      generalPreferences,
      mcpServers: mcpServersRes.servers,
      mcpStatuses: mcpServersRes.statuses,
      kbEmbeddingConfig: kbEmbedding.config,
      kbEmbeddingStatus: kbEmbedding.status,
      kbCollections,
      kbDocuments: kbDocLists.flat(),
      kbExcerpts: {},
      reasoningEffortByAgent: mergeReasoningEffortsFromAgents(
        prev.reasoningEffortByAgent,
        allAgents
      ),
      activeProjectId: restored.activeProjectId,
      activeAgentId: restored.activeAgentId,
      activeMainView: restored.activeMainView,
      activeTab: restored.activeMainView,
      newChatDraft: restored.newChatDraft,
      inspectorOpen: restored.inspectorOpen,
      rightPanelTab: restored.rightPanelTab,
      projectSettingsProjectId: null,
      selectedInspectorTurnId: undefined
    }));

    if (restoredAgent) {
      await ctx.hydrateAgentHistory(restoredAgent.projectId, restoredAgent.agentId);
      if (isStale()) return;
      void ctx.refreshSwarmSession(restoredAgent.agentId).catch(() => undefined);
      if (restoredAgent.projectId !== GENERAL_PROJECT_ID) {
        void ctx.refreshWorkspaceDiff(restoredAgent.agentId);
      }
    }
    if (isStale()) return;
    ctx.connectProjectStream(initialStreamProjectId);
    const latestState = ctx.getState();
    runPostBootstrapConvergence(ctx, {
      autoProbeLocalAcpOnBoot: latestState.generalPreferences.autoProbeLocalAcpOnBoot === true,
      cloudAutoSync: Boolean(latestState.cloudStatus.loggedIn && latestState.cloudStatus.e2eeUnlocked),
      syncNow: () => syncCloudNow(ctx)
    });
  } catch (err) {
    if (isStale()) return;
    const detail = err instanceof Error ? err.message : String(err);
    ctx.setClient(undefined);
    if (source === 'desktop-ipc' || isDesktopShell()) {
      ctx.setState((prev) => ({
        ...prev,
        connectionMode: 'error',
        connectionNote: detail || 'Failed to connect to local Fugue engine.',
        streamStatus: 'error'
      }));
    } else {
      ctx.setState((prev) => ({
        ...prev,
        connectionMode: 'demo',
        connectionNote: `Local engine connection failed (${detail}); switched to local preview mode.`
      }));
    }
  }
}
