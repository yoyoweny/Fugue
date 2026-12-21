import { getEngineDisplayName, isGenericEngineModelAlias } from '@fugue/client-core';
import { POCKET_DIRECT_NODE_ID, type MobileStore, type MobileStoreSnapshot } from '../core';
import { formatCompactModelShortName, type MobileStrings } from '../i18n/mobile-i18n';

export interface TopBarCenterViewModel {
  primaryTitle: string;
  showChevron: boolean;
  statusLineText: string | null;
  statusDotColorKey: 'emerald' | 'amber' | 'muted' | 'accent';
  shouldPulseDot: boolean;
  isUnconfigured: boolean;
  isPocket: boolean;
  isCurrentChatEmpty: boolean;
  hasBackgroundApproval: boolean;
}

export function resolveTopBarCenterViewModel(
  store: MobileStore,
  snapshot: MobileStoreSnapshot,
  t: MobileStrings
): TopBarCenterViewModel {
  const isPocket = snapshot.selectedNodeId === POCKET_DIRECT_NODE_ID;
  const activeStandalone = store.getActiveStandaloneSession();
  const targetHostId = !isPocket ? snapshot.selectedNodeId : activeStandalone?.boundHostId;
  const hostDevice = targetHostId
    ? snapshot.hostDevices.find((d) => d.deviceId === targetHostId)
    : undefined;
  const lanRecord = targetHostId
    ? snapshot.lanHosts.find((h) => h.deviceId === targetHostId)
    : undefined;
  const hostCache = !isPocket ? snapshot.hostWorkspaces[snapshot.selectedNodeId] : undefined;
  const activeProjectId = hostCache?.selectedProjectId;
  const activeAgentId = hostCache?.selectedAgentId;
  const activeRemoteAgent =
    activeProjectId && activeAgentId
      ? (hostCache?.agentsByProject[activeProjectId] ?? []).find((a) => a.agentId === activeAgentId)
      : undefined;

  const hasAnyDirectKey = Object.values(snapshot.directCredentials).some((c) => Boolean(c?.apiKey?.trim()));
  const hasAnyPairedHost = snapshot.hostDevices.length > 0 || snapshot.lanHosts.length > 0;
  const isUnconfigured = isPocket && !hasAnyDirectKey && !hasAnyPairedHost;
  const isRunning = store.isTargetRunning();
  const remoteGenerating = isPocket && store.isSessionGeneratingOnOtherDevice();

  const hasBackgroundApproval = Object.entries(snapshot.hostWorkspaces).some(([deviceId, cache]) =>
    Object.entries(cache.pendingApprovalsByAgent).some(([agentId, list]) => {
      if (list.length === 0) return false;
      const viewing = !isPocket && snapshot.selectedNodeId === deviceId && cache.selectedAgentId === agentId;
      return !viewing;
    })
  );
  const activeApprovalsCount =
    !isPocket && activeAgentId ? (hostCache?.pendingApprovalsByAgent[activeAgentId]?.length ?? 0) : 0;

  const isOnline = targetHostId
    ? lanRecord
      ? Boolean(lanRecord.online)
      : snapshot.relayState === 'connected' && Boolean(hostDevice?.online)
    : false;
  const isBoundFallbackPocket =
    (isPocket && Boolean(activeStandalone?.boundHostId)) || (!isPocket && !isOnline && hasAnyDirectKey);

  let primaryTitle = 'Fugue';
  let showChevron = !isUnconfigured;
  let statusLineText: string | null = null;
  let statusDotColorKey: TopBarCenterViewModel['statusDotColorKey'] = 'emerald';
  let shouldPulseDot = false;

  const activeDirectSpec =
    snapshot.directModels.find((m) => m.modelId === activeStandalone?.modelId) ??
    snapshot.directModels.find((m) => Boolean(snapshot.directCredentials[m.slotId]?.apiKey?.trim())) ??
    snapshot.directModels[0];
  const directDisplayTitle =
    formatCompactModelShortName(activeDirectSpec?.displayName?.trim() || activeStandalone?.modelId || 'DeepSeek R1');

  if (isUnconfigured) {
    primaryTitle = 'Fugue';
    showChevron = false;
  } else if (!isPocket && isOnline) {
    const engineType = activeRemoteAgent?.engineType ?? 'native';
    const rawModelId = activeRemoteAgent?.modelId;
    if (engineType === 'native') {
      const matched = snapshot.directModels.find((m) => m.modelId === rawModelId);
      primaryTitle = formatCompactModelShortName(matched?.displayName?.trim() || rawModelId || 'Fugue Native');
    } else {
      const engineName = getEngineDisplayName(engineType);
      const compactModel =
        rawModelId && !isGenericEngineModelAlias(engineType, rawModelId)
          ? formatCompactModelShortName(rawModelId)
          : '';
      primaryTitle = compactModel ? `${engineName} · ${compactModel}` : engineName;
    }

    const hostName =
      hostDevice?.name ??
      lanRecord?.name ??
      snapshot.accountDevices.find((d) => d.deviceId === targetHostId)?.name ??
      snapshot.selectedNodeId;
    if (activeApprovalsCount > 0 || activeRemoteAgent?.lifecycleState === 'AWAITING_APPROVAL') {
      statusDotColorKey = 'amber';
      statusLineText = t.topBarStatusAwaitingApproval;
      shouldPulseDot = true;
    } else if (isRunning) {
      statusDotColorKey = 'emerald';
      statusLineText = t.topBarStatusGenerating;
      shouldPulseDot = true;
    } else {
      statusDotColorKey = 'emerald';
      statusLineText = hostName;
    }
  } else if (isBoundFallbackPocket) {
    primaryTitle = directDisplayTitle;
    const isReconnecting = !isPocket && !lanRecord && (snapshot.relayState === 'connecting' || snapshot.relayState === 'reconnecting');
    if (remoteGenerating) {
      statusDotColorKey = 'accent';
      statusLineText = t.remoteDeviceGenerating;
      shouldPulseDot = true;
    } else if (isRunning) {
      statusDotColorKey = 'emerald';
      statusLineText = t.topBarStatusGenerating;
      shouldPulseDot = true;
    } else if (isReconnecting) {
      statusDotColorKey = 'amber';
      statusLineText = t.topBarStatusReconnecting;
      shouldPulseDot = true;
    } else {
      statusDotColorKey = 'muted';
      statusLineText = t.pocketDirect;
    }
  } else if (!isPocket) {
    const engineType = activeRemoteAgent?.engineType ?? 'native';
    const rawModelId = activeRemoteAgent?.modelId;
    if (engineType === 'native') {
      const matched = snapshot.directModels.find((m) => m.modelId === rawModelId);
      primaryTitle = formatCompactModelShortName(matched?.displayName?.trim() || rawModelId || 'Fugue Native');
    } else {
      const engineName = getEngineDisplayName(engineType);
      const compactModel =
        rawModelId && !isGenericEngineModelAlias(engineType, rawModelId)
          ? formatCompactModelShortName(rawModelId)
          : '';
      primaryTitle = compactModel ? `${engineName} · ${compactModel}` : engineName;
    }
    const isReconnecting = !lanRecord && (snapshot.relayState === 'connecting' || snapshot.relayState === 'reconnecting');
    statusDotColorKey = isReconnecting ? 'amber' : 'muted';
    statusLineText = isReconnecting ? t.topBarStatusReconnecting : t.topBarStatusOffline;
    shouldPulseDot = isReconnecting;
  } else {
    primaryTitle = directDisplayTitle;
    if (remoteGenerating) {
      statusDotColorKey = 'accent';
      statusLineText = t.remoteDeviceGenerating;
      shouldPulseDot = true;
    } else if (isRunning) {
      statusDotColorKey = 'emerald';
      statusLineText = t.topBarStatusGenerating;
      shouldPulseDot = true;
    }
  }

  const hostMsgs = !isPocket && activeAgentId ? (hostCache?.messagesByAgent[activeAgentId] ?? []) : [];
  const activeMessageCount = hostMsgs.length > 0 ? hostMsgs.length : (activeStandalone?.messages.length ?? 0);

  return {
    primaryTitle,
    showChevron,
    statusLineText,
    statusDotColorKey,
    shouldPulseDot,
    isUnconfigured,
    isPocket,
    isCurrentChatEmpty: activeMessageCount === 0,
    hasBackgroundApproval
  };
}
