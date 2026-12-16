import React, { useMemo, useRef, useState } from 'react';
import {
  FlatList,
  KeyboardAvoidingView,
  LayoutAnimation,
  Platform,
  Pressable,
  Share,
  StyleSheet,
  Text,
  View
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { MobileActionSheet } from '../components/MobileActionSheet';
import { MobileArtifactModal } from '../components/MobileArtifactModal';
import { MobileComposer } from '../components/MobileComposer';
import {
  CanvasSparkleIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  DrawerMenuIcon,
  GitDiffIcon,
  NewChatIcon,
  SwarmNodesIcon
} from '../components/MobileIcons';
import { MobileSwarmSheet } from '../components/MobileSwarmSheet';
import { NodePillSwitcher } from '../components/NodePillSwitcher';
import {
  formatEngineBadgeLabel,
  POCKET_DIRECT_NODE_ID,
  type AgentEngineType,
  type MobileArtifactItem,
  type MobileChatMessage,
  type MobileStore,
  type MobileStoreSnapshot
} from '../core';
import type { MobileStrings, ResolvedMobileLocale } from '../i18n/mobile-i18n';
import { STUDIO_METRICS, type StudioPalette } from '../theme/monochrome-studio';
import {
  triggerLightImpactHaptic,
  triggerSelectionHaptic
} from '../utils/native-bridge';

export interface MobileChatScreenProps {
  store: MobileStore;
  snapshot: MobileStoreSnapshot;
  palette: StudioPalette;
  t: MobileStrings;
  locale: ResolvedMobileLocale;
  onOpenDrawer: () => void;
  onOpenAccount: () => void;
  onOpenSettings: () => void;
}

interface MarkdownSegment {
  kind: 'prose' | 'code';
  lang?: string;
  content: string;
}

function splitMarkdownSegments(text: string): MarkdownSegment[] {
  if (!text) return [];
  const regex = /```([a-zA-Z0-9_-]*)\n([\s\S]*?)```/g;
  const segments: MarkdownSegment[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = regex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      const prose = text.slice(lastIndex, match.index).trim();
      if (prose) {
        segments.push({ kind: 'prose', content: prose });
      }
    }
    segments.push({
      kind: 'code',
      lang: (match[1] ?? '').trim() || 'code',
      content: (match[2] ?? '').replace(/\n$/, '')
    });
    lastIndex = regex.lastIndex;
  }

  if (lastIndex < text.length) {
    const tail = text.slice(lastIndex).trim();
    if (tail) {
      segments.push({ kind: 'prose', content: tail });
    }
  }
  return segments;
}

export function MobileChatScreen({
  store,
  snapshot,
  palette,
  t,
  locale,
  onOpenDrawer,
  onOpenAccount,
  onOpenSettings
}: MobileChatScreenProps) {
  const insets = useSafeAreaInsets();
  const listRef = useRef<FlatList<MobileChatMessage> | null>(null);

  const [expandedThinkingIds, setExpandedThinkingIds] = useState<Record<string, boolean>>({});
  const [expandedToolIds, setExpandedToolIds] = useState<Record<string, boolean>>({});
  const [planExpanded, setPlanExpanded] = useState(false);
  const [swarmSheetState, setSwarmSheetState] = useState<{
    open: boolean;
    tab: 'swarm' | 'diff';
  }>({ open: false, tab: 'swarm' });
  const [activeArtifact, setActiveArtifact] = useState<MobileArtifactItem | null>(null);

  const isPocket = snapshot.selectedNodeId === POCKET_DIRECT_NODE_ID;
  const activeStandalone = store.getActiveStandaloneSession();
  const activeDirectModel =
    snapshot.directModels.find((m) => m.modelId === activeStandalone?.modelId) ??
    snapshot.directModels[0];

  const hostCache = !isPocket
    ? snapshot.hostWorkspaces[snapshot.selectedNodeId]
    : undefined;
  const activeHostDevice = !isPocket
    ? snapshot.hostDevices.find((d) => d.deviceId === snapshot.selectedNodeId)
    : undefined;
  const activeProjectId = hostCache?.selectedProjectId;
  const activeAgentId = hostCache?.selectedAgentId;
  const activeHostAgent =
    activeProjectId && activeAgentId
      ? (hostCache?.agentsByProject[activeProjectId] ?? []).find(
          (a) => a.agentId === activeAgentId
        )
      : undefined;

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

  const pendingApprovals =
    !isPocket && activeAgentId
      ? hostCache?.pendingApprovalsByAgent[activeAgentId] ?? []
      : [];
  const pendingChoices =
    !isPocket && activeAgentId
      ? hostCache?.pendingChoicesByAgent[activeAgentId] ?? []
      : [];
  const activePlan =
    !isPocket && activeAgentId
      ? hostCache?.activePlanByAgent[activeAgentId]
      : undefined;
  const activeSwarm =
    !isPocket && activeAgentId
      ? hostCache?.activeSwarmByAgent[activeAgentId]
      : undefined;
  const activeDiffs =
    !isPocket && activeAgentId
      ? hostCache?.diffsByAgent[activeAgentId] ?? []
      : [];

  const isRunning = isPocket
    ? snapshot.activeDirectStreaming
    : activeHostAgent?.lifecycleState === 'WORKING' ||
      messages.some((m) => m.streaming);

  const hasAnyDirectKey = Object.values(snapshot.directCredentials).some(
    (c) => Boolean(c?.apiKey)
  );

  const starterPrompts = useMemo(() => {
    if (isPocket) {
      return locale === 'zh-CN'
        ? [
            '速记产品灵感，整理成清晰的架构要点',
            '生成一个暗色极简的交互式 HTML 状态看板原型',
            '/plan 设计移动端断网草稿保护与离线队列方案'
          ]
        : [
            'Capture an architecture idea into crisp actionable bullets',
            'Generate a minimal dark interactive HTML status card prototype',
            '/plan Design an offline-first mobile sync & draft queue'
          ];
    }
    return locale === 'zh-CN'
      ? [
          '查看当前仓库未提交的 Git 改动并总结重点',
          '运行核心单元测试并排查潜在边界问题',
          '/swarm 并行审查跨端协议契约与异常处理'
        ]
      : [
          'Inspect uncommitted Git changes and summarize key edits',
          'Run core unit tests and diagnose edge cases',
          '/swarm Review cross-layer protocol contracts in parallel'
        ];
  }, [isPocket, locale]);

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

  const handleNewChat = () => {
    triggerLightImpactHaptic(snapshot.hapticsEnabled);
    if (isPocket) {
      store.createStandaloneSession();
      return;
    }
    if (activeHostDevice && activeProjectId) {
      const preferredEngine: AgentEngineType =
        activeHostDevice.engines.find((e) => e.available)?.engineType ?? 'native';
      void store
        .createRemoteAgentOnHost(activeHostDevice.deviceId, {
          projectId: activeProjectId,
          displayName: `${formatEngineBadgeLabel(preferredEngine)} · Mobile`,
          engineType: preferredEngine,
          modelId: activeHostAgent?.modelId ?? 'claude-sonnet-4-5',
          isolationMode: 'shared_tree'
        })
        .catch(() => undefined);
    }
  };

  const renderMessage = ({ item }: { item: MobileChatMessage }) => {
    if (item.role === 'system') {
      return (
        <View style={styles.systemRow}>
          <Text style={[styles.systemText, { color: palette.inkMuted }]}>
            {item.text}
          </Text>
        </View>
      );
    }

    if (item.role === 'user') {
      return (
        <View style={styles.userTurnRow}>
          <View style={[styles.userBubble, { backgroundColor: palette.userBubble }]}>
            {(item.attachments?.length ?? 0) > 0 || (item.fileAttachments?.length ?? 0) > 0 ? (
              <View style={styles.userAttachmentRow}>
                {(item.attachments ?? []).map((att, idx) => (
                  <Text
                    key={att.id ?? `uimg-${idx}`}
                    style={[styles.userAttachmentChip, { color: palette.inkSecondary }]}
                  >
                    [Image: {att.fileName ?? idx + 1}]
                  </Text>
                ))}
                {(item.fileAttachments ?? []).map((att) => (
                  <Text
                    key={att.id}
                    style={[styles.userAttachmentChip, { color: palette.inkSecondary }]}
                  >
                    [{att.fileName}]
                  </Text>
                ))}
              </View>
            ) : null}
            <Text selectable style={[styles.userText, { color: palette.inkPrimary }]}>
              {item.text}
            </Text>
          </View>
        </View>
      );
    }

    // Assistant Turn — Flat editorial layout on canvas (Zero outer message card!)
    const thinkingOpen = Boolean(expandedThinkingIds[item.id]);
    const toolsOpen = Boolean(expandedToolIds[item.id]);
    const toolSteps = item.toolSteps ?? [];
    const runningTool = toolSteps.find((s) => s.status === 'running');
    const msgArtifacts = artifactsByMessage.get(item.id) ?? [];
    const segments = splitMarkdownSegments(item.text);

    return (
      <View style={styles.assistantTurnBlock}>
        {/* Collapsed-by-default Reasoning Disclosure */}
        {item.thinking ? (
          <View style={styles.disclosureGroup}>
            <Pressable
              onPress={() => toggleThinking(item.id)}
              style={styles.disclosureTrigger}
            >
              {thinkingOpen ? (
                <ChevronDownIcon size={13} color={palette.inkMuted} />
              ) : (
                <ChevronRightIcon size={13} color={palette.inkMuted} />
              )}
              <Text style={[styles.disclosureLabel, { color: palette.inkMuted }]}>
                {t.thinkingSummary(thinkingOpen)}
              </Text>
            </Pressable>
            {thinkingOpen ? (
              <Text
                selectable
                style={[styles.thinkingBody, { color: palette.inkSecondary }]}
              >
                {item.thinking}
              </Text>
            ) : null}
          </View>
        ) : null}

        {/* Collapsed-by-default Tool Execution Timeline */}
        {toolSteps.length > 0 ? (
          <View style={styles.disclosureGroup}>
            <Pressable
              onPress={() => toggleTools(item.id)}
              style={styles.disclosureTrigger}
            >
              <View
                style={[
                  styles.toolPulseDot,
                  {
                    backgroundColor: runningTool ? palette.emerald : palette.inkMuted
                  }
                ]}
              />
              <Text style={[styles.disclosureLabel, { color: palette.inkMuted }]}>
                {runningTool
                  ? `${runningTool.toolName}…`
                  : t.toolStepsSummary(toolSteps.length, toolsOpen)}
              </Text>
              {toolsOpen ? (
                <ChevronDownIcon size={13} color={palette.inkMuted} />
              ) : (
                <ChevronRightIcon size={13} color={palette.inkMuted} />
              )}
            </Pressable>

            {toolsOpen ? (
              <View style={styles.toolStepsList}>
                {toolSteps.map((step) => (
                  <View key={step.callId} style={styles.toolStepRow}>
                    <Text
                      style={[
                        styles.toolStepName,
                        {
                          color:
                            step.status === 'failed'
                              ? palette.rose
                              : palette.inkSecondary,
                          fontFamily: STUDIO_METRICS.monoFont
                        }
                      ]}
                    >
                      {step.toolName}
                    </Text>
                    {step.filePath ? (
                      <Text
                        numberOfLines={1}
                        style={[
                          styles.toolStepFile,
                          {
                            color: palette.inkMuted,
                            fontFamily: STUDIO_METRICS.monoFont
                          }
                        ]}
                      >
                        {step.filePath}
                      </Text>
                    ) : null}
                    {step.durationMs !== undefined ? (
                      <Text style={[styles.toolStepMs, { color: palette.inkMuted }]}>
                        {step.durationMs}ms
                      </Text>
                    ) : null}
                  </View>
                ))}
              </View>
            ) : null}
          </View>
        ) : null}

        {/* Assistant Prose & Flat Code Surfaces */}
        {segments.length > 0 ? (
          segments.map((seg, idx) =>
            seg.kind === 'prose' ? (
              <Text
                key={idx}
                selectable
                style={[
                  styles.assistantProse,
                  {
                    color: item.kind === 'error' ? palette.rose : palette.inkPrimary
                  }
                ]}
              >
                {seg.content}
              </Text>
            ) : (
              <View
                key={idx}
                style={[styles.codeBlock, { backgroundColor: palette.codeSurface }]}
              >
                <View style={styles.codeHeader}>
                  <Text
                    style={[
                      styles.codeLang,
                      {
                        color: palette.inkMuted,
                        fontFamily: STUDIO_METRICS.monoFont
                      }
                    ]}
                  >
                    {seg.lang}
                  </Text>
                  <Pressable
                    hitSlop={8}
                    onPress={() => {
                      triggerSelectionHaptic(snapshot.hapticsEnabled);
                      void Share.share({ message: seg.content }).catch(() => undefined);
                    }}
                  >
                    <Text style={[styles.codeCopyLabel, { color: palette.inkSecondary }]}>
                      {t.copyCode}
                    </Text>
                  </Pressable>
                </View>
                <Text
                  selectable
                  style={[
                    styles.codeContent,
                    {
                      color: palette.inkPrimary,
                      fontFamily: STUDIO_METRICS.monoFont
                    }
                  ]}
                >
                  {seg.content}
                </Text>
              </View>
            )
          )
        ) : item.streaming ? (
          <View style={styles.streamingCursorRow}>
            <View style={[styles.streamingDot, { backgroundColor: palette.inkSecondary }]} />
          </View>
        ) : null}

        {/* Instant Fullscreen Live Canvas Triggers (HTML / SVG / Mermaid) */}
        {msgArtifacts.length > 0 ? (
          <View style={styles.artifactPillsRow}>
            {msgArtifacts.map((art) => (
              <Pressable
                key={art.id}
                onPress={() => {
                  triggerLightImpactHaptic(snapshot.hapticsEnabled);
                  setActiveArtifact(art);
                }}
                style={[styles.artifactPill, { backgroundColor: palette.elevated }]}
              >
                <CanvasSparkleIcon size={14} color={palette.inkPrimary} />
                <Text
                  numberOfLines={1}
                  style={[styles.artifactPillText, { color: palette.inkPrimary }]}
                >
                  {t.previewArtifact(art.title)}
                </Text>
              </Pressable>
            ))}
          </View>
        ) : null}
      </View>
    );
  };

  const completedPlanCount =
    activePlan?.steps.filter((s) => s.status === 'completed').length ?? 0;
  const totalDiffLines = activeDiffs.reduce(
    (acc, d) => ({ add: acc.add + d.additions, del: acc.del + d.deletions }),
    { add: 0, del: 0 }
  );

  const composerPlaceholder = isPocket
    ? t.composerPlaceholderPocket
    : t.composerPlaceholderHost(
        activeHostDevice?.name ?? 'Host',
        activeHostAgent?.displayName ?? 'Agent'
      );

  const activeModelLabel = isPocket
    ? activeDirectModel?.displayName ?? 'DeepSeek R1'
    : activeHostAgent
      ? formatEngineBadgeLabel(activeHostAgent.engineType)
      : 'Agent';

  const activeEffort = isPocket
    ? activeStandalone?.reasoningEffort ?? 'medium'
    : activeHostAgent?.reasoningEffort ?? 'default';

  const whisperCred =
    snapshot.directCredentials.openai ?? snapshot.directCredentials.custom;

  return (
    <View style={[styles.screen, { backgroundColor: palette.canvas }]}>
      {/* Top Safe-Area Navigation & Node Pill Bar */}
      <View
        style={[
          styles.topBar,
          {
            paddingTop: Math.max(8, insets.top),
            borderBottomColor: palette.hairline
          }
        ]}
      >
        <Pressable
          onPress={() => {
            triggerSelectionHaptic(snapshot.hapticsEnabled);
            onOpenDrawer();
          }}
          hitSlop={8}
          accessibilityRole="button"
          accessibilityLabel="Open workspace drawer"
          style={styles.navIconBtn}
        >
          <DrawerMenuIcon size={21} color={palette.inkPrimary} />
          {snapshot.totalUnreadCount > 0 ? (
            <View style={[styles.unreadBadgeDot, { backgroundColor: palette.amber }]} />
          ) : null}
        </Pressable>

        <NodePillSwitcher
          palette={palette}
          t={t}
          hapticsEnabled={snapshot.hapticsEnabled}
          selectedNodeId={snapshot.selectedNodeId}
          activeDirectModelName={activeDirectModel?.displayName ?? 'DeepSeek R1'}
          hostDevices={snapshot.hostDevices}
          hostWorkspaces={snapshot.hostWorkspaces}
          loggedIn={Boolean(snapshot.authSession)}
          onSelectPocketDirect={() => void store.selectNode(POCKET_DIRECT_NODE_ID)}
          onSelectHostNode={(id) => void store.selectNode(id)}
          onSelectHostAgent={(devId, projId, agtId) =>
            void store.selectRemoteAgent(devId, projId, agtId)
          }
          onSpawnHostEngineAgent={(devId, projId, engineType) => {
            void store
              .createRemoteAgentOnHost(devId, {
                projectId: projId,
                displayName: `${formatEngineBadgeLabel(engineType)} · Go`,
                engineType,
                modelId: 'claude-sonnet-4-5',
                isolationMode: 'shared_tree'
              })
              .catch(() => undefined);
          }}
          onOpenAccount={onOpenAccount}
        />

        <View style={styles.rightNavActions}>
          {!isPocket && (activeSwarm || activeDiffs.length > 0) ? (
            <Pressable
              onPress={() => {
                triggerSelectionHaptic(snapshot.hapticsEnabled);
                setSwarmSheetState({
                  open: true,
                  tab: activeSwarm ? 'swarm' : 'diff'
                });
              }}
              hitSlop={6}
              style={[styles.telemetryPill, { backgroundColor: palette.elevated }]}
            >
              {activeSwarm ? (
                <>
                  <SwarmNodesIcon size={14} color={palette.emerald} />
                  <Text style={[styles.telemetryPillText, { color: palette.inkPrimary }]}>
                    {activeSwarm.workers.length}
                  </Text>
                </>
              ) : (
                <>
                  <GitDiffIcon size={14} color={palette.inkSecondary} />
                  <Text style={[styles.telemetryAdd, { color: palette.emerald }]}>
                    +{totalDiffLines.add}
                  </Text>
                </>
              )}
            </Pressable>
          ) : null}

          <Pressable
            onPress={handleNewChat}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel={t.newSession}
            style={styles.navIconBtn}
          >
            <NewChatIcon size={19} color={palette.inkPrimary} />
          </Pressable>
        </View>
      </View>

      {/* Non-Intrusive Reconnect / Diagnostic Strip */}
      {!isPocket && snapshot.relayState === 'reconnecting' ? (
        <View style={[styles.statusStrip, { backgroundColor: palette.amberSoft }]}>
          <Text style={[styles.statusStripText, { color: palette.amber }]}>
            {t.reconnectingRelay}
          </Text>
        </View>
      ) : null}

      {snapshot.lastBannerError ? (
        <Pressable
          onPress={() => {
            store.clearBannerError();
            if (isPocket && !hasAnyDirectKey) {
              onOpenSettings();
            }
          }}
          style={[styles.statusStrip, { backgroundColor: palette.roseSoft }]}
        >
          <Text
            numberOfLines={2}
            style={[styles.statusStripText, { color: palette.rose }]}
          >
            {snapshot.lastBannerError}
          </Text>
        </Pressable>
      ) : null}

      {/* Compact Collapsible Live Execution Plan Strip */}
      {activePlan && activePlan.steps.length > 0 ? (
        <Pressable
          onPress={() => {
            triggerSelectionHaptic(snapshot.hapticsEnabled);
            setPlanExpanded((v) => !v);
          }}
          style={[
            styles.planStrip,
            {
              backgroundColor: palette.rail,
              borderBottomColor: palette.hairline
            }
          ]}
        >
          <View style={styles.planSummaryRow}>
            <Text style={[styles.planProgressLabel, { color: palette.inkPrimary }]}>
              {t.planProgress(completedPlanCount, activePlan.steps.length)}
            </Text>
            <Text
              numberOfLines={1}
              style={[styles.planCurrentStep, { color: palette.inkSecondary }]}
            >
              {activePlan.steps.find((s) => s.status === 'in_progress')?.title ??
                activePlan.title ??
                activePlan.steps[0]?.title}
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
                <Text
                  key={step.id}
                  style={[
                    styles.planStepItem,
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
                  {step.status === 'completed'
                    ? '✓ '
                    : step.status === 'in_progress'
                      ? '● '
                      : '○ '}
                  {step.title}
                </Text>
              ))}
            </View>
          ) : null}
        </Pressable>
      ) : null}

      {/* Main Conversation Stream + Keyboard-Safe Thumb Zone */}
      <KeyboardAvoidingView
        style={styles.flexOne}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        {messages.length === 0 ? (
          <View style={styles.emptyContainer}>
            <Text style={[styles.emptyTitle, { color: palette.inkPrimary }]}>
              {isPocket
                ? t.emptyPocketTitle
                : t.emptyHostTitle(activeHostDevice?.name ?? 'Host')}
            </Text>
            <Text style={[styles.emptySub, { color: palette.inkSecondary }]}>
              {isPocket ? t.emptyPocketSub : t.emptyHostSub}
            </Text>

            <View style={styles.starterChipsCol}>
              {starterPrompts.map((promptText, idx) => (
                <Pressable
                  key={idx}
                  onPress={() => {
                    triggerSelectionHaptic(snapshot.hapticsEnabled);
                    store.setDraftForActiveTarget(promptText);
                  }}
                  style={({ pressed }) => [
                    styles.starterRow,
                    {
                      backgroundColor: pressed ? palette.field : palette.elevated
                    }
                  ]}
                >
                  <Text style={[styles.starterText, { color: palette.inkPrimary }]}>
                    {promptText}
                  </Text>
                </Pressable>
              ))}
            </View>

            {isPocket && !hasAnyDirectKey ? (
              <Pressable
                onPress={onOpenSettings}
                style={styles.quickKeyHintRow}
              >
                <Text style={[styles.quickKeyHintText, { color: palette.inkSecondary }]}>
                  {t.quickKeyBannerTitle}{' '}
                  <Text style={{ color: palette.inkPrimary, fontWeight: '600' }}>
                    {t.quickKeyConfigureCta}
                  </Text>
                </Text>
              </Pressable>
            ) : null}
          </View>
        ) : (
          <FlatList
            ref={listRef}
            data={messages}
            keyExtractor={(item) => item.id}
            renderItem={renderMessage}
            contentContainerStyle={styles.messageListContent}
            keyboardDismissMode="interactive"
            keyboardShouldPersistTaps="handled"
            onContentSizeChange={() => {
              if (isRunning) {
                listRef.current?.scrollToEnd({ animated: true });
              }
            }}
          />
        )}

        {/* Docked "One-Tap Approve / Answer Choice" Tray (Never locks composer!) */}
        <MobileActionSheet
          palette={palette}
          t={t}
          hapticsEnabled={snapshot.hapticsEnabled}
          pendingApprovals={pendingApprovals}
          pendingChoices={pendingChoices}
          onRespondApproval={({ approval, approved, rememberForSession, feedback }) => {
            void store
              .respondToToolApproval({
                approval,
                approved,
                rememberForSession,
                feedback
              })
              .catch(() => undefined);
          }}
          onRespondChoice={({ choice, selectedOptionIds, customText }) => {
            void store
              .respondToUserChoice({
                choice,
                selectedOptionIds,
                customText
              })
              .catch(() => undefined);
          }}
        />

        {/* Thumb-Zone Floating Composer */}
        <MobileComposer
          palette={palette}
          t={t}
          locale={locale}
          hapticsEnabled={snapshot.hapticsEnabled}
          draftText={store.getActiveDraft()}
          placeholder={composerPlaceholder}
          isRunning={isRunning}
          isPocketMode={isPocket}
          activeModelLabel={activeModelLabel}
          activeEffort={activeEffort}
          availableModels={snapshot.directModels}
          openAiWhisperCredential={
            whisperCred
              ? { apiKey: whisperCred.apiKey, baseUrl: whisperCred.baseUrl }
              : undefined
          }
          bottomInset={insets.bottom}
          onChangeDraft={(txt) => store.setDraftForActiveTarget(txt)}
          onSelectModel={(modelId) => store.setActiveDirectModel(modelId)}
          onSelectEffort={(eff) => store.setActiveReasoningEffort(eff)}
          onSend={(txt, imgs, docs) => {
            // If a single-choice/custom-input question is pending and user typed a direct answer,
            // resolve the pending choice cleanly when allowCustomInput is true!
            const activeChoice = pendingChoices[0];
            if (
              !isPocket &&
              activeChoice &&
              activeChoice.allowCustomInput !== false &&
              imgs.length === 0 &&
              docs.length === 0 &&
              !txt.trim().startsWith('/')
            ) {
              store.setDraftForActiveTarget('');
              void store
                .respondToUserChoice({
                  choice: activeChoice,
                  selectedOptionIds: [],
                  customText: txt.trim()
                })
                .catch(() => undefined);
              return;
            }

            void store
              .sendPrompt(txt, {
                attachments: imgs.length > 0 ? imgs : undefined,
                fileAttachments: docs.length > 0 ? docs : undefined
              })
              .catch(() => undefined);
          }}
          onStop={() => store.stopActiveRun()}
        />
      </KeyboardAvoidingView>

      {/* Swarm Kanban & Code Diff Bottom Sheet */}
      <MobileSwarmSheet
        visible={swarmSheetState.open}
        initialTab={swarmSheetState.tab}
        palette={palette}
        t={t}
        hapticsEnabled={snapshot.hapticsEnabled}
        swarm={activeSwarm}
        diffs={activeDiffs}
        onStopAllSwarm={
          !isPocket && activeProjectId && activeSwarm
            ? () => {
                void store
                  .getRelayClient()
                  .stopAllSwarm(snapshot.selectedNodeId, {
                    projectId: activeProjectId,
                    coordinatorAgentId: activeSwarm.coordinatorAgentId
                  })
                  .catch(() => undefined);
              }
            : undefined
        }
        onClose={() => setSwarmSheetState((s) => ({ ...s, open: false }))}
      />

      {/* Fullscreen Live HTML / SVG / Mermaid Artifact Canvas */}
      <MobileArtifactModal
        visible={activeArtifact !== null}
        artifact={activeArtifact}
        palette={palette}
        t={t}
        hapticsEnabled={snapshot.hapticsEnabled}
        onClose={() => setActiveArtifact(null)}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1
  },
  flexOne: {
    flex: 1
  },
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 10,
    paddingBottom: 8,
    borderBottomWidth: STUDIO_METRICS.hairlineWidth
  },
  navIconBtn: {
    width: STUDIO_METRICS.minTouchTarget,
    height: STUDIO_METRICS.minTouchTarget,
    alignItems: 'center',
    justifyContent: 'center'
  },
  unreadBadgeDot: {
    position: 'absolute',
    top: 10,
    right: 9,
    width: 7.5,
    height: 7.5,
    borderRadius: 4
  },
  rightNavActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2
  },
  telemetryPill: {
    flexDirection: 'row',
    alignItems: 'center',
    height: 32,
    paddingHorizontal: 10,
    borderRadius: STUDIO_METRICS.radiusPill,
    gap: 5
  },
  telemetryPillText: {
    fontSize: 12.5,
    fontWeight: '600',
    fontVariant: ['tabular-nums']
  },
  telemetryAdd: {
    fontSize: 12,
    fontWeight: '600',
    fontVariant: ['tabular-nums']
  },
  statusStrip: {
    paddingHorizontal: 16,
    paddingVertical: 8
  },
  statusStripText: {
    fontSize: 12.5,
    lineHeight: 17,
    fontWeight: '500'
  },
  planStrip: {
    paddingHorizontal: 16,
    paddingVertical: 9,
    borderBottomWidth: STUDIO_METRICS.hairlineWidth,
    gap: 6
  },
  planSummaryRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8
  },
  planProgressLabel: {
    fontSize: 12,
    fontWeight: '600',
    fontVariant: ['tabular-nums']
  },
  planCurrentStep: {
    fontSize: 12.5,
    flex: 1
  },
  planStepsList: {
    gap: 4,
    paddingTop: 2
  },
  planStepItem: {
    fontSize: 12.5,
    lineHeight: 18
  },
  emptyContainer: {
    flex: 1,
    justifyContent: 'center',
    paddingHorizontal: 24,
    gap: 12
  },
  emptyTitle: {
    fontSize: 22,
    fontWeight: '600',
    letterSpacing: -0.3
  },
  emptySub: {
    fontSize: 14.5,
    lineHeight: 21
  },
  starterChipsCol: {
    marginTop: 8,
    gap: 8
  },
  starterRow: {
    minHeight: 46,
    borderRadius: STUDIO_METRICS.radiusMd,
    paddingHorizontal: 14,
    paddingVertical: 12,
    justifyContent: 'center'
  },
  starterText: {
    fontSize: 14,
    lineHeight: 19
  },
  quickKeyHintRow: {
    marginTop: 6,
    paddingVertical: 8
  },
  quickKeyHintText: {
    fontSize: 13,
    lineHeight: 19
  },
  messageListContent: {
    paddingHorizontal: 16,
    paddingTop: 14,
    paddingBottom: 18,
    gap: 18
  },
  systemRow: {
    alignItems: 'center',
    paddingVertical: 4
  },
  systemText: {
    fontSize: 12,
    textAlign: 'center'
  },
  userTurnRow: {
    alignItems: 'flex-end'
  },
  userBubble: {
    maxWidth: '85%',
    borderRadius: 18,
    paddingHorizontal: 14,
    paddingVertical: 10,
    gap: 4
  },
  userAttachmentRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6
  },
  userAttachmentChip: {
    fontSize: 11.5
  },
  userText: {
    fontSize: 15.5,
    lineHeight: 22
  },
  assistantTurnBlock: {
    gap: 10
  },
  disclosureGroup: {
    gap: 6
  },
  disclosureTrigger: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 28,
    gap: 6
  },
  disclosureLabel: {
    fontSize: 12.5,
    fontWeight: '500'
  },
  thinkingBody: {
    fontSize: 13.5,
    lineHeight: 20,
    paddingLeft: 14
  },
  toolPulseDot: {
    width: 6,
    height: 6,
    borderRadius: 3
  },
  toolStepsList: {
    paddingLeft: 14,
    gap: 5
  },
  toolStepRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8
  },
  toolStepName: {
    fontSize: 12
  },
  toolStepFile: {
    fontSize: 11.5,
    flex: 1
  },
  toolStepMs: {
    fontSize: 11.5,
    fontVariant: ['tabular-nums']
  },
  assistantProse: {
    fontSize: 15.5,
    lineHeight: 23.5
  },
  codeBlock: {
    borderRadius: STUDIO_METRICS.radiusMd,
    paddingHorizontal: 12,
    paddingVertical: 10,
    gap: 6
  },
  codeHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between'
  },
  codeLang: {
    fontSize: 11.5,
    textTransform: 'lowercase'
  },
  codeCopyLabel: {
    fontSize: 12,
    fontWeight: '500'
  },
  codeContent: {
    fontSize: 12.5,
    lineHeight: 18.5
  },
  streamingCursorRow: {
    height: 20,
    justifyContent: 'center'
  },
  streamingDot: {
    width: 7,
    height: 7,
    borderRadius: 3.5
  },
  artifactPillsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    marginTop: 2
  },
  artifactPill: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 40,
    paddingHorizontal: 13,
    borderRadius: STUDIO_METRICS.radiusMd,
    gap: 8
  },
  artifactPillText: {
    fontSize: 13.5,
    fontWeight: '600',
    flexShrink: 1
  }
});
