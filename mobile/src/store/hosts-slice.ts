import type { AgentCreateRpcParams, AgentInstanceSummary, CloudDeviceSummary, EventEnvelope, ProjectWorkspace, SwarmSessionSnapshot, WorkspaceGitDiffRpcResult } from '@fugue/protocol';
import { buildInteractionScopedKey } from '../core/mobile-helpers';
import { POCKET_DIRECT_NODE_ID, type HostNodeSummary, type LanHostRecord, type MobileChatMessage, type PendingToolApproval } from '../core/mobile-types';
import { createEmptyHostCache, sortDevicesOnlineFirst } from './selectors';
import { attachFetchedSwarmToHostAgent, reconcileHostE2eeLocksFromPresence } from './host-refresh-guard';
import { extractHistoryVisuals, mirrorHostAgentToUnifiedThread } from './host-thread-bridge';
import type { MobileStoreInternals } from './types';

export function buildCombinedHostDevicesList(
  selfDeviceId: string,
  cloudDevices: readonly CloudDeviceSummary[],
  lanHosts: readonly LanHostRecord[]
): HostNodeSummary[] {
  const byId = new Map<string, HostNodeSummary>();
  for (const host of cloudDevices) {
    if (host.deviceId === selfDeviceId || !host.isHostNode) continue;
    byId.set(host.deviceId, { ...host, transport: 'cloud' });
  }
  for (const lan of lanHosts) {
    byId.set(lan.deviceId, {
      deviceId: lan.deviceId,
      name: lan.name,
      platform: lan.platform,
      isHostNode: true,
      online: lan.online,
      lastSeenAt: lan.lastSeenAt,
      activeRunCount: lan.activeRunCount,
      engines: lan.engines,
      transport: 'lan',
      ...(lan.latencyMs !== undefined ? { latencyMs: lan.latencyMs } : {})
    });
  }
  return Array.from(byId.values()).sort((a, b) => {
    if (a.online !== b.online) return a.online ? -1 : 1;
    if (a.online && b.online && a.transport !== b.transport) return a.transport === 'lan' ? -1 : 1;
    return b.lastSeenAt - a.lastSeenAt;
  });
}

export function handleStorePresenceUpdate(store: MobileStoreInternals, devices: CloudDeviceSummary[]): void {
  const prevOnlineIds = new Set(store.snapshot.hostDevices.filter((d) => d.online).map((d) => d.deviceId));
  const prevSelectedOnline = prevOnlineIds.has(store.snapshot.selectedNodeId);
  store.cloudRelayDevices = devices;
  const sortedAccountDevices = sortDevicesOnlineFirst(devices);
  const combinedHosts = store.buildCombinedHostDevices(devices, store.snapshot.lanHosts);
  const cameOnlineIds = new Set(combinedHosts.filter((h) => h.online && !prevOnlineIds.has(h.deviceId)).map((h) => h.deviceId));
  const anyCameOnline = cameOnlineIds.size > 0;
  const clearedSessions = anyCameOnline && store.snapshot.standaloneSessions.some(
    (s) => s.boundHostId && cameOnlineIds.has(s.boundHostId) && s.executionMode === 'pocket-direct'
  )
    ? store.snapshot.standaloneSessions.map((s) =>
        s.boundHostId && cameOnlineIds.has(s.boundHostId) && s.executionMode === 'pocket-direct'
          ? { ...s, executionMode: 'host-relay' as const }
          : s
      )
    : undefined;
  const nextWorkspaces = { ...store.snapshot.hostWorkspaces };
  for (const host of combinedHosts) {
    if (!nextWorkspaces[host.deviceId]) nextWorkspaces[host.deviceId] = createEmptyHostCache(host.deviceId);
  }
  const { nextLockedByDeviceId, shouldAutoRefreshSelected } = reconcileHostE2eeLocksFromPresence(store, devices, prevSelectedOnline);
  store.updateSnapshot({
    accountDevices: sortedAccountDevices,
    hostDevices: combinedHosts,
    hostWorkspaces: nextWorkspaces,
    hostE2eeLockedByDeviceId: nextLockedByDeviceId,
    ...(clearedSessions ? { standaloneSessions: clearedSessions } : {})
  });
  if (anyCameOnline && store.snapshot.authSession && store.snapshot.e2eeUnlocked && store.e2eePassphrase && !store.snapshot.syncInFlight) {
    void store.flushAndPullDeltasBestEffort();
  }
  if (shouldAutoRefreshSelected) {
    void store.refreshHostWorkspace(store.snapshot.selectedNodeId, { silent: true }).catch(() => undefined);
  }
}

export async function connectStoreLanHost(
  store: MobileStoreInternals,
  input: { host: string; port: number; token: string; name?: string; deviceId?: string; selectImmediately?: boolean }
): Promise<LanHostRecord> {
  try {
    const { record, projects } = await store.lanClient.probeHost(input);
    const nextLanHosts = [record, ...store.snapshot.lanHosts.filter((h) => h.deviceId !== record.deviceId)];
    const nextHostDevices = store.buildCombinedHostDevices(store.cloudRelayDevices, nextLanHosts);
    const existingCache = store.snapshot.hostWorkspaces[record.deviceId] ?? createEmptyHostCache(record.deviceId);
    store.recordLog('lan', 'info', `Connected LAN host ${record.name} (${record.host}:${record.port}, ${record.latencyMs ?? 0}ms)`);
    store.updateSnapshot({
      onboardingDismissed: true,
      lanHosts: nextLanHosts,
      hostDevices: nextHostDevices,
      hostWorkspaces: {
        ...store.snapshot.hostWorkspaces,
        [record.deviceId]: { ...existingCache, projects: projects.length > 0 ? projects : existingCache.projects }
      },
      lastUiError: undefined,
      lastBannerError: undefined
    });
    if (input.selectImmediately !== false) await store.selectNode(record.deviceId);
    return record;
  } catch (err) {
    const code = store.classifyErrorCode(err, 'ERR_LAN_UNREACHABLE');
    store.recordLog('lan', 'error', `Failed connecting LAN host ${input.host}:${input.port}`, err instanceof Error ? err.message : String(err));
    const hostLabel = input.name?.trim() || `${input.host}:${input.port}`;
    store.raiseUiError(code, { host: hostLabel, deviceName: hostLabel, address: `${input.host}:${input.port}` });
    throw err;
  }
}

export async function reconnectStoreLanHost(
  store: MobileStoreInternals,
  deviceId: string
): Promise<LanHostRecord> {
  const existing = store.snapshot.lanHosts.find((h) => h.deviceId === deviceId);
  if (!existing) {
    store.raiseUiError('ERR_LAN_UNREACHABLE', store.buildHostErrorParams(deviceId));
    throw new Error(`Unknown LAN host: ${deviceId}`);
  }
  return connectStoreLanHost(store, {
    host: existing.host,
    port: existing.port,
    token: existing.token,
    name: existing.name,
    deviceId: existing.deviceId,
    selectImmediately: store.snapshot.selectedNodeId === deviceId
  });
}

export function removeStoreLanHost(store: MobileStoreInternals, deviceId: string): void {
  store.closeLanSubscriptionsForDevice(deviceId);
  const nextLanHosts = store.snapshot.lanHosts.filter((h) => h.deviceId !== deviceId);
  const nextHostDevices = store.buildCombinedHostDevices(store.cloudRelayDevices, nextLanHosts);
  const nextSelected =
    store.snapshot.selectedNodeId === deviceId
      ? POCKET_DIRECT_NODE_ID
      : store.snapshot.selectedNodeId;

  store.updateSnapshot({
    lanHosts: nextLanHosts,
    hostDevices: nextHostDevices,
    selectedNodeId: nextSelected
  });
}

export { listStoreHostAcpAgents } from './host-acp-lifecycle';

export async function stopStoreAllSwarmOnHost(
  store: MobileStoreInternals,
  deviceId?: string,
  params?: { projectId?: string; coordinatorAgentId?: string }
): Promise<SwarmSessionSnapshot | null> {
  const startEpoch = store.authEpoch;
  const startUserId = store.snapshot.authSession?.user?.userId;
  const targetDevice = deviceId ?? store.snapshot.selectedNodeId;
  const cache = store.snapshot.hostWorkspaces[targetDevice];
  const projectId = params?.projectId ?? cache?.selectedProjectId;
  const coordinatorAgentId = params?.coordinatorAgentId ?? cache?.selectedAgentId;
  if (!projectId || !coordinatorAgentId) return null;

  const lan = store.getLanEndpoint(targetDevice);
  const swarm = lan
    ? await store.lanClient.stopAllSwarm(lan, { projectId, coordinatorAgentId })
    : await store.relayClient.stopAllSwarm(targetDevice, { projectId, coordinatorAgentId });
  if (
    store.authEpoch !== startEpoch ||
    (Boolean(startUserId) && store.snapshot.authSession?.user?.userId !== startUserId)
  ) {
    return null;
  }

  const latestCache = store.snapshot.hostWorkspaces[targetDevice];
  if (latestCache) {
    store.updateSnapshot({
      hostWorkspaces: {
        ...store.snapshot.hostWorkspaces,
        [targetDevice]: {
          ...latestCache,
          activeSwarmByAgent: {
            ...latestCache.activeSwarmByAgent,
            [coordinatorAgentId]: swarm
          }
        }
      }
    });
  }
  return swarm;
}

export async function getStoreHostWorkspaceGitDiff(
  store: MobileStoreInternals,
  deviceId?: string,
  params?: { projectId?: string; agentId?: string }
): Promise<WorkspaceGitDiffRpcResult> {
  const targetDevice = deviceId ?? store.snapshot.selectedNodeId;
  const cache = store.snapshot.hostWorkspaces[targetDevice];
  const projectId = params?.projectId ?? cache?.selectedProjectId;
  if (!projectId) {
    throw new Error('No active project selected on host');
  }
  const agentId = params?.agentId ?? cache?.selectedAgentId;
  const lan = store.getLanEndpoint(targetDevice);
  return lan
    ? store.lanClient.getWorkspaceGitDiff(lan, { projectId, ...(agentId ? { agentId } : {}) })
    : store.relayClient.getWorkspaceGitDiff(targetDevice, {
        projectId,
        ...(agentId ? { agentId } : {})
      });
}

export async function selectStoreNode(store: MobileStoreInternals, nodeId: string): Promise<void> {
  if (nodeId === POCKET_DIRECT_NODE_ID) {
    const targetKey = `${POCKET_DIRECT_NODE_ID}:${store.snapshot.activeStandaloneSessionId}`;
    store.updateSnapshot({
      selectedNodeId: POCKET_DIRECT_NODE_ID,
      unreadCountByTarget: store.clearUnreadForTargetKey(targetKey)
    });
    return;
  }

  const existingCache = store.snapshot.hostWorkspaces[nodeId] ?? createEmptyHostCache(nodeId);
  store.updateSnapshot({
    selectedNodeId: nodeId,
    hostWorkspaces: { ...store.snapshot.hostWorkspaces, [nodeId]: existingCache }
  });

  if (store.isHostReachable(nodeId)) {
    await refreshStoreHostWorkspace(store, nodeId);
  }
}

export async function refreshStoreHostWorkspace(
  store: MobileStoreInternals,
  deviceId: string,
  onRemoteEvent?: (sourceDeviceId: string, envelope: EventEnvelope) => void,
  options?: { silent?: boolean }
): Promise<void> {
  const startEpoch = store.authEpoch;
  const isStale = () => store.authEpoch !== startEpoch;
  try {
    const lan = store.getLanEndpoint(deviceId);
    const projects: ProjectWorkspace[] = lan
      ? await store.lanClient.listProjects(lan)
      : await store.relayClient.listProjects(deviceId);
    if (isStale()) return;
    const currentCache = store.snapshot.hostWorkspaces[deviceId] ?? createEmptyHostCache(deviceId);
    const selectedProjectId =
      currentCache.selectedProjectId &&
      projects.some((p) => p.projectId === currentCache.selectedProjectId)
        ? currentCache.selectedProjectId
        : projects[0]?.projectId;

    const agentsByProject = { ...currentCache.agentsByProject };
    let selectedAgentId = currentCache.selectedAgentId;

    if (projects.length > 0) {
      const settled = await Promise.allSettled(
        projects.map(async (proj) => {
          const list = lan
            ? await store.lanClient.listAgents(lan, proj.projectId)
            : await store.relayClient.listAgents(deviceId, proj.projectId);
          return { projectId: proj.projectId, agents: list };
        })
      );
      if (isStale()) return;
      for (const entry of settled) {
        if (entry.status === 'fulfilled') {
          agentsByProject[entry.value.projectId] = entry.value.agents;
        }
      }
    }

    if (selectedProjectId) {
      const agents = agentsByProject[selectedProjectId] ?? [];
      const activeAgents = agents.filter((a) => !a.archivedAt);
      if (!selectedAgentId || !activeAgents.some((a) => a.agentId === selectedAgentId)) {
        selectedAgentId = activeAgents[0]?.agentId ?? agents[0]?.agentId;
      }
    }

    store.updateSnapshot({
      hostWorkspaces: {
        ...store.snapshot.hostWorkspaces,
        [deviceId]: { ...currentCache, projects, agentsByProject, selectedProjectId, selectedAgentId }
      }
    });

    if (selectedProjectId && selectedAgentId) {
      await selectStoreRemoteAgent(store, deviceId, selectedProjectId, selectedAgentId, onRemoteEvent, options);
    }
  } catch (err) {
    if (options?.silent || isStale()) return;
    const code = store.classifyErrorCode(
      err,
      store.isLanNode(deviceId) ? 'ERR_LAN_UNREACHABLE' : 'ERR_RPC_FAILED'
    );
    store.raiseUiError(code, store.buildHostErrorParams(deviceId));
  }
}

export async function selectStoreRemoteAgent(
  store: MobileStoreInternals,
  deviceId: string,
  projectId: string,
  agentId: string,
  onRemoteEvent?: (sourceDeviceId: string, envelope: EventEnvelope) => void,
  options?: { silent?: boolean }
): Promise<void> {
  const startEpoch = store.authEpoch;
  const isStale = () => store.authEpoch !== startEpoch;
  const currentCache = store.snapshot.hostWorkspaces[deviceId] ?? createEmptyHostCache(deviceId);
  const targetKey = `host:${deviceId}:${projectId}:${agentId}`;

  store.updateSnapshot({
    selectedNodeId: deviceId,
    unreadCountByTarget: store.clearUnreadForTargetKey(targetKey),
    hostWorkspaces: {
      ...store.snapshot.hostWorkspaces,
      [deviceId]: { ...currentCache, selectedProjectId: projectId, selectedAgentId: agentId }
    }
  });

  if (!store.isHostReachable(deviceId)) return;

  try {
    const lan = store.getLanEndpoint(deviceId);
    const history = lan
      ? await store.lanClient.getSessionHistory(lan, { projectId, agentId, limit: 120 })
      : await store.relayClient.getSessionHistory(deviceId, { projectId, agentId, limit: 120 });
    if (isStale()) return;

    const pendingApprovals: PendingToolApproval[] = (history.pendingApprovals ?? []).map((pa) => ({
      ...pa,
      scopedKey: buildInteractionScopedKey(pa.projectId, pa.agentId, pa.runId, pa.callId),
      status: 'pending'
    }));

    const historyMsgs = (history.messages ?? []).map((m) => ({ ...m }));
    const { artifacts, diffs } = extractHistoryVisuals(projectId, agentId, historyMsgs);
    await store.ensureConversationLoaded(agentId);
    if (isStale()) return;
    const latestCache = store.snapshot.hostWorkspaces[deviceId] ?? createEmptyHostCache(deviceId);
    const activeAgent = (latestCache.agentsByProject[projectId] ?? []).find((a) => a.agentId === agentId);
    const mergedMessages = activeAgent
      ? mirrorHostAgentToUnifiedThread(store, {
          deviceId, projectId, agent: activeAgent, messages: historyMsgs,
          artifacts, diffs, activePlan: history.activePlan,
          selectAsActive: store.snapshot.selectedNodeId === deviceId
        })
      : historyMsgs;
    store.updateSnapshot({
      hostWorkspaces: {
        ...store.snapshot.hostWorkspaces,
        [deviceId]: {
          ...latestCache, selectedProjectId: projectId, selectedAgentId: agentId,
          messagesByAgent: { ...latestCache.messagesByAgent, [agentId]: mergedMessages },
          pendingApprovalsByAgent: { ...latestCache.pendingApprovalsByAgent, [agentId]: pendingApprovals },
          pendingChoicesByAgent: { ...latestCache.pendingChoicesByAgent, [agentId]: [...(history.pendingChoices ?? [])] },
          activePlanByAgent: { ...latestCache.activePlanByAgent, [agentId]: history.activePlan },
          artifactsByAgent: { ...latestCache.artifactsByAgent, [agentId]: artifacts },
          diffsByAgent: { ...latestCache.diffsByAgent, [agentId]: diffs }
        }
      }
    });

    if (lan && onRemoteEvent) {
      const subKey = `${deviceId}:${projectId}`;
      if (!store.lanSubscriptions.has(subKey)) {
        store.closeLanSubscriptionsForDevice(deviceId);
        const sub = store.lanClient.subscribeProjectEvents(
          lan,
          { projectId, lastSeenSeq: history.latestSeq ?? 0, clientId: store.snapshot.deviceId },
          (envelope) => onRemoteEvent(deviceId, envelope)
        );
        store.lanSubscriptions.set(subKey, sub);
      }
    }

    const swarmPromise = lan
      ? store.lanClient.getSwarmSession(lan, { projectId, agentId })
      : store.relayClient.getSwarmSession(deviceId, { projectId, agentId });
    void swarmPromise
      .then((swarm) => {
        if (!isStale()) attachFetchedSwarmToHostAgent(store, deviceId, agentId, swarm);
      })
      .catch(() => undefined);
  } catch (err) {
    if (options?.silent || isStale()) return;
    const code = store.classifyErrorCode(
      err,
      store.isLanNode(deviceId) ? 'ERR_LAN_UNREACHABLE' : 'ERR_RPC_FAILED'
    );
    store.raiseUiError(code, store.buildHostErrorParams(deviceId));
  }
}

export async function createStoreRemoteAgentOnHost(
  store: MobileStoreInternals,
  deviceId: string,
  params: AgentCreateRpcParams
): Promise<AgentInstanceSummary> {
  const startEpoch = store.authEpoch;
  const startUserId = store.snapshot.authSession?.user?.userId;
  const lan = store.getLanEndpoint(deviceId);
  const created = lan
    ? await store.lanClient.createAgent(lan, params)
    : await store.relayClient.createAgent(deviceId, params);
  if (
    store.authEpoch !== startEpoch ||
    (Boolean(startUserId) && store.snapshot.authSession?.user?.userId !== startUserId)
  ) {
    return created;
  }
  const cache = store.snapshot.hostWorkspaces[deviceId] ?? createEmptyHostCache(deviceId);
  const existingList = cache.agentsByProject[params.projectId] ?? [];
  store.updateSnapshot({
    selectedNodeId: deviceId,
    hostWorkspaces: {
      ...store.snapshot.hostWorkspaces,
      [deviceId]: {
        ...cache,
        selectedProjectId: params.projectId,
        selectedAgentId: created.agentId,
        agentsByProject: { ...cache.agentsByProject, [params.projectId]: [created, ...existingList] }
      }
    }
  });
  return created;
}
