import React, { useMemo, useRef, useState } from 'react';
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
import {
  GestureDetector,
  Swipeable,
  type PanGesture
} from 'react-native-gesture-handler';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  formatEngineBadgeLabel,
  POCKET_DIRECT_NODE_ID,
  type AgentEngineType,
  type DirectVendorSlotId,
  type HostNodeSummary,
  type MobileStore,
  type MobileStoreSnapshot,
  type StandaloneMobileSession
} from '../core';
import type { MobileStrings } from '../i18n/mobile-i18n';
import type { SettingsRouteId } from '../screens/settings/SettingsNavigator';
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
  ChevronDownIcon,
  ChevronRightIcon,
  CloseIcon,
  FolderIcon,
  LaptopHostIcon,
  NewChatIcon,
  PlatformDeviceIcon,
  PlusIcon,
  SearchIcon,
  SettingsGearIcon,
  TrashIcon,
  UserCircleIcon
} from './MobileIcons';

export interface LeftDrawerProps {
  store: MobileStore;
  snapshot: MobileStoreSnapshot;
  palette: StudioPalette;
  t: MobileStrings;
  isSplitView: boolean;
  headerCloseGesture?: PanGesture;
  hostsCloseGesture?: PanGesture;
  footerCloseGesture?: PanGesture;
  onRequestCloseDrawer: () => void;
  onOpenConnectHost: (initialTab?: 'qr' | 'lan' | 'cloud') => void;
  onOpenSettings: (route?: SettingsRouteId, providerSlot?: DirectVendorSlotId) => void;
  onNewChat?: () => void;
}

function formatCompactAcpBadge(engineType: AgentEngineType): string {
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

interface SwipeableSessionRowProps {
  session: StandaloneMobileSession;
  displayTitle: string;
  active: boolean;
  palette: StudioPalette;
  t: MobileStrings;
  onSelect: () => void;
  onLongPressRename: () => void;
  onDelete: () => void;
}

function SwipeableSessionRow({
  displayTitle,
  active,
  palette,
  t,
  onSelect,
  onLongPressRename,
  onDelete
}: SwipeableSessionRowProps) {
  const swipeableRef = useRef<Swipeable | null>(null);

  return (
    <Swipeable
      ref={swipeableRef}
      overshootRight={false}
      friction={2}
      rightThreshold={36}
      renderRightActions={() => (
        <Pressable
          onPress={() => {
            swipeableRef.current?.close();
            onDelete();
          }}
          accessibilityRole="button"
          accessibilityLabel={t.drawerDeleteAction}
          style={[styles.swipeDeleteBtn, { backgroundColor: '#BE123C' }]}
        >
          <TrashIcon size={15} color="#FFFFFF" />
          <Text
            maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
            style={styles.swipeDeleteText}
          >
            {t.drawerDeleteAction}
          </Text>
        </Pressable>
      )}
    >
      <Pressable
        onPress={onSelect}
        onLongPress={onLongPressRename}
        delayLongPress={280}
        accessibilityRole="button"
        style={({ pressed }) => [
          styles.sessionRow,
          {
            backgroundColor:
              active || pressed ? palette.elevated : palette.rail
          },
          active && !palette.isDark ? STUDIO_METRICS.cardShadowLight : null
        ]}
      >
        <Text
          numberOfLines={1}
          style={[
            styles.sessionRowTitle,
            {
              color: active ? palette.inkPrimary : palette.inkSecondary,
              fontWeight: active ? '600' : '400'
            }
          ]}
        >
          {displayTitle}
        </Text>
      </Pressable>
    </Swipeable>
  );
}

export function LeftDrawer({
  store,
  snapshot,
  palette,
  t,
  isSplitView,
  headerCloseGesture,
  hostsCloseGesture,
  footerCloseGesture,
  onRequestCloseDrawer,
  onOpenConnectHost,
  onOpenSettings,
  onNewChat
}: LeftDrawerProps) {
  const insets = useSafeAreaInsets();
  const [searchQuery, setSearchQuery] = useState('');
  const [collapsedOnlineHostIds, setCollapsedOnlineHostIds] = useState<
    Record<string, boolean>
  >({});
  const [offlineExpanded, setOfflineExpanded] = useState(false);

  // Long-press Rename Modal state
  const [renameTarget, setRenameTarget] = useState<StandaloneMobileSession | null>(
    null
  );
  const [renameInput, setRenameInput] = useState('');

  const isPocket = snapshot.selectedNodeId === POCKET_DIRECT_NODE_ID;
  const normalizedQuery = searchQuery.trim().toLowerCase();
  const hasZeroPairedComputers =
    snapshot.hostDevices.length === 0 && snapshot.lanHosts.length === 0;

  // Filter Computers / Projects / Remote Agents
  const filteredHosts = useMemo(() => {
    if (!normalizedQuery) {
      return snapshot.hostDevices;
    }
    return snapshot.hostDevices.filter((host) => {
      if (host.name.toLowerCase().includes(normalizedQuery)) {
        return true;
      }
      const cache = snapshot.hostWorkspaces[host.deviceId];
      if (!cache) return false;
      for (const proj of cache.projects) {
        if (proj.name.toLowerCase().includes(normalizedQuery)) {
          return true;
        }
        const agents = cache.agentsByProject[proj.projectId] ?? [];
        if (
          agents.some((a) =>
            a.displayName.toLowerCase().includes(normalizedQuery)
          )
        ) {
          return true;
        }
      }
      return false;
    });
  }, [normalizedQuery, snapshot.hostDevices, snapshot.hostWorkspaces]);

  const onlineHosts = useMemo(
    () => filteredHosts.filter((h) => h.online),
    [filteredHosts]
  );
  const offlineHosts = useMemo(
    () => filteredHosts.filter((h) => !h.online),
    [filteredHosts]
  );

  // Unified Conversation List grouped by Today / Yesterday / Last 7 Days / Earlier (Spec §2.1)
  const groupedGeneralSessions = useMemo(() => {
    const startOfToday = new Date();
    startOfToday.setHours(0, 0, 0, 0);
    const todayStartMs = startOfToday.getTime();
    const yesterdayStartMs = todayStartMs - 24 * 60 * 60 * 1_000;
    const recent7StartMs = todayStartMs - 7 * 24 * 60 * 60 * 1_000;

    const visibleSessions = snapshot.standaloneSessions
      .filter((s) => !s.archivedAt)
      .filter((s) => {
        if (!normalizedQuery) return true;
        const localizedTitle =
          !s.title || s.title === 'New Conversation' ? t.newSession : s.title;
        if (localizedTitle.toLowerCase().includes(normalizedQuery)) {
          return true;
        }
        return s.messages.some((m) =>
          m.text.toLowerCase().includes(normalizedQuery)
        );
      });

    const today: StandaloneMobileSession[] = [];
    const yesterday: StandaloneMobileSession[] = [];
    const recent7Days: StandaloneMobileSession[] = [];
    const older: StandaloneMobileSession[] = [];

    for (const sess of visibleSessions) {
      if (sess.updatedAt >= todayStartMs) {
        today.push(sess);
      } else if (sess.updatedAt >= yesterdayStartMs) {
        yesterday.push(sess);
      } else if (sess.updatedAt >= recent7StartMs) {
        recent7Days.push(sess);
      } else {
        older.push(sess);
      }
    }

    const groups: Array<{
      key: string;
      label: string;
      items: StandaloneMobileSession[];
    }> = [];
    if (today.length > 0) {
      groups.push({ key: 'today', label: t.drawerGroupToday, items: today });
    }
    if (yesterday.length > 0) {
      groups.push({
        key: 'yesterday',
        label: t.drawerGroupYesterday,
        items: yesterday
      });
    }
    if (recent7Days.length > 0) {
      groups.push({
        key: 'recent7',
        label: t.drawerGroupRecent7Days,
        items: recent7Days
      });
    }
    if (older.length > 0) {
      groups.push({ key: 'older', label: t.drawerGroupOlder, items: older });
    }
    return groups;
  }, [normalizedQuery, snapshot.standaloneSessions, t]);

  const closeDrawerIfCompact = () => {
    if (!isSplitView) {
      onRequestCloseDrawer();
    }
  };

  const handleCreateNewChat = () => {
    triggerLightImpactHaptic(snapshot.hapticsEnabled);
    if (onNewChat) {
      onNewChat();
    } else {
      store.createStandaloneSession();
    }
    closeDrawerIfCompact();
  };

  const handleSelectHost = (host: HostNodeSummary) => {
    triggerSelectionHaptic(snapshot.hapticsEnabled);
    if (!host.online && store.isLanNode(host.deviceId)) {
      void store.reconnectLanHost(host.deviceId).catch(() => undefined);
    }
    void store.selectNode(host.deviceId);
    closeDrawerIfCompact();
  };

  const toggleOnlineHostExpanded = (deviceId: string) => {
    triggerSelectionHaptic(snapshot.hapticsEnabled);
    setCollapsedOnlineHostIds((prev) => ({
      ...prev,
      [deviceId]: !prev[deviceId]
    }));
  };

  const handleOpenRenameModal = (sess: StandaloneMobileSession) => {
    triggerSelectionHaptic(snapshot.hapticsEnabled);
    const currentTitle =
      !sess.title || sess.title === 'New Conversation' ? '' : sess.title;
    setRenameTarget(sess);
    setRenameInput(currentTitle);
  };

  const handleConfirmRename = () => {
    if (!renameTarget) return;
    const trimmed = renameInput.trim();
    if (trimmed) {
      store.renameStandaloneSession(renameTarget.sessionId, trimmed);
      triggerSuccessHaptic(snapshot.hapticsEnabled);
    }
    setRenameTarget(null);
    setRenameInput('');
  };

  const showOfflineList = offlineExpanded || normalizedQuery.length > 0;
  const canConfirmRename = Boolean(renameInput.trim());

  const signedInDisplayName =
    snapshot.authSession?.user.displayName?.trim() ||
    snapshot.authSession?.user.email?.trim() ||
    '';

  const headerBlock = (
    <View style={styles.topToolbarRow}>
      <View style={[styles.searchBar, { backgroundColor: palette.field }]}>
        <SearchIcon size={15} color={palette.inkMuted} />
        <TextInput
          value={searchQuery}
          onChangeText={setSearchQuery}
          placeholder={t.drawerSearchPlaceholder}
          placeholderTextColor={palette.inkMuted}
          autoCapitalize="none"
          autoCorrect={false}
          maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
          style={[styles.searchInput, { color: palette.inkPrimary }]}
        />
        {searchQuery.length > 0 ? (
          <Pressable
            onPress={() => setSearchQuery('')}
            hitSlop={8}
            accessibilityRole="button"
            style={styles.searchClearBtn}
          >
            <CloseIcon size={14} color={palette.inkMuted} />
          </Pressable>
        ) : null}
      </View>

      <Pressable
        onPress={handleCreateNewChat}
        hitSlop={6}
        accessibilityRole="button"
        accessibilityLabel={t.newSession}
        style={({ pressed }) => [
          styles.toolbarNewChatBtn,
          {
            backgroundColor: pressed ? palette.field : palette.elevated
          }
        ]}
      >
        <NewChatIcon size={17} color={palette.inkPrimary} />
      </Pressable>
    </View>
  );

  const hostsSectionBlock = (
    <View style={styles.hostsGestureBlock}>
      <View style={styles.sectionHeaderRow}>
        <Text
          maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
          style={[styles.sectionTitle, { color: palette.inkMuted }]}
        >
          {t.drawerHostsSection}
        </Text>
      </View>

      {hasZeroPairedComputers ? (
        /* 0 Computers Paired: Strictly 1 clean row `[ LaptopHostIcon  连接电脑  › ]` (Spec §2.1) */
        <Pressable
          onPress={() => {
            triggerLightImpactHaptic(snapshot.hapticsEnabled);
            closeDrawerIfCompact();
            onOpenConnectHost('qr');
          }}
          accessibilityRole="button"
          style={({ pressed }) => [
            styles.zeroHostConnectRow,
            {
              backgroundColor: pressed ? palette.elevated : 'transparent'
            }
          ]}
        >
          <LaptopHostIcon size={17} color={palette.inkSecondary} />
          <Text
            numberOfLines={1}
            maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
            style={[styles.zeroHostConnectLabel, { color: palette.inkPrimary }]}
          >
            {t.emptyQuickConnectComputer}
          </Text>
          <ChevronRightIcon size={14} color={palette.inkMuted} />
        </Pressable>
      ) : (
        <>
          {/* Online Computers Pinned at Top */}
          {onlineHosts.map((host) => {
            const cache = snapshot.hostWorkspaces[host.deviceId];
            const isHostSelected = snapshot.selectedNodeId === host.deviceId;
            const isExpanded =
              normalizedQuery.length > 0 || !collapsedOnlineHostIds[host.deviceId];
            const transportLabel =
              host.transport === 'lan'
                ? t.switchHostTransportLan(host.latencyMs)
                : t.switchHostTransportCloud;

            const projectsToRender = (cache?.projects ?? []).filter((proj) => {
              if (!normalizedQuery) return true;
              if (host.name.toLowerCase().includes(normalizedQuery)) return true;
              if (proj.name.toLowerCase().includes(normalizedQuery)) return true;
              const agts = cache?.agentsByProject[proj.projectId] ?? [];
              return agts.some((a) =>
                a.displayName.toLowerCase().includes(normalizedQuery)
              );
            });

            return (
              <View key={host.deviceId} style={styles.hostTreeBlock}>
                <View
                  style={[
                    styles.hostRow,
                    {
                      backgroundColor:
                        isHostSelected && !cache?.selectedAgentId
                          ? palette.elevated
                          : 'transparent'
                    },
                    isHostSelected && !cache?.selectedAgentId && !palette.isDark
                      ? STUDIO_METRICS.cardShadowLight
                      : null
                  ]}
                >
                  <Pressable
                    onPress={() => handleSelectHost(host)}
                    style={styles.hostRowMainPress}
                  >
                    <View
                      style={[
                        styles.statusDot,
                        { backgroundColor: palette.emerald }
                      ]}
                    />
                    <PlatformDeviceIcon
                      platform={host.platform}
                      size={16}
                      color={palette.inkPrimary}
                    />
                    <Text
                      numberOfLines={1}
                      maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                      style={[styles.hostRowName, { color: palette.inkPrimary }]}
                    >
                      {host.name}
                    </Text>
                    <Text
                      maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                      style={[
                        styles.transportMicroText,
                        { color: palette.inkMuted }
                      ]}
                    >
                      {transportLabel}
                    </Text>
                  </Pressable>

                  <Pressable
                    onPress={() => toggleOnlineHostExpanded(host.deviceId)}
                    hitSlop={8}
                    accessibilityRole="button"
                    style={styles.hostChevronBtn}
                  >
                    {isExpanded ? (
                      <ChevronDownIcon size={13} color={palette.inkMuted} />
                    ) : (
                      <ChevronRightIcon size={13} color={palette.inkMuted} />
                    )}
                  </Pressable>
                </View>

                {isExpanded
                  ? projectsToRender.map((proj) => {
                      const agents = (cache?.agentsByProject[proj.projectId] ?? [])
                        .filter((a) => !a.archivedAt)
                        .filter((a) => {
                          if (!normalizedQuery) return true;
                          if (
                            host.name.toLowerCase().includes(normalizedQuery) ||
                            proj.name.toLowerCase().includes(normalizedQuery)
                          ) {
                            return true;
                          }
                          return a.displayName
                            .toLowerCase()
                            .includes(normalizedQuery);
                        });

                      return (
                        <View key={proj.projectId} style={styles.projectSubTree}>
                          <View style={styles.projectCaptionRow}>
                            <FolderIcon size={12} color={palette.inkMuted} />
                            <Text
                              numberOfLines={1}
                              maxFontSizeMultiplier={
                                STUDIO_METRICS.maxChromeFontMultiplier
                              }
                              style={[
                                styles.projectCaptionText,
                                { color: palette.inkMuted }
                              ]}
                            >
                              {proj.name}
                            </Text>
                          </View>

                          {agents.map((agt) => {
                            const targetKey = `host:${host.deviceId}:${proj.projectId}:${agt.agentId}`;
                            const unread =
                              snapshot.unreadCountByTarget[targetKey] ?? 0;
                            const isCurrentAgent =
                              isHostSelected &&
                              cache?.selectedProjectId === proj.projectId &&
                              cache?.selectedAgentId === agt.agentId;
                            const hasApproval =
                              (cache?.pendingApprovalsByAgent[agt.agentId]
                                ?.length ?? 0) > 0 ||
                              agt.lifecycleState === 'AWAITING_APPROVAL';

                            return (
                              <Pressable
                                key={agt.agentId}
                                onPress={() => {
                                  triggerSelectionHaptic(snapshot.hapticsEnabled);
                                  void store.selectRemoteAgent(
                                    host.deviceId,
                                    proj.projectId,
                                    agt.agentId
                                  );
                                  closeDrawerIfCompact();
                                }}
                                style={({ pressed }) => [
                                  styles.agentRow,
                                  {
                                    backgroundColor:
                                      isCurrentAgent || pressed
                                        ? palette.elevated
                                        : 'transparent'
                                  }
                                ]}
                              >
                                {hasApproval ? (
                                  <View
                                    style={[
                                      styles.agentStateDot,
                                      { backgroundColor: palette.amber }
                                    ]}
                                  />
                                ) : agt.lifecycleState === 'WORKING' ? (
                                  <View
                                    style={[
                                      styles.agentStateDot,
                                      { backgroundColor: palette.emerald }
                                    ]}
                                  />
                                ) : null}

                                <Text
                                  numberOfLines={1}
                                  style={[
                                    styles.agentRowTitle,
                                    {
                                      color: isCurrentAgent
                                        ? palette.inkPrimary
                                        : palette.inkSecondary,
                                      fontWeight: isCurrentAgent ? '600' : '400'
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
                                    styles.acpBadgeText,
                                    { color: palette.inkMuted }
                                  ]}
                                >
                                  {formatCompactAcpBadge(agt.engineType)}
                                </Text>

                                {unread > 0 ? (
                                  <View
                                    style={[
                                      styles.unreadPill,
                                      { backgroundColor: '#B45309' }
                                    ]}
                                  >
                                    <Text style={styles.unreadPillText}>
                                      {unread}
                                    </Text>
                                  </View>
                                ) : null}
                              </Pressable>
                            );
                          })}
                        </View>
                      );
                    })
                  : null}
              </View>
            );
          })}

          {/* Offline Computers Collapsed by Default (`离线电脑 (N)`) */}
          {offlineHosts.length > 0 ? (
            <View style={styles.offlineGroup}>
              <Pressable
                onPress={() => {
                  triggerSelectionHaptic(snapshot.hapticsEnabled);
                  setOfflineExpanded((v) => !v);
                }}
                style={styles.offlineHeaderRow}
              >
                <Text
                  maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                  style={[styles.offlineHeaderText, { color: palette.inkMuted }]}
                >
                  {t.switchHostOfflineCollapsed(offlineHosts.length)}
                </Text>
                {showOfflineList ? (
                  <ChevronDownIcon size={13} color={palette.inkMuted} />
                ) : (
                  <ChevronRightIcon size={13} color={palette.inkMuted} />
                )}
              </Pressable>

              {showOfflineList
                ? offlineHosts.map((host) => {
                    const isHostSelected =
                      snapshot.selectedNodeId === host.deviceId;
                    return (
                      <Pressable
                        key={host.deviceId}
                        onPress={() => handleSelectHost(host)}
                        style={({ pressed }) => [
                          styles.offlineHostRow,
                          {
                            backgroundColor:
                              isHostSelected || pressed
                                ? palette.elevated
                                : 'transparent'
                          }
                        ]}
                      >
                        <View
                          style={[
                            styles.statusDot,
                            { backgroundColor: palette.inkMuted }
                          ]}
                        />
                        <PlatformDeviceIcon
                          platform={host.platform}
                          size={15}
                          color={palette.inkMuted}
                        />
                        <Text
                          numberOfLines={1}
                          style={[
                            styles.offlineHostName,
                            { color: palette.inkSecondary }
                          ]}
                        >
                          {host.name}
                        </Text>
                      </Pressable>
                    );
                  })
                : null}
            </View>
          ) : null}

          {/* Compact `+ 连接电脑` Row at Section Bottom (Spec §2.1) */}
          <Pressable
            onPress={() => {
              triggerLightImpactHaptic(snapshot.hapticsEnabled);
              closeDrawerIfCompact();
              onOpenConnectHost('qr');
            }}
            accessibilityRole="button"
            style={({ pressed }) => [
              styles.compactAddHostRow,
              {
                backgroundColor: pressed ? palette.elevated : 'transparent'
              }
            ]}
          >
            <PlusIcon size={14} color={palette.inkSecondary} />
            <Text
              maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
              style={[styles.compactAddHostText, { color: palette.inkSecondary }]}
            >
              {t.emptyQuickConnectComputer}
            </Text>
          </Pressable>
        </>
      )}

      <View
        style={[styles.sectionHairline, { backgroundColor: palette.hairline }]}
      />
    </View>
  );

  const footerBlock = (
    <View
      style={[
        styles.footer,
        {
          borderTopColor: palette.hairline,
          paddingBottom: Math.max(STUDIO_SPACING.lg, insets.bottom + STUDIO_SPACING.md)
        }
      ]}
    >
      <Pressable
        onPress={() => {
          triggerSelectionHaptic(snapshot.hapticsEnabled);
          closeDrawerIfCompact();
          onOpenSettings('account_sync');
        }}
        accessibilityRole="button"
        style={styles.accountFooterBtn}
      >
        <View
          style={[
            styles.avatarCircle,
            {
              backgroundColor: snapshot.authSession
                ? palette.accentSoft
                : palette.field
            }
          ]}
        >
          {snapshot.authSession ? (
            <Text
              maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
              style={[styles.avatarInitialText, { color: palette.accentTint }]}
            >
              {(signedInDisplayName || 'F').trim().charAt(0).toUpperCase()}
            </Text>
          ) : (
            <UserCircleIcon size={18} color={palette.inkSecondary} />
          )}
        </View>

        <View style={styles.accountTextCol}>
          <Text
            numberOfLines={1}
            maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
            style={[styles.accountPrimaryText, { color: palette.inkPrimary }]}
          >
            {snapshot.authSession
              ? signedInDisplayName
              : t.emptyQuickSignInSync}
          </Text>
          {snapshot.authSession && !snapshot.e2eeUnlocked ? (
            <Text
              numberOfLines={1}
              maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
              style={[styles.accountSubText, { color: palette.amber }]}
            >
              {t.drawerE2eeLocked}
            </Text>
          ) : null}
        </View>
      </Pressable>

      <View
        style={[
          styles.footerDivider,
          { backgroundColor: palette.hairline }
        ]}
      />

      <Pressable
        onPress={() => {
          triggerSelectionHaptic(snapshot.hapticsEnabled);
          closeDrawerIfCompact();
          onOpenSettings('home');
        }}
        hitSlop={6}
        accessibilityRole="button"
        accessibilityLabel={t.settingsTitle}
        style={styles.settingsGearBtn}
      >
        <SettingsGearIcon size={19} color={palette.inkSecondary} />
        {snapshot.latestUpdateInfo?.hasUpdate ? (
          <View
            style={[styles.updateDot, { backgroundColor: palette.emerald }]}
          />
        ) : null}
      </Pressable>
    </View>
  );

  return (
    <View
      style={[
        styles.container,
        {
          backgroundColor: palette.rail,
          paddingTop: Math.max(STUDIO_SPACING.md, insets.top + STUDIO_SPACING.xs)
        }
      ]}
    >
      {/* Top Single-Row Toolbar: Soft 36pt Search Bar + Adjacent 36×36 New Chat Button */}
      {headerCloseGesture ? (
        <GestureDetector gesture={headerCloseGesture}>
          {headerBlock}
        </GestureDetector>
      ) : (
        headerBlock
      )}

      {/* Scrollable Navigation Feed */}
      <ScrollView
        style={styles.scroll}
        contentContainerStyle={styles.scrollContent}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        {/* SECTION A: Computers (supports left-drag drawer close) */}
        {hostsCloseGesture ? (
          <GestureDetector gesture={hostsCloseGesture}>
            {hostsSectionBlock}
          </GestureDetector>
        ) : (
          hostsSectionBlock
        )}

        {/* SECTION B: Unified Conversations (`近期对话` grouped by Today / Yesterday / 7d / Earlier) */}
        <View style={styles.sectionHeaderRow}>
          <Text
            maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
            style={[styles.sectionTitle, { color: palette.inkMuted }]}
          >
            {t.drawerRecentChatsSection}
          </Text>
        </View>

        {groupedGeneralSessions.map((group) => (
          <View key={group.key} style={styles.timeGroupBlock}>
            <Text
              maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
              style={[styles.timeGroupLabel, { color: palette.inkMuted }]}
            >
              {group.label}
            </Text>

            {group.items.map((sess) => {
              const active =
                isPocket && snapshot.activeStandaloneSessionId === sess.sessionId;
              const displayTitle =
                !sess.title || sess.title === 'New Conversation'
                  ? t.newSession
                  : sess.title;

              return (
                <SwipeableSessionRow
                  key={sess.sessionId}
                  session={sess}
                  displayTitle={displayTitle}
                  active={active}
                  palette={palette}
                  t={t}
                  onSelect={() => {
                    triggerSelectionHaptic(snapshot.hapticsEnabled);
                    store.selectStandaloneSession(sess.sessionId);
                    closeDrawerIfCompact();
                  }}
                  onLongPressRename={() => handleOpenRenameModal(sess)}
                  onDelete={() => {
                    triggerWarningHaptic(snapshot.hapticsEnabled);
                    store.deleteStandaloneSession(sess.sessionId);
                  }}
                />
              );
            })}
          </View>
        ))}
      </ScrollView>

      {/* Sticky Bottom Footer: Avatar + Sign in / Username + 44pt Settings Gear (hitSlop=6 -> >=48dp) */}
      {footerCloseGesture ? (
        <GestureDetector gesture={footerCloseGesture}>
          {footerBlock}
        </GestureDetector>
      ) : (
        footerBlock
      )}

      {/* Long-Press Conversation Rename Modal (statusBarTranslucent=true) */}
      <Modal
        visible={renameTarget !== null}
        transparent
        statusBarTranslucent={true}
        animationType="fade"
        onRequestClose={() => setRenameTarget(null)}
      >
        <KeyboardAvoidingView
          style={styles.renameModalRoot}
          behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        >
          <Pressable
            style={[styles.renameScrim, { backgroundColor: palette.scrim }]}
            onPress={() => setRenameTarget(null)}
          />
          <View
            style={[
              styles.renameSheet,
              {
                backgroundColor: palette.rail,
                borderColor: palette.hairline
              }
            ]}
          >
            <Text
              maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
              style={[styles.renameTitle, { color: palette.inkPrimary }]}
            >
              {t.drawerRenameTitle}
            </Text>

            <TextInput
              value={renameInput}
              onChangeText={setRenameInput}
              placeholder={t.drawerRenamePlaceholder}
              placeholderTextColor={palette.inkMuted}
              autoFocus
              onSubmitEditing={handleConfirmRename}
              style={[
                styles.renameInput,
                {
                  backgroundColor: palette.field,
                  color: palette.inkPrimary
                }
              ]}
            />

            <View style={styles.renameActionsRow}>
              {renameTarget ? (
                <Pressable
                  onPress={() => {
                    const id = renameTarget.sessionId;
                    setRenameTarget(null);
                    triggerWarningHaptic(snapshot.hapticsEnabled);
                    store.deleteStandaloneSession(id);
                  }}
                  accessibilityRole="button"
                  accessibilityLabel={t.drawerDeleteAction}
                  style={[
                    styles.renameDeleteBtn,
                    { backgroundColor: palette.roseSoft }
                  ]}
                >
                  <TrashIcon size={16} color={palette.rose} />
                </Pressable>
              ) : null}

              <View style={styles.renameRightBtns}>
                <Pressable
                  onPress={() => setRenameTarget(null)}
                  style={[
                    styles.renameSecondaryBtn,
                    { backgroundColor: palette.elevated }
                  ]}
                >
                  <Text
                    maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                    style={[
                      styles.renameSecondaryText,
                      { color: palette.inkSecondary }
                    ]}
                  >
                    {t.cancel}
                  </Text>
                </Pressable>

                <Pressable
                  disabled={!canConfirmRename}
                  onPress={handleConfirmRename}
                  style={[
                    styles.renamePrimaryBtn,
                    {
                      backgroundColor: canConfirmRename
                        ? palette.ctaBg
                        : palette.field
                    }
                  ]}
                >
                  <Text
                    maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                    style={[
                      styles.renamePrimaryText,
                      {
                        color: canConfirmRename
                          ? palette.ctaFg
                          : palette.inkMuted
                      }
                    ]}
                  >
                    {t.confirm}
                  </Text>
                </Pressable>
              </View>
            </View>
          </View>
        </KeyboardAvoidingView>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1
  },
  topToolbarRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: STUDIO_SPACING.lg,
    paddingTop: STUDIO_SPACING.xs,
    paddingBottom: STUDIO_SPACING.md,
    gap: STUDIO_SPACING.md
  },
  searchBar: {
    flex: 1,
    height: 36,
    paddingHorizontal: STUDIO_SPACING.lg,
    borderRadius: STUDIO_METRICS.radiusSm,
    flexDirection: 'row',
    alignItems: 'center',
    gap: STUDIO_SPACING.md
  },
  searchInput: {
    flex: 1,
    fontSize: 13.5,
    paddingVertical: 0
  },
  searchClearBtn: {
    width: 24,
    height: 24,
    alignItems: 'center',
    justifyContent: 'center'
  },
  toolbarNewChatBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0
  },
  scroll: {
    flex: 1
  },
  scrollContent: {
    paddingHorizontal: STUDIO_SPACING.md,
    paddingBottom: STUDIO_SPACING.xl,
    gap: 2
  },
  sectionHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: STUDIO_SPACING.md,
    paddingVertical: STUDIO_SPACING.xs
  },
  sectionTitle: {
    fontSize: 12,
    fontWeight: '600',
    letterSpacing: 0.3
  },
  hostsGestureBlock: {
    gap: 2
  },
  zeroHostConnectRow: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 46,
    paddingHorizontal: STUDIO_SPACING.md,
    borderRadius: STUDIO_METRICS.radiusSm,
    gap: STUDIO_SPACING.md
  },
  zeroHostConnectLabel: {
    flex: 1,
    fontSize: 14,
    fontWeight: '500'
  },
  compactAddHostRow: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 38,
    paddingHorizontal: STUDIO_SPACING.md,
    borderRadius: STUDIO_METRICS.radiusSm,
    gap: STUDIO_SPACING.sm,
    marginTop: 2
  },
  compactAddHostText: {
    fontSize: 12.5,
    fontWeight: '500'
  },
  hostTreeBlock: {
    gap: 2
  },
  hostRow: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 42,
    paddingLeft: STUDIO_SPACING.md,
    paddingRight: STUDIO_SPACING.xs,
    borderRadius: STUDIO_METRICS.radiusSm
  },
  hostRowMainPress: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 42,
    gap: STUDIO_SPACING.md
  },
  statusDot: {
    width: 6,
    height: 6,
    borderRadius: 3
  },
  hostRowName: {
    flex: 1,
    fontSize: 13.5,
    fontWeight: '600'
  },
  transportMicroText: {
    fontSize: 11,
    fontVariant: ['tabular-nums']
  },
  hostChevronBtn: {
    width: 32,
    height: 36,
    alignItems: 'center',
    justifyContent: 'center'
  },
  projectSubTree: {
    paddingLeft: STUDIO_SPACING.xl,
    gap: 2
  },
  projectCaptionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: STUDIO_SPACING.sm,
    paddingTop: STUDIO_SPACING.xs,
    paddingBottom: 2,
    gap: STUDIO_SPACING.xs
  },
  projectCaptionText: {
    flex: 1,
    fontSize: 11.5,
    fontWeight: '500'
  },
  agentRow: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 40,
    paddingHorizontal: STUDIO_SPACING.md,
    borderRadius: STUDIO_METRICS.radiusSm,
    gap: STUDIO_SPACING.sm
  },
  agentStateDot: {
    width: 6,
    height: 6,
    borderRadius: 3
  },
  agentRowTitle: {
    flex: 1,
    fontSize: 13.5
  },
  acpBadgeText: {
    fontSize: 11,
    fontWeight: '500'
  },
  unreadPill: {
    minWidth: 18,
    height: 18,
    borderRadius: 9,
    paddingHorizontal: STUDIO_SPACING.xs,
    alignItems: 'center',
    justifyContent: 'center'
  },
  unreadPillText: {
    color: '#FFFFFF',
    fontSize: 10.5,
    fontWeight: '700',
    fontVariant: ['tabular-nums']
  },
  offlineGroup: {
    marginTop: STUDIO_SPACING.xs,
    gap: 2
  },
  offlineHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 38,
    paddingHorizontal: STUDIO_SPACING.md,
    gap: STUDIO_SPACING.xs
  },
  offlineHeaderText: {
    fontSize: 12,
    fontWeight: '500'
  },
  offlineHostRow: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 40,
    paddingHorizontal: STUDIO_SPACING.md,
    borderRadius: STUDIO_METRICS.radiusSm,
    gap: STUDIO_SPACING.md,
    opacity: 0.8
  },
  offlineHostName: {
    flex: 1,
    fontSize: 13
  },
  sectionHairline: {
    height: STUDIO_METRICS.hairlineWidth,
    marginVertical: STUDIO_SPACING.sm,
    marginHorizontal: STUDIO_SPACING.md
  },
  timeGroupBlock: {
    gap: 2
  },
  timeGroupLabel: {
    fontSize: 11,
    fontWeight: '600',
    paddingHorizontal: STUDIO_SPACING.md,
    paddingTop: STUDIO_SPACING.sm,
    paddingBottom: 2
  },
  sessionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 40,
    paddingHorizontal: STUDIO_SPACING.md,
    borderRadius: STUDIO_METRICS.radiusSm
  },
  sessionRowTitle: {
    flex: 1,
    fontSize: 13.5
  },
  swipeDeleteBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: STUDIO_SPACING.lg,
    borderRadius: STUDIO_METRICS.radiusSm,
    marginLeft: STUDIO_SPACING.xs,
    gap: STUDIO_SPACING.xs
  },
  swipeDeleteText: {
    color: '#FFFFFF',
    fontSize: 12,
    fontWeight: '600'
  },
  footer: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: STUDIO_SPACING.lg,
    paddingTop: STUDIO_SPACING.md,
    borderTopWidth: STUDIO_METRICS.hairlineWidth,
    gap: STUDIO_SPACING.md
  },
  accountFooterBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: STUDIO_METRICS.minTouchTarget,
    gap: STUDIO_SPACING.md
  },
  avatarCircle: {
    width: 32,
    height: 32,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0
  },
  avatarInitialText: {
    fontSize: 13.5,
    fontWeight: '700'
  },
  footerDivider: {
    width: STUDIO_METRICS.hairlineWidth,
    height: 22
  },
  accountTextCol: {
    flex: 1,
    gap: 2
  },
  accountPrimaryText: {
    fontSize: 13.5,
    fontWeight: '600'
  },
  accountSubText: {
    fontSize: 11.5
  },
  settingsGearBtn: {
    width: STUDIO_METRICS.minTouchTarget,
    height: STUDIO_METRICS.minTouchTarget,
    alignItems: 'center',
    justifyContent: 'center'
  },
  updateDot: {
    position: 'absolute',
    top: 10,
    right: 10,
    width: 7,
    height: 7,
    borderRadius: 3.5
  },
  renameModalRoot: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: STUDIO_SPACING.xxl
  },
  renameScrim: {
    ...StyleSheet.absoluteFillObject
  },
  renameSheet: {
    width: '100%',
    maxWidth: 360,
    borderRadius: STUDIO_METRICS.radiusLg,
    borderWidth: STUDIO_METRICS.hairlineWidth,
    padding: STUDIO_SPACING.xl,
    gap: STUDIO_SPACING.lg
  },
  renameTitle: {
    fontSize: 16,
    fontWeight: '600'
  },
  renameInput: {
    minHeight: 46,
    borderRadius: STUDIO_METRICS.radiusMd,
    paddingHorizontal: STUDIO_SPACING.lg,
    fontSize: 14.5
  },
  renameActionsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: STUDIO_SPACING.md
  },
  renameDeleteBtn: {
    width: STUDIO_METRICS.minTouchTarget,
    height: STUDIO_METRICS.minTouchTarget,
    borderRadius: STUDIO_METRICS.radiusSm,
    alignItems: 'center',
    justifyContent: 'center'
  },
  renameRightBtns: {
    flex: 1,
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: STUDIO_SPACING.md
  },
  renameSecondaryBtn: {
    minHeight: STUDIO_METRICS.minTouchTarget,
    paddingHorizontal: STUDIO_SPACING.xl,
    borderRadius: STUDIO_METRICS.radiusSm,
    alignItems: 'center',
    justifyContent: 'center'
  },
  renameSecondaryText: {
    fontSize: 14,
    fontWeight: '500'
  },
  renamePrimaryBtn: {
    minHeight: STUDIO_METRICS.minTouchTarget,
    paddingHorizontal: STUDIO_SPACING.xl,
    borderRadius: STUDIO_METRICS.radiusSm,
    alignItems: 'center',
    justifyContent: 'center'
  },
  renamePrimaryText: {
    fontSize: 14,
    fontWeight: '600'
  }
});
