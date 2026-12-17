import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  FlatList,
  Image,
  LayoutAnimation,
  Modal,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  Pressable,
  Share,
  StyleSheet,
  Text,
  View
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { DiffViewerSheet } from '../components/DiffViewerSheet';
import { MobileArtifactModal } from '../components/MobileArtifactModal';
import {
  CanvasSparkleIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CloseIcon,
  CopyIcon,
  FileDocIcon,
  FolderIcon,
  FugueMark,
  GitDiffIcon,
  LaptopHostIcon,
  PlatformDeviceIcon,
  RefreshIcon,
  ShareIcon,
  ShieldAlertIcon,
  SparkleEngineIcon,
  SwarmNodesIcon
} from '../components/MobileIcons';
import { MobileSwarmSheet } from '../components/MobileSwarmSheet';
import { RichMarkdown } from '../components/RichMarkdown';
import { ToolDetailSheet } from '../components/ToolDetailSheet';
import {
  formatEngineBadgeLabel,
  POCKET_DIRECT_NODE_ID,
  summarizeDiffCounts,
  type ChatImageAttachment,
  type DirectVendorSlotId,
  type MobileArtifactItem,
  type MobileChatMessage,
  type MobileDiffEntry,
  type MobileStore,
  type MobileStoreSnapshot,
  type MobileUiError,
  type PersistedToolStep
} from '../core';
import {
  formatCompactModelShortName,
  resolveMobileUiErrorCopy,
  translateToolActionVerb,
  type MobileStrings,
  type ResolvedMobileLocale
} from '../i18n/mobile-i18n';
import {
  STUDIO_METRICS,
  STUDIO_SPACING,
  type StudioPalette,
  type StudioTypographyScale
} from '../theme/monochrome-studio';
import {
  flattenInlineSpans,
  parseMarkdownAst,
  type MarkdownListItem
} from '../utils/markdown-ast';
import {
  copyTextToClipboard,
  triggerLightImpactHaptic,
  triggerSelectionHaptic
} from '../utils/native-bridge';

export type SettingsRouteId =
  | 'home'
  | 'hosts'
  | 'providers'
  | 'provider_detail'
  | 'skills_memory'
  | 'appearance'
  | 'voice_haptics'
  | 'notifications'
  | 'account_sync'
  | 'logged_in_devices'
  | 'diagnostics_about';

export interface MobileChatScreenProps {
  store: MobileStore;
  snapshot: MobileStoreSnapshot;
  palette: StudioPalette;
  typography: StudioTypographyScale;
  t: MobileStrings;
  locale: ResolvedMobileLocale;
  swarmSheetRequest?: { seq: number; tab: 'swarm' | 'diff' } | null;
  scrollToBottomRequestSeq?: number;
  onScrollElevatedChange?: (elevated: boolean) => void;
  onOpenConnectHost: (initialTab?: 'qr' | 'lan' | 'cloud') => void;
  onOpenModelSheet: () => void;
  onOpenSettings: (route?: SettingsRouteId, providerSlot?: DirectVendorSlotId) => void;
  onOpenQuickProvider?: () => void;
}

const VALID_VENDOR_SLOTS = new Set<string>([
  'deepseek',
  'openai',
  'anthropic',
  'gemini',
  'custom'
]);

function asDirectVendorSlot(raw: string | undefined): DirectVendorSlotId | undefined {
  if (!raw) return undefined;
  const clean = raw.trim().toLowerCase();
  return VALID_VENDOR_SLOTS.has(clean) ? (clean as DirectVendorSlotId) : undefined;
}

function extractBasename(rawPath: string): string {
  const normalized = rawPath.replace(/\\/g, '/').trim();
  const parts = normalized.split('/').filter(Boolean);
  return parts[parts.length - 1] ?? rawPath;
}

function extractToolTargetSummary(step: PersistedToolStep): string | undefined {
  if (step.filePath) {
    return extractBasename(step.filePath);
  }
  const args = step.args ?? {};
  const fileCandidate =
    args.Path ??
    args.path ??
    args.filePath ??
    args.file_path ??
    args.targetFile ??
    args.TargetFile;
  if (typeof fileCandidate === 'string' && fileCandidate.trim()) {
    return extractBasename(fileCandidate);
  }

  const cmdCandidate =
    args.CommandLine ?? args.command ?? args.cmd ?? args.script ?? args.url ?? args.Url;
  if (typeof cmdCandidate === 'string' && cmdCandidate.trim()) {
    const compact = cmdCandidate.trim().replace(/\s+/g, ' ');
    return compact.length > 36 ? `${compact.slice(0, 35)}…` : compact;
  }

  const queryCandidate =
    args.query ?? args.Query ?? args.pattern ?? args.Pattern ?? args.search;
  if (typeof queryCandidate === 'string' && queryCandidate.trim()) {
    const q = queryCandidate.trim();
    return q.length > 32 ? `${q.slice(0, 31)}…` : q;
  }

  return undefined;
}

function formatStepDuration(ms: number | undefined): string | null {
  if (ms === undefined || !Number.isFinite(ms) || ms < 0) {
    return null;
  }
  if (ms < 1000) {
    return `${Math.round(ms)}ms`;
  }
  return `${(ms / 1000).toFixed(1)}s`;
}

function formatTurnDurationSeconds(
  item: MobileChatMessage,
  liveNowMs?: number
): string | null {
  const ms =
    item.durationMs !== undefined
      ? item.durationMs
      : item.completedAt !== undefined && item.startedAt !== undefined
        ? Math.max(0, item.completedAt - item.startedAt)
        : liveNowMs !== undefined && item.startedAt !== undefined
          ? Math.max(0, liveNowMs - item.startedAt)
          : undefined;

  if (ms === undefined || !Number.isFinite(ms) || ms <= 0) {
    return null;
  }
  return `${(ms / 1000).toFixed(1)}s`;
}

function formatThinkingSeconds(
  item: MobileChatMessage,
  liveNowMs: number,
  frozenMs: number | undefined
): string | undefined {
  if (item.thinkingDurationMs !== undefined && item.thinkingDurationMs > 0) {
    return `${(item.thinkingDurationMs / 1000).toFixed(1)}s`;
  }
  if (frozenMs !== undefined && frozenMs > 0) {
    return `${(frozenMs / 1000).toFixed(1)}s`;
  }
  const isPureLiveThinking = Boolean(
    item.streaming && item.thinking && !item.text && !(item.toolSteps?.length)
  );
  if (isPureLiveThinking && item.startedAt !== undefined) {
    const elapsed = Math.max(0.1, (liveNowMs - item.startedAt) / 1000);
    return `${elapsed.toFixed(1)}s`;
  }
  return undefined;
}

function flattenListItemsPlainText(
  items: readonly MarkdownListItem[],
  ordered: boolean,
  startNum: number,
  indentPrefix = ''
): string[] {
  const out: string[] = [];
  items.forEach((item, idx) => {
    const marker =
      item.checked !== undefined
        ? item.checked
          ? '[x] '
          : '[ ] '
        : ordered
          ? `${startNum + idx}. `
          : '• ';
    out.push(`${indentPrefix}${marker}${item.text}`);
    if (item.items.length > 0) {
      out.push(
        ...flattenListItemsPlainText(item.items, false, 1, `${indentPrefix}  `)
      );
    }
  });
  return out;
}

function stripMarkdownToPlainText(markdown: string): string {
  if (!markdown.trim()) {
    return '';
  }
  const blocks = parseMarkdownAst(markdown);
  if (blocks.length === 0) {
    return markdown.trim();
  }
  const chunks: string[] = [];
  for (const node of blocks) {
    switch (node.type) {
      case 'heading':
      case 'paragraph':
        chunks.push(node.text);
        break;
      case 'code_block':
        chunks.push(node.code);
        break;
      case 'list':
        chunks.push(
          flattenListItemsPlainText(node.items, node.ordered, node.start).join('\n')
        );
        break;
      case 'blockquote':
        chunks.push(node.lines.map((l) => flattenInlineSpans(l)).join('\n'));
        break;
      case 'table': {
        const headerLine = node.headers
          .map((cell) => flattenInlineSpans(cell))
          .join('\t');
        const bodyLines = node.rows.map((row) =>
          row.map((cell) => flattenInlineSpans(cell)).join('\t')
        );
        chunks.push([headerLine, ...bodyLines].join('\n'));
        break;
      }
      case 'math_block':
        chunks.push(node.prettified || node.expression);
        break;
      case 'thematic_break':
        chunks.push('---');
        break;
    }
  }
  return chunks.join('\n\n').trim() || markdown.trim();
}

function formatCompactTokens(totalTokens: number): string {
  if (totalTokens < 1000) {
    return `${Math.round(totalTokens)} tok`;
  }
  return `${(totalTokens / 1000).toFixed(1)}k tok`;
}

function pickThinkingTailPreview(thinking: string, maxLines = 4): string {
  const lines = thinking
    .trim()
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length <= maxLines) {
    return lines.join('\n');
  }
  return lines.slice(-maxLines).join('\n');
}

export function MobileChatScreen({
  store,
  snapshot,
  palette,
  typography,
  t,
  swarmSheetRequest,
  scrollToBottomRequestSeq,
  onScrollElevatedChange,
  onOpenConnectHost,
  onOpenModelSheet,
  onOpenSettings,
  onOpenQuickProvider
}: MobileChatScreenProps) {
  const insets = useSafeAreaInsets();
  const listRef = useRef<FlatList<MobileChatMessage> | null>(null);
  const scrollElevatedRef = useRef(false);
  const nearBottomRef = useRef(true);
  const scrollPillVisibleRef = useRef(false);
  const handledScrollReqSeqRef = useRef<number | undefined>(scrollToBottomRequestSeq);
  const handledSwarmReqSeqRef = useRef<number | undefined>(swarmSheetRequest?.seq);
  const prevLiveThinkingByIdRef = useRef<Record<string, boolean>>({});
  const prevToolsRunningByIdRef = useRef<Record<string, boolean>>({});
  const frozenThinkingMsRef = useRef<Record<string, number>>({});
  const lastLiveThinkingMsRef = useRef<Record<string, number>>({});
  const copyTurnTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const shareCopyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [expandedThinkingIds, setExpandedThinkingIds] = useState<Record<string, boolean>>({});
  const [expandedToolIds, setExpandedToolIds] = useState<Record<string, boolean>>({});
  const [planExpanded, setPlanExpanded] = useState(false);
  const [copiedTurnId, setCopiedTurnId] = useState<string | null>(null);
  const [liveNowMs, setLiveNowMs] = useState<number>(() => Date.now());
  const [showScrollToBottomPill, setShowScrollToBottomPill] = useState(false);
  const [shareSheetMessage, setShareSheetMessage] = useState<MobileChatMessage | null>(null);
  const [shareCopiedKind, setShareCopiedKind] = useState<'plain' | 'markdown' | null>(null);

  // Deliverable inspection modals & sheets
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
      if (copyTurnTimerRef.current) {
        clearTimeout(copyTurnTimerRef.current);
      }
      if (shareCopyTimerRef.current) {
        clearTimeout(shareCopyTimerRef.current);
      }
    };
  }, []);

  const isPocket = snapshot.selectedNodeId === POCKET_DIRECT_NODE_ID;
  const activeStandalone = store.getActiveStandaloneSession();
  const activeDirectModel =
    snapshot.directModels.find((m) => m.modelId === activeStandalone?.modelId) ??
    snapshot.directModels.find((m) => m.enabled) ??
    snapshot.directModels[0];

  const hostCache = !isPocket
    ? snapshot.hostWorkspaces[snapshot.selectedNodeId]
    : undefined;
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
      ? (hostCache?.agentsByProject[activeProjectId] ?? []).find(
          (a) => a.agentId === activeAgentId
        )
      : undefined;

  const activeHostEngineLabel = useMemo(() => {
    if (activeHostAgent) {
      return formatEngineBadgeLabel(activeHostAgent.engineType);
    }
    const availableEngine =
      activeHostDevice?.engines.find((e) => e.available)?.engineType ??
      activeLanHost?.engines.find((e) => e.available)?.engineType;
    return availableEngine ? formatEngineBadgeLabel(availableEngine) : 'Fugue Native';
  }, [activeHostAgent, activeHostDevice, activeLanHost]);

  const isHostOfflineOrReconnecting = useMemo(() => {
    if (isPocket) return false;
    if (activeLanHost) {
      return !activeLanHost.online;
    }
    if (snapshot.relayState === 'reconnecting' || snapshot.relayState !== 'connected') {
      return true;
    }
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

  const activePlan =
    !isPocket && activeAgentId
      ? hostCache?.activePlanByAgent[activeAgentId]
      : undefined;
  const activeSwarm =
    !isPocket && activeAgentId
      ? hostCache?.activeSwarmByAgent[activeAgentId]
      : undefined;
  const activeDiffs = useMemo(
    () =>
      !isPocket && activeAgentId
        ? hostCache?.diffsByAgent[activeAgentId] ?? []
        : [],
    [isPocket, activeAgentId, hostCache]
  );

  const diffByIdMap = useMemo(() => {
    const map = new Map<string, MobileDiffEntry>();
    for (const d of activeDiffs) {
      map.set(d.id, d);
    }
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

  // Lightweight live timer tick ONLY while actively streaming pure thinking before prose/tools begin
  useEffect(() => {
    if (!isRunning || !hasActiveLiveThinking) return undefined;
    setLiveNowMs(Date.now());
    const interval = setInterval(() => {
      setLiveNowMs(Date.now());
    }, 200);
    return () => clearInterval(interval);
  }, [isRunning, hasActiveLiveThinking]);

  // Reset TopBar scroll elevation & scroll-to-bottom pill when conversation becomes empty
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

  // Respond to external scrollToBottomRequestSeq (e.g. tapping LiveActivityStrip)
  useEffect(() => {
    if (
      scrollToBottomRequestSeq !== undefined &&
      scrollToBottomRequestSeq !== handledScrollReqSeqRef.current
    ) {
      handledScrollReqSeqRef.current = scrollToBottomRequestSeq;
      if (messages.length > 0) {
        listRef.current?.scrollToEnd({ animated: true });
      }
    }
  }, [scrollToBottomRequestSeq, messages.length]);

  // Respond to external swarmSheetRequest (from LiveActivityStrip `看板 ›` or parent trigger)
  useEffect(() => {
    if (
      swarmSheetRequest &&
      swarmSheetRequest.seq !== handledSwarmReqSeqRef.current
    ) {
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

  // Smooth LayoutAnimation auto-collapse + immediate freeze of thinking elapsed duration
  useEffect(() => {
    let shouldAnimate = false;
    const nextThinkingState: Record<string, boolean> = {};
    const nextToolState: Record<string, boolean> = {};
    const now = Date.now();

    for (const msg of messages) {
      if (msg.role !== 'assistant') continue;
      const hasProseOrToolsOrDone =
        Boolean(msg.text) || Boolean(msg.toolSteps?.length) || !msg.streaming;
      const liveThinking = Boolean(msg.thinking && !hasProseOrToolsOrDone);
      const toolsRunning = Boolean(
        msg.toolSteps?.some((step) => step.status === 'running')
      );

      if (msg.thinking) {
        if (msg.thinkingDurationMs !== undefined && msg.thinkingDurationMs > 0) {
          frozenThinkingMsRef.current[msg.id] = msg.thinkingDurationMs;
        } else if (liveThinking) {
          if (msg.startedAt !== undefined) {
            lastLiveThinkingMsRef.current[msg.id] = Math.max(
              100,
              now - msg.startedAt
            );
          }
        } else if (frozenThinkingMsRef.current[msg.id] === undefined) {
          const frozen =
            lastLiveThinkingMsRef.current[msg.id] ??
            (msg.startedAt !== undefined
              ? Math.max(100, (msg.completedAt ?? now) - msg.startedAt)
              : undefined);
          if (frozen !== undefined) {
            frozenThinkingMsRef.current[msg.id] = frozen;
          }
        }
      }

      if (prevLiveThinkingByIdRef.current[msg.id] === true && !liveThinking) {
        shouldAnimate = true;
      }
      if (prevToolsRunningByIdRef.current[msg.id] === true && !toolsRunning) {
        shouldAnimate = true;
      }

      nextThinkingState[msg.id] = liveThinking;
      nextToolState[msg.id] = toolsRunning;
    }

    prevLiveThinkingByIdRef.current = nextThinkingState;
    prevToolsRunningByIdRef.current = nextToolState;

    if (shouldAnimate) {
      LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut);
    }
  }, [messages]);

  const hasAnyDirectKey = useMemo(
    () =>
      Object.values(snapshot.directCredentials).some((cred) =>
        Boolean(cred?.apiKey?.trim())
      ),
    [snapshot.directCredentials]
  );
  const hasAnyPairedHost =
    snapshot.hostDevices.length > 0 || snapshot.lanHosts.length > 0;
  const isUnconfiguredEmpty =
    isPocket && !hasAnyDirectKey && !hasAnyPairedHost;
  const activeHostProject = useMemo(() => {
    if (isPocket || !hostCache || !activeProjectId) return undefined;
    return hostCache.projects.find((p) => p.projectId === activeProjectId);
  }, [isPocket, hostCache, activeProjectId]);

  const onlineHosts = useMemo(() => {
    const byId = new Map<
      string,
      {
        deviceId: string;
        name: string;
        platform: (typeof snapshot.hostDevices)[number]['platform'];
        pendingApprovals: number;
      }
    >();
    const addHost = (
      deviceId: string,
      name: string,
      platform: (typeof snapshot.hostDevices)[number]['platform'],
      online: boolean
    ) => {
      if (!online || byId.has(deviceId)) return;
      const ws = snapshot.hostWorkspaces[deviceId];
      let pendingApprovals = 0;
      if (ws?.pendingApprovalsByAgent) {
        for (const list of Object.values(ws.pendingApprovalsByAgent)) {
          pendingApprovals += list.length;
        }
      }
      byId.set(deviceId, { deviceId, name, platform, pendingApprovals });
    };
    for (const h of snapshot.hostDevices) {
      addHost(h.deviceId, h.name, h.platform, h.online);
    }
    for (const h of snapshot.lanHosts) {
      addHost(h.deviceId, h.name, h.platform, h.online);
    }
    return Array.from(byId.values());
  }, [snapshot.hostDevices, snapshot.lanHosts, snapshot.hostWorkspaces]);

  // Index of the latest assistant message & which assistant turn owns the inline Swarm card
  const { latestAssistantId, swarmOwnerMessageId } = useMemo(() => {
    let lastAsstId: string | null = null;
    let explicitSwarmTurnId: string | null = null;

    for (let i = 0; i < messages.length; i += 1) {
      const m = messages[i];
      if (!m || m.role !== 'assistant') continue;
      lastAsstId = m.id;
      const prevMsg = i > 0 ? messages[i - 1] : undefined;
      const prevWasSwarmSlash =
        prevMsg?.role === 'user' && /^\/swarm(?:\s+|$)/i.test(prevMsg.text.trim());
      const hasSwarmStep = Boolean(
        m.toolSteps?.some((s) => s.toolName.toLowerCase().includes('swarm'))
      );
      if (prevWasSwarmSlash || hasSwarmStep) {
        explicitSwarmTurnId = m.id;
      }
    }

    return {
      latestAssistantId: lastAsstId,
      swarmOwnerMessageId: activeSwarm ? explicitSwarmTurnId ?? lastAsstId : null
    };
  }, [messages, activeSwarm]);

  const resolveTurnDiffs = (item: MobileChatMessage): MobileDiffEntry[] => {
    const byFilePath = new Map<string, MobileDiffEntry>();

    for (const id of item.diffIds ?? []) {
      const entry = diffByIdMap.get(id);
      if (entry) {
        const existing = byFilePath.get(entry.filePath);
        if (existing) {
          byFilePath.set(entry.filePath, {
            ...entry,
            additions: existing.additions + entry.additions,
            deletions: existing.deletions + entry.deletions,
            diffPreview: `${existing.diffPreview}\n${entry.diffPreview}`
          });
        } else {
          byFilePath.set(entry.filePath, entry);
        }
      }
    }

    for (const step of item.toolSteps ?? []) {
      if (step.diffPreview && step.filePath) {
        const stepDiffId = `diff-${step.callId}`;
        if ((item.diffIds ?? []).includes(stepDiffId) && diffByIdMap.has(stepDiffId)) {
          continue;
        }
        const counts = summarizeDiffCounts(step.diffPreview);
        const entry: MobileDiffEntry = {
          id: stepDiffId,
          projectId: item.projectId,
          agentId: item.agentId,
          filePath: step.filePath,
          toolName: step.toolName,
          additions: counts.additions,
          deletions: counts.deletions,
          diffPreview: step.diffPreview,
          updatedAt: step.finishedAt ?? item.createdAt
        };
        const existing = byFilePath.get(entry.filePath);
        if (existing) {
          byFilePath.set(entry.filePath, {
            ...entry,
            additions: existing.additions + entry.additions,
            deletions: existing.deletions + entry.deletions,
            diffPreview: `${existing.diffPreview}\n${entry.diffPreview}`
          });
        } else {
          byFilePath.set(entry.filePath, entry);
        }
      }
    }

    return Array.from(byFilePath.values());
  };

  const resolveTurnModelShortLabel = (item: MobileChatMessage): string => {
    if (item.modelId) {
      const found = snapshot.directModels.find((m) => m.modelId === item.modelId);
      return formatCompactModelShortName(found?.displayName ?? item.modelId);
    }
    if (isPocket) {
      return formatCompactModelShortName(
        activeDirectModel?.displayName ?? 'DeepSeek R1'
      );
    }
    return activeHostEngineLabel;
  };

  const toggleThinking = (msgId: string) => {
    triggerSelectionHaptic(snapshot.hapticsEnabled);
    LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut);
    setExpandedThinkingIds((prev) => ({ ...prev, [msgId]: !prev[msgId] }));
  };

  const toggleTools = (msgId: string) => {
    triggerSelectionHaptic(snapshot.hapticsEnabled);
    LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut);
    setExpandedToolIds((prev) => ({ ...prev, [msgId]: !prev[msgId] }));
  };

  const handleCopyTurn = (msgId: string, content: string) => {
    triggerSelectionHaptic(snapshot.hapticsEnabled);
    void copyTextToClipboard(content).then((ok) => {
      if (!ok) return;
      setCopiedTurnId(msgId);
      if (copyTurnTimerRef.current) {
        clearTimeout(copyTurnTimerRef.current);
      }
      copyTurnTimerRef.current = setTimeout(() => {
        setCopiedTurnId((cur) => (cur === msgId ? null : cur));
      }, 1500);
    });
  };

  const handleOpenShareSheet = (message: MobileChatMessage) => {
    triggerSelectionHaptic(snapshot.hapticsEnabled);
    setShareCopiedKind(null);
    setShareSheetMessage(message);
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

    const payload =
      action === 'plain'
        ? stripMarkdownToPlainText(shareSheetMessage.text)
        : shareSheetMessage.text;

    void copyTextToClipboard(payload).then((ok) => {
      if (!ok) return;
      setShareCopiedKind(action);
      if (shareCopyTimerRef.current) {
        clearTimeout(shareCopyTimerRef.current);
      }
      shareCopyTimerRef.current = setTimeout(() => {
        setShareCopiedKind(null);
        setShareSheetMessage(null);
      }, 450);
    });
  };

  const findPrecedingUserPrompt = (assistantIndex: number): MobileChatMessage | null => {
    for (let i = assistantIndex - 1; i >= 0; i -= 1) {
      const candidate = messages[i];
      if (candidate?.role === 'user' && candidate.text.trim()) {
        return candidate;
      }
    }
    return null;
  };

  const handleRegenerateFromIndex = (assistantIndex: number) => {
    const prevUser = findPrecedingUserPrompt(assistantIndex);
    if (!prevUser) return;
    triggerLightImpactHaptic(snapshot.hapticsEnabled);
    void store
      .sendPrompt(prevUser.text, {
        ...(prevUser.attachments ? { attachments: prevUser.attachments } : {}),
        ...(prevUser.fileAttachments
          ? { fileAttachments: prevUser.fileAttachments }
          : {})
      })
      .catch(() => undefined);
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

  const handleFlatListScroll = (e: NativeSyntheticEvent<NativeScrollEvent>) => {
    const { contentOffset, contentSize, layoutMeasurement } = e.nativeEvent;
    const y = contentOffset.y;
    const elevated = y > 4;
    if (elevated !== scrollElevatedRef.current) {
      scrollElevatedRef.current = elevated;
      onScrollElevatedChange?.(elevated);
    }
    const distanceFromBottom =
      contentSize.height - (y + layoutMeasurement.height);
    nearBottomRef.current = distanceFromBottom <= 96;
    const nextShowPill = distanceFromBottom > 180;
    if (nextShowPill !== scrollPillVisibleRef.current) {
      scrollPillVisibleRef.current = nextShowPill;
      setShowScrollToBottomPill(nextShowPill);
    }
  };

  const renderInlineErrorRecoveryCard = (uiError: MobileUiError) => {
    const copy = resolveMobileUiErrorCopy(uiError.code, uiError.params, t);
    const vendorSlot = asDirectVendorSlot(
      uiError.params?.provider ?? uiError.params?.vendor
    );
    const targetHostId = uiError.params?.deviceId ?? snapshot.selectedNodeId;

    const handlePrimaryAction = () => {
      triggerSelectionHaptic(snapshot.hapticsEnabled);
      switch (uiError.code) {
        case 'ERR_MISSING_API_KEY':
          store.clearUiError();
          if (!hasAnyDirectKey && onOpenQuickProvider) {
            onOpenQuickProvider();
          } else {
            onOpenSettings('providers', vendorSlot);
          }
          break;
        case 'ERR_HOST_OFFLINE':
          store.clearUiError();
          if (store.isLanNode(targetHostId)) {
            void store.reconnectLanHost(targetHostId).catch(() => undefined);
          } else {
            void store.selectNode(targetHostId).catch(() => undefined);
          }
          break;
        case 'ERR_LAN_UNREACHABLE':
          store.clearUiError();
          if (store.isLanNode(targetHostId)) {
            void store.reconnectLanHost(targetHostId).catch(() => undefined);
          } else {
            onOpenConnectHost('lan');
          }
          break;
        case 'ERR_AUTH_FAILED':
          store.clearUiError();
          onOpenSettings(isPocket ? 'providers' : 'account_sync', vendorSlot);
          break;
        case 'ERR_E2EE_PASSPHRASE':
          store.clearUiError();
          onOpenSettings('account_sync');
          break;
        case 'ERR_RATE_LIMIT':
        case 'ERR_NETWORK':
        case 'ERR_RPC_FAILED':
        default:
          handleRetryAfterError();
          break;
      }
    };

    const handleSecondaryAction = () => {
      triggerSelectionHaptic(snapshot.hapticsEnabled);
      switch (uiError.code) {
        case 'ERR_MISSING_API_KEY':
        case 'ERR_RATE_LIMIT':
          store.clearUiError();
          onOpenModelSheet();
          break;
        case 'ERR_HOST_OFFLINE':
          store.clearUiError();
          void store.selectNode(POCKET_DIRECT_NODE_ID);
          break;
        case 'ERR_LAN_UNREACHABLE':
          store.clearUiError();
          onOpenConnectHost('lan');
          break;
        case 'ERR_AUTH_FAILED':
          handleRetryAfterError();
          break;
        default:
          store.clearUiError();
          break;
      }
    };

    return (
      <View
        style={[
          styles.errorCard,
          {
            backgroundColor: palette.roseSoft,
            borderColor: palette.hairline
          }
        ]}
      >
        <View style={styles.errorHeaderRow}>
          <View style={styles.errorTitleGroup}>
            <ShieldAlertIcon size={17} color={palette.rose} />
            <Text style={[styles.errorTitle, { color: palette.rose }]}>
              {copy.title}
            </Text>
          </View>
          <Pressable
            onPress={() => {
              triggerSelectionHaptic(snapshot.hapticsEnabled);
              store.clearUiError();
            }}
            hitSlop={10}
            accessibilityRole="button"
            accessibilityLabel={t.close}
          >
            <CloseIcon size={16} color={palette.inkSecondary} />
          </Pressable>
        </View>

        <Text style={[styles.errorDetail, { color: palette.inkPrimary }]}>
          {copy.detail}
        </Text>

        <View style={styles.errorActionsRow}>
          <Pressable
            onPress={handlePrimaryAction}
            style={({ pressed }) => [
              styles.errorPrimaryBtn,
              {
                backgroundColor: palette.ctaBg,
                opacity: pressed ? 0.86 : 1
              }
            ]}
          >
            <Text
              maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
              style={[styles.errorPrimaryText, { color: palette.ctaFg }]}
            >
              {copy.primaryAction}
            </Text>
          </Pressable>

          {copy.secondaryAction ? (
            <Pressable
              onPress={handleSecondaryAction}
              style={({ pressed }) => [
                styles.errorSecondaryBtn,
                {
                  backgroundColor: pressed ? palette.field : palette.elevated,
                  borderColor: palette.hairline
                }
              ]}
            >
              <Text
                maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                style={[styles.errorSecondaryText, { color: palette.inkPrimary }]}
              >
                {copy.secondaryAction}
              </Text>
            </Pressable>
          ) : null}
        </View>
      </View>
    );
  };

  const renderMessage = ({
    item,
    index
  }: {
    item: MobileChatMessage;
    index: number;
  }) => {
    const prevMsg = index > 0 ? messages[index - 1] : undefined;
    const topGap =
      index === 0
        ? 0
        : item.role === 'assistant' && prevMsg?.role === 'user'
          ? typography.intraTurnGap
          : item.role === 'system'
            ? typography.intraTurnGap
            : typography.turnGap;

    if (item.role === 'system') {
      return (
        <View style={[styles.readingColumn, { marginTop: topGap }]}>
          <View style={styles.systemRow}>
            <Text style={[styles.systemText, { color: palette.inkMuted }]}>
              {item.text}
            </Text>
          </View>
        </View>
      );
    }

    if (item.role === 'user') {
      const imageAttachments = item.attachments ?? [];
      const docAttachments = item.fileAttachments ?? [];

      return (
        <View style={[styles.readingColumn, { marginTop: topGap }]}>
          <View style={styles.userTurnRow}>
            <View
              style={[
                styles.userBubble,
                { backgroundColor: palette.userBubble }
              ]}
            >
              {imageAttachments.length > 0 ? (
                <View style={styles.userImageGrid}>
                  {imageAttachments.map((att, imgIdx) => (
                    <Pressable
                      key={att.id ?? `uimg-${imgIdx}`}
                      onPress={() => {
                        triggerLightImpactHaptic(snapshot.hapticsEnabled);
                        setFullscreenImage(att);
                      }}
                      accessibilityRole="imagebutton"
                      accessibilityLabel={att.fileName ?? 'Image attachment'}
                    >
                      <Image
                        source={{
                          uri: `data:${att.mimeType};base64,${att.dataBase64}`
                        }}
                        style={styles.userThumbnail}
                        resizeMode="cover"
                      />
                    </Pressable>
                  ))}
                </View>
              ) : null}

              {docAttachments.length > 0 ? (
                <View style={styles.userDocRow}>
                  {docAttachments.map((doc) => (
                    <View
                      key={doc.id}
                      style={[
                        styles.userDocChip,
                        { backgroundColor: palette.field }
                      ]}
                    >
                      <FileDocIcon size={13} color={palette.inkSecondary} />
                      <Text
                        numberOfLines={1}
                        style={[styles.userDocName, { color: palette.inkPrimary }]}
                      >
                        {doc.fileName}
                      </Text>
                    </View>
                  ))}
                </View>
              ) : null}

              {item.text ? (
                <Text
                  selectable
                  style={{
                    color: palette.inkPrimary,
                    fontSize: typography.bodySize,
                    lineHeight: typography.userBodyLineHeight
                  }}
                >
                  {item.text}
                </Text>
              ) : null}
            </View>
          </View>
        </View>
      );
    }

    // Assistant Turn — Full-width borderless editorial surface directly on canvas
    const toolSteps = item.toolSteps ?? [];
    const hasProseOrToolsOrDone =
      Boolean(item.text) || toolSteps.length > 0 || !item.streaming;
    const isLiveThinkingOnly = Boolean(item.thinking && !hasProseOrToolsOrDone);
    if (item.thinking) {
      if (item.thinkingDurationMs !== undefined && item.thinkingDurationMs > 0) {
        frozenThinkingMsRef.current[item.id] = item.thinkingDurationMs;
      } else if (isLiveThinkingOnly && item.startedAt !== undefined) {
        lastLiveThinkingMsRef.current[item.id] = Math.max(
          100,
          liveNowMs - item.startedAt
        );
      } else if (frozenThinkingMsRef.current[item.id] === undefined) {
        const snapMs =
          lastLiveThinkingMsRef.current[item.id] ??
          (item.startedAt !== undefined
            ? Math.max(100, (item.completedAt ?? Date.now()) - item.startedAt)
            : undefined);
        if (snapMs !== undefined) {
          frozenThinkingMsRef.current[item.id] = snapMs;
        }
      }
    }
    const thinkingManuallyOpen = Boolean(expandedThinkingIds[item.id]);
    const thinkingDurationText = formatThinkingSeconds(
      item,
      liveNowMs,
      frozenThinkingMsRef.current[item.id]
    );

    const runningTool = [...toolSteps].reverse().find((s) => s.status === 'running');
    const completedToolCount = toolSteps.filter((s) => s.status !== 'running').length;
    const failedToolCount = toolSteps.filter((s) => s.status === 'failed').length;
    const toolsManuallyOpen = Boolean(expandedToolIds[item.id]);

    const msgArtifacts = artifactsByMessage.get(item.id) ?? [];
    const turnDiffs = resolveTurnDiffs(item);
    const showSwarmCard =
      swarmOwnerMessageId === item.id &&
      activeSwarm !== null &&
      activeSwarm !== undefined &&
      activeSwarm.workers.length > 0;

    const turnAdd = turnDiffs.reduce((sum, d) => sum + d.additions, 0);
    const turnDel = turnDiffs.reduce((sum, d) => sum + d.deletions, 0);

    const isLatestAssistant = item.id === latestAssistantId;
    const hasPrecedingUser = findPrecedingUserPrompt(index) !== null;
    const isTurnCopied = copiedTurnId === item.id;

    // Footer metadata (`Model · 12.4s · 1.8k tok`)
    const metaParts: string[] = [resolveTurnModelShortLabel(item)];
    const turnSecLabel = formatTurnDurationSeconds(item);
    if (turnSecLabel) {
      metaParts.push(turnSecLabel);
    }
    if (item.usage) {
      const totalTok = item.usage.inputTokens + item.usage.outputTokens;
      if (totalTok > 0) {
        metaParts.push(formatCompactTokens(totalTok));
      }
    }

    return (
      <View style={[styles.readingColumn, { marginTop: topGap }]}>
        <View style={styles.assistantTurnBlock}>
          {/* 1. Smart Auto-Collapsing Thinking (§6.3.1) */}
          {item.thinking ? (
            isLiveThinkingOnly ? (
              <View style={styles.liveThinkingBlock}>
                <View style={styles.liveThinkingHeader}>
                  <View
                    style={[
                      styles.thinkingAccentDot,
                      { backgroundColor: palette.accentTint }
                    ]}
                  />
                  <Text
                    maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                    style={[styles.disclosureLabel, { color: palette.inkMuted }]}
                  >
                    {thinkingDurationText
                      ? t.thinkingLiveHeader(thinkingDurationText)
                      : t.liveThinking}
                  </Text>
                </View>
                <View
                  style={[
                    styles.thinkingLeftRule,
                    { borderLeftColor: palette.hairlineStrong }
                  ]}
                >
                  <Text
                    numberOfLines={4}
                    style={[styles.thinkingPreviewText, { color: palette.inkSecondary }]}
                  >
                    {pickThinkingTailPreview(item.thinking, 4)}
                  </Text>
                </View>
              </View>
            ) : (
              <View style={styles.disclosureGroup}>
                <Pressable
                  onPress={() => toggleThinking(item.id)}
                  hitSlop={8}
                  accessibilityRole="button"
                  accessibilityState={{ expanded: thinkingManuallyOpen }}
                  style={styles.disclosureTrigger}
                >
                  <Text
                    maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                    style={[styles.disclosureLabel, { color: palette.inkMuted }]}
                  >
                    {t.thinkingCollapsedLabel(thinkingDurationText)}
                  </Text>
                  {thinkingManuallyOpen ? (
                    <ChevronDownIcon size={13} color={palette.inkMuted} />
                  ) : (
                    <ChevronRightIcon size={13} color={palette.inkMuted} />
                  )}
                </Pressable>

                {thinkingManuallyOpen ? (
                  <View
                    style={[
                      styles.thinkingLeftRule,
                      { borderLeftColor: palette.hairlineStrong }
                    ]}
                  >
                    <Text
                      selectable
                      style={[styles.thinkingFullText, { color: palette.inkSecondary }]}
                    >
                      {item.thinking}
                    </Text>
                  </View>
                ) : null}
              </View>
            )
          ) : null}

          {/* 2. Smart Auto-Collapsing Tool Timeline (§6.3.2) */}
          {toolSteps.length > 0 ? (
            <View style={styles.disclosureGroup}>
              <Pressable
                onPress={() => toggleTools(item.id)}
                hitSlop={8}
                accessibilityRole="button"
                accessibilityState={{ expanded: toolsManuallyOpen }}
                style={styles.toolSummaryRow}
              >
                {runningTool ? (
                  <>
                    <View
                      style={[
                        styles.toolPulseDot,
                        { backgroundColor: palette.emerald }
                      ]}
                    />
                    <Text
                      numberOfLines={1}
                      maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                      style={[
                        styles.toolRunningLabel,
                        { color: palette.inkSecondary }
                      ]}
                    >
                      {t.toolRunningAction(
                        translateToolActionVerb(runningTool.toolName, t),
                        extractToolTargetSummary(runningTool)
                      )}
                    </Text>
                    {completedToolCount > 0 ? (
                      <Text
                        maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                        style={[styles.toolCompletedMicro, { color: palette.inkMuted }]}
                      >
                        {t.toolCompletedStepsMicro(completedToolCount)}
                      </Text>
                    ) : null}
                  </>
                ) : failedToolCount > 0 ? (
                  <>
                    <ShieldAlertIcon size={14} color={palette.amber} />
                    <Text
                      numberOfLines={1}
                      maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                      style={[styles.disclosureLabel, { color: palette.amber }]}
                    >
                      {t.toolCollapsedWithErrors(toolSteps.length, failedToolCount)}
                    </Text>
                  </>
                ) : (
                  <>
                    <CheckIcon size={14} color={palette.emerald} />
                    <Text
                      numberOfLines={1}
                      maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                      style={[styles.disclosureLabel, { color: palette.inkMuted }]}
                    >
                      {t.toolCollapsedDone(toolSteps.length)}
                    </Text>
                  </>
                )}

                {toolsManuallyOpen ? (
                  <ChevronDownIcon size={13} color={palette.inkMuted} />
                ) : (
                  <ChevronRightIcon size={13} color={palette.inkMuted} />
                )}
              </Pressable>

              {toolsManuallyOpen ? (
                <View
                  style={[
                    styles.toolTimelineCol,
                    { borderLeftColor: palette.hairlineStrong }
                  ]}
                >
                  {toolSteps.map((step) => {
                    const verb = translateToolActionVerb(step.toolName, t);
                    const target = extractToolTargetSummary(step) ?? step.toolName;
                    const dur = formatStepDuration(step.durationMs);

                    return (
                      <Pressable
                        key={step.callId}
                        onPress={() => {
                          triggerSelectionHaptic(snapshot.hapticsEnabled);
                          setSelectedToolStep(step);
                        }}
                        hitSlop={4}
                        accessibilityRole="button"
                        style={({ pressed }) => [
                          styles.toolStepRow,
                          pressed ? { backgroundColor: palette.pressed } : null
                        ]}
                      >
                        <View style={styles.toolStepLeft}>
                          {step.status === 'running' ? (
                            <View
                              style={[
                                styles.toolPulseDot,
                                { backgroundColor: palette.emerald }
                              ]}
                            />
                          ) : step.status === 'failed' ? (
                            <View
                              style={[
                                styles.toolPulseDot,
                                { backgroundColor: palette.rose }
                              ]}
                            />
                          ) : (
                            <CheckIcon size={12} color={palette.emerald} />
                          )}
                          <Text
                            maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                            style={[
                              styles.toolStepVerb,
                              {
                                color:
                                  step.status === 'failed'
                                    ? palette.rose
                                    : palette.inkPrimary
                              }
                            ]}
                          >
                            {verb}
                          </Text>
                        </View>

                        <Text
                          numberOfLines={1}
                          style={[
                            styles.toolStepTarget,
                            {
                              color: palette.inkSecondary,
                              fontFamily: STUDIO_METRICS.monoFont
                            }
                          ]}
                        >
                          {target}
                        </Text>

                        {dur ? (
                          <Text
                            maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                            style={[styles.toolStepMs, { color: palette.inkMuted }]}
                          >
                            {dur}
                          </Text>
                        ) : null}

                        <ChevronRightIcon size={12} color={palette.inkMuted} />
                      </Pressable>
                    );
                  })}
                </View>
              ) : null}
            </View>
          ) : null}

          {/* 3. Rich Native Markdown Body (§6.2) */}
          {item.text.trim().length > 0 ? (
            <RichMarkdown
              text={item.text}
              palette={palette}
              typography={typography}
              t={t}
              hapticsEnabled={snapshot.hapticsEnabled}
              {...(item.kind === 'error' ? { textColorOverride: palette.rose } : {})}
            />
          ) : item.streaming && !isLiveThinkingOnly && !runningTool ? (
            <View style={styles.streamingCursorRow}>
              <View
                style={[
                  styles.streamingDot,
                  { backgroundColor: palette.accentTint }
                ]}
              />
            </View>
          ) : null}

          {/* 4A. Deliverable Card 1: DiffSummaryCard (§6.4 — Single-layer flat surface) */}
          {turnDiffs.length > 0 ? (
            <View
              style={[
                styles.deliverableCard,
                {
                  backgroundColor: palette.elevated,
                  borderColor: palette.hairline
                }
              ]}
            >
              <Pressable
                onPress={() => {
                  triggerLightImpactHaptic(snapshot.hapticsEnabled);
                  setDiffSheetState({
                    open: true,
                    diffs: turnDiffs,
                    initialDiffId: turnDiffs[0]?.id ?? null
                  });
                }}
                style={({ pressed }) => [
                  styles.deliverableHeaderRow,
                  pressed ? { backgroundColor: palette.pressed } : null
                ]}
              >
                <View style={styles.deliverableTitleGroup}>
                  <GitDiffIcon size={16} color={palette.inkPrimary} />
                  <Text
                    numberOfLines={1}
                    maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                    style={[styles.deliverableTitle, { color: palette.inkPrimary }]}
                  >
                    {t.diffCardTitle(turnDiffs.length)}
                  </Text>
                </View>

                <View style={styles.deliverableRightMeta}>
                  <Text
                    maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                    style={[styles.diffAddText, { color: palette.emerald }]}
                  >
                    +{turnAdd}
                  </Text>
                  <Text
                    maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                    style={[styles.diffDelText, { color: palette.rose }]}
                  >
                    -{turnDel}
                  </Text>
                  <ChevronRightIcon size={14} color={palette.inkMuted} />
                </View>
              </Pressable>

              <View
                style={[styles.cardHairline, { backgroundColor: palette.hairline }]}
              />

              {turnDiffs.slice(0, 3).map((diffEntry, dIdx) => (
                <Pressable
                  key={diffEntry.id}
                  onPress={() => {
                    triggerSelectionHaptic(snapshot.hapticsEnabled);
                    setDiffSheetState({
                      open: true,
                      diffs: turnDiffs,
                      initialDiffId: diffEntry.id
                    });
                  }}
                  style={({ pressed }) => [
                    styles.deliverableItemRow,
                    dIdx > 0
                      ? {
                          borderTopWidth: STUDIO_METRICS.hairlineWidth,
                          borderTopColor: palette.hairline
                        }
                      : null,
                    pressed ? { backgroundColor: palette.pressed } : null
                  ]}
                >
                  <Text
                    numberOfLines={1}
                    style={[
                      styles.diffFileRowName,
                      {
                        color: palette.inkSecondary,
                        fontFamily: STUDIO_METRICS.monoFont
                      }
                    ]}
                  >
                    {extractBasename(diffEntry.filePath)}
                  </Text>
                  <View style={styles.deliverableRightMeta}>
                    <Text
                      maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                      style={[styles.diffAddSmall, { color: palette.emerald }]}
                    >
                      +{diffEntry.additions}
                    </Text>
                    <Text
                      maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                      style={[styles.diffDelSmall, { color: palette.rose }]}
                    >
                      -{diffEntry.deletions}
                    </Text>
                  </View>
                </Pressable>
              ))}

              {turnDiffs.length > 3 ? (
                <Pressable
                  onPress={() => {
                    triggerSelectionHaptic(snapshot.hapticsEnabled);
                    setDiffSheetState({
                      open: true,
                      diffs: turnDiffs,
                      initialDiffId: turnDiffs[3]?.id ?? turnDiffs[0]?.id ?? null
                    });
                  }}
                  style={[
                    styles.deliverableMoreRow,
                    {
                      borderTopColor: palette.hairline
                    }
                  ]}
                >
                  <Text
                    maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                    style={[styles.moreFilesText, { color: palette.inkMuted }]}
                  >
                    {t.diffCardMoreFiles(turnDiffs.length - 3)}
                  </Text>
                </Pressable>
              ) : null}
            </View>
          ) : null}

          {/* 4B. Deliverable Card 2: ArtifactDeliveryCard (§6.4 — Single-layer flat surface) */}
          {msgArtifacts.length > 0 ? (
            <View
              style={[
                styles.deliverableCard,
                {
                  backgroundColor: palette.elevated,
                  borderColor: palette.hairline
                }
              ]}
            >
              <Pressable
                onPress={() => {
                  const first = msgArtifacts[0];
                  if (!first) return;
                  triggerLightImpactHaptic(snapshot.hapticsEnabled);
                  setActiveArtifact(first);
                }}
                style={({ pressed }) => [
                  styles.deliverableHeaderRow,
                  pressed ? { backgroundColor: palette.pressed } : null
                ]}
              >
                <View style={styles.deliverableTitleGroup}>
                  <CanvasSparkleIcon size={16} color={palette.inkPrimary} />
                  <Text
                    numberOfLines={1}
                    maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                    style={[styles.deliverableTitle, { color: palette.inkPrimary }]}
                  >
                    {t.artifactCardTitle(msgArtifacts.length)}
                  </Text>
                </View>
                <ChevronRightIcon size={14} color={palette.inkMuted} />
              </Pressable>

              <View
                style={[styles.cardHairline, { backgroundColor: palette.hairline }]}
              />

              {msgArtifacts.map((art, aIdx) => {
                const kindLabel =
                  art.language === 'mermaid'
                    ? t.artifactDiagramLabel
                    : art.language.toUpperCase();

                return (
                  <Pressable
                    key={art.id}
                    onPress={() => {
                      triggerLightImpactHaptic(snapshot.hapticsEnabled);
                      setActiveArtifact(art);
                    }}
                    style={({ pressed }) => [
                      styles.deliverableItemRow,
                      aIdx > 0
                        ? {
                            borderTopWidth: STUDIO_METRICS.hairlineWidth,
                            borderTopColor: palette.hairline
                          }
                        : null,
                      pressed ? { backgroundColor: palette.pressed } : null
                    ]}
                  >
                    <Text
                      numberOfLines={1}
                      style={[styles.artifactRowTitle, { color: palette.inkPrimary }]}
                    >
                      {art.title}
                    </Text>

                    <View style={styles.deliverableRightMeta}>
                      <Text
                        maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                        style={[styles.artifactKindMeta, { color: palette.inkSecondary }]}
                      >
                        {kindLabel} · {t.artifactLivePreviewLabel}
                      </Text>
                      <ChevronRightIcon size={13} color={palette.inkMuted} />
                    </View>
                  </Pressable>
                );
              })}
            </View>
          ) : null}

          {/* 4C. Deliverable Card 3: SwarmInlineCard (§6.4 — Single-layer flat surface) */}
          {showSwarmCard && activeSwarm ? (
            <Pressable
              onPress={() => {
                triggerLightImpactHaptic(snapshot.hapticsEnabled);
                setSwarmSheetOpen(true);
              }}
              style={({ pressed }) => [
                styles.deliverableCard,
                styles.swarmCardPadding,
                {
                  backgroundColor: pressed ? palette.field : palette.elevated,
                  borderColor: palette.hairline
                }
              ]}
            >
              <View style={styles.swarmCardTopRow}>
                <View style={styles.deliverableTitleGroup}>
                  <SwarmNodesIcon
                    size={16}
                    color={
                      activeSwarm.status === 'active'
                        ? palette.emerald
                        : palette.inkPrimary
                    }
                  />
                  <Text
                    numberOfLines={1}
                    maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                    style={[styles.deliverableTitle, { color: palette.inkPrimary }]}
                  >
                    {t.swarmCardTitle(activeSwarm.workers.length)}
                  </Text>
                </View>

                <View style={styles.deliverableRightMeta}>
                  <Text
                    maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                    style={[styles.swarmDoneMeta, { color: palette.inkSecondary }]}
                  >
                    {t.swarmCardCompletedCount(
                      activeSwarm.workers.filter((w) => w.state === 'done').length,
                      activeSwarm.workers.length
                    )}
                  </Text>
                  <ChevronRightIcon size={14} color={palette.inkMuted} />
                </View>
              </View>

              <View style={styles.swarmWorkersInlineRow}>
                {activeSwarm.workers.slice(0, 4).map((w) => (
                  <View key={w.agentId} style={styles.swarmInlineWorkerItem}>
                    {w.state === 'done' ? (
                      <CheckIcon size={12} color={palette.emerald} />
                    ) : (
                      <View
                        style={[
                          styles.toolPulseDot,
                          {
                            backgroundColor:
                              w.state === 'working'
                                ? palette.emerald
                                : w.state === 'error'
                                  ? palette.rose
                                  : palette.inkMuted
                          }
                        ]}
                      />
                    )}
                    <Text
                      numberOfLines={1}
                      maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                      style={[styles.swarmInlineWorkerText, { color: palette.inkSecondary }]}
                    >
                      @{w.name}
                      {w.state === 'working' ? ` ${t.swarmWorkerWorkingLabel}` : ''}
                    </Text>
                  </View>
                ))}
              </View>
            </Pressable>
          ) : null}

          {/* 5. Quiet Turn Footer (§6.5 — shown ONLY when !item.streaming) */}
          {!item.streaming ? (
            <View style={styles.turnFooterRow}>
              <Text
                numberOfLines={1}
                maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                style={[
                  styles.turnFooterMeta,
                  {
                    color: palette.inkMuted,
                    fontSize: typography.metaSize
                  }
                ]}
              >
                {metaParts.join(' · ')}
              </Text>

              <View style={styles.turnFooterActions}>
                {/* Real Clipboard Copy (NEVER Share.share!) */}
                <Pressable
                  onPress={() => handleCopyTurn(item.id, item.text)}
                  hitSlop={6}
                  accessibilityRole="button"
                  accessibilityLabel={isTurnCopied ? t.turnCopied : t.turnCopy}
                  style={({ pressed }) => [
                    styles.turnFooterIconBtn,
                    pressed ? { backgroundColor: palette.pressed } : null
                  ]}
                >
                  {isTurnCopied ? (
                    <CheckIcon size={15} color={palette.emerald} />
                  ) : (
                    <CopyIcon size={15} color={palette.inkMuted} />
                  )}
                </Pressable>

                {/* Share Action Sheet (Copy Plain Text / Copy Markdown / System Share) */}
                <Pressable
                  onPress={() => handleOpenShareSheet(item)}
                  hitSlop={6}
                  accessibilityRole="button"
                  accessibilityLabel={t.turnShare}
                  style={({ pressed }) => [
                    styles.turnFooterIconBtn,
                    pressed ? { backgroundColor: palette.pressed } : null
                  ]}
                >
                  <ShareIcon size={15} color={palette.inkMuted} />
                </Pressable>

                {/* Regenerate (latest assistant turn only) */}
                {isLatestAssistant && !isRunning && hasPrecedingUser ? (
                  <Pressable
                    onPress={() => handleRegenerateFromIndex(index)}
                    hitSlop={6}
                    accessibilityRole="button"
                    accessibilityLabel={t.turnRegenerate}
                    style={({ pressed }) => [
                      styles.turnFooterIconBtn,
                      pressed ? { backgroundColor: palette.pressed } : null
                    ]}
                  >
                    <RefreshIcon size={15} color={palette.inkMuted} />
                  </Pressable>
                ) : null}
              </View>
            </View>
          ) : null}
        </View>
      </View>
    );
  };

  const completedPlanCount =
    activePlan?.steps.filter((s) => s.status === 'completed').length ?? 0;

  const isOtherDeviceGenerating =
    isPocket &&
    !snapshot.activeDirectStreaming &&
    store.isSessionGeneratingOnOtherDevice();

  const emptyGreetingText = isPocket
    ? t.emptyChatGreeting
    : t.emptyHostTitle(hostDisplayName);

  return (
    <View style={[styles.screen, { backgroundColor: palette.canvas }]}>
      {/* State 3 Offline / Reconnecting Slim Amber Bar (§2.1) */}
      {isHostOfflineOrReconnecting ? (
        <View
          style={[
            styles.offlineBarOuter,
            {
              backgroundColor: palette.amberSoft,
              borderBottomColor: palette.hairline
            }
          ]}
        >
          <View style={styles.offlineBarInner}>
            <View style={styles.offlineLeftGroup}>
              <View
                style={[styles.offlineDot, { backgroundColor: palette.amber }]}
              />
              <Text
                numberOfLines={1}
                maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                style={[styles.offlineText, { color: palette.amber }]}
              >
                {t.offlineHostBanner(hostDisplayName)}
              </Text>
            </View>

            <Pressable
              onPress={() => {
                triggerSelectionHaptic(snapshot.hapticsEnabled);
                void store.selectNode(POCKET_DIRECT_NODE_ID);
              }}
              hitSlop={8}
              accessibilityRole="button"
              style={({ pressed }) => [
                styles.offlineSwitchBtn,
                {
                  backgroundColor: pressed ? palette.field : palette.elevated,
                  borderColor: palette.hairline
                }
              ]}
            >
              <Text
                maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                style={[styles.offlineSwitchText, { color: palette.inkPrimary }]}
              >
                {t.switchToGeneralChat}
              </Text>
            </Pressable>
          </View>
        </View>
      ) : null}

      {/* Collapsible Live Execution Plan Strip */}
      {activePlan && activePlan.steps.length > 0 ? (
        <Pressable
          onPress={() => {
            triggerSelectionHaptic(snapshot.hapticsEnabled);
            LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut);
            setPlanExpanded((prev) => !prev);
          }}
          style={[
            styles.planStripOuter,
            {
              backgroundColor: palette.rail,
              borderBottomColor: palette.hairline
            }
          ]}
        >
          <View style={styles.planStripInner}>
            <View style={styles.planSummaryRow}>
              <Text
                maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                style={[styles.planProgressLabel, { color: palette.inkPrimary }]}
              >
                {t.planProgress(completedPlanCount, activePlan.steps.length)}
              </Text>
              <Text
                numberOfLines={1}
                maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                style={[styles.planCurrentStep, { color: palette.inkSecondary }]}
              >
                {activePlan.steps.find((s) => s.status === 'in_progress')?.title ??
                  activePlan.title ??
                  activePlan.steps[0]?.title ??
                  ''}
              </Text>
              {planExpanded ? (
                <ChevronDownIcon size={13} color={palette.inkMuted} />
              ) : (
                <ChevronRightIcon size={13} color={palette.inkMuted} />
              )}
            </View>

            {planExpanded ? (
              <View style={styles.planStepsList}>
                {activePlan.steps.map((step) => (
                  <View key={step.id} style={styles.planStepRow}>
                    {step.status === 'completed' ? (
                      <CheckIcon size={13} color={palette.emerald} />
                    ) : step.status === 'in_progress' ? (
                      <View
                        style={[
                          styles.planActiveDot,
                          { backgroundColor: palette.accentTint }
                        ]}
                      />
                    ) : (
                      <View
                        style={[
                          styles.planPendingCircle,
                          { borderColor: palette.inkMuted }
                        ]}
                      />
                    )}
                    <Text
                      numberOfLines={2}
                      style={[
                        styles.planStepTitle,
                        {
                          color:
                            step.status === 'completed'
                              ? palette.inkMuted
                              : step.status === 'in_progress'
                                ? palette.inkPrimary
                                : palette.inkSecondary
                        }
                      ]}
                    >
                      {step.title}
                    </Text>
                  </View>
                ))}
              </View>
            ) : null}
          </View>
        </Pressable>
      ) : null}

      {/* Pure Empty Stage vs Active Conversation Stream */}
      {messages.length === 0 ? (
        <View style={styles.emptyOuter}>
          <View style={styles.emptyIdentityCenter}>
            <View
              style={[
                styles.emptyEmblemTile,
                {
                  backgroundColor: palette.elevated,
                  borderColor: palette.hairline
                },
                !palette.isDark ? STUDIO_METRICS.cardShadowLight : null
              ]}
            >
              <FugueMark size={34} color={palette.inkPrimary} />
            </View>

            <Text
              numberOfLines={1}
              maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
              style={[styles.emptyGreetingText, { color: palette.inkPrimary }]}
            >
              {isPocket ? t.stageWarmHeadline : emptyGreetingText}
            </Text>

            <Text
              numberOfLines={2}
              maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
              style={[styles.emptySubtitleText, { color: palette.inkSecondary }]}
            >
              {isPocket && onlineHosts.length > 0
                ? t.stageOnlinePcSubtitle(onlineHosts[0]!.name)
                : isUnconfiguredEmpty
                  ? t.quickKeyBannerTitle
                  : isPocket
                    ? t.emptyPocketSub
                    : activeHostProject?.name ?? t.emptyHostSub}
            </Text>

            {snapshot.lastUiError ? (
              <View style={styles.emptyAuxWrap}>
                {renderInlineErrorRecoveryCard(snapshot.lastUiError)}
              </View>
            ) : null}
          </View>

          {/* Thumb-Zone Context & Action Dock (Anchored directly above Composer) */}
          <View style={styles.emptyThumbDock}>
            {isPocket && onlineHosts.length > 0 ? (
              <View style={styles.emptyQuickPillsRow}>
                {onlineHosts.map((host) => (
                  <Pressable
                    key={host.deviceId}
                    onPress={() => {
                      triggerSelectionHaptic(snapshot.hapticsEnabled);
                      void store.selectNode(host.deviceId);
                    }}
                    hitSlop={4}
                    accessibilityRole="button"
                    style={({ pressed }) => [
                      styles.emptyQuickPill,
                      {
                        backgroundColor: pressed
                          ? palette.field
                          : palette.elevated,
                        borderColor:
                          host.pendingApprovals > 0
                            ? palette.amber
                            : palette.hairline
                      },
                      !palette.isDark ? STUDIO_METRICS.cardShadowLight : null
                    ]}
                  >
                    <View
                      style={[
                        styles.emptyHostStatusDot,
                        {
                          backgroundColor:
                            host.pendingApprovals > 0
                              ? palette.amber
                              : palette.emerald
                        }
                      ]}
                    />
                    <PlatformDeviceIcon
                      platform={host.platform}
                      size={15}
                      color={palette.inkPrimary}
                    />
                    <Text
                      numberOfLines={1}
                      maxFontSizeMultiplier={
                        STUDIO_METRICS.maxChromeFontMultiplier
                      }
                      style={[
                        styles.emptyQuickPillText,
                        { color: palette.inkPrimary }
                      ]}
                    >
                      {host.name}
                    </Text>
                    {host.pendingApprovals > 0 ? (
                      <Text
                        numberOfLines={1}
                        maxFontSizeMultiplier={
                          STUDIO_METRICS.maxChromeFontMultiplier
                        }
                        style={[
                          styles.emptyHostApprovalText,
                          { color: palette.amber }
                        ]}
                      >
                        {t.stagePcApprovalBadge(host.pendingApprovals)}
                      </Text>
                    ) : null}
                  </Pressable>
                ))}
              </View>
            ) : null}

            {isUnconfiguredEmpty ? (
              <View style={styles.emptyQuickPillsRow}>
                <Pressable
                  onPress={() => {
                    triggerSelectionHaptic(snapshot.hapticsEnabled);
                    onOpenConnectHost('qr');
                  }}
                  hitSlop={4}
                  accessibilityRole="button"
                  style={({ pressed }) => [
                    styles.emptyQuickPill,
                    {
                      backgroundColor: pressed
                        ? palette.field
                        : palette.elevated,
                      borderColor: palette.hairline
                    },
                    !palette.isDark ? STUDIO_METRICS.cardShadowLight : null
                  ]}
                >
                  <LaptopHostIcon size={16} color={palette.inkPrimary} />
                  <Text
                    numberOfLines={1}
                    maxFontSizeMultiplier={
                      STUDIO_METRICS.maxChromeFontMultiplier
                    }
                    style={[
                      styles.emptyQuickPillText,
                      { color: palette.inkPrimary }
                    ]}
                  >
                    {t.emptyQuickConnectComputer}
                  </Text>
                </Pressable>

                <Pressable
                  onPress={() => {
                    triggerSelectionHaptic(snapshot.hapticsEnabled);
                    if (onOpenQuickProvider) {
                      onOpenQuickProvider();
                    } else {
                      onOpenSettings('providers');
                    }
                  }}
                  hitSlop={4}
                  accessibilityRole="button"
                  style={({ pressed }) => [
                    styles.emptyQuickPill,
                    {
                      backgroundColor: pressed
                        ? palette.field
                        : palette.elevated,
                      borderColor: palette.hairline
                    },
                    !palette.isDark ? STUDIO_METRICS.cardShadowLight : null
                  ]}
                >
                  <SparkleEngineIcon size={16} color={palette.inkPrimary} />
                  <Text
                    numberOfLines={1}
                    maxFontSizeMultiplier={
                      STUDIO_METRICS.maxChromeFontMultiplier
                    }
                    style={[
                      styles.emptyQuickPillText,
                      { color: palette.inkPrimary }
                    ]}
                  >
                    {t.emptyQuickAddModel}
                  </Text>
                </Pressable>
              </View>
            ) : !isPocket &&
              hostCache &&
              hostCache.projects.length > 1 &&
              activeHostProject ? (
              <View
                style={[
                  styles.emptyProjectBadge,
                  {
                    backgroundColor: palette.elevated,
                    borderColor: palette.hairline
                  }
                ]}
              >
                <FolderIcon size={14} color={palette.inkSecondary} />
                <Text
                  numberOfLines={1}
                  maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                  style={[
                    styles.emptyProjectText,
                    { color: palette.inkSecondary }
                  ]}
                >
                  {activeHostProject.name}
                </Text>
              </View>
            ) : null}
          </View>
        </View>
      ) : (
        <View style={styles.streamContainer}>
          <FlatList
            ref={listRef}
            data={messages}
            keyExtractor={(item) => item.id}
            renderItem={renderMessage}
            contentContainerStyle={styles.listContentContainer}
            keyboardDismissMode="interactive"
            keyboardShouldPersistTaps="handled"
            onScroll={handleFlatListScroll}
            scrollEventThrottle={16}
            onContentSizeChange={() => {
              if (isRunning && nearBottomRef.current) {
                listRef.current?.scrollToEnd({ animated: true });
              }
            }}
            ListFooterComponent={
              isOtherDeviceGenerating || snapshot.lastUiError ? (
                <View style={[styles.readingColumn, styles.footerAuxCol]}>
                  {isOtherDeviceGenerating ? (
                    <View style={styles.remoteGenRow}>
                      <View
                        style={[
                          styles.thinkingAccentDot,
                          { backgroundColor: palette.accentTint }
                        ]}
                      />
                      <Text
                        style={[styles.remoteGenText, { color: palette.inkSecondary }]}
                      >
                        {t.remoteDeviceGenerating}
                      </Text>
                    </View>
                  ) : null}

                  {snapshot.lastUiError
                    ? renderInlineErrorRecoveryCard(snapshot.lastUiError)
                    : null}
                </View>
              ) : null
            }
          />

          {showScrollToBottomPill ? (
            <Pressable
              onPress={() => {
                triggerSelectionHaptic(snapshot.hapticsEnabled);
                listRef.current?.scrollToEnd({ animated: true });
              }}
              hitSlop={6}
              accessibilityRole="button"
              style={({ pressed }) => [
                styles.scrollToBottomPill,
                {
                  backgroundColor: pressed ? palette.field : palette.elevated,
                  borderColor: palette.hairlineStrong
                }
              ]}
            >
              <ChevronDownIcon size={16} color={palette.inkPrimary} />
            </Pressable>
          ) : null}
        </View>
      )}

      {/* Deliverable & Inspector Sheets / Modals */}
      <DiffViewerSheet
        visible={diffSheetState.open}
        diffs={diffSheetState.diffs}
        initialDiffId={diffSheetState.initialDiffId}
        palette={palette}
        typography={typography}
        t={t}
        hapticsEnabled={snapshot.hapticsEnabled}
        onClose={() =>
          setDiffSheetState((prev) => ({ ...prev, open: false }))
        }
      />

      <ToolDetailSheet
        visible={selectedToolStep !== null}
        step={selectedToolStep}
        palette={palette}
        typography={typography}
        t={t}
        hapticsEnabled={snapshot.hapticsEnabled}
        onClose={() => setSelectedToolStep(null)}
      />

      <MobileArtifactModal
        visible={activeArtifact !== null}
        artifact={activeArtifact}
        palette={palette}
        t={t}
        hapticsEnabled={snapshot.hapticsEnabled}
        onClose={() => setActiveArtifact(null)}
      />

      <MobileSwarmSheet
        visible={swarmSheetOpen}
        palette={palette}
        t={t}
        hapticsEnabled={snapshot.hapticsEnabled}
        swarm={activeSwarm}
        onStopAllSwarm={() => {
          void store.stopAllSwarmOnHost().catch(() => undefined);
        }}
        onClose={() => setSwarmSheetOpen(false)}
      />

      {/* Compact 3-Action Share Bottom Sheet (Copy Plain Text / Copy Markdown / System Share) */}
      <Modal
        visible={shareSheetMessage !== null}
        transparent
        statusBarTranslucent={true}
        animationType="slide"
        onRequestClose={() => setShareSheetMessage(null)}
      >
        <View style={styles.shareSheetModalRoot}>
          <Pressable
            style={[styles.shareSheetBackdrop, { backgroundColor: palette.scrim }]}
            onPress={() => setShareSheetMessage(null)}
          />
          <View
            style={[
              styles.shareSheetSurface,
              {
                backgroundColor: palette.rail,
                borderTopColor: palette.hairline,
                paddingBottom: Math.max(20, insets.bottom + 12)
              }
            ]}
          >
            <View
              style={[
                styles.shareSheetGrabber,
                { backgroundColor: palette.hairlineStrong }
              ]}
            />

            <View style={styles.shareSheetHeaderRow}>
              <Text
                maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                style={[styles.shareSheetTitle, { color: palette.inkPrimary }]}
              >
                {t.turnShare}
              </Text>
              <Pressable
                onPress={() => setShareSheetMessage(null)}
                hitSlop={8}
                accessibilityRole="button"
                accessibilityLabel={t.close}
                style={styles.shareSheetCloseBtn}
              >
                <CloseIcon size={18} color={palette.inkSecondary} />
              </Pressable>
            </View>

            <View
              style={[
                styles.shareActionsGroup,
                {
                  backgroundColor: palette.elevated,
                  borderColor: palette.hairline
                }
              ]}
            >
              <Pressable
                onPress={() => handleShareSheetAction('plain')}
                accessibilityRole="button"
                style={({ pressed }) => [
                  styles.shareActionRow,
                  pressed ? { backgroundColor: palette.pressed } : null
                ]}
              >
                {shareCopiedKind === 'plain' ? (
                  <CheckIcon size={17} color={palette.emerald} />
                ) : (
                  <CopyIcon size={17} color={palette.inkPrimary} />
                )}
                <Text
                  maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                  style={[
                    styles.shareActionLabel,
                    {
                      color:
                        shareCopiedKind === 'plain'
                          ? palette.emerald
                          : palette.inkPrimary
                    }
                  ]}
                >
                  {shareCopiedKind === 'plain' ? t.copied : t.turnSharePlainText}
                </Text>
              </Pressable>

              <View
                style={[styles.cardHairline, { backgroundColor: palette.hairline }]}
              />

              <Pressable
                onPress={() => handleShareSheetAction('markdown')}
                accessibilityRole="button"
                style={({ pressed }) => [
                  styles.shareActionRow,
                  pressed ? { backgroundColor: palette.pressed } : null
                ]}
              >
                {shareCopiedKind === 'markdown' ? (
                  <CheckIcon size={17} color={palette.emerald} />
                ) : (
                  <FileDocIcon size={17} color={palette.inkPrimary} />
                )}
                <Text
                  maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                  style={[
                    styles.shareActionLabel,
                    {
                      color:
                        shareCopiedKind === 'markdown'
                          ? palette.emerald
                          : palette.inkPrimary
                    }
                  ]}
                >
                  {shareCopiedKind === 'markdown' ? t.copied : t.turnCopyMarkdown}
                </Text>
              </Pressable>

              <View
                style={[styles.cardHairline, { backgroundColor: palette.hairline }]}
              />

              <Pressable
                onPress={() => handleShareSheetAction('system')}
                accessibilityRole="button"
                style={({ pressed }) => [
                  styles.shareActionRow,
                  pressed ? { backgroundColor: palette.pressed } : null
                ]}
              >
                <ShareIcon size={17} color={palette.inkPrimary} />
                <Text
                  maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                  style={[styles.shareActionLabel, { color: palette.inkPrimary }]}
                >
                  {t.turnExportImageCard}
                </Text>
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>

      {/* Fullscreen User Attachment Image Lightbox */}
      <Modal
        visible={fullscreenImage !== null}
        transparent
        statusBarTranslucent={true}
        animationType="fade"
        onRequestClose={() => setFullscreenImage(null)}
      >
        <View style={styles.lightboxBackdrop}>
          <Pressable
            onPress={() => setFullscreenImage(null)}
            hitSlop={10}
            accessibilityRole="button"
            accessibilityLabel={t.close}
            style={[
              styles.lightboxCloseBtn,
              { marginTop: Math.max(STUDIO_SPACING.lg, insets.top + STUDIO_SPACING.sm) }
            ]}
          >
            <CloseIcon size={22} color="#FFFFFF" />
          </Pressable>
          {fullscreenImage ? (
            <Pressable
              onPress={() => setFullscreenImage(null)}
              style={[
                styles.lightboxBody,
                { paddingBottom: Math.max(STUDIO_SPACING.xl, insets.bottom) }
              ]}
            >
              <Image
                source={{
                  uri: `data:${fullscreenImage.mimeType};base64,${fullscreenImage.dataBase64}`
                }}
                style={styles.lightboxImage}
                resizeMode="contain"
              />
            </Pressable>
          ) : null}
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1
  },
  readingColumn: {
    width: '100%',
    maxWidth: STUDIO_METRICS.maxReadingWidth,
    alignSelf: 'center',
    paddingHorizontal: STUDIO_SPACING.xl
  },
  offlineBarOuter: {
    borderBottomWidth: STUDIO_METRICS.hairlineWidth
  },
  offlineBarInner: {
    width: '100%',
    maxWidth: STUDIO_METRICS.maxReadingWidth,
    alignSelf: 'center',
    paddingHorizontal: STUDIO_SPACING.xl,
    paddingVertical: STUDIO_SPACING.md,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: STUDIO_SPACING.lg
  },
  offlineLeftGroup: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: STUDIO_SPACING.md,
    minWidth: 0
  },
  offlineDot: {
    width: 6,
    height: 6,
    borderRadius: 3
  },
  offlineText: {
    fontSize: 12.5,
    fontWeight: '600',
    flexShrink: 1
  },
  offlineSwitchBtn: {
    minHeight: 32,
    paddingHorizontal: STUDIO_SPACING.lg,
    borderRadius: STUDIO_METRICS.radiusPill,
    borderWidth: STUDIO_METRICS.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center'
  },
  offlineSwitchText: {
    fontSize: 12,
    fontWeight: '600'
  },
  planStripOuter: {
    borderBottomWidth: STUDIO_METRICS.hairlineWidth
  },
  planStripInner: {
    width: '100%',
    maxWidth: STUDIO_METRICS.maxReadingWidth,
    alignSelf: 'center',
    paddingHorizontal: STUDIO_SPACING.xl,
    paddingVertical: STUDIO_SPACING.md,
    gap: STUDIO_SPACING.md
  },
  planSummaryRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: STUDIO_SPACING.md
  },
  planProgressLabel: {
    fontSize: 12,
    fontWeight: '600',
    fontVariant: ['tabular-nums']
  },
  planCurrentStep: {
    flex: 1,
    fontSize: 12
  },
  planStepsList: {
    gap: STUDIO_SPACING.sm,
    paddingTop: STUDIO_SPACING.xs
  },
  planStepRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: STUDIO_SPACING.md
  },
  planActiveDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    marginHorizontal: STUDIO_SPACING.xs
  },
  planPendingCircle: {
    width: 8,
    height: 8,
    borderRadius: 4,
    borderWidth: 1.4,
    marginHorizontal: STUDIO_SPACING.xs
  },
  planStepTitle: {
    flex: 1,
    fontSize: 12.5,
    lineHeight: 18
  },
  emptyOuter: {
    flex: 1,
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: STUDIO_SPACING.xl,
    paddingTop: STUDIO_SPACING.xl,
    paddingBottom: STUDIO_SPACING.md
  },
  emptyIdentityCenter: {
    flex: 1,
    width: '100%',
    maxWidth: 440,
    alignItems: 'center',
    justifyContent: 'center'
  },
  emptyEmblemTile: {
    width: 64,
    height: 64,
    borderRadius: 20,
    borderWidth: STUDIO_METRICS.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center'
  },
  emptyGreetingText: {
    marginTop: STUDIO_SPACING.lg,
    fontSize: 24,
    fontWeight: '700',
    letterSpacing: -0.45,
    textAlign: 'center'
  },
  emptySubtitleText: {
    marginTop: STUDIO_SPACING.sm,
    fontSize: 14,
    lineHeight: 20,
    maxWidth: 300,
    textAlign: 'center'
  },
  emptyThumbDock: {
    width: '100%',
    maxWidth: 440,
    alignItems: 'center',
    gap: 10
  },
  emptyQuickPillsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10
  },
  emptyQuickPill: {
    minHeight: 46,
    paddingHorizontal: 18,
    borderRadius: STUDIO_METRICS.radiusPill,
    borderWidth: STUDIO_METRICS.hairlineWidth,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: STUDIO_SPACING.sm
  },
  emptyQuickPillText: {
    fontSize: 14,
    fontWeight: '500'
  },
  emptyHostStatusDot: {
    width: 7,
    height: 7,
    borderRadius: 3.5
  },
  emptyHostApprovalText: {
    fontSize: 12,
    fontWeight: '600'
  },
  emptyProjectBadge: {
    marginTop: STUDIO_SPACING.lg,
    height: 32,
    paddingHorizontal: STUDIO_SPACING.lg,
    borderRadius: STUDIO_METRICS.radiusPill,
    borderWidth: STUDIO_METRICS.hairlineWidth,
    flexDirection: 'row',
    alignItems: 'center',
    gap: STUDIO_SPACING.sm
  },
  emptyProjectText: {
    fontSize: 12.5,
    fontWeight: '500'
  },
  emptyAuxWrap: {
    marginTop: STUDIO_SPACING.xl,
    width: '100%'
  },
  streamContainer: {
    flex: 1
  },
  scrollToBottomPill: {
    position: 'absolute',
    bottom: STUDIO_SPACING.lg,
    alignSelf: 'center',
    width: 36,
    height: 36,
    borderRadius: STUDIO_METRICS.radiusPill,
    borderWidth: STUDIO_METRICS.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center'
  },
  listContentContainer: {
    paddingTop: STUDIO_SPACING.xl,
    paddingBottom: STUDIO_SPACING.xxxl
  },
  systemRow: {
    alignItems: 'center',
    paddingVertical: STUDIO_SPACING.xs
  },
  systemText: {
    fontSize: 12,
    textAlign: 'center'
  },
  userTurnRow: {
    alignItems: 'flex-end'
  },
  userBubble: {
    maxWidth: '82%',
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    borderBottomLeftRadius: 20,
    borderBottomRightRadius: 6,
    paddingHorizontal: 14,
    paddingVertical: 10,
    gap: STUDIO_SPACING.md
  },
  userImageGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: STUDIO_SPACING.md
  },
  userThumbnail: {
    width: 88,
    height: 88,
    borderRadius: STUDIO_METRICS.radiusSm
  },
  userDocRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: STUDIO_SPACING.sm
  },
  userDocChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: STUDIO_SPACING.xs,
    paddingHorizontal: STUDIO_SPACING.md,
    paddingVertical: STUDIO_SPACING.xs,
    borderRadius: STUDIO_METRICS.radiusXs,
    maxWidth: 220
  },
  userDocName: {
    fontSize: 12,
    fontWeight: '500',
    flexShrink: 1
  },
  assistantTurnBlock: {
    gap: STUDIO_SPACING.lg
  },
  liveThinkingBlock: {
    gap: STUDIO_SPACING.sm
  },
  liveThinkingHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: STUDIO_SPACING.sm
  },
  thinkingAccentDot: {
    width: 6,
    height: 6,
    borderRadius: 3
  },
  thinkingLeftRule: {
    borderLeftWidth: 2,
    paddingLeft: STUDIO_SPACING.lg
  },
  thinkingPreviewText: {
    fontSize: 13,
    lineHeight: 19
  },
  thinkingFullText: {
    fontSize: 13,
    lineHeight: 20
  },
  disclosureGroup: {
    gap: STUDIO_SPACING.sm
  },
  disclosureTrigger: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    minHeight: 28,
    gap: STUDIO_SPACING.xs
  },
  disclosureLabel: {
    fontSize: 12.5,
    fontWeight: '500',
    fontVariant: ['tabular-nums']
  },
  toolSummaryRow: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 32,
    gap: STUDIO_SPACING.sm
  },
  toolPulseDot: {
    width: 6,
    height: 6,
    borderRadius: 3
  },
  toolRunningLabel: {
    flex: 1,
    fontSize: 13,
    fontWeight: '500'
  },
  toolCompletedMicro: {
    fontSize: 11.5,
    fontVariant: ['tabular-nums']
  },
  toolTimelineCol: {
    borderLeftWidth: STUDIO_METRICS.hairlineWidth,
    marginLeft: STUDIO_SPACING.sm,
    paddingLeft: STUDIO_SPACING.lg,
    gap: STUDIO_SPACING.xs
  },
  toolStepRow: {
    minHeight: 36,
    borderRadius: STUDIO_METRICS.radiusXs,
    paddingHorizontal: STUDIO_SPACING.xs,
    flexDirection: 'row',
    alignItems: 'center',
    gap: STUDIO_SPACING.md
  },
  toolStepLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: STUDIO_SPACING.sm
  },
  toolStepVerb: {
    fontSize: 12.5,
    fontWeight: '500'
  },
  toolStepTarget: {
    flex: 1,
    fontSize: 12,
    textAlign: 'right'
  },
  toolStepMs: {
    fontSize: 11.5,
    fontVariant: ['tabular-nums']
  },
  streamingCursorRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: STUDIO_SPACING.xs
  },
  streamingDot: {
    width: 8,
    height: 8,
    borderRadius: 4
  },
  deliverableCard: {
    borderRadius: STUDIO_METRICS.radiusMd,
    borderWidth: STUDIO_METRICS.hairlineWidth,
    overflow: 'hidden'
  },
  deliverableHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: STUDIO_SPACING.lg,
    paddingVertical: STUDIO_SPACING.lg,
    gap: STUDIO_SPACING.md
  },
  deliverableTitleGroup: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: STUDIO_SPACING.md,
    minWidth: 0
  },
  deliverableTitle: {
    fontSize: 13.5,
    fontWeight: '600',
    flexShrink: 1
  },
  deliverableRightMeta: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: STUDIO_SPACING.sm
  },
  cardHairline: {
    height: STUDIO_METRICS.hairlineWidth
  },
  deliverableItemRow: {
    minHeight: 40,
    paddingHorizontal: STUDIO_SPACING.lg,
    paddingVertical: STUDIO_SPACING.md,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: STUDIO_SPACING.md
  },
  diffFileRowName: {
    flex: 1,
    fontSize: 12.5
  },
  diffAddText: {
    fontSize: 12.5,
    fontWeight: '600',
    fontVariant: ['tabular-nums']
  },
  diffDelText: {
    fontSize: 12.5,
    fontWeight: '600',
    fontVariant: ['tabular-nums']
  },
  diffAddSmall: {
    fontSize: 12,
    fontWeight: '600',
    fontVariant: ['tabular-nums']
  },
  diffDelSmall: {
    fontSize: 12,
    fontWeight: '600',
    fontVariant: ['tabular-nums']
  },
  deliverableMoreRow: {
    paddingHorizontal: STUDIO_SPACING.lg,
    paddingVertical: STUDIO_SPACING.md,
    borderTopWidth: STUDIO_METRICS.hairlineWidth
  },
  moreFilesText: {
    fontSize: 12
  },
  artifactRowTitle: {
    flex: 1,
    fontSize: 13,
    fontWeight: '500'
  },
  artifactKindMeta: {
    fontSize: 12
  },
  swarmCardPadding: {
    padding: STUDIO_SPACING.lg,
    gap: STUDIO_SPACING.md
  },
  swarmCardTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: STUDIO_SPACING.md
  },
  swarmDoneMeta: {
    fontSize: 12,
    fontVariant: ['tabular-nums']
  },
  swarmWorkersInlineRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: STUDIO_SPACING.lg
  },
  swarmInlineWorkerItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: STUDIO_SPACING.xs
  },
  swarmInlineWorkerText: {
    fontSize: 12
  },
  turnFooterRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: STUDIO_SPACING.md
  },
  turnFooterMeta: {
    flex: 1,
    fontVariant: ['tabular-nums']
  },
  turnFooterActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: STUDIO_SPACING.md
  },
  turnFooterIconBtn: {
    width: 36,
    height: 36,
    borderRadius: STUDIO_METRICS.radiusSm,
    alignItems: 'center',
    justifyContent: 'center'
  },
  footerAuxCol: {
    marginTop: STUDIO_SPACING.xl,
    gap: STUDIO_SPACING.lg
  },
  remoteGenRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: STUDIO_SPACING.md,
    paddingVertical: STUDIO_SPACING.xs
  },
  remoteGenText: {
    fontSize: 13,
    fontWeight: '500'
  },
  errorCard: {
    borderRadius: 12,
    borderWidth: STUDIO_METRICS.hairlineWidth,
    padding: STUDIO_SPACING.xl,
    gap: STUDIO_SPACING.lg
  },
  errorHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: STUDIO_SPACING.md
  },
  errorTitleGroup: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: STUDIO_SPACING.md
  },
  errorTitle: {
    flex: 1,
    fontSize: 14.5,
    fontWeight: '600'
  },
  errorDetail: {
    fontSize: 13,
    lineHeight: 19
  },
  errorActionsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: STUDIO_SPACING.md
  },
  errorPrimaryBtn: {
    minHeight: 40,
    paddingHorizontal: STUDIO_SPACING.xl,
    borderRadius: STUDIO_METRICS.radiusSm,
    alignItems: 'center',
    justifyContent: 'center'
  },
  errorPrimaryText: {
    fontSize: 13,
    fontWeight: '600'
  },
  errorSecondaryBtn: {
    minHeight: 40,
    paddingHorizontal: STUDIO_SPACING.xl,
    borderRadius: STUDIO_METRICS.radiusSm,
    borderWidth: STUDIO_METRICS.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center'
  },
  errorSecondaryText: {
    fontSize: 13,
    fontWeight: '600'
  },
  lightboxBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.94)'
  },
  lightboxCloseBtn: {
    alignSelf: 'flex-end',
    width: 48,
    height: 48,
    marginRight: STUDIO_SPACING.md,
    alignItems: 'center',
    justifyContent: 'center'
  },
  lightboxBody: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: STUDIO_SPACING.xl
  },
  lightboxImage: {
    width: '100%',
    height: '100%'
  },
  shareSheetModalRoot: {
    flex: 1,
    justifyContent: 'flex-end'
  },
  shareSheetBackdrop: {
    ...StyleSheet.absoluteFillObject
  },
  shareSheetSurface: {
    borderTopLeftRadius: STUDIO_METRICS.radiusLg,
    borderTopRightRadius: STUDIO_METRICS.radiusLg,
    borderTopWidth: STUDIO_METRICS.hairlineWidth,
    paddingHorizontal: STUDIO_SPACING.xl
  },
  shareSheetGrabber: {
    alignSelf: 'center',
    width: 36,
    height: 4,
    borderRadius: 2,
    marginTop: STUDIO_SPACING.md
  },
  shareSheetHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingTop: STUDIO_SPACING.lg,
    paddingBottom: STUDIO_SPACING.md
  },
  shareSheetTitle: {
    fontSize: 15.5,
    fontWeight: '600'
  },
  shareSheetCloseBtn: {
    width: 40,
    height: 40,
    alignItems: 'center',
    justifyContent: 'center'
  },
  shareActionsGroup: {
    borderRadius: STUDIO_METRICS.radiusMd,
    borderWidth: STUDIO_METRICS.hairlineWidth,
    overflow: 'hidden'
  },
  shareActionRow: {
    minHeight: STUDIO_METRICS.platformTouchTarget,
    paddingHorizontal: STUDIO_SPACING.xl,
    paddingVertical: STUDIO_SPACING.lg,
    flexDirection: 'row',
    alignItems: 'center',
    gap: STUDIO_SPACING.lg
  },
  shareActionLabel: {
    fontSize: 14.5,
    fontWeight: '500'
  }
});
