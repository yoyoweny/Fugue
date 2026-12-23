import React, { useMemo, useState } from 'react';
import { Pressable, ScrollView, Text, TextInput, View } from 'react-native';
import { GestureDetector, type PanGesture } from 'react-native-gesture-handler';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  POCKET_DIRECT_NODE_ID,
  type DirectVendorSlotId,
  type HostNodeSummary,
  type MobileStore,
  type MobileStoreSnapshot,
  type StandaloneMobileSession
} from '../core';
import type { MobileStrings } from '../i18n/mobile-i18n';
import type { SettingsRouteId } from '../screens/settings/SettingsNavigator';
import { STUDIO_METRICS, STUDIO_SPACING, type StudioPalette } from '../theme/monochrome-studio';
import {
  triggerLightImpactHaptic,
  triggerSelectionHaptic,
  triggerSuccessHaptic,
  triggerWarningHaptic
} from '../utils/native-bridge';
import { HoverablePressable } from './HoverablePressable';
import {
  CloseIcon,
  NewChatIcon,
  SearchIcon,
  SettingsGearIcon,
  UserCircleIcon
} from './MobileIcons';
import { DrawerComputersSection } from './left-drawer/DrawerComputersSection';
import { LiveRelayBar } from './left-drawer/LiveRelayBar';
import {
  selectCrossDeviceLiveRelayItem,
  type LiveRelayBarItem
} from './left-drawer/live-relay-model';
import {
  DrawerConversationsSection,
  DrawerRenameModal,
  type SessionTimeGroup
} from './left-drawer/DrawerConversationsSection';
import { drawerStyles as styles } from './left-drawer/drawer-styles';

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
  const [collapsedOnlineHostIds, setCollapsedOnlineHostIds] = useState<Record<string, boolean>>({});
  const [offlineExpanded, setOfflineExpanded] = useState(false);
  const [renameTarget, setRenameTarget] = useState<StandaloneMobileSession | null>(null);
  const [renameInput, setRenameInput] = useState('');
  const [dismissedRelayKeys, setDismissedRelayKeys] = useState<Record<string, boolean>>({});

  const liveRelayItem = useMemo(
    () => selectCrossDeviceLiveRelayItem(snapshot, dismissedRelayKeys),
    [dismissedRelayKeys, snapshot]
  );

  const handleTakeOverLiveRelay = (item: LiveRelayBarItem) => {
    if (item.targetType === 'host_agent' && item.deviceId && item.projectId && item.agentId) {
      void store.selectRemoteAgent(item.deviceId, item.projectId, item.agentId).catch(() => undefined);
    } else if (item.targetType === 'standalone' && item.sessionId) {
      store.selectStandaloneSession(item.sessionId);
    }
    if (!isSplitView) onRequestCloseDrawer();
  };

  const isPocket = snapshot.selectedNodeId === POCKET_DIRECT_NODE_ID;
  const normalizedQuery = searchQuery.trim().toLowerCase();
  const hasZeroPairedComputers = snapshot.hostDevices.length === 0 && snapshot.lanHosts.length === 0;

  const filteredHosts = useMemo(() => {
    if (!normalizedQuery) return snapshot.hostDevices;
    return snapshot.hostDevices.filter((host) => {
      if (host.name.toLowerCase().includes(normalizedQuery)) return true;
      const cache = snapshot.hostWorkspaces[host.deviceId];
      if (!cache) return false;
      return cache.projects.some(
        (proj) =>
          proj.name.toLowerCase().includes(normalizedQuery) ||
          (cache.agentsByProject[proj.projectId] ?? []).some((a) =>
            a.displayName.toLowerCase().includes(normalizedQuery)
          )
      );
    });
  }, [normalizedQuery, snapshot.hostDevices, snapshot.hostWorkspaces]);

  const onlineHosts = useMemo(() => filteredHosts.filter((h) => h.online), [filteredHosts]);
  const offlineHosts = useMemo(() => filteredHosts.filter((h) => !h.online), [filteredHosts]);

  const groupedGeneralSessions = useMemo((): SessionTimeGroup[] => {
    const startOfToday = new Date();
    startOfToday.setHours(0, 0, 0, 0);
    const todayStartMs = startOfToday.getTime();
    const yesterdayStartMs = todayStartMs - 86_400_000;
    const recent7StartMs = todayStartMs - 7 * 86_400_000;

    const visibleSessions = snapshot.standaloneSessions
      .filter((s) => !s.archivedAt)
      .filter((s) => {
        if (!normalizedQuery) return true;
        const title = !s.title || s.title === 'New Conversation' ? t.newSession : s.title;
        if (title.toLowerCase().includes(normalizedQuery)) return true;
        return s.messages.some((m) => m.text.toLowerCase().includes(normalizedQuery));
      });

    const buckets: Record<'today' | 'yesterday' | 'recent7' | 'older', StandaloneMobileSession[]> = {
      today: [],
      yesterday: [],
      recent7: [],
      older: []
    };
    for (const sess of visibleSessions) {
      if (sess.updatedAt >= todayStartMs) buckets.today.push(sess);
      else if (sess.updatedAt >= yesterdayStartMs) buckets.yesterday.push(sess);
      else if (sess.updatedAt >= recent7StartMs) buckets.recent7.push(sess);
      else buckets.older.push(sess);
    }

    const groups: SessionTimeGroup[] = [];
    if (buckets.today.length > 0) groups.push({ key: 'today', label: t.drawerGroupToday, items: buckets.today });
    if (buckets.yesterday.length > 0) groups.push({ key: 'yesterday', label: t.drawerGroupYesterday, items: buckets.yesterday });
    if (buckets.recent7.length > 0) groups.push({ key: 'recent7', label: t.drawerGroupRecent7Days, items: buckets.recent7 });
    if (buckets.older.length > 0) groups.push({ key: 'older', label: t.drawerGroupOlder, items: buckets.older });
    return groups;
  }, [normalizedQuery, snapshot.standaloneSessions, t]);

  const closeDrawerIfCompact = () => {
    if (!isSplitView) onRequestCloseDrawer();
  };

  const handleCreateNewChat = () => {
    triggerLightImpactHaptic(snapshot.hapticsEnabled);
    if (onNewChat) onNewChat();
    else store.createStandaloneSession();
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

  const signedInDisplayName =
    snapshot.authSession?.user.displayName?.trim() ||
    snapshot.authSession?.user.email?.trim() ||
    '';

  const headerBlock = (
    <View
      style={[
        styles.topToolbarRow,
        isSplitView
          ? [styles.splitTopToolbarRow, { borderBottomColor: palette.hairline }]
          : null
      ]}
    >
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
          <Pressable onPress={() => setSearchQuery('')} hitSlop={8} accessibilityRole="button" style={styles.searchClearBtn}>
            <CloseIcon size={14} color={palette.inkMuted} />
          </Pressable>
        ) : null}
      </View>

      <HoverablePressable
        onPress={handleCreateNewChat}
        hitSlop={6}
        hoverColor={palette.field}
        pressedColor={palette.field}
        baseColor={palette.elevated}
        accessibilityRole="button"
        accessibilityLabel={t.newSession}
        style={styles.toolbarNewChatBtn}
      >
        <NewChatIcon size={17} color={palette.inkPrimary} />
      </HoverablePressable>
    </View>
  );

  const hostsSectionBlock = (
    <DrawerComputersSection
      store={store}
      snapshot={snapshot}
      palette={palette}
      t={t}
      normalizedQuery={normalizedQuery}
      hasZeroPairedComputers={hasZeroPairedComputers}
      onlineHosts={onlineHosts}
      offlineHosts={offlineHosts}
      showOfflineList={offlineExpanded || normalizedQuery.length > 0}
      collapsedOnlineHostIds={collapsedOnlineHostIds}
      onToggleOnlineHostExpanded={(deviceId) => {
        triggerSelectionHaptic(snapshot.hapticsEnabled);
        setCollapsedOnlineHostIds((prev) => ({ ...prev, [deviceId]: !prev[deviceId] }));
      }}
      onToggleOfflineList={() => {
        triggerSelectionHaptic(snapshot.hapticsEnabled);
        setOfflineExpanded((v) => !v);
      }}
      onSelectHost={handleSelectHost}
      onOpenConnectHost={onOpenConnectHost}
      onCloseDrawerIfCompact={closeDrawerIfCompact}
    />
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
      <HoverablePressable
        onPress={() => {
          triggerSelectionHaptic(snapshot.hapticsEnabled);
          closeDrawerIfCompact();
          onOpenSettings('account_sync');
        }}
        hoverColor={palette.pressed}
        pressedColor={palette.pressed}
        accessibilityRole="button"
        style={styles.accountFooterBtn}
      >
        <View style={[styles.avatarCircle, { backgroundColor: snapshot.authSession ? palette.accentSoft : palette.field }]}>
          {snapshot.authSession ? (
            <Text maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier} style={[styles.avatarInitialText, { color: palette.accentTint }]}>
              {(signedInDisplayName || 'F').trim().charAt(0).toUpperCase()}
            </Text>
          ) : (
            <UserCircleIcon size={18} color={palette.inkSecondary} />
          )}
        </View>
        <View style={styles.accountTextCol}>
          <Text numberOfLines={1} maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier} style={[styles.accountPrimaryText, { color: palette.inkPrimary }]}>
            {snapshot.authSession ? signedInDisplayName : t.emptyQuickSignInSync}
          </Text>
          {snapshot.authSession && !snapshot.e2eeUnlocked ? (
            <Text numberOfLines={1} maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier} style={[styles.accountSubText, { color: palette.amber }]}>
              {t.drawerE2eeLocked}
            </Text>
          ) : null}
        </View>
      </HoverablePressable>

      <View style={[styles.footerDivider, { backgroundColor: palette.hairline }]} />

      <HoverablePressable
        onPress={() => {
          triggerSelectionHaptic(snapshot.hapticsEnabled);
          closeDrawerIfCompact();
          onOpenSettings('home');
        }}
        hitSlop={6}
        hoverColor={palette.pressed}
        pressedColor={palette.pressed}
        accessibilityRole="button"
        accessibilityLabel={t.settingsTitle}
        style={styles.settingsGearBtn}
      >
        <SettingsGearIcon size={19} color={palette.inkSecondary} />
        {snapshot.latestUpdateInfo?.hasUpdate ? (
          <View style={[styles.updateDot, { backgroundColor: palette.emerald }]} />
        ) : null}
      </HoverablePressable>
    </View>
  );

  return (
    <View
      style={[
        styles.container,
        {
          backgroundColor: palette.rail,
          paddingTop: isSplitView
            ? insets.top
            : Math.max(STUDIO_SPACING.md, insets.top + STUDIO_SPACING.xs)
        }
      ]}
    >
      {headerCloseGesture ? <GestureDetector gesture={headerCloseGesture}>{headerBlock}</GestureDetector> : headerBlock}

      <ScrollView
        style={styles.scroll}
        contentContainerStyle={[
          styles.scrollContent,
          isSplitView ? { paddingTop: STUDIO_SPACING.sm } : null
        ]}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        <LiveRelayBar
          item={liveRelayItem}
          palette={palette}
          t={t}
          hapticsEnabled={snapshot.hapticsEnabled}
          onPressTakeOver={handleTakeOverLiveRelay}
          onDismiss={(key) => setDismissedRelayKeys((prev) => ({ ...prev, [key]: true }))}
        />

        {hostsCloseGesture ? <GestureDetector gesture={hostsCloseGesture}>{hostsSectionBlock}</GestureDetector> : hostsSectionBlock}

        <DrawerConversationsSection
          groups={groupedGeneralSessions}
          isPocket={isPocket}
          activeSessionId={snapshot.activeStandaloneSessionId}
          palette={palette}
          t={t}
          onSelectSession={(sessionId) => {
            triggerSelectionHaptic(snapshot.hapticsEnabled);
            store.selectStandaloneSession(sessionId);
            closeDrawerIfCompact();
          }}
          onLongPressRename={(sess) => {
            triggerSelectionHaptic(snapshot.hapticsEnabled);
            setRenameTarget(sess);
            setRenameInput(!sess.title || sess.title === 'New Conversation' ? '' : sess.title);
          }}
          onDeleteSession={(sessionId) => {
            triggerWarningHaptic(snapshot.hapticsEnabled);
            store.deleteStandaloneSession(sessionId);
          }}
        />
      </ScrollView>

      {footerCloseGesture ? <GestureDetector gesture={footerCloseGesture}>{footerBlock}</GestureDetector> : footerBlock}

      <DrawerRenameModal
        renameTarget={renameTarget}
        renameInput={renameInput}
        palette={palette}
        t={t}
        onChangeInput={setRenameInput}
        onClose={() => setRenameTarget(null)}
        onConfirm={() => {
          if (!renameTarget) return;
          const trimmed = renameInput.trim();
          if (trimmed) {
            store.renameStandaloneSession(renameTarget.sessionId, trimmed);
            triggerSuccessHaptic(snapshot.hapticsEnabled);
          }
          setRenameTarget(null);
          setRenameInput('');
        }}
        onDelete={(id) => {
          setRenameTarget(null);
          triggerWarningHaptic(snapshot.hapticsEnabled);
          store.deleteStandaloneSession(id);
        }}
      />
    </View>
  );
}
