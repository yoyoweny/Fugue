import { useEffect, useMemo, useState } from 'react';
import { Keyboard, Platform } from 'react-native';
import {
  formatEngineBadgeLabel,
  POCKET_DIRECT_NODE_ID,
  type AcpAgentDescriptor,
  type AgentEngineType,
  type DirectVendorSlotId,
  type HostNodeSummary,
  type MobileStore,
  type MobileStoreSnapshot,
  type ReasoningEffortLevel
} from '../../core';
import {
  formatCompactModelShortName,
  resolveMobileStrings,
  type MobileStrings,
  type ResolvedMobileLocale
} from '../../i18n/mobile-i18n';
import {
  triggerLightImpactHaptic,
  triggerSelectionHaptic,
  triggerSuccessHaptic,
  triggerWarningHaptic
} from '../../utils/native-bridge';
import type { ContextSegmentId, HostEngineOption } from './model-engine-styles';
import type { ConfiguredVendorGroup } from './ModelsEnginesTab';

export interface UseModelEngineControllerParams {
  visible: boolean;
  store: MobileStore;
  snapshot: MobileStoreSnapshot;
  t: MobileStrings;
  locale?: ResolvedMobileLocale;
  onClose: () => void;
  onOpenConnectHost?: (initialTab?: 'qr' | 'lan') => void;
  onOpenSwitchHost?: () => void;
}

/**
 * State, probing effects, and switching actions for ModelEngineSheet.
 */
export function useModelEngineController({
  visible,
  store,
  snapshot,
  t,
  locale,
  onClose,
  onOpenConnectHost,
  onOpenSwitchHost
}: UseModelEngineControllerParams) {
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
    if (!visible) return;
    const showEvent = Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow';
    const hideEvent = Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide';
    const showSub = Keyboard.addListener(showEvent, () => setKeyboardVisible(true));
    const hideSub = Keyboard.addListener(hideEvent, () => setKeyboardVisible(false));
    return () => {
      showSub.remove();
      hideSub.remove();
    };
  }, [visible]);

  useEffect(() => {
    if (!visible || isPocket) return;
    let cancelled = false;
    void store
      .listHostAcpAgents(snapshot.selectedNodeId)
      .then((agents) => {
        if (!cancelled) setProbedAcpAgents(agents);
      })
      .catch(() => {
        if (!cancelled) setProbedAcpAgents([]);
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

  const configuredGroups = useMemo((): ConfiguredVendorGroup[] => {
    const groups: ConfiguredVendorGroup[] = [];
    for (const vendor of orderedVendorSlots) {
      const cred = snapshot.directCredentials[vendor.slotId];
      if (!cred || !cred.apiKey.trim()) continue;
      const models = snapshot.directModels.filter(
        (m) => m.slotId === vendor.slotId && m.enabled
      );
      if (models.length > 0) {
        groups.push({ slotId: vendor.slotId, title: vendor.title, models });
      }
    }
    return groups;
  }, [orderedVendorSlots, snapshot.directCredentials, snapshot.directModels]);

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
    if (!normalizedFilter) return snapshot.hostDevices;
    return snapshot.hostDevices.filter((host) => {
      if (
        host.name.toLowerCase().includes(normalizedFilter) ||
        host.platform.toLowerCase().includes(normalizedFilter)
      ) {
        return true;
      }
      const cache = snapshot.hostWorkspaces[host.deviceId];
      return Boolean(
        cache?.projects.some((p) => p.name.toLowerCase().includes(normalizedFilter))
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

  const currentEffort: ReasoningEffortLevel = isPocket
    ? (activeStandalone?.reasoningEffort ?? 'medium')
    : (activeRemoteAgent?.reasoningEffort ?? 'medium');

  const callAgentConfigRpc = async (
    deviceId: string,
    rpcParams: Record<string, unknown>
  ): Promise<void> => {
    const lanRecord = snapshot.lanHosts.find((h) => h.deviceId === deviceId);
    if (lanRecord) {
      await store
        .getLanClient()
        .callRpc(
          { host: lanRecord.host, port: lanRecord.port, token: lanRecord.token },
          'agent.updateConfig',
          rpcParams
        );
    } else {
      await store.getRelayClient().callRpc(deviceId, 'agent.updateConfig', rpcParams);
    }
  };

  const handleSelectEffort = (effort: ReasoningEffortLevel) => {
    triggerSelectionHaptic(snapshot.hapticsEnabled);
    store.setActiveReasoningEffort(effort);
    if (!isPocket && activeAgentId) {
      void callAgentConfigRpc(snapshot.selectedNodeId, {
        agentId: activeAgentId,
        reasoningEffort: effort
      }).catch(() => undefined);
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
        option.modelSubtitle || activeRemoteAgent?.modelId || 'claude-sonnet-4-5';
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
        await callAgentConfigRpc(deviceId, {
          agentId: activeAgentId,
          engineType: option.engineType,
          ...(option.modelSubtitle ? { modelId: option.modelSubtitle } : {}),
          reasoningEffort: currentEffort
        });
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
    if (cachedAgents[0]) {
      await store.selectRemoteAgent(hostId, projectId, cachedAgents[0].agentId);
      onClose();
      return;
    }
    try {
      const lanRecord = snapshot.lanHosts.find((h) => h.deviceId === hostId);
      const agents = lanRecord
        ? await store.getLanClient().listAgents(
            { host: lanRecord.host, port: lanRecord.port, token: lanRecord.token },
            projectId
          )
        : await store.getRelayClient().listAgents(hostId, projectId);
      const targetAgent = agents.find((a) => !a.archivedAt) ?? agents[0];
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
    if (onOpenConnectHost) onOpenConnectHost('qr');
    else if (onOpenSwitchHost) onOpenSwitchHost();
  };

  const syncedDeviceCount = Math.max(1, snapshot.accountDevices.length);
  return {
    activeSegment,
    setActiveSegment,
    acpSwitchMode,
    setAcpSwitchMode,
    switchingEngine,
    offlineExpanded,
    setOfflineExpanded,
    filterText,
    setFilterText,
    keyboardVisible,
    openProjectPickerHostId,
    setOpenProjectPickerHostId,
    isPocket,
    activeStandalone,
    activeAgentId,
    activeRemoteAgent,
    configuredGroups,
    hostEngineOptions,
    onlineHosts,
    offlineHosts,
    showOfflineRows: offlineExpanded || normalizedFilter.length > 0,
    currentDirectShortModel: formatCompactModelShortName(
      activeDirectModel?.displayName ?? activeStandalone?.modelId ?? 'R1'
    ),
    generalChatSubtitle:
      snapshot.authSession && snapshot.e2eeUnlocked
        ? t.generalChatSyncedCountDesc(syncedDeviceCount)
        : t.generalChatGuestDesc,
    currentEffort,
    showReasoningBar:
      activeSegment === 'models' &&
      (isPocket ? Boolean(activeDirectModel?.supportsThinking) : true),
    modelsTabLabel: isPocket
      ? t.settingsRowModels
      : effectiveLocale === 'zh-CN'
        ? '引擎'
        : 'Engines',
    handleSelectEffort,
    handleSelectHostEngine,
    handleSelectGeneralChat,
    handleSelectHost,
    handleSelectProject,
    handleTriggerConnectComputer
  };
}
