import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore
} from 'react';
import {
  AccessibilityInfo,
  BackHandler,
  Keyboard,
  KeyboardAvoidingView,
  Linking,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  useWindowDimensions,
  View
} from 'react-native';
import * as Notifications from 'expo-notifications';
import { StatusBar } from 'expo-status-bar';
import {
  Gesture,
  GestureDetector,
  GestureHandlerRootView
} from 'react-native-gesture-handler';
import Animated, {
  Extrapolation,
  interpolate,
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming
} from 'react-native-reanimated';
import {
  SafeAreaProvider,
  useSafeAreaInsets
} from 'react-native-safe-area-context';
import {
  AndroidSafeModal,
  ModalPortalProvider
} from './src/components/AndroidSafeModal';
import {
  ConnectHostSheet,
  type ConnectHostTabId
} from './src/components/ConnectHostSheet';
import { LeftDrawer } from './src/components/LeftDrawer';
import { MobileActionSheet } from './src/components/MobileActionSheet';
import { MobileComposer } from './src/components/MobileComposer';
import {
  ChevronRightIcon,
  CloseIcon,
  LaptopHostIcon,
  SparkleEngineIcon,
  UserCircleIcon
} from './src/components/MobileIcons';
import { ModelEngineSheet } from './src/components/ModelEngineSheet';
import { QuickProviderSheet } from './src/components/QuickProviderSheet';
import { TopBar } from './src/components/TopBar';
import {
  emitMobileBootEvent,
  initMobileDiagnostics,
  MobileStore,
  POCKET_DIRECT_NODE_ID,
  syncMobileDiagnosticsEnabled,
  type DirectVendorSlotId
} from './src/core';
import {
  formatCompactModelShortName,
  resolveMobileStrings
} from './src/i18n/mobile-i18n';
import { MobileChatScreen } from './src/screens/MobileChatScreen';
import { computeMobileHandoffDisplay } from './src/screens/chat/handoff-display';
import { resolveUnifiedChatStageState } from './src/screens/chat/unified-thread-selector';
import {
  SettingsNavigator,
  type SettingsRouteId
} from './src/screens/settings/SettingsNavigator';
import {
  resolveTypographyScale,
  STUDIO_METRICS,
  STUDIO_SPACING,
  useStudioTheme
} from './src/theme/monochrome-studio';
import {
  createFileSystemDocumentStore,
  createSecureMobileStorageAdapter,
  registerDevicePushTokenAsync,
  triggerSelectionHaptic,
  type VoiceSttCredentials
} from './src/utils/native-bridge';

function resolveDefaultMobileDeviceName(platform: 'ios' | 'android'): string {
  if (platform === 'android') {
    const model = (Platform.constants as { Model?: string } | undefined)?.Model?.trim();
    return model ? `Android (${model})` : 'Fugue Go Android';
  }
  const idiom = (Platform.constants as { interfaceIdiom?: string } | undefined)
    ?.interfaceIdiom;
  if (idiom === 'pad') {
    return 'iPad';
  }
  if (idiom) {
    return 'iPhone';
  }
  return 'Fugue Go iPhone';
}

function createProductionMobileStore(): MobileStore {
  const platform = Platform.OS === 'android' ? 'android' : 'ios';
  return new MobileStore({
    platform,
    deviceName: resolveDefaultMobileDeviceName(platform),
    encryptRelayRpc: true,
    storage: createSecureMobileStorageAdapter(),
    documentStore: createFileSystemDocumentStore()
  });
}

function FugueMobileShell({ store }: { store: MobileStore }) {
  const snapshot = useSyncExternalStore(
    store.subscribe,
    store.getSnapshot,
    store.getSnapshot
  );
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();

  const palette = useStudioTheme(snapshot.themePreference, snapshot.themeTint);
  const typography = useMemo(
    () => resolveTypographyScale(snapshot.fontScalePreset, snapshot.compactMode),
    [snapshot.compactMode, snapshot.fontScalePreset]
  );
  const { locale, t } = useMemo(
    () => resolveMobileStrings(snapshot.localePreference),
    [snapshot.localePreference]
  );

  const isSplitView = width >= STUDIO_METRICS.splitBreakpoint;
  const drawerWidth = Math.min(Math.round(width * 0.82), 312);

  // Gesture Drawer & Reduce Motion state
  const [drawerOpen, setDrawerOpen] = useState(false);
  const drawerOpenRef = useRef(false);
  const [reduceMotion, setReduceMotion] = useState(false);
  const drawerTranslateX = useSharedValue(-drawerWidth);
  const drawerDragStartX = useSharedValue(-drawerWidth);
  const reduceMotionSv = useSharedValue(false);

  // Bottom Sheets & Settings Navigator state
  const [connectHostState, setConnectHostState] = useState<{
    visible: boolean;
    tab: ConnectHostTabId;
  }>({ visible: false, tab: 'qr' });
  const [modelSheetOpen, setModelSheetOpen] = useState(false);
  const [quickProviderOpen, setQuickProviderOpen] = useState(false);
  const [startSetupSheetOpen, setStartSetupSheetOpen] = useState(false);
  const [settingsState, setSettingsState] = useState<{
    visible: boolean;
    route: SettingsRouteId;
    providerSlot?: DirectVendorSlotId;
  }>({ visible: false, route: 'home' });

  // Coordination signals between Chrome & MobileChatScreen
  const [chatScrolled, setChatScrolled] = useState(false);
  const [scrollToBottomSeq, setScrollToBottomSeq] = useState(0);
  const [swarmSheetRequest, setSwarmSheetRequest] = useState<{
    seq: number;
    tab: 'swarm' | 'diff';
  } | null>(null);
  const [dismissedSummaryNoticeId, setDismissedSummaryNoticeId] = useState<string | null>(null);

  // Initialize overlay/error hooks immediately, then sync persisted opt-in before app.boot
  useEffect(() => {
    initMobileDiagnostics({
      platform: store.getSnapshot().platform,
      enabled: false
    });
    void store.hydrateFromStorage().finally(() => {
      const hydrated = store.getSnapshot();
      syncMobileDiagnosticsEnabled(hydrated.anonymousDiagnosticsEnabled);
      emitMobileBootEvent(hydrated);
    });
  }, [store]);

  // Subscribe to system Reduce Motion preference
  useEffect(() => {
    let mounted = true;
    void AccessibilityInfo.isReduceMotionEnabled()
      .then((enabled) => {
        if (mounted) {
          setReduceMotion(enabled);
          reduceMotionSv.value = enabled;
        }
      })
      .catch(() => undefined);

    const sub = AccessibilityInfo.addEventListener(
      'reduceMotionChanged',
      (enabled) => {
        setReduceMotion(enabled);
        reduceMotionSv.value = enabled;
      }
    );
    return () => {
      mounted = false;
      sub.remove();
    };
  }, [reduceMotionSv]);

  const animateDrawer = useCallback(
    (open: boolean) => {
      drawerOpenRef.current = open;
      setDrawerOpen(open);
      if (open) {
        Keyboard.dismiss();
      }
      const target = open ? 0 : -drawerWidth;
      drawerTranslateX.value = reduceMotion
        ? withTiming(target, { duration: 180 })
        : withSpring(target, STUDIO_METRICS.drawerSpring);
    },
    [drawerTranslateX, drawerWidth, reduceMotion]
  );

  // Sync drawer geometry ONLY when window width / split mode changes (never interrupt withSpring!)
  useEffect(() => {
    if (isSplitView) {
      if (drawerOpenRef.current) {
        drawerOpenRef.current = false;
        setDrawerOpen(false);
      }
      drawerTranslateX.value = -drawerWidth;
    } else if (!drawerOpenRef.current) {
      drawerTranslateX.value = -drawerWidth;
    } else {
      drawerTranslateX.value = 0;
    }
  }, [drawerTranslateX, drawerWidth, isSplitView]);

  // Register APNs / FCM push token whenever signed in (zero mount-time permission prompt!)
  useEffect(() => {
    const auth = snapshot.authSession;
    if (!auth) return;
    let cancelled = false;
    void (async () => {
      const reg = await registerDevicePushTokenAsync({ requestPermission: false });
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

  // Handle Deep Links (`fugue://lan?...`, `fugue://pair?...`, `fugue://oauth?...`)
  useEffect(() => {
    const handleUrl = (url: string) => {
      if (!url) return;
      const lower = url.toLowerCase();
      if (lower.startsWith('fugue://lan') || lower.includes('pair')) {
        void store.pairWithDesktopQr(url).catch(() => undefined);
        return;
      }
      try {
        const parsed = new URL(url);
        const provider = parsed.searchParams.get('provider');
        const code = parsed.searchParams.get('code');
        const state = parsed.searchParams.get('state') ?? undefined;
        if (
          (provider === 'github' ||
            provider === 'google' ||
            provider === 'apple') &&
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

  // Jump straight to target Computer & Agent when tapping a lock-screen Tool Approval push
  useEffect(() => {
    const sub = Notifications.addNotificationResponseReceivedListener(
      (response) => {
        const data = response.notification.request.content.data as
          | { deviceId?: string; projectId?: string; agentId?: string }
          | undefined;
        if (data?.deviceId && data.projectId && data.agentId) {
          void store.selectRemoteAgent(
            data.deviceId,
            data.projectId,
            data.agentId
          );
        } else if (data?.deviceId) {
          void store.selectNode(data.deviceId);
        }
      }
    );
    return () => sub.remove();
  }, [store]);

  // Android `BackHandler` Closed Loop:
  // Active sheets (Setup / QuickProvider / Connect / Switch / Model) -> SettingsNavigator -> LeftDrawer -> Exit
  useEffect(() => {
    if (Platform.OS !== 'android') {
      return;
    }
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (startSetupSheetOpen) {
        setStartSetupSheetOpen(false);
        return true;
      }
      if (quickProviderOpen) {
        setQuickProviderOpen(false);
        return true;
      }
      if (connectHostState.visible) {
        setConnectHostState((prev) => ({ ...prev, visible: false }));
        return true;
      }
      if (modelSheetOpen) {
        setModelSheetOpen(false);
        return true;
      }
      if (settingsState.visible) {
        // Defer to SettingsNavigator's LIFO BackHandler so sub-pages pop to 'home' before onClose().
        return false;
      }
      if (!isSplitView && drawerOpen) {
        animateDrawer(false);
        return true;
      }
      return false;
    });
    return () => sub.remove();
  }, [
    animateDrawer,
    connectHostState.visible,
    drawerOpen,
    isSplitView,
    modelSheetOpen,
    quickProviderOpen,
    settingsState.visible,
    startSetupSheetOpen
  ]);

  const openConnectHost = useCallback((initialTab: ConnectHostTabId = 'qr') => {
    setConnectHostState({ visible: true, tab: initialTab });
  }, []);

  const openSettings = useCallback(
    (route: SettingsRouteId = 'home', providerSlot?: DirectVendorSlotId) => {
      setSettingsState({
        visible: true,
        route,
        ...(providerSlot ? { providerSlot } : {})
      });
    },
    []
  );

  const syncDrawerOpenJs = useCallback((open: boolean) => {
    drawerOpenRef.current = open;
    setDrawerOpen(open);
    if (open) {
      Keyboard.dismiss();
    }
  }, []);

  // Edge Pan Gesture on narrow safe left-edge strip (clears TopBar menu & Bottom Composer `+`!)
  const edgeOpenGesture = useMemo(
    () =>
      Gesture.Pan()
        .enabled(!isSplitView && !drawerOpen && !settingsState.visible)
        .activeOffsetX(12)
        .failOffsetX(-12)
        .failOffsetY([-18, 18])
        .onBegin(() => {
          drawerDragStartX.value = drawerTranslateX.value;
        })
        .onUpdate((e) => {
          const next = Math.max(
            -drawerWidth,
            Math.min(0, drawerDragStartX.value + e.translationX)
          );
          drawerTranslateX.value = next;
        })
        .onEnd((e) => {
          const progress = (drawerWidth + drawerTranslateX.value) / drawerWidth;
          const shouldOpen = progress > 0.4 || e.velocityX > 500;
          const target = shouldOpen ? 0 : -drawerWidth;
          drawerTranslateX.value = reduceMotionSv.value
            ? withTiming(target, { duration: 180 })
            : withSpring(target, STUDIO_METRICS.drawerSpring);
          runOnJS(syncDrawerOpenJs)(shouldOpen);
        }),
    [
      drawerDragStartX,
      drawerOpen,
      drawerTranslateX,
      drawerWidth,
      isSplitView,
      reduceMotionSv,
      settingsState.visible,
      syncDrawerOpenJs
    ]
  );

  // Factory for non-swipeable drawer close Pan gestures (scrim + drawer header/hosts/footer)
  // so Section B's `<Swipeable>` conversation delete rows never fight a parent Pan gesture!
  const buildDrawerClosePan = useCallback(
    () =>
      Gesture.Pan()
        .enabled(!isSplitView && drawerOpen)
        .activeOffsetX(-18)
        .failOffsetX(14)
        .failOffsetY([-16, 16])
        .onBegin(() => {
          drawerDragStartX.value = drawerTranslateX.value;
        })
        .onUpdate((e) => {
          const next = Math.max(
            -drawerWidth,
            Math.min(0, drawerDragStartX.value + e.translationX)
          );
          drawerTranslateX.value = next;
        })
        .onEnd((e) => {
          const progress = (drawerWidth + drawerTranslateX.value) / drawerWidth;
          const shouldStayOpen = !(progress < 0.6 || e.velocityX < -500);
          const target = shouldStayOpen ? 0 : -drawerWidth;
          drawerTranslateX.value = reduceMotionSv.value
            ? withTiming(target, { duration: 180 })
            : withSpring(target, STUDIO_METRICS.drawerSpring);
          runOnJS(syncDrawerOpenJs)(shouldStayOpen);
        }),
    [
      drawerDragStartX,
      drawerOpen,
      drawerTranslateX,
      drawerWidth,
      isSplitView,
      reduceMotionSv,
      settingsState.visible,
      syncDrawerOpenJs
    ]
  );

  const scrimCloseGesture = useMemo(
    () => buildDrawerClosePan(),
    [buildDrawerClosePan]
  );
  const headerCloseGesture = useMemo(
    () => buildDrawerClosePan(),
    [buildDrawerClosePan]
  );
  const hostsCloseGesture = useMemo(
    () => buildDrawerClosePan(),
    [buildDrawerClosePan]
  );
  const footerCloseGesture = useMemo(
    () => buildDrawerClosePan(),
    [buildDrawerClosePan]
  );

  const animatedDrawerStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: drawerTranslateX.value }]
  }));

  const animatedScrimStyle = useAnimatedStyle(() => {
    const opacity = interpolate(
      drawerTranslateX.value,
      [-drawerWidth, 0],
      [0, 0.45],
      Extrapolation.CLAMP
    );
    return {
      opacity
    };
  });

  // Active workspace context for TopBar, MobileActionSheet & MobileComposer
  const stage = resolveUnifiedChatStageState(store, snapshot);
  const {
    isPocket,
    activeStandalone,
    hostCache,
    activeHostDevice: hostDevice,
    activeLanHost: lanHost,
    activeProjectId,
    activeAgentId,
    activeHostAgent: activeRemoteAgent,
    messages: activeMessages,
    activeSwarm,
    isOfflinePocketFallback,
    defaultEngineType
  } = stage;

  const latestSummaryNotice = useMemo(() => {
    const notice = computeMobileHandoffDisplay(activeMessages, locale, defaultEngineType).latestSummaryNotice;
    if (!notice || notice.id === dismissedSummaryNoticeId) return null;
    if (!isPocket && !isOfflinePocketFallback && notice.id.endsWith(':direct')) return null;
    return notice;
  }, [activeMessages, defaultEngineType, dismissedSummaryNoticeId, isOfflinePocketFallback, isPocket, locale]);

  const pendingApprovals =
    !isPocket && activeAgentId && !isOfflinePocketFallback
      ? (hostCache?.pendingApprovalsByAgent[activeAgentId] ?? [])
      : [];
  const pendingChoices =
    !isPocket && activeAgentId && !isOfflinePocketFallback
      ? (hostCache?.pendingChoicesByAgent[activeAgentId] ?? [])
      : [];

  const isRunning = isOfflinePocketFallback
    ? snapshot.activeDirectStreaming
    : store.isTargetRunning();
  const activeDraft = store.getActiveDraft();
  const queuedPrompts = store.getActiveQueuedPrompts();

  const hasAnyDirectKey = Object.values(snapshot.directCredentials).some((cred) =>
    Boolean(cred?.apiKey?.trim())
  );
  const hasAnyPairedHost =
    snapshot.hostDevices.length > 0 || snapshot.lanHosts.length > 0;
  const isUnconfigured = isPocket && !hasAnyDirectKey && !hasAnyPairedHost;
  const activeDirectModel = isPocket || isOfflinePocketFallback
    ? snapshot.directModels.find((m) => m.modelId === activeStandalone?.modelId) ??
      snapshot.directModels.find((m) => m.enabled) ??
      snapshot.directModels[0]
    : undefined;
  const showComposerContextPill = !isUnconfigured || activeMessages.length > 0;
  const composerContextLabel = showComposerContextPill
    ? isPocket || isOfflinePocketFallback
      ? activeDirectModel
        ? formatCompactModelShortName(
            activeDirectModel.displayName || activeDirectModel.modelId
          )
        : t.generalChat
      : hostDevice?.name ?? lanHost?.name ?? snapshot.selectedNodeId
    : undefined;
  const composerContextOnlineDot = !isPocket && !isOfflinePocketFallback
    ? Boolean(hostDevice?.online ?? lanHost?.online)
    : undefined;

  const sttCredentials = useMemo<VoiceSttCredentials>(() => {
    const out: VoiceSttCredentials = {};
    const openAiCred = snapshot.directCredentials.openai;
    if (openAiCred?.apiKey?.trim()) {
      out.openAi = {
        apiKey: openAiCred.apiKey,
        ...(openAiCred.baseUrl ? { baseUrl: openAiCred.baseUrl } : {})
      };
    }
    const geminiCred = snapshot.directCredentials.gemini;
    if (geminiCred?.apiKey?.trim()) {
      out.gemini = {
        apiKey: geminiCred.apiKey,
        ...(geminiCred.baseUrl ? { baseUrl: geminiCred.baseUrl } : {})
      };
    }
    const customCred = snapshot.directCredentials.custom;
    if (customCred?.apiKey?.trim()) {
      out.custom = {
        apiKey: customCred.apiKey,
        ...(customCred.baseUrl ? { baseUrl: customCred.baseUrl } : {})
      };
    }
    return out;
  }, [snapshot.directCredentials]);

  const handleNewChat = useCallback(() => {
    if (isPocket || isOfflinePocketFallback) {
      store.createStandaloneSession();
      setChatScrolled(false);
      return;
    }
    const projId = activeProjectId ?? hostCache?.projects[0]?.projectId;
    if (!projId) {
      return;
    }
    void store
      .createRemoteAgentOnHost(snapshot.selectedNodeId, {
        projectId: projId,
        displayName: t.newSession,
        engineType: activeRemoteAgent?.engineType ?? 'native',
        modelId: activeRemoteAgent?.modelId ?? 'claude-sonnet-4-5',
        isolationMode: 'shared_tree',
        ...(activeRemoteAgent?.reasoningEffort
          ? { reasoningEffort: activeRemoteAgent.reasoningEffort }
          : {})
      })
      .then(() => {
        setChatScrolled(false);
      })
      .catch(() => undefined);
  }, [
    activeProjectId,
    activeRemoteAgent?.engineType,
    activeRemoteAgent?.modelId,
    activeRemoteAgent?.reasoningEffort,
    hostCache?.projects,
    isPocket,
    snapshot.selectedNodeId,
    store,
    t.newSession
  ]);

  const mainStageContent = (
    <View style={styles.flexOne}>
      <TopBar
        store={store}
        snapshot={snapshot}
        palette={palette}
        t={t}
        topInset={insets.top}
        isSplitView={isSplitView}
        chatScrolled={chatScrolled}
        onOpenDrawer={() => animateDrawer(true)}
        onOpenModelSheet={() => setModelSheetOpen(true)}
        onOpenUnconfiguredSetup={() => setStartSetupSheetOpen(true)}
        onNewChat={handleNewChat}
      />

      <KeyboardAvoidingView
        style={styles.flexOne}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        <View style={styles.flexOne}>
          <MobileChatScreen
            store={store}
            snapshot={snapshot}
            palette={palette}
            typography={typography}
            t={t}
            locale={locale}
            swarmSheetRequest={swarmSheetRequest}
            scrollToBottomRequestSeq={scrollToBottomSeq}
            onScrollElevatedChange={setChatScrolled}
            onOpenConnectHost={openConnectHost}
            onOpenModelSheet={() => setModelSheetOpen(true)}
            onOpenQuickProvider={() => setQuickProviderOpen(true)}
            onOpenSettings={openSettings}
          />
        </View>

        {/* Centered BottomThumbDock (maxWidth 740pt in split/landscape view) */}
        <View
          style={[
            styles.bottomDockColumn,
            isSplitView ? styles.bottomDockCentered : null
          ]}
        >
          <MobileComposer
            palette={palette}
            t={t}
            locale={locale}
            hapticsEnabled={snapshot.hapticsEnabled}
            hapticsIntensity={snapshot.hapticsIntensity}
            voiceEngine={snapshot.voiceEngine}
            voiceLanguage={snapshot.voiceLanguage}
            voiceTriggerMode={snapshot.voiceTriggerMode}
            draftText={activeDraft}
            isRunning={isRunning}
            isPocketMode={isPocket}
            activeHostName={stage.hostDisplayName || undefined}
            activeMessages={activeMessages}
            activeSwarm={activeSwarm}
            queuedPrompts={queuedPrompts}
            pendingChoice={
              pendingApprovals.length === 0 ? pendingChoices[0] : undefined
            }
            readonlySetupMode={false}
            isUnconfigured={isUnconfigured}
            contextPillLabel={composerContextLabel}
            contextPillOnlineDot={composerContextOnlineDot}
            sttCredentials={sttCredentials}
            bottomInset={insets.bottom}
            offlinePocketBannerText={isOfflinePocketFallback ? t.pocketDirectFallbackBanner : undefined}
            summaryHandoffNotice={latestSummaryNotice}
            onDismissSummaryHandoff={(id) => setDismissedSummaryNoticeId(id)}
            onOpenModelSheet={() => setModelSheetOpen(true)}
            onOpenAddModel={() => setQuickProviderOpen(true)}
            dockedTray={
              <MobileActionSheet
                palette={palette}
                t={t}
                hapticsEnabled={snapshot.hapticsEnabled}
                pendingApprovals={pendingApprovals}
                pendingChoices={pendingChoices}
                onRespondApproval={(params) => {
                  void store.respondToToolApproval(params).catch(() => undefined);
                }}
                onRespondChoice={(params) => {
                  void store.respondToUserChoice(params).catch(() => undefined);
                }}
              />
            }
            onChangeDraft={(text) => store.setDraftForActiveTarget(text)}
            onSend={(text, attachments, fileAttachments) => {
              void store
                .sendPrompt(text, {
                  ...(attachments.length > 0 ? { attachments } : {}),
                  ...(fileAttachments.length > 0 ? { fileAttachments } : {})
                })
                .then(() => {
                  setScrollToBottomSeq((s) => s + 1);
                })
                .catch(() => undefined);
            }}
            onSubmitChoiceCustomAnswer={(choice, customText) => {
              void store
                .respondToUserChoice({
                  choice,
                  selectedOptionIds: [],
                  customText
                })
                .catch(() => undefined);
            }}
            onStop={() => store.stopActiveRun()}
            onSendQueuedNow={(queueId) => {
              void store.sendQueuedPromptNow(queueId).catch(() => undefined);
            }}
            onConvertQueuedToSteer={(queueId) => {
              void store.convertQueuedToSteer(queueId).catch(() => undefined);
            }}
            onRetractQueued={(queueId) => {
              store.retractQueuedPrompt(queueId);
            }}
            onOpenSwarmBoard={() => {
              setSwarmSheetRequest((prev) => ({
                seq: (prev?.seq ?? 0) + 1,
                tab: 'swarm'
              }));
            }}
            onPressLiveActivity={() => {
              setScrollToBottomSeq((s) => s + 1);
            }}
            onUnconfiguredSendAttempt={() => {
              setStartSetupSheetOpen(true);
            }}
          />
        </View>
      </KeyboardAvoidingView>
    </View>
  );

  return (
    <View style={[styles.root, { backgroundColor: palette.canvas }]}>
      <StatusBar style={palette.isDark ? 'light' : 'dark'} />

      {isSplitView ? (
        /* AdaptiveSplitShell (`width >= 768`): Permanent 284pt LeftDrawer + Right Stage */
        <View style={styles.splitShellRow}>
          <View
            style={[
              styles.permanentRail,
              {
                width: STUDIO_METRICS.splitRailWidth,
                backgroundColor: palette.rail,
                borderRightColor: palette.hairline
              }
            ]}
          >
            <LeftDrawer
              store={store}
              snapshot={snapshot}
              palette={palette}
              t={t}
              isSplitView
              onRequestCloseDrawer={() => undefined}
              onOpenConnectHost={openConnectHost}
              onOpenSettings={openSettings}
              onNewChat={handleNewChat}
            />
          </View>

          <View style={styles.stageColumn}>{mainStageContent}</View>
        </View>
      ) : (
        /* GestureDrawerShell (`width < 768`): Safe 20dp Mid-Edge Spring Pan Drawer */
        <View style={styles.root}>
          <View style={styles.flexOne}>{mainStageContent}</View>

          {!isSplitView && !drawerOpen && !settingsState.visible ? (
            <GestureDetector gesture={edgeOpenGesture}>
              <View
                style={{
                  position: 'absolute',
                  left: 0,
                  width: 20,
                  top: insets.top + 60,
                  bottom: insets.bottom + 84,
                  zIndex: 10
                }}
              />
            </GestureDetector>
          ) : null}

          {/* Animated Scrim (`opacity: 0 -> 0.45`, supports tap or drag-left to close) */}
          <GestureDetector gesture={scrimCloseGesture}>
            <Animated.View
              pointerEvents={drawerOpen ? 'auto' : 'none'}
              style={[styles.drawerScrimOverlay, animatedScrimStyle]}
            >
              <Pressable
                style={StyleSheet.absoluteFill}
                onPress={() => animateDrawer(false)}
              />
            </Animated.View>
          </GestureDetector>

          {/* Animated Spring Drawer Panel (close pan bound to non-swipeable areas so Swipeable rows never conflict!) */}
          <Animated.View
            style={[
              styles.floatingDrawerPanel,
              {
                width: drawerWidth,
                backgroundColor: palette.rail,
                borderRightColor: palette.hairline
              },
              animatedDrawerStyle
            ]}
          >
            <LeftDrawer
              store={store}
              snapshot={snapshot}
              palette={palette}
              t={t}
              isSplitView={false}
              headerCloseGesture={headerCloseGesture}
              hostsCloseGesture={hostsCloseGesture}
              footerCloseGesture={footerCloseGesture}
              onRequestCloseDrawer={() => animateDrawer(false)}
              onOpenConnectHost={openConnectHost}
              onOpenSettings={openSettings}
              onNewChat={handleNewChat}
            />
          </Animated.View>
        </View>
      )}

      {/* Minimal Unconfigured Send Action Sheet (Spec §1.4 — keeps user draft 100% intact) */}
      <AndroidSafeModal
        visible={startSetupSheetOpen}
        transparent
        statusBarTranslucent={true}
        animationType="slide"
        onRequestClose={() => setStartSetupSheetOpen(false)}
      >
        <View style={styles.setupModalRoot}>
          <Pressable
            style={[styles.setupScrim, { backgroundColor: palette.scrim }]}
            onPress={() => setStartSetupSheetOpen(false)}
          />
          <View
            style={[
              styles.setupSheet,
              {
                backgroundColor: palette.rail,
                borderTopColor: palette.hairline,
                paddingBottom: Math.max(
                  STUDIO_SPACING.xl,
                  insets.bottom + STUDIO_SPACING.md
                )
              }
            ]}
          >
            <View style={styles.setupHandleRow}>
              <View
                style={[
                  styles.setupDragHandle,
                  { backgroundColor: palette.hairlineStrong }
                ]}
              />
            </View>

            <View style={styles.setupHeaderRow}>
              <Text
                maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                style={[styles.setupTitle, { color: palette.inkPrimary }]}
              >
                {locale === 'zh-CN' ? '开始前先配置' : 'Start chatting'}
              </Text>
              <Pressable
                onPress={() => setStartSetupSheetOpen(false)}
                hitSlop={8}
                accessibilityRole="button"
                accessibilityLabel={t.close}
                style={styles.setupCloseBtn}
              >
                <CloseIcon size={18} color={palette.inkSecondary} />
              </Pressable>
            </View>

            <View style={styles.setupActionsList}>
              <Pressable
                onPress={() => {
                  triggerSelectionHaptic(snapshot.hapticsEnabled);
                  setStartSetupSheetOpen(false);
                  openConnectHost('qr');
                }}
                accessibilityRole="button"
                style={({ pressed }) => [
                  styles.setupActionRow,
                  {
                    backgroundColor: pressed ? palette.field : palette.elevated
                  }
                ]}
              >
                <LaptopHostIcon size={18} color={palette.inkPrimary} />
                <Text
                  maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                  style={[styles.setupActionLabel, { color: palette.inkPrimary }]}
                >
                  {t.emptyQuickConnectComputer}
                </Text>
                <ChevronRightIcon size={15} color={palette.inkMuted} />
              </Pressable>

              <Pressable
                onPress={() => {
                  triggerSelectionHaptic(snapshot.hapticsEnabled);
                  setStartSetupSheetOpen(false);
                  setQuickProviderOpen(true);
                }}
                accessibilityRole="button"
                style={({ pressed }) => [
                  styles.setupActionRow,
                  {
                    backgroundColor: pressed ? palette.field : palette.elevated
                  }
                ]}
              >
                <SparkleEngineIcon size={18} color={palette.inkPrimary} />
                <Text
                  maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                  style={[styles.setupActionLabel, { color: palette.inkPrimary }]}
                >
                  {t.emptyQuickAddModel}
                </Text>
                <ChevronRightIcon size={15} color={palette.inkMuted} />
              </Pressable>

              <Pressable
                onPress={() => {
                  triggerSelectionHaptic(snapshot.hapticsEnabled);
                  setStartSetupSheetOpen(false);
                  openSettings('account_sync');
                }}
                accessibilityRole="button"
                style={({ pressed }) => [
                  styles.setupActionRow,
                  {
                    backgroundColor: pressed ? palette.field : palette.elevated
                  }
                ]}
              >
                <UserCircleIcon size={18} color={palette.inkPrimary} />
                <Text
                  maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                  style={[styles.setupActionLabel, { color: palette.inkPrimary }]}
                >
                  {t.emptyQuickSignInSync}
                </Text>
                <ChevronRightIcon size={15} color={palette.inkMuted} />
              </Pressable>
            </View>
          </View>
        </View>
      </AndroidSafeModal>

      {/* Lightweight Quick Provider Setup Modal */}
      <QuickProviderSheet
        visible={quickProviderOpen}
        store={store}
        snapshot={snapshot}
        palette={palette}
        t={t}
        locale={locale}
        onClose={() => setQuickProviderOpen(false)}
      />

      {/* Bottom Sheets & Distilled Settings Navigator */}
      <ModelEngineSheet
        visible={modelSheetOpen}
        store={store}
        snapshot={snapshot}
        palette={palette}
        t={t}
        locale={locale}
        onClose={() => setModelSheetOpen(false)}
        onOpenConfigureProviders={(slot) => openSettings('providers', slot)}
        onOpenQuickProvider={() => setQuickProviderOpen(true)}
        onOpenConnectHost={(tab = 'qr') => openConnectHost(tab)}
      />

      <ConnectHostSheet
        visible={connectHostState.visible}
        initialTab={connectHostState.tab}
        store={store}
        snapshot={snapshot}
        palette={palette}
        t={t}
        locale={locale}
        onClose={() =>
          setConnectHostState((prev) => ({ ...prev, visible: false }))
        }
        onOpenAccountSignIn={() => {
          setConnectHostState((prev) => ({ ...prev, visible: false }));
          openSettings('account_sync');
        }}
      />

      <SettingsNavigator
        visible={settingsState.visible}
        initialRoute={settingsState.route}
        initialProviderSlot={settingsState.providerSlot}
        store={store}
        snapshot={snapshot}
        palette={palette}
        t={t}
        locale={locale}
        onClose={() =>
          setSettingsState((prev) => ({ ...prev, visible: false }))
        }
        onOpenConnectHost={(initialTab = 'qr') => {
          setSettingsState((prev) => ({ ...prev, visible: false }));
          openConnectHost(initialTab);
        }}
      />
    </View>
  );
}

export default function App() {
  const [store] = useState(createProductionMobileStore);
  return (
    <GestureHandlerRootView style={styles.root}>
      <SafeAreaProvider>
        <ModalPortalProvider>
          <FugueMobileShell store={store} />
        </ModalPortalProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1
  },
  flexOne: {
    flex: 1
  },
  splitShellRow: {
    flex: 1,
    flexDirection: 'row'
  },
  permanentRail: {
    borderRightWidth: STUDIO_METRICS.hairlineWidth
  },
  stageColumn: {
    flex: 1,
    minWidth: 0
  },
  bottomDockColumn: {
    width: '100%'
  },
  bottomDockCentered: {
    maxWidth: STUDIO_METRICS.maxReadingWidth,
    alignSelf: 'center'
  },
  drawerScrimOverlay: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: '#000000',
    zIndex: 30
  },
  floatingDrawerPanel: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    left: 0,
    borderRightWidth: STUDIO_METRICS.hairlineWidth,
    zIndex: 40
  },
  setupModalRoot: {
    flex: 1,
    justifyContent: 'flex-end'
  },
  setupScrim: {
    ...StyleSheet.absoluteFillObject
  },
  setupSheet: {
    borderTopLeftRadius: STUDIO_METRICS.radiusLg,
    borderTopRightRadius: STUDIO_METRICS.radiusLg,
    borderTopWidth: STUDIO_METRICS.hairlineWidth,
    paddingHorizontal: STUDIO_SPACING.xl,
    paddingTop: STUDIO_SPACING.md,
    gap: STUDIO_SPACING.md
  },
  setupHandleRow: {
    alignItems: 'center',
    paddingVertical: STUDIO_SPACING.xs
  },
  setupDragHandle: {
    width: 36,
    height: 4,
    borderRadius: 2
  },
  setupHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingBottom: STUDIO_SPACING.xs
  },
  setupTitle: {
    fontSize: 17,
    fontWeight: '600'
  },
  setupCloseBtn: {
    width: STUDIO_METRICS.minTouchTarget,
    height: STUDIO_METRICS.minTouchTarget,
    alignItems: 'center',
    justifyContent: 'center'
  },
  setupActionsList: {
    gap: STUDIO_SPACING.sm
  },
  setupActionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 50,
    paddingHorizontal: STUDIO_SPACING.lg,
    borderRadius: STUDIO_METRICS.radiusMd,
    gap: STUDIO_SPACING.lg
  },
  setupActionLabel: {
    flex: 1,
    fontSize: 15,
    fontWeight: '600'
  }
});
