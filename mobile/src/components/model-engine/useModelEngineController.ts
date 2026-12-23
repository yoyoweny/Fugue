import { useEffect, useMemo, useState } from 'react';
import { Keyboard, Platform } from 'react-native';
import {
  POCKET_DIRECT_NODE_ID,
  type AcpAgentDescriptor,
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
import { buildMobileAcpEngineItems, type MobileAcpEngineItem } from './acp-switcher-model';
import type { ContextSegmentId } from './model-engine-styles';
import type { ConfiguredVendorGroup } from './ModelsEnginesTab';

export interface UseModelEngineControllerParams {
  visible: boolean;
  initialSegment?: ContextSegmentId;
  store: MobileStore;
  snapshot: MobileStoreSnapshot;
  t: MobileStrings;
  locale?: ResolvedMobileLocale;
  onClose: () => void;
  onOpenConnectHost?: (initialTab?: 'qr' | 'lan') => void;
  onOpenSwitchHost?: () => void;
}

export function useModelEngineController({
  visible,
  initialSegment = 'models',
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

  const [activeSegment, setActiveSegment] = useState<ContextSegmentId>(initialSegment);
  const [probedAcpAgents, setProbedAcpAgents] = useState<AcpAgentDescriptor[]>([]);
  const [switchingEngine, setSwitchingEngine] = useState<string | null>(null);
  const [offlineExpanded, setOfflineExpanded] = useState(false);
  const [filterText, setFilterText] = useState('');
  const [keyboardVisible, setKeyboardVisible] = useState(false);
  const [openProjectPickerHostId, setOpenProjectPickerHostId] = useState<string | null>(null);

  const isPocket = snapshot.selectedNodeId === POCKET_DIRECT_NODE_ID;
  const activeStandalone = store.getActiveStandaloneSession();
  const activeDirectModel =
    snapshot.directModels.find((m) => m.modelId === activeStandalone?.modelId) ??
    snapshot.directModels[0];

  const acpTargetHost = useMemo(
    () =>
      !isPocket
        ? snapshot.hostDevices.find((h) => h.deviceId === snapshot.selectedNodeId)
        : snapshot.hostDevices.find((h) => h.deviceId === activeStandalone?.boundHostId && h.online) ??
          snapshot.hostDevices.find((h) => h.online) ??
          snapshot.hostDevices[0],
    [activeStandalone?.boundHostId, isPocket, snapshot.hostDevices, snapshot.selectedNodeId]
  );

  const hostCache = !isPocket ? snapshot.hostWorkspaces[snapshot.selectedNodeId] : undefined;
  const activeProjectId = hostCache?.selectedProjectId ?? hostCache?.projects[0]?.projectId;
  const activeAgentId = hostCache?.selectedAgentId;
  const activeRemoteAgent =
    activeProjectId && activeAgentId
      ? (hostCache?.agentsByProject[activeProjectId] ?? []).find((a) => a.agentId === activeAgentId)
      : undefined;

  useEffect(() => {
    if (visible) {
      setActiveSegment(initialSegment);
      setFilterText('');
      setOpenProjectPickerHostId(null);
    } else {
      setKeyboardVisible(false);
    }
  }, [initialSegment, visible]);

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
    if (!visible || !acpTargetHost || !store.isHostReachable(acpTargetHost.deviceId)) {
      if (!acpTargetHost) setProbedAcpAgents([]);
      return;
    }
    let cancelled = false;
    void store
      .listHostAcpAgents(acpTargetHost.deviceId)
      .then((agents) => { if (!cancelled) setProbedAcpAgents(agents); })
      .catch(() => { if (!cancelled) setProbedAcpAgents([]); });
    return () => { cancelled = true; };
  }, [acpTargetHost, store, visible]);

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
      const models = snapshot.directModels.filter((m) => m.slotId === vendor.slotId && m.enabled);
      if (models.length > 0) groups.push({ slotId: vendor.slotId, title: vendor.title, models });
    }
    return groups;
  }, [orderedVendorSlots, snapshot.directCredentials, snapshot.directModels]);

  const acpTargetHostOnline = Boolean(acpTargetHost && store.isHostReachable(acpTargetHost.deviceId));
  const cachedHostWorkspace = acpTargetHost
    ? snapshot.hostWorkspaces[acpTargetHost.deviceId]
    : undefined;
  const effectiveAcpAgents =
    cachedHostWorkspace?.acpAgents ?? probedAcpAgents;
  const acpEngineItems = useMemo(() => {
    if (!acpTargetHost && effectiveAcpAgents.length === 0) return [];
    return buildMobileAcpEngineItems({
      acpAgents: effectiveAcpAgents,
      hostCapabilities: acpTargetHost?.engines,
      progressByAgentId: cachedHostWorkspace?.acpProgressByAgentId,
      activeEngineType: activeRemoteAgent?.engineType,
      activeModelId: activeRemoteAgent?.modelId,
      hostOnline: acpTargetHostOnline,
      locale: effectiveLocale
    });
  }, [
    acpTargetHost,
    acpTargetHostOnline,
    activeRemoteAgent?.engineType,
    activeRemoteAgent?.modelId,
    cachedHostWorkspace?.acpProgressByAgentId,
    effectiveAcpAgents,
    effectiveLocale
  ]);

  const normalizedFilter = filterText.trim().toLowerCase();
  const filteredHosts = useMemo(() => {
    if (!normalizedFilter) return snapshot.hostDevices;
    return snapshot.hostDevices.filter((host) => {
      if (host.name.toLowerCase().includes(normalizedFilter) || host.platform.toLowerCase().includes(normalizedFilter)) return true;
      const cache = snapshot.hostWorkspaces[host.deviceId];
      return Boolean(cache?.projects.some((p) => p.name.toLowerCase().includes(normalizedFilter)));
    });
  }, [normalizedFilter, snapshot.hostDevices, snapshot.hostWorkspaces]);

  const onlineHosts = useMemo(() => filteredHosts.filter((h) => h.online), [filteredHosts]);
  const offlineHosts = useMemo(() => filteredHosts.filter((h) => !h.online), [filteredHosts]);

  const currentEffort: ReasoningEffortLevel = isPocket
    ? (activeStandalone?.reasoningEffort ?? 'medium')
    : (activeRemoteAgent?.reasoningEffort ?? 'medium');

  const handleSelectEffort = (effort: ReasoningEffortLevel) => {
    triggerSelectionHaptic(snapshot.hapticsEnabled);
    store.setActiveReasoningEffort(effort);
    if (!isPocket && activeAgentId) {
      const deviceId = snapshot.selectedNodeId;
      const lanRecord = snapshot.lanHosts.find((h) => h.deviceId === deviceId);
      const rpcParams = { agentId: activeAgentId, reasoningEffort: effort };
      const call = lanRecord
        ? store.getLanClient().callRpc({ host: lanRecord.host, port: lanRecord.port, token: lanRecord.token }, 'agent.updateConfig', rpcParams)
        : store.getRelayClient().callRpc(deviceId, 'agent.updateConfig', rpcParams);
      void call.catch(() => undefined);
    }
  };

  const handleSelectAcpAgentModel = async (
    agent: MobileAcpEngineItem,
    modelId?: string,
    effort?: ReasoningEffortLevel
  ) => {
    if (switchingEngine || !acpTargetHost) return;
    triggerLightImpactHaptic(snapshot.hapticsEnabled);
    setSwitchingEngine(agent.engineType);
    try {
      await store.switchThreadToHostEngine({
        deviceId: acpTargetHost.deviceId,
        engineType: agent.engineType,
        ...(modelId ? { modelId } : {}),
        ...(effort ? { reasoningEffort: effort } : {}),
        mode: 'continue'
      });
      triggerSuccessHaptic(snapshot.hapticsEnabled);
      onClose();
    } catch {
      triggerWarningHaptic(snapshot.hapticsEnabled);
    } finally {
      setSwitchingEngine(null);
    }
  };

  const handleSelectDirectModel = (modelId: string) => {
    store.setActiveDirectModel(modelId);
    if (!isPocket) {
      void store.selectNode(POCKET_DIRECT_NODE_ID);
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
    const cachedAgents = (cache?.agentsByProject[projectId] ?? []).filter((a) => !a.archivedAt);
    if (cachedAgents[0]) {
      await store.selectRemoteAgent(hostId, projectId, cachedAgents[0].agentId);
      onClose();
      return;
    }
    try {
      const lanRecord = snapshot.lanHosts.find((h) => h.deviceId === hostId);
      const agents = lanRecord
        ? await store.getLanClient().listAgents({ host: lanRecord.host, port: lanRecord.port, token: lanRecord.token }, projectId)
        : await store.getRelayClient().listAgents(hostId, projectId);
      const targetAgent = agents.find((a) => !a.archivedAt) ?? agents[0];
      if (targetAgent) await store.selectRemoteAgent(hostId, projectId, targetAgent.agentId);
      else {
        await store.createRemoteAgentOnHost(hostId, {
          projectId, displayName: t.newSession, engineType: 'native', modelId: 'claude-sonnet-4-5', isolationMode: 'shared_tree'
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
    activeSegment, setActiveSegment, switchingEngine, offlineExpanded, setOfflineExpanded,
    filterText, setFilterText, keyboardVisible, openProjectPickerHostId, setOpenProjectPickerHostId,
    isPocket, activeStandalone, activeAgentId, activeRemoteAgent, configuredGroups,
    acpEngineItems, acpTargetHostName: acpTargetHost?.name, acpTargetHostOnline,
    onlineHosts, offlineHosts,
    showOfflineRows: offlineExpanded || normalizedFilter.length > 0,
    currentDirectShortModel: formatCompactModelShortName(activeDirectModel?.displayName ?? activeStandalone?.modelId ?? 'R1'),
    generalChatSubtitle: snapshot.authSession && snapshot.e2eeUnlocked ? t.generalChatSyncedCountDesc(syncedDeviceCount) : t.generalChatGuestDesc,
    currentEffort,
    showReasoningBar: activeSegment === 'models' && (isPocket ? Boolean(activeDirectModel?.supportsThinking) : true),
    modelsTabLabel: t.settingsRowModels,
    handleSelectEffort, handleSelectAcpAgentModel, handleSelectDirectModel,
    handleSelectGeneralChat, handleSelectHost, handleSelectProject, handleTriggerConnectComputer
  };
}
