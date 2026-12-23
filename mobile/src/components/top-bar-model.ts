import { getEngineDisplayName, isGenericEngineModelAlias } from '@fugue/client-core';
import type { AgentEngineType, MessageOriginEngineType } from '@fugue/protocol';
import { POCKET_DIRECT_NODE_ID, type MobileStore, type MobileStoreSnapshot } from '../core';
import {
  formatCompactModelShortName,
  type MobileStrings,
  type ResolvedMobileLocale
} from '../i18n/mobile-i18n';

export interface TopBarCenterViewModel {
  primaryTitle: string;
  conversationTitle: string | null;
  activeEngineType: MessageOriginEngineType | AgentEngineType;
  showChevron: boolean;
  statusLineText: string | null;
  statusDotColorKey: 'emerald' | 'amber' | 'muted' | 'accent';
  shouldPulseDot: boolean;
  isUnconfigured: boolean;
  isPocket: boolean;
  isCurrentChatEmpty: boolean;
  hasBackgroundApproval: boolean;
}

export interface TopBarActionVisibility {
  showMobileDrawerButton: boolean;
  showLeftSidebarToggle: boolean;
  showLeftNewChatButton: boolean;
  showRightNewChatButton: boolean;
  showRightWorkbenchToggle: boolean;
}

/**
 * Enforces strict single-instance NewChatIcon deduplication between LeftDrawer and TopBar:
 * - Phone (`!isSplitView`): Left shows mobile DrawerMenuIcon, Right shows NewChatIcon.
 * - iPad / Mac (`isSplitView`): Left shows PanelLeftIcon (+ NewChatIcon ONLY when left rail collapsed);
 *   Right shows ONLY PanelRightIcon workbench toggle (ZERO NewChatIcon on Right slot).
 */
export function resolveTopBarActionVisibility(params: {
  isSplitView: boolean;
  leftSidebarOpen: boolean;
}): TopBarActionVisibility {
  const { isSplitView, leftSidebarOpen } = params;
  return {
    showMobileDrawerButton: !isSplitView,
    showLeftSidebarToggle: isSplitView,
    showLeftNewChatButton: isSplitView && !leftSidebarOpen,
    showRightNewChatButton: !isSplitView,
    showRightWorkbenchToggle: isSplitView
  };
}

function shortModelForTopBar(raw: string): string {
  const lower = raw.trim().toLowerCase();
  if (lower === 'gemini-2.5-pro' || lower === 'gemini 2.5 pro') return '2.5 Pro';
  if (lower === 'gemini-2.5-flash' || lower === 'gemini 2.5 flash') return '2.5 Flash';
  if (lower === 'deepseek-reasoner' || lower === 'deepseek r1') return 'R1';
  if (lower === 'deepseek-chat' || lower === 'deepseek v3.2') return 'V3.2';
  return formatCompactModelShortName(raw);
}

export function formatTopBarEngineModelTitle(
  engineType: MessageOriginEngineType | AgentEngineType,
  rawModelId: string | undefined,
  locale: ResolvedMobileLocale,
  fallbackDisplayName?: string
): string {
  const zh = locale === 'zh-CN';
  const engineName =
    engineType === 'direct'
      ? zh ? '随身直连' : 'Pocket Direct'
      : engineType === 'native'
        ? zh ? '电脑直连' : 'Fugue Native'
        : engineType === 'acp:gemini'
          ? 'Gemini'
          : getEngineDisplayName(engineType).replace(/\s+CLI$/i, '');
  const rawModel = rawModelId?.trim() || fallbackDisplayName?.trim();
  if (engineType === 'direct' || engineType === 'native') {
    const short = shortModelForTopBar(rawModel || 'deepseek-reasoner');
    return `${engineName} · ${short}`;
  }
  const compactModel =
    rawModel && !isGenericEngineModelAlias(engineType, rawModel)
      ? shortModelForTopBar(rawModel)
      : '';
  return compactModel ? `${engineName} · ${compactModel}` : engineName;
}

export function resolveTopBarCenterViewModel(
  store: MobileStore,
  snapshot: MobileStoreSnapshot,
  t: MobileStrings,
  locale?: ResolvedMobileLocale
): TopBarCenterViewModel {
  const resolvedLocale: ResolvedMobileLocale =
    locale ?? (t.pocketDirect === '通用对话' ? 'zh-CN' : store.resolveEffectiveLocale());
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
  let activeEngineType: MessageOriginEngineType | AgentEngineType = 'direct';
  let showChevron = !isUnconfigured;
  let statusLineText: string | null = null;
  let statusDotColorKey: TopBarCenterViewModel['statusDotColorKey'] = 'emerald';
  let shouldPulseDot = false;

  const activeDirectSpec =
    snapshot.directModels.find((m) => m.modelId === activeStandalone?.modelId) ??
    snapshot.directModels.find((m) => Boolean(snapshot.directCredentials[m.slotId]?.apiKey?.trim())) ??
    snapshot.directModels[0];
  const directDisplayTitle = formatTopBarEngineModelTitle(
    'direct',
    activeStandalone?.modelId,
    resolvedLocale,
    activeDirectSpec?.displayName
  );

  if (isUnconfigured) {
    primaryTitle = 'Fugue';
    activeEngineType = 'direct';
    showChevron = false;
  } else if (!isPocket && isOnline) {
    const engineType = activeRemoteAgent?.engineType ?? 'native';
    activeEngineType = engineType;
    const rawModelId = activeRemoteAgent?.modelId;
    const matchedDirect = engineType === 'native' ? snapshot.directModels.find((m) => m.modelId === rawModelId) : undefined;
    primaryTitle = formatTopBarEngineModelTitle(
      engineType,
      rawModelId,
      resolvedLocale,
      matchedDirect?.displayName
    );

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
    activeEngineType = 'direct';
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
    activeEngineType = engineType;
    const rawModelId = activeRemoteAgent?.modelId;
    const matchedDirect = engineType === 'native' ? snapshot.directModels.find((m) => m.modelId === rawModelId) : undefined;
    primaryTitle = formatTopBarEngineModelTitle(
      engineType,
      rawModelId,
      resolvedLocale,
      matchedDirect?.displayName
    );
    const isReconnecting = !lanRecord && (snapshot.relayState === 'connecting' || snapshot.relayState === 'reconnecting');
    statusDotColorKey = isReconnecting ? 'amber' : 'muted';
    statusLineText = isReconnecting ? t.topBarStatusReconnecting : t.topBarStatusOffline;
    shouldPulseDot = isReconnecting;
  } else {
    let lastAssistantOrigin: MessageOriginEngineType | undefined;
    for (let i = (activeStandalone?.messages.length ?? 0) - 1; i >= 0; i -= 1) {
      const m = activeStandalone?.messages[i];
      if (m?.role === 'assistant' && m.originEngineType) {
        lastAssistantOrigin = m.originEngineType;
        break;
      }
    }
    const standaloneEngine: MessageOriginEngineType =
      lastAssistantOrigin ?? activeStandalone?.engineType ?? 'direct';
    activeEngineType = standaloneEngine;
    primaryTitle = formatTopBarEngineModelTitle(
      standaloneEngine,
      activeStandalone?.modelId,
      resolvedLocale,
      activeDirectSpec?.displayName
    );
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

  const rawConversationTitle = !isPocket
    ? activeRemoteAgent?.displayName?.trim()
    : activeStandalone?.title?.trim();
  const isDefaultUntitled =
    !rawConversationTitle ||
    rawConversationTitle === 'New Conversation' ||
    rawConversationTitle === 'New session' ||
    rawConversationTitle === '新对话' ||
    rawConversationTitle === t.newSession;
  const conversationTitle = isDefaultUntitled ? null : rawConversationTitle;

  return {
    primaryTitle,
    conversationTitle,
    activeEngineType,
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
