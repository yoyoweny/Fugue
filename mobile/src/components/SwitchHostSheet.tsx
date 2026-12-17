import React, { useMemo, useState } from 'react';
import {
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
  type AgentEngineType,
  type HostNodeSummary,
  type MobileStore,
  type MobileStoreSnapshot
} from '../core';
import {
  formatCompactModelShortName,
  type MobileStrings
} from '../i18n/mobile-i18n';
import {
  STUDIO_METRICS,
  STUDIO_SPACING,
  type StudioPalette
} from '../theme/monochrome-studio';
import {
  triggerLightImpactHaptic,
  triggerSelectionHaptic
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
  SearchIcon
} from './MobileIcons';

export interface SwitchHostSheetProps {
  visible: boolean;
  store: MobileStore;
  snapshot: MobileStoreSnapshot;
  palette: StudioPalette;
  t: MobileStrings;
  onClose: () => void;
  onOpenConnectHost: (initialTab?: 'qr' | 'lan' | 'cloud') => void;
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

export function SwitchHostSheet({
  visible,
  store,
  snapshot,
  palette,
  t,
  onClose,
  onOpenConnectHost
}: SwitchHostSheetProps) {
  const insets = useSafeAreaInsets();
  const [filterText, setFilterText] = useState('');
  const [offlineExpanded, setOfflineExpanded] = useState(false);
  const [openProjectPickerHostId, setOpenProjectPickerHostId] = useState<string | null>(
    null
  );

  const isPocketSelected = snapshot.selectedNodeId === POCKET_DIRECT_NODE_ID;
  const activeStandalone = store.getActiveStandaloneSession();
  const activeDirectModelSpec =
    snapshot.directModels.find((m) => m.modelId === activeStandalone?.modelId) ??
    snapshot.directModels[0];
  const currentDirectShortModel = formatCompactModelShortName(
    activeDirectModelSpec?.displayName ?? activeStandalone?.modelId ?? 'R1'
  );

  const syncedDeviceCount = Math.max(1, snapshot.accountDevices.length);
  const generalChatSubtitle =
    snapshot.authSession && snapshot.e2eeUnlocked
      ? t.generalChatSyncedCountDesc(syncedDeviceCount)
      : t.generalChatGuestDesc;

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

  const showOfflineRows = offlineExpanded || normalizedFilter.length > 0;

  return (
    <Modal
      visible={visible}
      transparent
      statusBarTranslucent={true}
      animationType="slide"
      onRequestClose={onClose}
    >
      <KeyboardAvoidingView
        style={styles.modalRoot}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        <Pressable
          style={[styles.scrim, { backgroundColor: palette.scrim }]}
          onPress={onClose}
        />

        <View
          style={[
            styles.sheet,
            {
              backgroundColor: palette.rail,
              borderTopColor: palette.hairline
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
              {t.switchHostSheetTitle}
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

          <ScrollView
            style={styles.scroll}
            contentContainerStyle={styles.scrollContent}
            keyboardShouldPersistTaps="handled"
            showsVerticalScrollIndicator={false}
          >
            {/* Section 1: General Chat (API Direct · Isomorphic Real-Time Sync) */}
            <Pressable
              onPress={handleSelectGeneralChat}
              accessibilityRole="button"
              style={({ pressed }) => [
                styles.generalRow,
                {
                  backgroundColor:
                    isPocketSelected || pressed ? palette.elevated : 'transparent'
                }
              ]}
            >
              <View style={[styles.leadingIconCircle, { backgroundColor: palette.field }]}>
                <BoltIcon size={17} color={palette.inkPrimary} />
              </View>
              <View style={styles.generalTextCol}>
                <View style={styles.generalTitleRow}>
                  <Text
                    maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                    style={[styles.generalTitle, { color: palette.inkPrimary }]}
                  >
                    {t.generalChat}
                  </Text>
                  <View style={[styles.microTag, { backgroundColor: palette.field }]}>
                    <Text
                      maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                      style={[styles.microTagText, { color: palette.inkSecondary }]}
                    >
                      {currentDirectShortModel}
                    </Text>
                  </View>
                </View>
                <Text
                  numberOfLines={2}
                  style={[styles.generalSubtitle, { color: palette.inkSecondary }]}
                >
                  {generalChatSubtitle}
                </Text>
              </View>
              {isPocketSelected ? (
                <CheckIcon size={18} color={palette.emerald} />
              ) : null}
            </Pressable>

            <View style={[styles.hairline, { backgroundColor: palette.hairline }]} />

            {/* Section 2: Computers & Local Projects */}
            <View style={styles.sectionHeaderRow}>
              <Text
                maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                style={[styles.sectionHeading, { color: palette.inkMuted }]}
              >
                {t.switchHostComputersSection}
              </Text>
            </View>

            {/* Instant Filter Input when total paired hosts >= 5 (§5.2) */}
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
                    style={styles.filterClearBtn}
                  >
                    <CloseIcon size={14} color={palette.inkMuted} />
                  </Pressable>
                ) : null}
              </View>
            ) : null}

            {/* Empty State when 0 Computers Paired: single clean row */}
            {snapshot.hostDevices.length === 0 ? (
              <Pressable
                onPress={() => {
                  triggerLightImpactHaptic(snapshot.hapticsEnabled);
                  onClose();
                  onOpenConnectHost('qr');
                }}
                accessibilityRole="button"
                style={({ pressed }) => [
                  styles.hostHeaderRow,
                  {
                    backgroundColor: pressed ? palette.field : palette.elevated
                  }
                ]}
              >
                <LaptopHostIcon size={17} color={palette.inkPrimary} />
                <Text
                  maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                  style={[styles.hostNameText, { color: palette.inkPrimary }]}
                >
                  {t.emptyQuickConnectComputer}
                </Text>
                <ChevronRightIcon size={15} color={palette.inkMuted} />
              </Pressable>
            ) : (
              <View style={styles.hostsList}>
                {/* Online Hosts Pinned at Top (Zero nested cards!) */}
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
                            styles.hostDivider,
                            { backgroundColor: palette.hairline }
                          ]}
                        />
                      ) : null}

                      {/* Host Header Row */}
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
                          size={18}
                          color={palette.inkPrimary}
                        />
                        <Text
                          numberOfLines={1}
                          maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                          style={[styles.hostNameText, { color: palette.inkPrimary }]}
                        >
                          {host.name}
                        </Text>

                        <View
                          style={[
                            styles.transportBadge,
                            { backgroundColor: palette.field }
                          ]}
                        >
                          <Text
                            maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                            style={[
                              styles.transportBadgeText,
                              { color: palette.inkSecondary }
                            ]}
                          >
                            {transportText}
                          </Text>
                        </View>

                        {host.activeRunCount > 0 ? (
                          <Text
                            maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                            style={[styles.activeRunLabel, { color: palette.emerald }]}
                          >
                            {t.runningTasks(host.activeRunCount)}
                          </Text>
                        ) : null}

                        {isSelectedHost ? (
                          <CheckIcon size={17} color={palette.emerald} />
                        ) : null}
                      </Pressable>

                      {/* Current Project Picker Row */}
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

                      {/* Up to 3 Recent Active Sessions on this Host */}
                      {activeProject && recentAgents.length > 0 ? (
                        <View style={styles.recentSessionsList}>
                          {recentAgents.map((agt) => {
                            const isCurrentSession =
                              isSelectedHost && cache?.selectedAgentId === agt.agentId;
                            const hasPendingApproval =
                              (cache?.pendingApprovalsByAgent[agt.agentId]?.length ??
                                0) > 0 || agt.lifecycleState === 'AWAITING_APPROVAL';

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
                                      styles.sessionAlertDot,
                                      { backgroundColor: palette.amber }
                                    ]}
                                  />
                                ) : agt.lifecycleState === 'WORKING' ? (
                                  <View
                                    style={[
                                      styles.sessionAlertDot,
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

                {/* Offline Hosts Collapsed by Default (`已离线主机 (N) ▸`) */}
                {offlineHosts.length > 0 ? (
                  <View style={styles.offlineContainer}>
                    {onlineHosts.length > 0 ? (
                      <View
                        style={[
                          styles.hostDivider,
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
                        maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                        style={[styles.offlineToggleText, { color: palette.inkMuted }]}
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
                          const isSelected = snapshot.selectedNodeId === host.deviceId;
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
              </View>
            )}
          </ScrollView>

          {/* Sticky Bottom Footer: + Connect New Computer */}
          <View
            style={[
              styles.bottomFooter,
              {
                borderTopColor: palette.hairline,
                paddingBottom: Math.max(STUDIO_SPACING.lg, insets.bottom + STUDIO_SPACING.sm)
              }
            ]}
          >
            <Pressable
              onPress={() => {
                triggerLightImpactHaptic(snapshot.hapticsEnabled);
                onClose();
                onOpenConnectHost('qr');
              }}
              accessibilityRole="button"
              style={({ pressed }) => [
                styles.connectFooterBtn,
                {
                  backgroundColor: pressed ? palette.field : palette.elevated
                }
              ]}
            >
              <PlusIcon size={16} color={palette.inkPrimary} />
              <Text
                maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                style={[styles.connectFooterText, { color: palette.inkPrimary }]}
              >
                {t.switchHostAddComputerCta.replace(/^\+\s*/, '')}
              </Text>
            </Pressable>
          </View>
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
    maxHeight: '78%',
    minHeight: '52%',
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
  scroll: {
    flexShrink: 1
  },
  scrollContent: {
    paddingHorizontal: STUDIO_SPACING.lg,
    paddingBottom: STUDIO_SPACING.xl,
    gap: STUDIO_SPACING.xs
  },
  generalRow: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 60,
    borderRadius: STUDIO_METRICS.radiusMd,
    paddingHorizontal: STUDIO_SPACING.lg,
    paddingVertical: STUDIO_SPACING.lg,
    gap: STUDIO_SPACING.lg
  },
  leadingIconCircle: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center'
  },
  generalTextCol: {
    flex: 1,
    gap: STUDIO_SPACING.xs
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
  microTag: {
    paddingHorizontal: STUDIO_SPACING.md,
    paddingVertical: 2,
    borderRadius: STUDIO_METRICS.radiusPill
  },
  microTagText: {
    fontSize: 11,
    fontWeight: '600'
  },
  generalSubtitle: {
    fontSize: 12.5,
    lineHeight: 17
  },
  hairline: {
    height: STUDIO_METRICS.hairlineWidth,
    marginVertical: STUDIO_SPACING.md,
    marginHorizontal: STUDIO_SPACING.md
  },
  sectionHeaderRow: {
    paddingHorizontal: STUDIO_SPACING.lg,
    paddingVertical: STUDIO_SPACING.xs
  },
  sectionHeading: {
    fontSize: 12,
    fontWeight: '600',
    letterSpacing: 0.3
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
  emptyBlock: {
    paddingHorizontal: STUDIO_SPACING.lg,
    paddingVertical: STUDIO_SPACING.xl,
    gap: STUDIO_SPACING.lg
  },
  emptyTitle: {
    fontSize: 13.5,
    lineHeight: 19
  },
  emptyPrimaryBtn: {
    minHeight: 46,
    borderRadius: STUDIO_METRICS.radiusMd,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: STUDIO_SPACING.xl
  },
  emptyPrimaryBtnText: {
    fontSize: 14.5,
    fontWeight: '600'
  },
  hostsList: {
    gap: STUDIO_SPACING.xs
  },
  hostSectionBlock: {
    gap: 2
  },
  hostDivider: {
    height: STUDIO_METRICS.hairlineWidth,
    marginVertical: STUDIO_SPACING.sm,
    marginHorizontal: STUDIO_SPACING.md
  },
  hostHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 48,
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
  transportBadge: {
    paddingHorizontal: STUDIO_SPACING.md,
    paddingVertical: 2,
    borderRadius: STUDIO_METRICS.radiusPill
  },
  transportBadgeText: {
    fontSize: 11,
    fontWeight: '500',
    fontVariant: ['tabular-nums']
  },
  activeRunLabel: {
    fontSize: 11.5,
    fontWeight: '600',
    fontVariant: ['tabular-nums']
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
  sessionAlertDot: {
    width: 6,
    height: 6,
    borderRadius: 3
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
  },
  bottomFooter: {
    borderTopWidth: STUDIO_METRICS.hairlineWidth,
    paddingHorizontal: STUDIO_SPACING.xl,
    paddingTop: STUDIO_SPACING.lg
  },
  connectFooterBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: 46,
    borderRadius: STUDIO_METRICS.radiusMd,
    gap: STUDIO_SPACING.md
  },
  connectFooterText: {
    fontSize: 14,
    fontWeight: '600'
  }
});
