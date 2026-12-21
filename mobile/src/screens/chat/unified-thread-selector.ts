import type { MessageOriginEngineType } from '@fugue/protocol';
import { POCKET_DIRECT_NODE_ID, type MobileStore, type MobileStoreSnapshot } from '../../core';

export function resolveUnifiedChatStageState(store: MobileStore, snapshot: MobileStoreSnapshot) {
  const isPocket = snapshot.selectedNodeId === POCKET_DIRECT_NODE_ID;
  const activeStandalone = store.getActiveStandaloneSession();

  const hostCache = !isPocket ? snapshot.hostWorkspaces[snapshot.selectedNodeId] : undefined;
  const activeLanHost = !isPocket
    ? snapshot.lanHosts.find((h) => h.deviceId === snapshot.selectedNodeId)
    : undefined;
  const activeHostDevice = !isPocket
    ? snapshot.hostDevices.find((d) => d.deviceId === snapshot.selectedNodeId)
    : undefined;

  const activeProjectId = hostCache?.selectedProjectId;
  const activeAgentId = hostCache?.selectedAgentId;
  const activeHostAgent =
    activeProjectId && activeAgentId
      ? (hostCache?.agentsByProject[activeProjectId] ?? []).find((a) => a.agentId === activeAgentId)
      : undefined;

  const selectedHostOffline = !isPocket && !store.isHostReachable(snapshot.selectedNodeId);

  const boundHostId = activeStandalone?.boundHostId;
  const boundHostDevice = boundHostId
    ? snapshot.hostDevices.find((d) => d.deviceId === boundHostId)
    : undefined;
  const boundLanHost = boundHostId
    ? snapshot.lanHosts.find((h) => h.deviceId === boundHostId)
    : undefined;
  const boundHostReachable = boundHostId ? store.isHostReachable(boundHostId) : false;

  const matchingStandalone = !isPocket && activeAgentId && activeStandalone?.sessionId === activeAgentId
    ? activeStandalone
    : undefined;

  const hostMsgs = !isPocket && activeAgentId ? (hostCache?.messagesByAgent[activeAgentId] ?? []) : [];
  const messages = isPocket
    ? (activeStandalone?.messages ?? [])
    : hostMsgs.length > 0
      ? hostMsgs
      : (matchingStandalone?.messages ?? []);

  const hostArtifacts = !isPocket && activeAgentId ? (hostCache?.artifactsByAgent[activeAgentId] ?? []) : [];
  const artifacts = isPocket
    ? (activeStandalone?.artifacts ?? [])
    : hostArtifacts.length > 0
      ? hostArtifacts
      : (matchingStandalone?.artifacts ?? []);

  const hostDiffs = !isPocket && activeAgentId ? (hostCache?.diffsByAgent[activeAgentId] ?? []) : [];
  const diffs = isPocket
    ? (activeStandalone?.diffs ?? [])
    : hostDiffs.length > 0
      ? hostDiffs
      : (matchingStandalone?.diffs ?? []);

  const activePlan = isPocket
    ? activeStandalone?.activePlan
    : (activeAgentId ? hostCache?.activePlanByAgent[activeAgentId] : undefined) ??
      matchingStandalone?.activePlan;

  const activeSwarm =
    !isPocket && activeAgentId ? hostCache?.activeSwarmByAgent[activeAgentId] : undefined;

  const hasAnyDirectKey = Object.values(snapshot.directCredentials).some((c) => Boolean(c?.apiKey?.trim()));
  const isOfflinePocketFallback =
    (selectedHostOffline && hasAnyDirectKey) ||
    Boolean(isPocket && boundHostId && !boundHostReachable);

  const defaultEngineType: MessageOriginEngineType = isPocket
    ? 'direct'
    : selectedHostOffline && hasAnyDirectKey
      ? 'direct'
      : (activeHostAgent?.engineType ?? matchingStandalone?.engineType ?? 'native');

  const targetDeviceId = !isPocket ? snapshot.selectedNodeId : boundHostId;
  const accountDeviceName = targetDeviceId
    ? snapshot.accountDevices.find((d) => d.deviceId === targetDeviceId)?.name
    : undefined;
  const hostDisplayName =
    activeHostDevice?.name ??
    activeLanHost?.name ??
    boundHostDevice?.name ??
    boundLanHost?.name ??
    accountDeviceName ??
    '';

  return {
    isPocket,
    activeStandalone,
    hostCache,
    activeLanHost,
    activeHostDevice,
    activeProjectId,
    activeAgentId,
    activeHostAgent,
    isHostOfflineOrReconnecting: selectedHostOffline,
    isOfflinePocketFallback,
    hostDisplayName,
    messages,
    artifacts,
    diffs,
    activePlan,
    activeSwarm,
    defaultEngineType
  };
}
