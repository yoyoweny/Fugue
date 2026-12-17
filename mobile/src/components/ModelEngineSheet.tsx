import React, { useEffect, useMemo, useState } from 'react';
import {
  Keyboard,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  formatEngineBadgeLabel,
  POCKET_DIRECT_NODE_ID,
  type AcpAgentDescriptor,
  type AgentEngineType,
  type DirectVendorSlotId,
  type HostNodeSummary,
  type MobileDirectModelSpec,
  type MobileStore,
  type MobileStoreSnapshot,
  type ReasoningEffortLevel
} from '../core';
import {
  formatCompactModelShortName,
  resolveMobileStrings,
  type MobileStrings,
  type ResolvedMobileLocale
} from '../i18n/mobile-i18n';
import {
  STUDIO_METRICS,
  STUDIO_SPACING,
  type StudioPalette
} from '../theme/monochrome-studio';
import {
  triggerLightImpactHaptic,
  triggerSelectionHaptic,
  triggerSuccessHaptic,
  triggerWarningHaptic
} from '../utils/native-bridge';
import {
  BoltIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CloseIcon,
  FolderIcon,
  LaptopHostIcon,
  PlatformDeviceIcon,
  PlusIcon,
  SearchIcon,
  SparkleEngineIcon,
  TerminalIcon
} from './MobileIcons';

export interface ModelEngineSheetProps {
  visible: boolean;
  store: MobileStore;
  snapshot: MobileStoreSnapshot;
  palette: StudioPalette;
  t: MobileStrings;
  locale?: ResolvedMobileLocale;
  onClose: () => void;
  onOpenConfigureProviders: (slot?: DirectVendorSlotId) => void;
  onOpenQuickProvider?: () => void;
  onOpenConnectHost?: (initialTab?: 'qr' | 'lan') => void;
  onOpenSwitchHost?: () => void;
}

type ContextSegmentId = 'models' | 'computers';

const EFFORT_LEVELS: readonly ReasoningEffortLevel[] = ['low', 'medium', 'high', 'max'];

interface HostEngineOption {
  engineType: AgentEngineType;
  displayName: string;
  modelSubtitle?: string;
  isAcp: boolean;
}

function formatCompactAcpLabel(engineType: AgentEngineType): string {
  switch (engineType) {
    case 'acp:claude-code':
      return 'Claude';
    case 'acp:codex':
    case 'bridge:codex':
      return 'Codex';
    case 'acp:gemini':
      return 'Gemini';
    case 'acp:dsh':
      return 'DSH';
    case 'acp:opencode':
    case 'bridge:opencode':
      return 'OpenCode';
    case 'native':
      return 'Native';
    default:
      return formatEngineBadgeLabel(engineType);
  }
}

export function ModelEngineSheet({
  visible,
  store,
  snapshot,
  palette,
  t,
  locale,
  onClose,
  onOpenConfigureProviders,
  onOpenQuickProvider,
  onOpenConnectHost,
  onOpenSwitchHost
}: ModelEngineSheetProps) {
  const insets = useSafeAreaInsets();
  const effectiveLocale: ResolvedMobileLocale =
    locale ?? resolveMobileStrings(snapshot.localePreference).locale;

  const [activeSegment, setActiveSegment] = useState<ContextSegmentId>('models');
  const [probedAcpAgents, setProbedAcpAgents] = useState<AcpAgentDescriptor[]>([]);
  const [acpSwitchMode, setAcpSwitchMode] = useState<'continue' | 'new'>('continue');
  const [switchingEngine, setSwitchingEngine] = useState<string | null>(null);
  const [offlineExpanded, setOfflineExpanded] = useState(false);
  const [filterText, setFilterText] = useState('');
  const [keyboardVisible, setKeyboardVisible] = useState(false);
  const [openProjectPickerHostId, setOpenProjectPickerHostId] = useState<string | null>(
    null
  );

  const isPocket = snapshot.selectedNodeId === POCKET_DIRECT_NODE_ID;
  const activeStandalone = store.getActiveStandaloneSession();
  const activeDirectModel =
    snapshot.directModels.find((m) => m.modelId === activeStandalone?.modelId) ??
    snapshot.directModels[0];

  const hostDevice = !isPocket
    ? snapshot.hostDevices.find((h) => h.deviceId === snapshot.selectedNodeId)
    : undefined;
  const hostCache = !isPocket
    ? snapshot.hostWorkspaces[snapshot.selectedNodeId]
    : undefined;
  const activeProjectId =
    hostCache?.selectedProjectId ?? hostCache?.projects[0]?.projectId;
  const activeAgentId = hostCache?.selectedAgentId;
  const activeRemoteAgent =
    activeProjectId && activeAgentId
      ? (hostCache?.agentsByProject[activeProjectId] ?? []).find(
          (a) => a.agentId === activeAgentId
        )
      : undefined;

  useEffect(() => {
    if (visible) {
      setActiveSegment('models');
      setFilterText('');
      setOpenProjectPickerHostId(null);
    } else {
      setKeyboardVisible(false);
    }
  }, [visible]);

  useEffect(() => {
    if (!visible) {
      return;
    }
    const showEvent = Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow';
    const hideEvent = Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide';
    const showSub = Keyboard.addListener(showEvent, () => {
      setKeyboardVisible(true);
    });
    const hideSub = Keyboard.addListener(hideEvent, () => {
      setKeyboardVisible(false);
    });
    return () => {
      showSub.remove();
      hideSub.remove();
    };
  }, [visible]);

  // Probe ready Universal ACP engines when opened in Host mode
  useEffect(() => {
    if (!visible || isPocket) {
      return;
    }
    let cancelled = false;
    void store
      .listHostAcpAgents(snapshot.selectedNodeId)
      .then((agents) => {
        if (!cancelled) {
          setProbedAcpAgents(agents);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setProbedAcpAgents([]);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [isPocket, snapshot.selectedNodeId, store, visible]);

  const orderedVendorSlots = useMemo(
    (): readonly { slotId: DirectVendorSlotId; title: string }[] => [
      { slotId: 'deepseek', title: 'DeepSeek' },
      { slotId: 'anthropic', title: 'Anthropic' },
      { slotId: 'openai', title: 'OpenAI' },
      { slotId: 'gemini', title: 'Google Gemini' },
      { slotId: 'custom', title: t.quickProviderCustomVendor }
    ],
    [t.quickProviderCustomVendor]
  );

  // Group direct models strictly by configured API key providers
  const configuredGroups = useMemo(() => {
    const groups: Array<{
      slotId: DirectVendorSlotId;
      title: string;
      models: MobileDirectModelSpec[];
    }> = [];

    for (const vendor of orderedVendorSlots) {
      const cred = snapshot.directCredentials[vendor.slotId];
      if (!cred || !cred.apiKey.trim()) {
        continue;
      }
      const models = snapshot.directModels.filter(
        (m) => m.slotId === vendor.slotId && m.enabled
      );
      if (models.length > 0) {
        groups.push({
          slotId: vendor.slotId,
          title: vendor.title,
          models
        });
      }
    }
    return groups;
  }, [orderedVendorSlots, snapshot.directCredentials, snapshot.directModels]);

  // Ready Universal ACP + Native engines on the selected desktop host
  const hostEngineOptions = useMemo((): HostEngineOption[] => {
    if (isPocket) return [];
    const byEngine = new Map<AgentEngineType, HostEngineOption>();

    const nativeCap = hostDevice?.engines.find((e) => e.engineType === 'native');
    byEngine.set('native', {
      engineType: 'native',
      displayName: 'Fugue Native',
      modelSubtitle:
        activeRemoteAgent?.engineType === 'native' && activeRemoteAgent.modelId
          ? activeRemoteAgent.modelId
          : nativeCap?.modelId || 'Claude Sonnet 4.5',
      isAcp: false
    });

    for (const cap of hostDevice?.engines ?? []) {
      if (!cap.available || cap.engineType === 'native') continue;
      byEngine.set(cap.engineType, {
        engineType: cap.engineType,
        displayName: formatEngineBadgeLabel(cap.engineType),
        ...(cap.modelId ? { modelSubtitle: cap.modelId } : {}),
        isAcp: true
      });
    }

    for (const acp of probedAcpAgents) {
      if (!acp.available) continue;
      byEngine.set(acp.engineType, {
        engineType: acp.engineType,
        displayName: acp.displayName || formatEngineBadgeLabel(acp.engineType),
        ...(acp.defaultModel ? { modelSubtitle: acp.defaultModel } : {}),
        isAcp: true
      });
    }

    if (activeRemoteAgent && !byEngine.has(activeRemoteAgent.engineType)) {
      byEngine.set(activeRemoteAgent.engineType, {
        engineType: activeRemoteAgent.engineType,
        displayName: formatEngineBadgeLabel(activeRemoteAgent.engineType),
        ...(activeRemoteAgent.modelId ? { modelSubtitle: activeRemoteAgent.modelId } : {}),
        isAcp: activeRemoteAgent.engineType !== 'native'
      });
    }

    return Array.from(byEngine.values());
  }, [activeRemoteAgent, hostDevice?.engines, isPocket, probedAcpAgents]);

  const normalizedFilter = filterText.trim().toLowerCase();

  const filteredHosts = useMemo(() => {
    if (!normalizedFilter) {
      return snapshot.hostDevices;
    }
    return snapshot.hostDevices.filter((host) => {
      if (host.name.toLowerCase().includes(normalizedFilter)) {
        return true;
      }
      if (host.platform.toLowerCase().includes(normalizedFilter)) {
        return true;
      }
      const cache = snapshot.hostWorkspaces[host.deviceId];
      if (!cache) return false;
      return cache.projects.some((p) =>
        p.name.toLowerCase().includes(normalizedFilter)
      );
    });
  }, [normalizedFilter, snapshot.hostDevices, snapshot.hostWorkspaces]);

  const onlineHosts = useMemo(
    () => filteredHosts.filter((h) => h.online),
    [filteredHosts]
  );
  const offlineHosts = useMemo(
    () => filteredHosts.filter((h) => !h.online),
    [filteredHosts]
  );
  const showOfflineRows = offlineExpanded || normalizedFilter.length > 0;

  const currentDirectShortModel = formatCompactModelShortName(
    activeDirectModel?.displayName ?? activeStandalone?.modelId ?? 'R1'
  );
  const syncedDeviceCount = Math.max(1, snapshot.accountDevices.length);
  const generalChatSubtitle =
    snapshot.authSession && snapshot.e2eeUnlocked
      ? t.generalChatSyncedCountDesc(syncedDeviceCount)
      : t.generalChatGuestDesc;

  const currentEffort: ReasoningEffortLevel = isPocket
    ? (activeStandalone?.reasoningEffort ?? 'medium')
    : (activeRemoteAgent?.reasoningEffort ?? 'medium');

  const showReasoningBar =
    activeSegment === 'models' &&
    (isPocket ? Boolean(activeDirectModel?.supportsThinking) : true);

  const getEffortLabel = (eff: ReasoningEffortLevel): string => {
    switch (eff) {
      case 'low':
        return t.effortShortLow;
      case 'medium':
        return t.effortShortMedium;
      case 'high':
        return t.effortShortHigh;
      case 'max':
        return t.effortShortMax;
      default:
        return eff;
    }
  };

  const handleSelectEffort = (effort: ReasoningEffortLevel) => {
    triggerSelectionHaptic(snapshot.hapticsEnabled);
    store.setActiveReasoningEffort(effort);

    if (!isPocket && activeAgentId) {
      const deviceId = snapshot.selectedNodeId;
      const lanRecord = snapshot.lanHosts.find((h) => h.deviceId === deviceId);
      const rpcParams = { agentId: activeAgentId, reasoningEffort: effort };
      if (lanRecord) {
        void store
          .getLanClient()
          .callRpc(
            { host: lanRecord.host, port: lanRecord.port, token: lanRecord.token },
            'agent.updateConfig',
            rpcParams
          )
          .catch(() => undefined);
      } else {
        void store
          .getRelayClient()
          .callRpc(deviceId, 'agent.updateConfig', rpcParams)
          .catch(() => undefined);
      }
    }
  };

  const handleSelectHostEngine = async (option: HostEngineOption) => {
    if (switchingEngine) return;
    const deviceId = snapshot.selectedNodeId;
    if (!activeProjectId) {
      onClose();
      return;
    }

    triggerLightImpactHaptic(snapshot.hapticsEnabled);
    setSwitchingEngine(option.engineType);

    try {
      const targetModelId =
        option.modelSubtitle ||
        activeRemoteAgent?.modelId ||
        'claude-sonnet-4-5';

      if (acpSwitchMode === 'new' || !activeAgentId) {
        await store.createRemoteAgentOnHost(deviceId, {
          projectId: activeProjectId,
          displayName: option.displayName,
          engineType: option.engineType,
          modelId: targetModelId,
          isolationMode: 'shared_tree',
          reasoningEffort: currentEffort
        });
      } else {
        const lanRecord = snapshot.lanHosts.find((h) => h.deviceId === deviceId);
        const updateParams = {
          agentId: activeAgentId,
          engineType: option.engineType,
          ...(option.modelSubtitle ? { modelId: option.modelSubtitle } : {}),
          reasoningEffort: currentEffort
        };
        if (lanRecord) {
          await store.getLanClient().callRpc(
            { host: lanRecord.host, port: lanRecord.port, token: lanRecord.token },
            'agent.updateConfig',
            updateParams
          );
        } else {
          await store
            .getRelayClient()
            .callRpc(deviceId, 'agent.updateConfig', updateParams);
        }
        await store.refreshHostWorkspace(deviceId);
      }

      triggerSuccessHaptic(snapshot.hapticsEnabled);
      onClose();
    } catch {
      triggerWarningHaptic(snapshot.hapticsEnabled);
    } finally {
      setSwitchingEngine(null);
    }
  };

  const handleSelectGeneralChat = () => {
    triggerSelectionHaptic(snapshot.hapticsEnabled);
    void store.selectNode(POCKET_DIRECT_NODE_ID);
    onClose();
  };

  const handleSelectHost = (host: HostNodeSummary) => {
    triggerSelectionHaptic(snapshot.hapticsEnabled);
    if (!host.online && store.isLanNode(host.deviceId)) {
      void store.reconnectLanHost(host.deviceId).catch(() => undefined);
    }
    void store.selectNode(host.deviceId);
    onClose();
  };

  const handleSelectProject = async (hostId: string, projectId: string) => {
    triggerSelectionHaptic(snapshot.hapticsEnabled);
    setOpenProjectPickerHostId(null);
    const cache = snapshot.hostWorkspaces[hostId];
    const cachedAgents = (cache?.agentsByProject[projectId] ?? []).filter(
      (a) => !a.archivedAt
    );
    if (cachedAgents.length > 0 && cachedAgents[0]) {
      await store.selectRemoteAgent(hostId, projectId, cachedAgents[0].agentId);
      onClose();
      return;
    }

    try {
      const lanRecord = snapshot.lanHosts.find((h) => h.deviceId === hostId);
      const agents = lanRecord
        ? await store.getLanClient().listAgents(
            {
              host: lanRecord.host,
              port: lanRecord.port,
              token: lanRecord.token
            },
            projectId
          )
        : await store.getRelayClient().listAgents(hostId, projectId);
      const activeList = agents.filter((a) => !a.archivedAt);
      const targetAgent = activeList[0] ?? agents[0];
      if (targetAgent) {
        await store.selectRemoteAgent(hostId, projectId, targetAgent.agentId);
      } else {
        await store.createRemoteAgentOnHost(hostId, {
          projectId,
          displayName: t.newSession,
          engineType: 'native',
          modelId: 'claude-sonnet-4-5',
          isolationMode: 'shared_tree'
        });
      }
      onClose();
    } catch {
      await store.selectNode(hostId);
      onClose();
    }
  };

  const handleTriggerConnectComputer = () => {
    triggerLightImpactHaptic(snapshot.hapticsEnabled);
    onClose();
    if (onOpenConnectHost) {
      onOpenConnectHost('qr');
    } else if (onOpenSwitchHost) {
      onOpenSwitchHost();
    }
  };

  const modelsTabLabel = isPocket
    ? t.settingsRowModels
    : effectiveLocale === 'zh-CN'
      ? '引擎'
      : 'Engines';

  return (
    <Modal
      visible={visible}
      transparent
      statusBarTranslucent={true}
      animationType="slide"
      onRequestClose={onClose}
    >
      <KeyboardAvoidingView style={styles.modalRoot} behavior="padding">
        <Pressable
          style={[styles.scrim, { backgroundColor: palette.scrim }]}
          onPress={onClose}
        />

        <View
          style={[
            styles.sheet,
            {
              backgroundColor: palette.rail,
              borderTopColor: palette.hairline,
              paddingBottom: keyboardVisible
                ? STUDIO_SPACING.lg
                : Math.max(STUDIO_SPACING.xl, insets.bottom + STUDIO_SPACING.md)
            }
          ]}
        >
          <View style={styles.handleRow}>
            <View
              style={[styles.dragHandle, { backgroundColor: palette.hairlineStrong }]}
            />
          </View>

          <View style={styles.headerRow}>
            <Text
              maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
              style={[styles.sheetTitle, { color: palette.inkPrimary }]}
            >
              {activeSegment === 'computers'
                ? t.switchHostSheetTitle
                : isPocket
                  ? t.modelEngineTitleDirect
                  : t.modelEngineTitleHost}
            </Text>
            <Pressable
              onPress={onClose}
              hitSlop={8}
              accessibilityRole="button"
              accessibilityLabel={t.close}
              style={styles.closeBtn}
            >
              <CloseIcon size={18} color={palette.inkSecondary} />
            </Pressable>
          </View>

          {/* Unified Context Switcher 2-Segment Bar: Models / Engines | Computers (Spec §1.2) */}
          <View style={styles.topSegmentWrap}>
            <View style={[styles.segmentedTrack, { backgroundColor: palette.field }]}>
              {(
                [
                  { id: 'models', label: modelsTabLabel },
                  { id: 'computers', label: t.drawerHostsSection }
                ] as const
              ).map((seg) => {
                const selected = activeSegment === seg.id;
                return (
                  <Pressable
                    key={seg.id}
                    onPress={() => {
                      triggerSelectionHaptic(snapshot.hapticsEnabled);
                      setActiveSegment(seg.id);
                    }}
                    style={[
                      styles.segmentBtn,
                      {
                        backgroundColor: selected ? palette.ctaBg : 'transparent'
                      }
                    ]}
                  >
                    <Text
                      numberOfLines={1}
                      maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                      style={[
                        styles.segmentText,
                        { color: selected ? palette.ctaFg : palette.inkSecondary }
                      ]}
                    >
                      {seg.label}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          </View>

          {/* Reasoning Effort Segmented Bar (auto-hidden when direct model lacks thinking) */}
          {showReasoningBar ? (
            <View style={styles.effortBlock}>
              <Text
                maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                style={[styles.effortCaption, { color: palette.inkMuted }]}
              >
                {t.effortLabel}
              </Text>
              <View style={[styles.segmentedTrack, { backgroundColor: palette.field }]}>
                {EFFORT_LEVELS.map((eff) => {
                  const selected =
                    currentEffort === eff ||
                    (currentEffort === 'default' && eff === 'medium');
                  return (
                    <Pressable
                      key={eff}
                      onPress={() => handleSelectEffort(eff)}
                      style={[
                        styles.segmentBtn,
                        {
                          backgroundColor: selected ? palette.ctaBg : 'transparent'
                        }
                      ]}
                    >
                      <Text
                        maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                        style={[
                          styles.segmentText,
                          {
                            color: selected ? palette.ctaFg : palette.inkSecondary
                          }
                        ]}
                      >
                        {getEffortLabel(eff)}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            </View>
          ) : null}

          <ScrollView
            style={styles.scroll}
            contentContainerStyle={styles.scrollContent}
            keyboardShouldPersistTaps="handled"
            showsVerticalScrollIndicator={false}
          >
            {activeSegment === 'models' ? (
              isPocket ? (
                <>
                  {configuredGroups.map((group) => (
                    <View key={group.slotId} style={styles.vendorGroup}>
                      <Text
                        maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                        style={[styles.vendorHeading, { color: palette.inkMuted }]}
                      >
                        {group.title}
                      </Text>
                      {group.models.map((model) => {
                        const isActive = model.modelId === activeStandalone?.modelId;
                        return (
                          <Pressable
                            key={model.modelId}
                            onPress={() => {
                              triggerSelectionHaptic(snapshot.hapticsEnabled);
                              store.setActiveDirectModel(model.modelId);
                              onClose();
                            }}
                            style={({ pressed }) => [
                              styles.modelRow,
                              {
                                backgroundColor:
                                  isActive || pressed ? palette.elevated : 'transparent'
                              }
                            ]}
                          >
                            <SparkleEngineIcon
                              size={15}
                              color={isActive ? palette.inkPrimary : palette.inkMuted}
                            />
                            <Text
                              numberOfLines={1}
                              style={[
                                styles.modelName,
                                {
                                  color: palette.inkPrimary,
                                  fontWeight: isActive ? '600' : '500'
                                }
                              ]}
                            >
                              {model.displayName}
                            </Text>

                            {model.supportsVision ? (
                              <View
                                style={[
                                  styles.capabilityTag,
                                  { backgroundColor: palette.field }
                                ]}
                              >
                                <Text
                                  maxFontSizeMultiplier={
                                    STUDIO_METRICS.maxChromeFontMultiplier
                                  }
                                  style={[
                                    styles.capabilityTagText,
                                    { color: palette.inkSecondary }
                                  ]}
                                >
                                  {t.modelCapabilityVision}
                                </Text>
                              </View>
                            ) : null}

                            {model.supportsThinking ? (
                              <View
                                style={[
                                  styles.capabilityTag,
                                  { backgroundColor: palette.field }
                                ]}
                              >
                                <Text
                                  maxFontSizeMultiplier={
                                    STUDIO_METRICS.maxChromeFontMultiplier
                                  }
                                  style={[
                                    styles.capabilityTagText,
                                    { color: palette.inkSecondary }
                                  ]}
                                >
                                  {t.modelCapabilityReasoning}
                                </Text>
                              </View>
                            ) : null}

                            {isActive ? (
                              <CheckIcon size={17} color={palette.emerald} />
                            ) : null}
                          </Pressable>
                        );
                      })}
                    </View>
                  ))}

                  {configuredGroups.length > 0 ? (
                    <View
                      style={[styles.hairline, { backgroundColor: palette.hairline }]}
                    />
                  ) : null}

                  {configuredGroups.length === 0 && onOpenQuickProvider ? (
                    <Pressable
                      onPress={() => {
                        triggerSelectionHaptic(snapshot.hapticsEnabled);
                        onClose();
                        onOpenQuickProvider();
                      }}
                      style={({ pressed }) => [
                        styles.configureMoreRow,
                        {
                          backgroundColor: pressed ? palette.field : palette.elevated
                        }
                      ]}
                    >
                      <View style={styles.actionRowLeft}>
                        <PlusIcon size={15} color={palette.inkPrimary} />
                        <Text
                          maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                          style={[styles.configureMoreText, { color: palette.inkPrimary }]}
                        >
                          {t.emptyQuickAddModel}
                        </Text>
                      </View>
                      <ChevronRightIcon size={15} color={palette.inkMuted} />
                    </Pressable>
                  ) : null}

                  <Pressable
                    onPress={() => {
                      triggerSelectionHaptic(snapshot.hapticsEnabled);
                      onClose();
                      onOpenConfigureProviders();
                    }}
                    style={({ pressed }) => [
                      styles.configureMoreRow,
                      {
                        backgroundColor: pressed ? palette.field : palette.elevated
                      }
                    ]}
                  >
                    <Text
                      maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                      style={[styles.configureMoreText, { color: palette.inkPrimary }]}
                    >
                      {t.modelEngineConfigureMoreProviders}
                    </Text>
                    <ChevronRightIcon size={15} color={palette.inkMuted} />
                  </Pressable>
                </>
              ) : (
                /* Host Mode: Universal ACP Multi-Engine Orchestration */
                <View style={styles.acpContainer}>
                  {activeAgentId ? (
                    <View style={styles.switchModeStack}>
                      <Pressable
                        onPress={() => {
                          triggerSelectionHaptic(snapshot.hapticsEnabled);
                          setAcpSwitchMode('continue');
                        }}
                        style={[
                          styles.switchModeRow,
                          {
                            backgroundColor:
                              acpSwitchMode === 'continue'
                                ? palette.elevated
                                : 'transparent'
                          }
                        ]}
                      >
                        <View
                          style={[
                            styles.radioOuter,
                            {
                              borderColor:
                                acpSwitchMode === 'continue'
                                  ? palette.inkPrimary
                                  : palette.inkMuted
                            }
                          ]}
                        >
                          {acpSwitchMode === 'continue' ? (
                            <View
                              style={[
                                styles.radioInner,
                                { backgroundColor: palette.inkPrimary }
                              ]}
                            />
                          ) : null}
                        </View>
                        <Text
                          style={[
                            styles.switchModeText,
                            {
                              color:
                                acpSwitchMode === 'continue'
                                  ? palette.inkPrimary
                                  : palette.inkSecondary
                            }
                          ]}
                        >
                          {t.acpContinueCurrentChat}
                        </Text>
                      </Pressable>

                      <Pressable
                        onPress={() => {
                          triggerSelectionHaptic(snapshot.hapticsEnabled);
                          setAcpSwitchMode('new');
                        }}
                        style={[
                          styles.switchModeRow,
                          {
                            backgroundColor:
                              acpSwitchMode === 'new' ? palette.elevated : 'transparent'
                          }
                        ]}
                      >
                        <View
                          style={[
                            styles.radioOuter,
                            {
                              borderColor:
                                acpSwitchMode === 'new'
                                  ? palette.inkPrimary
                                  : palette.inkMuted
                            }
                          ]}
                        >
                          {acpSwitchMode === 'new' ? (
                            <View
                              style={[
                                styles.radioInner,
                                { backgroundColor: palette.inkPrimary }
                              ]}
                            />
                          ) : null}
                        </View>
                        <Text
                          style={[
                            styles.switchModeText,
                            {
                              color:
                                acpSwitchMode === 'new'
                                  ? palette.inkPrimary
                                  : palette.inkSecondary
                            }
                          ]}
                        >
                          {t.acpStartNewChat}
                        </Text>
                      </Pressable>
                    </View>
                  ) : null}

                  <View
                    style={[styles.hairline, { backgroundColor: palette.hairline }]}
                  />

                  {hostEngineOptions.map((engine) => {
                    const isCurrent =
                      (activeRemoteAgent?.engineType ?? 'native') === engine.engineType;
                    const isBusy = switchingEngine === engine.engineType;

                    return (
                      <Pressable
                        key={engine.engineType}
                        disabled={Boolean(switchingEngine)}
                        onPress={() => void handleSelectHostEngine(engine)}
                        style={({ pressed }) => [
                          styles.engineRow,
                          {
                            backgroundColor:
                              isCurrent || pressed ? palette.elevated : 'transparent',
                            opacity: switchingEngine && !isBusy ? 0.5 : 1
                          }
                        ]}
                      >
                        {engine.isAcp ? (
                          <TerminalIcon size={17} color={palette.inkPrimary} />
                        ) : (
                          <SparkleEngineIcon size={17} color={palette.inkPrimary} />
                        )}
                        <View style={styles.engineTextCol}>
                          <View style={styles.engineTitleRow}>
                            <Text
                              style={[
                                styles.engineName,
                                {
                                  color: palette.inkPrimary,
                                  fontWeight: isCurrent ? '600' : '500'
                                }
                              ]}
                            >
                              {engine.displayName}
                            </Text>
                            {engine.isAcp ? (
                              <View
                                style={[
                                  styles.capabilityTag,
                                  { backgroundColor: palette.field }
                                ]}
                              >
                                <Text
                                  maxFontSizeMultiplier={
                                    STUDIO_METRICS.maxChromeFontMultiplier
                                  }
                                  style={[
                                    styles.capabilityTagText,
                                    { color: palette.inkSecondary }
                                  ]}
                                >
                                  ACP
                                </Text>
                              </View>
                            ) : null}
                          </View>
                          {engine.modelSubtitle ? (
                            <Text
                              numberOfLines={1}
                              style={[
                                styles.engineModelSub,
                                { color: palette.inkSecondary }
                              ]}
                            >
                              {engine.modelSubtitle}
                            </Text>
                          ) : null}
                        </View>
                        {isCurrent && acpSwitchMode === 'continue' ? (
                          <CheckIcon size={17} color={palette.emerald} />
                        ) : null}
                      </Pressable>
                    );
                  })}
                </View>
              )
            ) : (
              /* Segment 2: Computers & General Chat Unified Context Switcher */
              <View style={styles.computersContainer}>
                <Pressable
                  onPress={handleSelectGeneralChat}
                  accessibilityRole="button"
                  style={({ pressed }) => [
                    styles.generalRow,
                    {
                      backgroundColor:
                        isPocket || pressed ? palette.elevated : 'transparent'
                    }
                  ]}
                >
                  <View
                    style={[styles.leadingIconCircle, { backgroundColor: palette.field }]}
                  >
                    <BoltIcon size={16} color={palette.inkPrimary} />
                  </View>
                  <View style={styles.generalTextCol}>
                    <View style={styles.generalTitleRow}>
                      <Text
                        maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                        style={[styles.generalTitle, { color: palette.inkPrimary }]}
                      >
                        {t.generalChat}
                      </Text>
                      <View style={[styles.capabilityTag, { backgroundColor: palette.field }]}>
                        <Text
                          maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                          style={[
                            styles.capabilityTagText,
                            { color: palette.inkSecondary }
                          ]}
                        >
                          {currentDirectShortModel}
                        </Text>
                      </View>
                    </View>
                    <Text
                      numberOfLines={1}
                      style={[styles.generalSubtitle, { color: palette.inkSecondary }]}
                    >
                      {generalChatSubtitle}
                    </Text>
                  </View>
                  {isPocket ? <CheckIcon size={17} color={palette.emerald} /> : null}
                </Pressable>

                <View style={[styles.hairline, { backgroundColor: palette.hairline }]} />

                <Text
                  maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                  style={[styles.vendorHeading, { color: palette.inkMuted }]}
                >
                  {t.drawerHostsSection}
                </Text>

                {snapshot.hostDevices.length >= 5 ? (
                  <View style={[styles.filterBar, { backgroundColor: palette.field }]}>
                    <SearchIcon size={15} color={palette.inkMuted} />
                    <TextInput
                      value={filterText}
                      onChangeText={setFilterText}
                      placeholder={t.switchHostFilterPlaceholder}
                      placeholderTextColor={palette.inkMuted}
                      autoCapitalize="none"
                      autoCorrect={false}
                      maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                      style={[styles.filterInput, { color: palette.inkPrimary }]}
                    />
                    {filterText.length > 0 ? (
                      <Pressable
                        onPress={() => setFilterText('')}
                        hitSlop={8}
                        accessibilityRole="button"
                        style={styles.filterClearBtn}
                      >
                        <CloseIcon size={14} color={palette.inkMuted} />
                      </Pressable>
                    ) : null}
                  </View>
                ) : null}

                {snapshot.hostDevices.length === 0 ? (
                  <Pressable
                    onPress={handleTriggerConnectComputer}
                    accessibilityRole="button"
                    style={({ pressed }) => [
                      styles.singleConnectRow,
                      {
                        backgroundColor: pressed ? palette.field : palette.elevated
                      }
                    ]}
                  >
                    <LaptopHostIcon size={17} color={palette.inkPrimary} />
                    <Text
                      maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                      style={[styles.singleConnectText, { color: palette.inkPrimary }]}
                    >
                      {t.emptyQuickConnectComputer}
                    </Text>
                    <ChevronRightIcon size={15} color={palette.inkMuted} />
                  </Pressable>
                ) : (
                  <View style={styles.hostsList}>
                    {onlineHosts.map((host, idx) => {
                      const cache = snapshot.hostWorkspaces[host.deviceId];
                      const isSelectedHost = snapshot.selectedNodeId === host.deviceId;
                      const projects = cache?.projects ?? [];
                      const activeProject =
                        projects.find((p) => p.projectId === cache?.selectedProjectId) ??
                        projects[0];
                      const recentAgents = activeProject
                        ? (cache?.agentsByProject[activeProject.projectId] ?? [])
                            .filter((a) => !a.archivedAt)
                            .slice(0, 3)
                        : [];
                      const transportText =
                        host.transport === 'lan'
                          ? t.switchHostTransportLan(host.latencyMs)
                          : t.switchHostTransportCloud;
                      const pickerOpen = openProjectPickerHostId === host.deviceId;

                      return (
                        <View key={host.deviceId} style={styles.hostSectionBlock}>
                          {idx > 0 ? (
                            <View
                              style={[
                                styles.hairline,
                                { backgroundColor: palette.hairline }
                              ]}
                            />
                          ) : null}

                          <Pressable
                            onPress={() => handleSelectHost(host)}
                            style={({ pressed }) => [
                              styles.hostHeaderRow,
                              {
                                backgroundColor:
                                  (isSelectedHost && !cache?.selectedAgentId) || pressed
                                    ? palette.elevated
                                    : 'transparent'
                              }
                            ]}
                          >
                            <View
                              style={[
                                styles.onlineDot,
                                { backgroundColor: palette.emerald }
                              ]}
                            />
                            <PlatformDeviceIcon
                              platform={host.platform}
                              size={17}
                              color={palette.inkPrimary}
                            />
                            <Text
                              numberOfLines={1}
                              maxFontSizeMultiplier={
                                STUDIO_METRICS.maxChromeFontMultiplier
                              }
                              style={[styles.hostNameText, { color: palette.inkPrimary }]}
                            >
                              {host.name}
                            </Text>
                            <View
                              style={[
                                styles.capabilityTag,
                                { backgroundColor: palette.field }
                              ]}
                            >
                              <Text
                                maxFontSizeMultiplier={
                                  STUDIO_METRICS.maxChromeFontMultiplier
                                }
                                style={[
                                  styles.capabilityTagText,
                                  { color: palette.inkSecondary }
                                ]}
                              >
                                {transportText}
                              </Text>
                            </View>
                            {isSelectedHost ? (
                              <CheckIcon size={17} color={palette.emerald} />
                            ) : null}
                          </Pressable>

                          {activeProject ? (
                            <View style={styles.projectGroup}>
                              <Pressable
                                onPress={() => {
                                  triggerSelectionHaptic(snapshot.hapticsEnabled);
                                  if (projects.length > 1) {
                                    setOpenProjectPickerHostId((curr) =>
                                      curr === host.deviceId ? null : host.deviceId
                                    );
                                  } else {
                                    void handleSelectProject(
                                      host.deviceId,
                                      activeProject.projectId
                                    );
                                  }
                                }}
                                style={({ pressed }) => [
                                  styles.projectSwitchRow,
                                  {
                                    backgroundColor: pressed
                                      ? palette.elevated
                                      : 'transparent'
                                  }
                                ]}
                              >
                                <FolderIcon size={14} color={palette.inkSecondary} />
                                <Text
                                  numberOfLines={1}
                                  maxFontSizeMultiplier={
                                    STUDIO_METRICS.maxChromeFontMultiplier
                                  }
                                  style={[
                                    styles.projectRowLabel,
                                    { color: palette.inkSecondary }
                                  ]}
                                >
                                  {t.switchHostProjectRow(activeProject.name)}
                                </Text>
                                {projects.length > 1 ? (
                                  <ChevronDownIcon size={12} color={palette.inkMuted} />
                                ) : null}
                              </Pressable>

                              {pickerOpen && projects.length > 1 ? (
                                <View style={styles.projectOptionsList}>
                                  {projects.map((proj) => {
                                    const isActiveProj =
                                      proj.projectId === activeProject.projectId;
                                    return (
                                      <Pressable
                                        key={proj.projectId}
                                        onPress={() =>
                                          void handleSelectProject(
                                            host.deviceId,
                                            proj.projectId
                                          )
                                        }
                                        style={({ pressed }) => [
                                          styles.projectOptionItem,
                                          {
                                            backgroundColor:
                                              isActiveProj || pressed
                                                ? palette.elevated
                                                : 'transparent'
                                          }
                                        ]}
                                      >
                                        <Text
                                          numberOfLines={1}
                                          style={[
                                            styles.projectOptionName,
                                            {
                                              color: isActiveProj
                                                ? palette.inkPrimary
                                                : palette.inkSecondary
                                            }
                                          ]}
                                        >
                                          {proj.name}
                                        </Text>
                                        {isActiveProj ? (
                                          <CheckIcon size={14} color={palette.emerald} />
                                        ) : null}
                                      </Pressable>
                                    );
                                  })}
                                </View>
                              ) : null}
                            </View>
                          ) : null}

                          {activeProject && recentAgents.length > 0 ? (
                            <View style={styles.recentSessionsList}>
                              {recentAgents.map((agt) => {
                                const isCurrentSession =
                                  isSelectedHost &&
                                  cache?.selectedAgentId === agt.agentId;
                                const hasPendingApproval =
                                  (cache?.pendingApprovalsByAgent[agt.agentId]?.length ??
                                    0) > 0 ||
                                  agt.lifecycleState === 'AWAITING_APPROVAL';

                                return (
                                  <Pressable
                                    key={agt.agentId}
                                    onPress={() => {
                                      triggerSelectionHaptic(snapshot.hapticsEnabled);
                                      void store.selectRemoteAgent(
                                        host.deviceId,
                                        activeProject.projectId,
                                        agt.agentId
                                      );
                                      onClose();
                                    }}
                                    style={({ pressed }) => [
                                      styles.recentSessionRow,
                                      {
                                        backgroundColor:
                                          isCurrentSession || pressed
                                            ? palette.elevated
                                            : 'transparent'
                                      }
                                    ]}
                                  >
                                    {hasPendingApproval ? (
                                      <View
                                        style={[
                                          styles.onlineDot,
                                          { backgroundColor: palette.amber }
                                        ]}
                                      />
                                    ) : agt.lifecycleState === 'WORKING' ? (
                                      <View
                                        style={[
                                          styles.onlineDot,
                                          { backgroundColor: palette.emerald }
                                        ]}
                                      />
                                    ) : null}
                                    <Text
                                      numberOfLines={1}
                                      style={[
                                        styles.recentSessionTitle,
                                        {
                                          color: isCurrentSession
                                            ? palette.inkPrimary
                                            : palette.inkSecondary,
                                          fontWeight: isCurrentSession ? '600' : '400'
                                        }
                                      ]}
                                    >
                                      {agt.displayName}
                                    </Text>
                                    <Text
                                      maxFontSizeMultiplier={
                                        STUDIO_METRICS.maxChromeFontMultiplier
                                      }
                                      style={[
                                        styles.acpShortBadge,
                                        { color: palette.inkMuted }
                                      ]}
                                    >
                                      {formatCompactAcpLabel(agt.engineType)}
                                    </Text>
                                  </Pressable>
                                );
                              })}
                            </View>
                          ) : null}
                        </View>
                      );
                    })}

                    {offlineHosts.length > 0 ? (
                      <View style={styles.offlineContainer}>
                        {onlineHosts.length > 0 ? (
                          <View
                            style={[
                              styles.hairline,
                              { backgroundColor: palette.hairline }
                            ]}
                          />
                        ) : null}

                        <Pressable
                          onPress={() => {
                            triggerSelectionHaptic(snapshot.hapticsEnabled);
                            setOfflineExpanded((v) => !v);
                          }}
                          style={styles.offlineToggleRow}
                        >
                          <Text
                            maxFontSizeMultiplier={
                              STUDIO_METRICS.maxChromeFontMultiplier
                            }
                            style={[
                              styles.offlineToggleText,
                              { color: palette.inkMuted }
                            ]}
                          >
                            {t.switchHostOfflineCollapsed(offlineHosts.length)}
                          </Text>
                          {showOfflineRows ? (
                            <ChevronDownIcon size={13} color={palette.inkMuted} />
                          ) : (
                            <ChevronRightIcon size={13} color={palette.inkMuted} />
                          )}
                        </Pressable>

                        {showOfflineRows
                          ? offlineHosts.map((host) => {
                              const isSelected =
                                snapshot.selectedNodeId === host.deviceId;
                              return (
                                <Pressable
                                  key={host.deviceId}
                                  onPress={() => handleSelectHost(host)}
                                  style={({ pressed }) => [
                                    styles.hostHeaderRow,
                                    {
                                      backgroundColor:
                                        isSelected || pressed
                                          ? palette.elevated
                                          : 'transparent',
                                      opacity: 0.78
                                    }
                                  ]}
                                >
                                  <View
                                    style={[
                                      styles.onlineDot,
                                      { backgroundColor: palette.inkMuted }
                                    ]}
                                  />
                                  <PlatformDeviceIcon
                                    platform={host.platform}
                                    size={17}
                                    color={palette.inkSecondary}
                                  />
                                  <Text
                                    numberOfLines={1}
                                    style={[
                                      styles.hostNameText,
                                      { color: palette.inkSecondary }
                                    ]}
                                  >
                                    {host.name}
                                  </Text>
                                  <Text
                                    maxFontSizeMultiplier={
                                      STUDIO_METRICS.maxChromeFontMultiplier
                                    }
                                    style={[
                                      styles.offlineStatusLabel,
                                      { color: palette.inkMuted }
                                    ]}
                                  >
                                    {t.hostOffline}
                                  </Text>
                                </Pressable>
                              );
                            })
                          : null}
                      </View>
                    ) : null}

                    <View
                      style={[styles.hairline, { backgroundColor: palette.hairline }]}
                    />

                    <Pressable
                      onPress={handleTriggerConnectComputer}
                      accessibilityRole="button"
                      style={({ pressed }) => [
                        styles.configureMoreRow,
                        {
                          backgroundColor: pressed ? palette.field : palette.elevated
                        }
                      ]}
                    >
                      <View style={styles.actionRowLeft}>
                        <PlusIcon size={15} color={palette.inkPrimary} />
                        <Text
                          maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                          style={[
                            styles.configureMoreText,
                            { color: palette.inkPrimary }
                          ]}
                        >
                          {t.emptyQuickConnectComputer}
                        </Text>
                      </View>
                      <ChevronRightIcon size={15} color={palette.inkMuted} />
                    </Pressable>
                  </View>
                )}
              </View>
            )}
          </ScrollView>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  modalRoot: {
    flex: 1,
    justifyContent: 'flex-end'
  },
  scrim: {
    ...StyleSheet.absoluteFillObject
  },
  sheet: {
    maxHeight: '80%',
    borderTopLeftRadius: STUDIO_METRICS.radiusLg,
    borderTopRightRadius: STUDIO_METRICS.radiusLg,
    borderTopWidth: STUDIO_METRICS.hairlineWidth,
    paddingTop: STUDIO_SPACING.md
  },
  handleRow: {
    alignItems: 'center',
    paddingVertical: STUDIO_SPACING.xs
  },
  dragHandle: {
    width: 36,
    height: 4,
    borderRadius: 2
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: STUDIO_SPACING.xl,
    paddingBottom: STUDIO_SPACING.sm
  },
  sheetTitle: {
    fontSize: 17,
    fontWeight: '600'
  },
  closeBtn: {
    width: STUDIO_METRICS.minTouchTarget,
    height: STUDIO_METRICS.minTouchTarget,
    alignItems: 'center',
    justifyContent: 'center'
  },
  topSegmentWrap: {
    paddingHorizontal: STUDIO_SPACING.xl,
    paddingBottom: STUDIO_SPACING.md
  },
  effortBlock: {
    paddingHorizontal: STUDIO_SPACING.xl,
    paddingBottom: STUDIO_SPACING.lg,
    gap: STUDIO_SPACING.sm
  },
  effortCaption: {
    fontSize: 12,
    fontWeight: '600'
  },
  segmentedTrack: {
    flexDirection: 'row',
    borderRadius: STUDIO_METRICS.radiusSm,
    padding: STUDIO_SPACING.xs,
    gap: STUDIO_SPACING.xs
  },
  segmentBtn: {
    flex: 1,
    minHeight: 36,
    borderRadius: STUDIO_METRICS.radiusXs,
    alignItems: 'center',
    justifyContent: 'center'
  },
  segmentText: {
    fontSize: 13,
    fontWeight: '600'
  },
  scroll: {
    flexShrink: 1
  },
  scrollContent: {
    paddingHorizontal: STUDIO_SPACING.lg,
    paddingBottom: STUDIO_SPACING.md,
    gap: STUDIO_SPACING.md
  },
  vendorGroup: {
    gap: 2
  },
  vendorHeading: {
    fontSize: 11.5,
    fontWeight: '600',
    letterSpacing: 0.3,
    paddingHorizontal: STUDIO_SPACING.lg,
    paddingVertical: STUDIO_SPACING.xs
  },
  modelRow: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 48,
    paddingHorizontal: STUDIO_SPACING.lg,
    borderRadius: STUDIO_METRICS.radiusSm,
    gap: STUDIO_SPACING.md
  },
  modelName: {
    flex: 1,
    fontSize: 14.5
  },
  capabilityTag: {
    paddingHorizontal: STUDIO_SPACING.md,
    paddingVertical: 2,
    borderRadius: STUDIO_METRICS.radiusPill
  },
  capabilityTagText: {
    fontSize: 11,
    fontWeight: '600'
  },
  hairline: {
    height: STUDIO_METRICS.hairlineWidth,
    marginVertical: STUDIO_SPACING.xs,
    marginHorizontal: STUDIO_SPACING.md
  },
  configureMoreRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    minHeight: 48,
    paddingHorizontal: STUDIO_SPACING.xl,
    borderRadius: STUDIO_METRICS.radiusMd
  },
  actionRowLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: STUDIO_SPACING.md
  },
  configureMoreText: {
    fontSize: 14,
    fontWeight: '600'
  },
  acpContainer: {
    gap: STUDIO_SPACING.xs
  },
  switchModeStack: {
    gap: STUDIO_SPACING.xs
  },
  switchModeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 44,
    paddingHorizontal: STUDIO_SPACING.lg,
    borderRadius: STUDIO_METRICS.radiusSm,
    gap: STUDIO_SPACING.md
  },
  radioOuter: {
    width: 16,
    height: 16,
    borderRadius: 8,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center'
  },
  radioInner: {
    width: 8,
    height: 8,
    borderRadius: 4
  },
  switchModeText: {
    flex: 1,
    fontSize: 13,
    fontWeight: '500'
  },
  engineRow: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 52,
    paddingHorizontal: STUDIO_SPACING.lg,
    borderRadius: STUDIO_METRICS.radiusSm,
    gap: STUDIO_SPACING.lg
  },
  engineTextCol: {
    flex: 1,
    gap: 2
  },
  engineTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: STUDIO_SPACING.md
  },
  engineName: {
    fontSize: 15
  },
  engineModelSub: {
    fontSize: 12
  },
  computersContainer: {
    gap: STUDIO_SPACING.xs
  },
  filterBar: {
    height: 36,
    marginHorizontal: STUDIO_SPACING.sm,
    marginVertical: STUDIO_SPACING.xs,
    paddingHorizontal: STUDIO_SPACING.lg,
    borderRadius: STUDIO_METRICS.radiusSm,
    flexDirection: 'row',
    alignItems: 'center',
    gap: STUDIO_SPACING.md
  },
  filterInput: {
    flex: 1,
    fontSize: 13.5,
    paddingVertical: 0
  },
  filterClearBtn: {
    width: 28,
    height: 28,
    alignItems: 'center',
    justifyContent: 'center'
  },
  generalRow: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 54,
    borderRadius: STUDIO_METRICS.radiusMd,
    paddingHorizontal: STUDIO_SPACING.lg,
    paddingVertical: STUDIO_SPACING.md,
    gap: STUDIO_SPACING.lg
  },
  leadingIconCircle: {
    width: 34,
    height: 34,
    borderRadius: 17,
    alignItems: 'center',
    justifyContent: 'center'
  },
  generalTextCol: {
    flex: 1,
    gap: 2
  },
  generalTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: STUDIO_SPACING.md
  },
  generalTitle: {
    fontSize: 15,
    fontWeight: '600'
  },
  generalSubtitle: {
    fontSize: 12,
    lineHeight: 16
  },
  singleConnectRow: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 48,
    paddingHorizontal: STUDIO_SPACING.lg,
    borderRadius: STUDIO_METRICS.radiusMd,
    gap: STUDIO_SPACING.md
  },
  singleConnectText: {
    flex: 1,
    fontSize: 14.5,
    fontWeight: '600'
  },
  hostsList: {
    gap: STUDIO_SPACING.xs
  },
  hostSectionBlock: {
    gap: 2
  },
  hostHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 46,
    paddingHorizontal: STUDIO_SPACING.lg,
    borderRadius: STUDIO_METRICS.radiusSm,
    gap: STUDIO_SPACING.md
  },
  onlineDot: {
    width: 6,
    height: 6,
    borderRadius: 3
  },
  hostNameText: {
    flex: 1,
    fontSize: 14.5,
    fontWeight: '600'
  },
  projectGroup: {
    paddingLeft: STUDIO_SPACING.xxl
  },
  projectSwitchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 38,
    paddingHorizontal: STUDIO_SPACING.lg,
    borderRadius: STUDIO_METRICS.radiusSm,
    gap: STUDIO_SPACING.sm
  },
  projectRowLabel: {
    fontSize: 12.5,
    fontWeight: '500',
    flex: 1
  },
  projectOptionsList: {
    paddingLeft: STUDIO_SPACING.lg,
    gap: 2
  },
  projectOptionItem: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    minHeight: 38,
    paddingHorizontal: STUDIO_SPACING.lg,
    borderRadius: STUDIO_METRICS.radiusSm
  },
  projectOptionName: {
    fontSize: 13,
    flex: 1
  },
  recentSessionsList: {
    paddingLeft: STUDIO_SPACING.xxxl,
    gap: 2
  },
  recentSessionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 40,
    paddingHorizontal: STUDIO_SPACING.lg,
    borderRadius: STUDIO_METRICS.radiusSm,
    gap: STUDIO_SPACING.md
  },
  recentSessionTitle: {
    flex: 1,
    fontSize: 13.5
  },
  acpShortBadge: {
    fontSize: 11,
    fontWeight: '500'
  },
  offlineContainer: {
    gap: 2
  },
  offlineToggleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 40,
    paddingHorizontal: STUDIO_SPACING.lg,
    gap: STUDIO_SPACING.sm
  },
  offlineToggleText: {
    fontSize: 12.5,
    fontWeight: '500'
  },
  offlineStatusLabel: {
    fontSize: 11.5
  }
});
