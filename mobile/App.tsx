import React, { useEffect, useMemo, useSyncExternalStore, useState } from 'react';
import {
  Linking,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View
} from 'react-native';
import * as Notifications from 'expo-notifications';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import {
  BoltIcon,
  LaptopHostIcon,
  LockShieldIcon,
  PlusIcon,
  SlidersIcon,
  UserCircleIcon
} from './src/components/MobileIcons';
import {
  formatEngineBadgeLabel,
  MobileStore,
  POCKET_DIRECT_NODE_ID
} from './src/core';
import { resolveMobileStrings } from './src/i18n/mobile-i18n';
import { MobileAccountScreen } from './src/screens/MobileAccountScreen';
import { MobileChatScreen } from './src/screens/MobileChatScreen';
import { MobileSettingsScreen } from './src/screens/MobileSettingsScreen';
import { STUDIO_METRICS, useStudioTheme } from './src/theme/monochrome-studio';
import {
  createSecureMobileStorageAdapter,
  registerDevicePushTokenAsync,
  triggerLightImpactHaptic,
  triggerSelectionHaptic
} from './src/utils/native-bridge';

function createProductionMobileStore(): MobileStore {
  const platform = Platform.OS === 'android' ? 'android' : 'ios';
  return new MobileStore({
    platform,
    deviceName: platform === 'ios' ? 'Fugue Go iPhone' : 'Fugue Go Android',
    storage: createSecureMobileStorageAdapter()
  });
}

function FugueMobileShell({ store }: { store: MobileStore }) {
  const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  const palette = useStudioTheme(snapshot.themePreference);
  const { locale, t } = useMemo(
    () => resolveMobileStrings(snapshot.localePreference),
    [snapshot.localePreference]
  );

  const [drawerOpen, setDrawerOpen] = useState(false);
  const [activeOverlay, setActiveOverlay] = useState<'none' | 'account' | 'settings'>('none');

  // Hydrate persisted state on launch — ZERO forced login wall!
  useEffect(() => {
    void store.hydrateFromStorage();
  }, [store]);

  // Register APNs / FCM push token whenever signed in
  useEffect(() => {
    const auth = snapshot.authSession;
    if (!auth) return;
    let cancelled = false;
    void (async () => {
      const reg = await registerDevicePushTokenAsync();
      if (!reg || cancelled) return;
      await store
        .getCloudApiClient()
        .registerPushToken(auth.accessToken, {
          deviceId: snapshot.deviceId,
          platform: reg.platform,
          pushProvider: reg.pushProvider,
          token: reg.token
        })
        .catch(() => undefined);
    })();
    return () => {
      cancelled = true;
    };
  }, [snapshot.authSession, snapshot.deviceId, store]);

  // Handle OAuth / QR deep links (`fugue://pair?...` or `fugue://oauth?...`)
  useEffect(() => {
    const handleUrl = (url: string) => {
      if (!url) return;
      if (url.includes('pair')) {
        void store.pairWithDesktopQr(url).catch(() => undefined);
        return;
      }
      try {
        const parsed = new URL(url);
        const provider = parsed.searchParams.get('provider');
        const code = parsed.searchParams.get('code');
        const state = parsed.searchParams.get('state') ?? undefined;
        if (
          (provider === 'github' || provider === 'google' || provider === 'apple') &&
          code
        ) {
          void store
            .loginWithOAuth({ provider, code, state })
            .catch(() => undefined);
        }
      } catch {
        // Ignore malformed external URLs.
      }
    };

    void Linking.getInitialURL().then((initial) => {
      if (initial) handleUrl(initial);
    });
    const sub = Linking.addEventListener('url', (ev) => handleUrl(ev.url));
    return () => sub.remove();
  }, [store]);

  // Jump straight to target Host Node & Agent when tapping a lock-screen Tool Approval push!
  useEffect(() => {
    const sub = Notifications.addNotificationResponseReceivedListener((response) => {
      const data = response.notification.request.content.data as
        | { deviceId?: string; projectId?: string; agentId?: string }
        | undefined;
      if (data?.deviceId && data.projectId && data.agentId) {
        void store.selectRemoteAgent(data.deviceId, data.projectId, data.agentId);
      } else if (data?.deviceId) {
        void store.selectNode(data.deviceId);
      }
    });
    return () => sub.remove();
  }, [store]);

  const isPocket = snapshot.selectedNodeId === POCKET_DIRECT_NODE_ID;
  const hostCache = !isPocket
    ? snapshot.hostWorkspaces[snapshot.selectedNodeId]
    : undefined;

  return (
    <View style={[styles.root, { backgroundColor: palette.canvas }]}>
      <StatusBar style={palette.isDark ? 'light' : 'dark'} />

      <MobileChatScreen
        store={store}
        snapshot={snapshot}
        palette={palette}
        t={t}
        locale={locale}
        onOpenDrawer={() => setDrawerOpen(true)}
        onOpenAccount={() => setActiveOverlay('account')}
        onOpenSettings={() => setActiveOverlay('settings')}
      />

      {/* Slide-Over Workspace & Session Drawer (Zero Nested Cards, Bottom-Left Optional Account Entry) */}
      <Modal
        visible={drawerOpen}
        transparent
        animationType="fade"
        onRequestClose={() => setDrawerOpen(false)}
      >
        <View style={styles.drawerOverlayRoot}>
          <View
            style={[
              styles.drawerPanel,
              {
                backgroundColor: palette.rail,
                borderRightColor: palette.hairline
              }
            ]}
          >
            <SafeAreaView style={styles.drawerSafe}>
              {/* Drawer Header */}
              <View style={styles.drawerHeader}>
                <View style={styles.brandRow}>
                  <Text style={[styles.brandTitle, { color: palette.inkPrimary }]}>
                    Fugue Go
                  </Text>
                  <Text style={[styles.brandVersion, { color: palette.inkMuted }]}>
                    v0.7
                  </Text>
                </View>
                <Pressable
                  onPress={() => {
                    triggerLightImpactHaptic(snapshot.hapticsEnabled);
                    store.createStandaloneSession();
                    setDrawerOpen(false);
                  }}
                  style={[styles.newSessionBtn, { backgroundColor: palette.elevated }]}
                >
                  <PlusIcon size={15} color={palette.inkPrimary} />
                  <Text style={[styles.newSessionLabel, { color: palette.inkPrimary }]}>
                    {t.newSession}
                  </Text>
                </Pressable>
              </View>

              <ScrollView
                style={styles.drawerList}
                contentContainerStyle={styles.drawerListContent}
                showsVerticalScrollIndicator={false}
              >
                {/* Pocket Direct Standalone Sessions */}
                <Text style={[styles.drawerSectionTitle, { color: palette.inkMuted }]}>
                  {t.drawerSessions}
                </Text>
                {snapshot.standaloneSessions.map((sess) => {
                  const active =
                    isPocket && snapshot.activeStandaloneSessionId === sess.sessionId;
                  return (
                    <Pressable
                      key={sess.sessionId}
                      onPress={() => {
                        triggerSelectionHaptic(snapshot.hapticsEnabled);
                        store.selectStandaloneSession(sess.sessionId);
                        setDrawerOpen(false);
                      }}
                      style={[
                        styles.drawerItemRow,
                        {
                          backgroundColor: active ? palette.elevated : 'transparent'
                        }
                      ]}
                    >
                      <BoltIcon
                        size={14}
                        color={active ? palette.inkPrimary : palette.inkMuted}
                      />
                      <Text
                        numberOfLines={1}
                        style={[
                          styles.drawerItemTitle,
                          {
                            color: active ? palette.inkPrimary : palette.inkSecondary,
                            fontWeight: active ? '600' : '400'
                          }
                        ]}
                      >
                        {sess.title}
                      </Text>
                    </Pressable>
                  );
                })}

                {/* Online / Paired Host Computer Projects & Sessions */}
                {snapshot.hostDevices.length > 0 ? (
                  <>
                    <View
                      style={[styles.drawerHairline, { backgroundColor: palette.hairline }]}
                    />
                    <Text style={[styles.drawerSectionTitle, { color: palette.inkMuted }]}>
                      {t.drawerProjects}
                    </Text>
                    {snapshot.hostDevices.map((host) => {
                      const c = snapshot.hostWorkspaces[host.deviceId];
                      const hostSelected = snapshot.selectedNodeId === host.deviceId;
                      const projId = c?.selectedProjectId ?? c?.projects[0]?.projectId;
                      const agents = projId ? c?.agentsByProject[projId] ?? [] : [];

                      return (
                        <View key={host.deviceId} style={styles.hostDrawerGroup}>
                          <Pressable
                            onPress={() => {
                              triggerSelectionHaptic(snapshot.hapticsEnabled);
                              void store.selectNode(host.deviceId);
                              setDrawerOpen(false);
                            }}
                            style={[
                              styles.drawerItemRow,
                              {
                                backgroundColor:
                                  hostSelected && !hostCache?.selectedAgentId
                                    ? palette.elevated
                                    : 'transparent'
                              }
                            ]}
                          >
                            <View
                              style={[
                                styles.hostDot,
                                {
                                  backgroundColor: host.online
                                    ? palette.emerald
                                    : palette.inkMuted
                                }
                              ]}
                            />
                            <LaptopHostIcon size={15} color={palette.inkPrimary} />
                            <Text
                              numberOfLines={1}
                              style={[styles.hostGroupTitle, { color: palette.inkPrimary }]}
                            >
                              {host.name}
                            </Text>
                          </Pressable>

                          {projId
                            ? agents.map((agt) => {
                                const targetKey = `host:${host.deviceId}:${projId}:${agt.agentId}`;
                                const unread = snapshot.unreadCountByTarget[targetKey] ?? 0;
                                const isCurrent =
                                  hostSelected && c?.selectedAgentId === agt.agentId;

                                return (
                                  <Pressable
                                    key={agt.agentId}
                                    onPress={() => {
                                      triggerSelectionHaptic(snapshot.hapticsEnabled);
                                      void store.selectRemoteAgent(
                                        host.deviceId,
                                        projId,
                                        agt.agentId
                                      );
                                      setDrawerOpen(false);
                                    }}
                                    style={[
                                      styles.drawerSubAgentRow,
                                      {
                                        backgroundColor: isCurrent
                                          ? palette.elevated
                                          : 'transparent'
                                      }
                                    ]}
                                  >
                                    <Text
                                      numberOfLines={1}
                                      style={[
                                        styles.drawerItemTitle,
                                        {
                                          color: isCurrent
                                            ? palette.inkPrimary
                                            : palette.inkSecondary,
                                          fontWeight: isCurrent ? '600' : '400'
                                        }
                                      ]}
                                    >
                                      {agt.displayName}
                                    </Text>
                                    <Text
                                      style={[
                                        styles.engineMicroLabel,
                                        { color: palette.inkMuted }
                                      ]}
                                    >
                                      {formatEngineBadgeLabel(agt.engineType)}
                                    </Text>
                                    {unread > 0 ? (
                                      <View
                                        style={[
                                          styles.unreadCountPill,
                                          { backgroundColor: palette.amber }
                                        ]}
                                      >
                                        <Text style={styles.unreadCountText}>{unread}</Text>
                                      </View>
                                    ) : null}
                                  </Pressable>
                                );
                              })
                            : null}
                        </View>
                      );
                    })}
                  </>
                ) : null}
              </ScrollView>

              {/* Bottom-Left Optional Account & Sync Footer + Settings Gear */}
              <View
                style={[
                  styles.drawerFooter,
                  { borderTopColor: palette.hairline }
                ]}
              >
                <Pressable
                  onPress={() => {
                    triggerSelectionHaptic(snapshot.hapticsEnabled);
                    setDrawerOpen(false);
                    setActiveOverlay('account');
                  }}
                  style={styles.accountFooterBtn}
                >
                  {snapshot.authSession && snapshot.e2eeUnlocked ? (
                    <LockShieldIcon size={18} color={palette.emerald} />
                  ) : (
                    <UserCircleIcon size={20} color={palette.inkPrimary} />
                  )}
                  <View style={styles.accountFooterTextCol}>
                    <Text
                      numberOfLines={1}
                      style={[styles.accountFooterTitle, { color: palette.inkPrimary }]}
                    >
                      {snapshot.authSession
                        ? snapshot.authSession.user.displayName
                        : t.drawerAccountGuest}
                    </Text>
                    <Text
                      numberOfLines={1}
                      style={[
                        styles.accountFooterSub,
                        {
                          color: snapshot.e2eeUnlocked
                            ? palette.emerald
                            : palette.inkMuted
                        }
                      ]}
                    >
                      {snapshot.authSession
                        ? snapshot.e2eeUnlocked
                          ? t.drawerE2eeActive
                          : t.drawerE2eeLocked
                        : t.drawerAccountGuestSub}
                    </Text>
                  </View>
                </Pressable>

                <Pressable
                  onPress={() => {
                    triggerSelectionHaptic(snapshot.hapticsEnabled);
                    setDrawerOpen(false);
                    setActiveOverlay('settings');
                  }}
                  hitSlop={8}
                  accessibilityRole="button"
                  accessibilityLabel={t.settingsTitle}
                  style={styles.settingsFooterBtn}
                >
                  <SlidersIcon size={19} color={palette.inkSecondary} />
                </Pressable>
              </View>
            </SafeAreaView>
          </View>

          <Pressable
            style={[styles.drawerScrim, { backgroundColor: palette.scrim }]}
            onPress={() => setDrawerOpen(false)}
          />
        </View>
      </Modal>

      {/* Optional Account & Zero-Knowledge E2EE Screen */}
      <Modal
        visible={activeOverlay === 'account'}
        animationType="slide"
        presentationStyle="pageSheet"
        onRequestClose={() => setActiveOverlay('none')}
      >
        <MobileAccountScreen
          store={store}
          snapshot={snapshot}
          palette={palette}
          t={t}
          onClose={() => setActiveOverlay('none')}
        />
      </Modal>

      {/* Settings & Pocket Direct Keys / Skills / Memory Screen */}
      <Modal
        visible={activeOverlay === 'settings'}
        animationType="slide"
        presentationStyle="pageSheet"
        onRequestClose={() => setActiveOverlay('none')}
      >
        <MobileSettingsScreen
          store={store}
          snapshot={snapshot}
          palette={palette}
          t={t}
          onClose={() => setActiveOverlay('none')}
        />
      </Modal>
    </View>
  );
}

export default function App() {
  const [store] = useState(createProductionMobileStore);
  return (
    <SafeAreaProvider>
      <FugueMobileShell store={store} />
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1
  },
  drawerOverlayRoot: {
    flex: 1,
    flexDirection: 'row'
  },
  drawerPanel: {
    width: '82%',
    maxWidth: 330,
    borderRightWidth: STUDIO_METRICS.hairlineWidth
  },
  drawerScrim: {
    flex: 1
  },
  drawerSafe: {
    flex: 1
  },
  drawerHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingTop: 10,
    paddingBottom: 12
  },
  brandRow: {
    flexDirection: 'row',
    alignItems: 'baseline',
    gap: 6
  },
  brandTitle: {
    fontSize: 18,
    fontWeight: '700',
    letterSpacing: -0.3
  },
  brandVersion: {
    fontSize: 12,
    fontWeight: '500'
  },
  newSessionBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    height: 34,
    paddingHorizontal: 11,
    borderRadius: STUDIO_METRICS.radiusPill,
    gap: 5
  },
  newSessionLabel: {
    fontSize: 12.5,
    fontWeight: '600'
  },
  drawerList: {
    flex: 1,
    paddingHorizontal: 10
  },
  drawerListContent: {
    paddingBottom: 16,
    gap: 3
  },
  drawerSectionTitle: {
    fontSize: 11.5,
    fontWeight: '600',
    textTransform: 'uppercase',
    letterSpacing: 0.4,
    paddingHorizontal: 10,
    paddingVertical: 6
  },
  drawerItemRow: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 42,
    paddingHorizontal: 10,
    borderRadius: STUDIO_METRICS.radiusSm,
    gap: 9
  },
  drawerSubAgentRow: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 40,
    paddingLeft: 26,
    paddingRight: 10,
    borderRadius: STUDIO_METRICS.radiusSm,
    gap: 8
  },
  drawerItemTitle: {
    fontSize: 14,
    flex: 1
  },
  drawerHairline: {
    height: STUDIO_METRICS.hairlineWidth,
    marginVertical: 10,
    marginHorizontal: 8
  },
  hostDrawerGroup: {
    gap: 2
  },
  hostDot: {
    width: 7,
    height: 7,
    borderRadius: 3.5
  },
  hostGroupTitle: {
    fontSize: 14,
    fontWeight: '600',
    flex: 1
  },
  engineMicroLabel: {
    fontSize: 11
  },
  unreadCountPill: {
    minWidth: 18,
    height: 18,
    borderRadius: 9,
    paddingHorizontal: 5,
    alignItems: 'center',
    justifyContent: 'center'
  },
  unreadCountText: {
    color: '#121212',
    fontSize: 11,
    fontWeight: '700'
  },
  drawerFooter: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderTopWidth: STUDIO_METRICS.hairlineWidth,
    gap: 8
  },
  accountFooterBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: STUDIO_METRICS.minTouchTarget,
    gap: 10
  },
  accountFooterTextCol: {
    flex: 1,
    gap: 2
  },
  accountFooterTitle: {
    fontSize: 14,
    fontWeight: '600'
  },
  accountFooterSub: {
    fontSize: 11.5
  },
  settingsFooterBtn: {
    width: STUDIO_METRICS.minTouchTarget,
    height: STUDIO_METRICS.minTouchTarget,
    alignItems: 'center',
    justifyContent: 'center'
  }
});
