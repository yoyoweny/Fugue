import { useEffect, useMemo, useRef, useState } from 'react';
import {
  FlatList,
  LayoutAnimation,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  Share
} from 'react-native';
import {
  formatEngineBadgeLabel,
  POCKET_DIRECT_NODE_ID,
  type ChatImageAttachment,
  type MobileArtifactItem,
  type MobileChatMessage,
  type MobileDiffEntry,
  type MobileStore,
  type MobileStoreSnapshot,
  type PersistedToolStep
} from '../../core';
import { formatCompactModelShortName } from '../../i18n/mobile-i18n';
import {
  copyTextToClipboard,
  triggerLightImpactHaptic,
  triggerSelectionHaptic
} from '../../utils/native-bridge';
import {
  resolveTurnDiffs as buildTurnDiffs,
  selectOnlineHosts,
  stripMarkdownToPlainText
} from './chat-helpers';
import { useForegroundReconnect } from './useForegroundReconnect';

export interface UseChatStageControllerParams {
  store: MobileStore;
  snapshot: MobileStoreSnapshot;
  swarmSheetRequest?: { seq: number; tab: 'swarm' | 'diff' } | null;
  scrollToBottomRequestSeq?: number;
  onScrollElevatedChange?: (elevated: boolean) => void;
}

/**
 * State, derived chat stage projections, scroll/animation tracking, and handlers for MobileChatScreen.
 */
export function useChatStageController({
  store,
  snapshot,
  swarmSheetRequest,
  scrollToBottomRequestSeq,
  onScrollElevatedChange
}: UseChatStageControllerParams) {
  useForegroundReconnect(store);

  const listRef = useRef<FlatList<MobileChatMessage>>(null);
  const scrollElevatedRef = useRef(false);
  const nearBottomRef = useRef(true);
  const scrollPillVisibleRef = useRef(false);
  const handledScrollReqSeqRef = useRef<number | undefined>(scrollToBottomRequestSeq);
  const handledSwarmReqSeqRef = useRef<number | undefined>(swarmSheetRequest?.seq);
  const prevLiveThinkingByIdRef = useRef<Record<string, boolean>>({});
  const prevToolsRunningByIdRef = useRef<Record<string, boolean>>({});
  const frozenThinkingMsRef = useRef<Record<string, number>>({});
  const lastLiveThinkingMsRef = useRef<Record<string, number>>({});
  const shareCopyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [liveNowMs, setLiveNowMs] = useState<number>(() => Date.now());
  const [showScrollToBottomPill, setShowScrollToBottomPill] = useState(false);
  const [shareSheetMessage, setShareSheetMessage] = useState<MobileChatMessage | null>(null);
  const [shareCopiedKind, setShareCopiedKind] = useState<'plain' | 'markdown' | null>(null);
  const [activeArtifact, setActiveArtifact] = useState<MobileArtifactItem | null>(null);
  const [selectedToolStep, setSelectedToolStep] = useState<PersistedToolStep | null>(null);
  const [swarmSheetOpen, setSwarmSheetOpen] = useState(false);
  const [diffSheetState, setDiffSheetState] = useState<{
    open: boolean;
    diffs: MobileDiffEntry[];
    initialDiffId: string | null;
  }>({ open: false, diffs: [], initialDiffId: null });
  const [fullscreenImage, setFullscreenImage] = useState<ChatImageAttachment | null>(null);

  useEffect(() => {
    return () => {
      if (shareCopyTimerRef.current) clearTimeout(shareCopyTimerRef.current);
    };
  }, []);

  const isPocket = snapshot.selectedNodeId === POCKET_DIRECT_NODE_ID;
  const activeStandalone = store.getActiveStandaloneSession();
  const activeDirectModel =
    snapshot.directModels.find((m) => m.modelId === activeStandalone?.modelId) ??
    snapshot.directModels.find((m) => m.enabled) ??
    snapshot.directModels[0];

  const hostCache = !isPocket ? snapshot.hostWorkspaces[snapshot.selectedNodeId] : undefined;
  const activeLanHost = !isPocket
    ? snapshot.lanHosts.find((h) => h.deviceId === snapshot.selectedNodeId)
    : undefined;
  const activeHostDevice = !isPocket
    ? snapshot.hostDevices.find((d) => d.deviceId === snapshot.selectedNodeId)
    : undefined;
  const hostDisplayName =
    activeHostDevice?.name ?? activeLanHost?.name ?? snapshot.selectedNodeId;

  const activeProjectId = hostCache?.selectedProjectId;
  const activeAgentId = hostCache?.selectedAgentId;
  const activeHostAgent =
    activeProjectId && activeAgentId
      ? (hostCache?.agentsByProject[activeProjectId] ?? []).find((a) => a.agentId === activeAgentId)
      : undefined;

  const activeHostEngineLabel = useMemo(() => {
    if (activeHostAgent) return formatEngineBadgeLabel(activeHostAgent.engineType);
    const availableEngine =
      activeHostDevice?.engines.find((e) => e.available)?.engineType ??
      activeLanHost?.engines.find((e) => e.available)?.engineType;
    return availableEngine ? formatEngineBadgeLabel(availableEngine) : 'Fugue Native';
  }, [activeHostAgent, activeHostDevice, activeLanHost]);

  const isHostOfflineOrReconnecting = useMemo(() => {
    if (isPocket) return false;
    if (activeLanHost) return !activeLanHost.online;
    if (snapshot.relayState === 'reconnecting' || snapshot.relayState !== 'connected') return true;
    return activeHostDevice !== undefined && !activeHostDevice.online;
  }, [isPocket, activeLanHost, snapshot.relayState, activeHostDevice]);

  const messages: MobileChatMessage[] = isPocket
    ? activeStandalone?.messages ?? []
    : activeAgentId
      ? hostCache?.messagesByAgent[activeAgentId] ?? []
      : [];

  const artifacts: MobileArtifactItem[] = isPocket
    ? activeStandalone?.artifacts ?? []
    : activeAgentId
      ? hostCache?.artifactsByAgent[activeAgentId] ?? []
      : [];

  const artifactsByMessage = useMemo(() => {
    const map = new Map<string, MobileArtifactItem[]>();
    for (const art of artifacts) {
      const list = map.get(art.messageId) ?? [];
      list.push(art);
      map.set(art.messageId, list);
    }
    return map;
  }, [artifacts]);

  const activePlan = !isPocket && activeAgentId ? hostCache?.activePlanByAgent[activeAgentId] : undefined;
  const activeSwarm = !isPocket && activeAgentId ? hostCache?.activeSwarmByAgent[activeAgentId] : undefined;
  const activeDiffs = useMemo(
    () => (!isPocket && activeAgentId ? hostCache?.diffsByAgent[activeAgentId] ?? [] : []),
    [isPocket, activeAgentId, hostCache]
  );
  const diffByIdMap = useMemo(() => {
    const map = new Map<string, MobileDiffEntry>();
    for (const d of activeDiffs) map.set(d.id, d);
    return map;
  }, [activeDiffs]);

  const isRunning = isPocket
    ? snapshot.activeDirectStreaming
    : activeHostAgent?.lifecycleState === 'WORKING' ||
      activeHostAgent?.lifecycleState === 'AWAITING_APPROVAL' ||
      messages.some((m) => Boolean(m.streaming));

  const hasActiveLiveThinking = useMemo(
    () =>
      messages.some(
        (m) =>
          m.role === 'assistant' &&
          Boolean(m.streaming && m.thinking && !m.text && !(m.toolSteps?.length))
      ),
    [messages]
  );

  useEffect(() => {
    if (!isRunning || !hasActiveLiveThinking) return undefined;
    setLiveNowMs(Date.now());
    const interval = setInterval(() => setLiveNowMs(Date.now()), 200);
    return () => clearInterval(interval);
  }, [isRunning, hasActiveLiveThinking]);

  useEffect(() => {
    if (messages.length === 0) {
      if (scrollElevatedRef.current) {
        scrollElevatedRef.current = false;
        onScrollElevatedChange?.(false);
      }
      if (scrollPillVisibleRef.current) {
        scrollPillVisibleRef.current = false;
        setShowScrollToBottomPill(false);
      }
    }
  }, [messages.length, onScrollElevatedChange]);

  useEffect(() => {
    if (
      scrollToBottomRequestSeq !== undefined &&
      scrollToBottomRequestSeq !== handledScrollReqSeqRef.current
    ) {
      handledScrollReqSeqRef.current = scrollToBottomRequestSeq;
      if (messages.length > 0) listRef.current?.scrollToEnd({ animated: true });
    }
  }, [scrollToBottomRequestSeq, messages.length]);

  useEffect(() => {
    if (swarmSheetRequest && swarmSheetRequest.seq !== handledSwarmReqSeqRef.current) {
      handledSwarmReqSeqRef.current = swarmSheetRequest.seq;
      if (swarmSheetRequest.tab === 'diff') {
        setDiffSheetState({
          open: true,
          diffs: activeDiffs,
          initialDiffId: activeDiffs[0]?.id ?? null
        });
      } else {
        setSwarmSheetOpen(true);
      }
    }
  }, [swarmSheetRequest, activeDiffs]);

  useEffect(() => {
    let shouldAnimate = false;
    const nextThinkingState: Record<string, boolean> = {};
    const nextToolState: Record<string, boolean> = {};
    const now = Date.now();
    for (const msg of messages) {
      if (msg.role !== 'assistant') continue;
      const hasProseOrToolsOrDone = Boolean(msg.text) || Boolean(msg.toolSteps?.length) || !msg.streaming;
      const liveThinking = Boolean(msg.thinking && !hasProseOrToolsOrDone);
      const toolsRunning = Boolean(msg.toolSteps?.some((step) => step.status === 'running'));
      if (msg.thinking) {
        if (msg.thinkingDurationMs !== undefined && msg.thinkingDurationMs > 0) {
          frozenThinkingMsRef.current[msg.id] = msg.thinkingDurationMs;
        } else if (liveThinking && msg.startedAt !== undefined) {
          lastLiveThinkingMsRef.current[msg.id] = Math.max(100, now - msg.startedAt);
        } else if (frozenThinkingMsRef.current[msg.id] === undefined) {
          const frozen =
            lastLiveThinkingMsRef.current[msg.id] ??
            (msg.startedAt !== undefined ? Math.max(100, (msg.completedAt ?? now) - msg.startedAt) : undefined);
          if (frozen !== undefined) frozenThinkingMsRef.current[msg.id] = frozen;
        }
      }
      if (prevLiveThinkingByIdRef.current[msg.id] === true && !liveThinking) shouldAnimate = true;
      if (prevToolsRunningByIdRef.current[msg.id] === true && !toolsRunning) shouldAnimate = true;
      nextThinkingState[msg.id] = liveThinking;
      nextToolState[msg.id] = toolsRunning;
    }
    prevLiveThinkingByIdRef.current = nextThinkingState;
    prevToolsRunningByIdRef.current = nextToolState;
    if (shouldAnimate) LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut);
  }, [messages]);

  const hasAnyDirectKey = useMemo(
    () => Object.values(snapshot.directCredentials).some((cred) => Boolean(cred?.apiKey?.trim())),
    [snapshot.directCredentials]
  );
  const isUnconfiguredEmpty =
    isPocket && !hasAnyDirectKey && snapshot.hostDevices.length === 0 && snapshot.lanHosts.length === 0;
  const activeHostProject = useMemo(
    () => (!isPocket && hostCache && activeProjectId ? hostCache.projects.find((p) => p.projectId === activeProjectId) : undefined),
    [isPocket, hostCache, activeProjectId]
  );
  const onlineHosts = useMemo(() => selectOnlineHosts(snapshot), [snapshot]);

  const { latestAssistantId, swarmOwnerMessageId } = useMemo(() => {
    let lastAsstId: string | null = null;
    let explicitSwarmTurnId: string | null = null;
    for (let i = 0; i < messages.length; i += 1) {
      const m = messages[i];
      if (!m || m.role !== 'assistant') continue;
      lastAsstId = m.id;
      const prevMsg = i > 0 ? messages[i - 1] : undefined;
      if (
        (prevMsg?.role === 'user' && /^\/swarm(?:\s+|$)/i.test(prevMsg.text.trim())) ||
        Boolean(m.toolSteps?.some((s) => s.toolName.toLowerCase().includes('swarm')))
      ) {
        explicitSwarmTurnId = m.id;
      }
    }
    return {
      latestAssistantId: lastAsstId,
      swarmOwnerMessageId: activeSwarm ? explicitSwarmTurnId ?? lastAsstId : null
    };
  }, [messages, activeSwarm]);

  const resolveTurnModelShortLabel = (item: MobileChatMessage): string => {
    if (item.modelId) {
      const found = snapshot.directModels.find((m) => m.modelId === item.modelId);
      return formatCompactModelShortName(found?.displayName ?? item.modelId);
    }
    return isPocket
      ? formatCompactModelShortName(activeDirectModel?.displayName ?? 'DeepSeek R1')
      : activeHostEngineLabel;
  };

  const findPrecedingUserPrompt = (assistantIndex: number): MobileChatMessage | null => {
    for (let i = assistantIndex - 1; i >= 0; i -= 1) {
      const candidate = messages[i];
      if (candidate?.role === 'user' && candidate.text.trim()) return candidate;
    }
    return null;
  };

  const handleRetryAfterError = () => {
    triggerLightImpactHaptic(snapshot.hapticsEnabled);
    store.clearUiError();
    const draft = store.getActiveDraft().trim();
    if (draft) {
      void store.sendPrompt(draft).catch(() => undefined);
      return;
    }
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      const m = messages[i];
      if (m?.role === 'user' && m.text.trim()) {
        void store
          .sendPrompt(m.text, {
            ...(m.attachments ? { attachments: m.attachments } : {}),
            ...(m.fileAttachments ? { fileAttachments: m.fileAttachments } : {})
          })
          .catch(() => undefined);
        return;
      }
    }
  };

  const handleShareSheetAction = (action: 'plain' | 'markdown' | 'system') => {
    if (!shareSheetMessage) return;
    triggerSelectionHaptic(snapshot.hapticsEnabled);
    if (action === 'system') {
      const content = shareSheetMessage.text;
      setShareSheetMessage(null);
      void Share.share({ message: content }).catch(() => undefined);
      return;
    }
    const payload = action === 'plain' ? stripMarkdownToPlainText(shareSheetMessage.text) : shareSheetMessage.text;
    void copyTextToClipboard(payload).then((ok) => {
      if (!ok) return;
      setShareCopiedKind(action);
      if (shareCopyTimerRef.current) clearTimeout(shareCopyTimerRef.current);
      shareCopyTimerRef.current = setTimeout(() => {
        setShareCopiedKind(null);
        setShareSheetMessage(null);
      }, 450);
    });
  };

  const handleFlatListScroll = (e: NativeSyntheticEvent<NativeScrollEvent>) => {
    const { contentOffset, contentSize, layoutMeasurement } = e.nativeEvent;
    const elevated = contentOffset.y > 4;
    if (elevated !== scrollElevatedRef.current) {
      scrollElevatedRef.current = elevated;
      onScrollElevatedChange?.(elevated);
    }
    const distanceFromBottom = contentSize.height - (contentOffset.y + layoutMeasurement.height);
    nearBottomRef.current = distanceFromBottom <= 96;
    const nextShowPill = distanceFromBottom > 180;
    if (nextShowPill !== scrollPillVisibleRef.current) {
      scrollPillVisibleRef.current = nextShowPill;
      setShowScrollToBottomPill(nextShowPill);
    }
  };

  return {
    listRef,
    nearBottomRef,
    frozenThinkingMsMap: frozenThinkingMsRef.current,
    liveNowMs,
    showScrollToBottomPill,
    shareSheetMessage,
    setShareSheetMessage,
    shareCopiedKind,
    setShareCopiedKind,
    activeArtifact,
    setActiveArtifact,
    selectedToolStep,
    setSelectedToolStep,
    swarmSheetOpen,
    setSwarmSheetOpen,
    diffSheetState,
    setDiffSheetState,
    fullscreenImage,
    setFullscreenImage,
    isPocket,
    hostDisplayName,
    isHostOfflineOrReconnecting,
    messages,
    artifactsByMessage,
    activePlan,
    activeSwarm,
    isRunning,
    hasAnyDirectKey,
    isUnconfiguredEmpty,
    activeHostProjectName: activeHostProject?.name,
    onlineHosts,
    latestAssistantId,
    swarmOwnerMessageId,
    isOtherDeviceGenerating: Boolean(
      isPocket && activeStandalone && snapshot.remoteGeneratingBySessionId[activeStandalone.sessionId]
    ),
    resolveTurnDiffs: (item: MobileChatMessage) => buildTurnDiffs(item, diffByIdMap),
    resolveTurnModelShortLabel,
    findPrecedingUserPrompt,
    handleRetryAfterError,
    handleShareSheetAction,
    handleFlatListScroll
  };
}
