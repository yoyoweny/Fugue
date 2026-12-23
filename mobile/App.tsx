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
import { ModalPortalProvider } from './src/components/AndroidSafeModal';
import { AdaptiveStartSetupSheet } from './src/components/AdaptiveStartSetupSheet';
import {
  ConnectHostSheet,
  type ConnectHostTabId
} from './src/components/ConnectHostSheet';
import { CommandPaletteModal } from './src/components/CommandPaletteModal';
import {
  type CommandPaletteEntry,
  type CommandPaletteItemAction
} from './src/components/command-palette-model';
import { LeftDrawer } from './src/components/LeftDrawer';
import { MobileActionSheet } from './src/components/MobileActionSheet';
import {
  type ExternalComposerInsertCommand,
  MobileComposer
} from './src/components/MobileComposer';
import {
  createQuotedMessageContext,
  type QuotedMessageContext
} from './src/components/composer/paste-snippet-model';
import {
  collectSelectablePeerAgents,
  type PeerReferenceCandidate,
  resolveActiveEnginePeerCapability
} from './src/components/composer/peer-mention-model';
import { resolveWideComposerToolbarModel } from './src/components/composer/wide-composer-model';
import { ModelEngineSheet } from './src/components/ModelEngineSheet';
import { QuickProviderSheet } from './src/components/QuickProviderSheet';
import { TopBar } from './src/components/TopBar';
import { RightWorkbenchPanel } from './src/components/workbench/RightWorkbenchPanel';
import {
  applySnapshotScenarioToStore,
  emitMobileBootEvent,
  GENERAL_WORKSPACE_PROJECT_ID,
  initMobileDiagnostics,
  type MobileStore,
  POCKET_DIRECT_NODE_ID,
  resolveSnapshotScenario,
  syncMobileDiagnosticsEnabled,
  type DirectVendorSlotId
} from './src/core';
import { useAdaptiveWorkbenchState } from './src/hooks/useAdaptiveWorkbenchState';
import { useHardwareKeyboardShortcuts } from './src/hooks/useHardwareKeyboardShortcuts';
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
  resolveAdaptiveLayout,
  resolveTypographyScale,
  STUDIO_METRICS,
  useStudioTheme
} from './src/theme/monochrome-studio';
import {
  buildVoiceSttCredentials,
  createProductionMobileStore
} from './src/utils/app-boot';
import { registerDevicePushTokenAsync } from './src/utils/native-bridge';

function FugueMobileShell({ store }: { store: MobileStore }) {
  const [initialScenarioUi] = useState(() => {
    const scenario = resolveSnapshotScenario();
    return scenario ? applySnapshotScenarioToStore(store, scenario) : null;
  });
  const snapshot = useSyncExternalStore(
    store.subscribe,
    store.getSnapshot,
    store.getSnapshot
  );
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();

  const palette = useStudioTheme(snapshot.themePreference, snapshot.themeTint);
  const typography = useMemo(
    () => resolveTypographyScale(snapshot.fontScalePreset, snapshot.compactMode),
    [snapshot.compactMode, snapshot.fontScalePreset]
  );
  const { locale, t } = useMemo(
    () => resolveMobileStrings(snapshot.localePreference),
    [snapshot.localePreference]
  );

  // Active workspace projections (pure helpers before layout/workbench hooks)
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
    artifacts: activeArtifacts,
    diffs: activeDiffs,
    activePlan,
    activeSwarm,
    isHostOfflineOrReconnecting,
    isOfflinePocketFallback,
    defaultEngineType
  } = stage;

  const activeToolSteps = useMemo(
    () => activeMessages.flatMap((msg) => msg.toolSteps ?? []),
    [activeMessages]
  );
  const activeConversationKey = isPocket
    ? `pocket:${activeStandalone?.sessionId ?? 'default'}`
    : `host:${snapshot.selectedNodeId}:${activeAgentId ?? 'none'}`;

  const baseLayout = resolveAdaptiveLayout(width, height);
  const workbench = useAdaptiveWorkbenchState({
    isSplitView: baseLayout.isSplitView,
    isWideWorkbench: baseLayout.isWideWorkbench,
    activeConversationKey,
    diffs: activeDiffs,
    artifacts: activeArtifacts,
    activePlan,
    activeSwarm,
    toolSteps: activeToolSteps,
    initialLeftSidebarOpen: initialScenarioUi?.initialLeftSidebarOpen ?? true,
    initialWorkbenchPref: initialScenarioUi?.initialWorkbenchPref ?? 'auto',
    initialTab: initialScenarioUi?.initialWorkbenchTab
  });
  const layout = resolveAdaptiveLayout(width, height, {
    leftSidebarOpen: workbench.leftSidebarOpen,
    rightWorkbenchOpen: workbench.rightWorkbenchOpen
  });
  const isSplitView = layout.isSplitView;
  const drawerWidth = Math.min(Math.round(width * 0.82), 312);

  // Gesture Drawer & Reduce Motion state
  const [drawerOpen, setDrawerOpen] = useState(false);
  const drawerOpenRef = useRef(false);
  const [reduceMotion, setReduceMotion] = useState(false);
  const drawerTranslateX = useSharedValue(-drawerWidth);
  const drawerDragStartX = useSharedValue(-drawerWidth);
  const reduceMotionSv = useSharedValue(false);

  // Bottom Sheets & Centered Dialogs state
  const [connectHostState, setConnectHostState] = useState<{
    visible: boolean;
    tab: ConnectHostTabId;
  }>({ visible: false, tab: 'qr' });
  const [modelSheetState, setModelSheetState] = useState<{
    visible: boolean;
    initialSegment: 'models' | 'computers';
  }>(() => ({
    visible: Boolean(initialScenarioUi?.openModelSheet),
    initialSegment: 'models'
  }));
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
  const [sendCommandSeq, setSendCommandSeq] = useState(0);
  const [steerCommandSeq, setSteerCommandSeq] = useState(0);
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(() =>
    Boolean(initialScenarioUi?.openCommandPalette)
  );
  const [activeQuote, setActiveQuote] = useState<QuotedMessageContext | null>(null);
  const [externalInsertCommand, setExternalInsertCommand] =
    useState<ExternalComposerInsertCommand | null>(null);
  const activeTargetKey = store.getActiveTargetKey();

  useEffect(() => {
    setActiveQuote(null);
  }, [activeTargetKey]);
  const [swarmSheetRequest, setSwarmSheetRequest] = useState<{
    seq: number;
    tab: 'swarm' | 'diff';
  } | null>(null);
  const [dismissedSummaryNoticeId, setDismissedSummaryNoticeId] = useState<string | null>(null);

  // Initialize diagnostics and hydrate persisted storage (skipped when snapshot scenario is active)
  useEffect(() => {
    initMobileDiagnostics({
      platform: store.getSnapshot().platform,
      enabled: false
    });
    if (initialScenarioUi) {
      return;
    }
    void store.hydrateFromStorage().finally(() => {
      const hydrated = store.getSnapshot();
      syncMobileDiagnosticsEnabled(hydrated.anonymousDiagnosticsEnabled);
      emitMobileBootEvent(hydrated);
    });
  }, [initialScenarioUi, store]);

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
      if (modelSheetState.visible) {
        setModelSheetState((prev) => ({ ...prev, visible: false }));
        return true;
      }
      if (settingsState.visible) {
        // Defer to SettingsNavigator's LIFO BackHandler so sub-pages pop to 'home' before onClose().
        return false;
      }
      if (isSplitView && workbench.rightWorkbenchOpen && layout.rightWorkbenchMode === 'overlay') {
        workbench.closeRightWorkbench();
        return true;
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
    layout.rightWorkbenchMode,
    modelSheetState.visible,
    quickProviderOpen,
    settingsState.visible,
    startSetupSheetOpen,
    workbench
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

  const wideToolbarModel = useMemo(
    () =>
      resolveWideComposerToolbarModel({
        store,
        snapshot,
        locale,
        viewportWidth: width,
        isOfflinePocketFallback
      }),
    [isOfflinePocketFallback, locale, snapshot, store, width]
  );

  const sttCredentials = useMemo(
    () => buildVoiceSttCredentials(snapshot.directCredentials),
    [snapshot.directCredentials]
  );

  const handleNewChat = useCallback(() => {
    setActiveQuote(null);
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

  const anyModalOpen =
    commandPaletteOpen ||
    settingsState.visible ||
    connectHostState.visible ||
    modelSheetState.visible ||
    quickProviderOpen ||
    startSetupSheetOpen;

  const shortcutHandlers = useMemo(
    () => ({
      onNewChat: () => {
        if (!anyModalOpen) handleNewChat();
      },
      onOpenCommandPalette: () => setCommandPaletteOpen((v) => !v),
      onToggleLeftSidebar: () => {
        if (!anyModalOpen) workbench.toggleLeftSidebar();
      },
      onToggleRightWorkbench: () => {
        if (!anyModalOpen) workbench.toggleRightWorkbench();
      },
      onOpenSettings: () => {
        if (!anyModalOpen) openSettings('home');
      },
      onDismissTopModal: () => {
        if (commandPaletteOpen) {
          setCommandPaletteOpen(false);
          return;
        }
        if (startSetupSheetOpen) {
          setStartSetupSheetOpen(false);
          return;
        }
        if (quickProviderOpen) {
          setQuickProviderOpen(false);
          return;
        }
        if (connectHostState.visible) {
          setConnectHostState((prev) => ({ ...prev, visible: false }));
          return;
        }
        if (modelSheetState.visible) {
          setModelSheetState((prev) => ({ ...prev, visible: false }));
          return;
        }
        if (settingsState.visible) {
          setSettingsState((prev) => ({ ...prev, visible: false }));
          return;
        }
        if (workbench.rightWorkbenchOpen && layout.rightWorkbenchMode === 'overlay') {
          workbench.closeRightWorkbench();
        }
      },
      onSendMessage: () => {
        if (!anyModalOpen) setSendCommandSeq((s) => s + 1);
      },
      onSteerMessage: () => {
        if (!anyModalOpen) setSteerCommandSeq((s) => s + 1);
      }
    }),
    [
      anyModalOpen,
      commandPaletteOpen,
      connectHostState.visible,
      handleNewChat,
      layout.rightWorkbenchMode,
      modelSheetState.visible,
      openSettings,
      quickProviderOpen,
      settingsState.visible,
      startSetupSheetOpen,
      workbench
    ]
  );

  useHardwareKeyboardShortcuts(isSplitView || Platform.OS === 'ios', shortcutHandlers);

  const enqueueFileChipInsert = useCallback(
    (filePath: string) => {
      const matchingDiff = activeDiffs.find((d) => d.filePath === filePath);
      setExternalInsertCommand((prev) => ({
        seq: (prev?.seq ?? 0) + 1,
        kind: 'file',
        filePath,
        fileName: filePath.split('/').pop() || filePath,
        ...(matchingDiff?.diffPreview ? { textContent: matchingDiff.diffPreview } : {})
      }));
    },
    [activeDiffs]
  );

  const handleInsertPaletteMention = useCallback(
    (entry: CommandPaletteEntry) => {
      if (entry.action.kind === 'select_host_agent') {
        const target = entry.action;
        const candidate = collectSelectablePeerAgents(snapshot).find(
          (c) => c.deviceId === target.deviceId && c.agentId === target.agentId
        );
        if (candidate) {
          setExternalInsertCommand((prev) => ({
            seq: (prev?.seq ?? 0) + 1,
            kind: 'peer',
            candidate
          }));
          return;
        }
      } else if (entry.action.kind === 'select_standalone') {
        const targetSessionId = entry.action.sessionId;
        const standalone = snapshot.standaloneSessions.find((s) => s.sessionId === targetSessionId);
        if (standalone && !(isPocket && activeStandalone?.sessionId === targetSessionId)) {
          const candidate: PeerReferenceCandidate = {
            agentId: standalone.sessionId,
            displayName: standalone.title,
            engineType: standalone.engineType ?? 'native',
            projectId: standalone.boundProjectId ?? GENERAL_WORKSPACE_PROJECT_ID,
            projectName: snapshot.deviceName,
            deviceId: standalone.boundHostId ?? snapshot.deviceId,
            lifecycleState: 'WAITING',
            peerCollabCapability: 'context_only'
          };
          setExternalInsertCommand((prev) => ({
            seq: (prev?.seq ?? 0) + 1,
            kind: 'peer',
            candidate
          }));
          return;
        }
      } else if (entry.action.kind === 'open_or_attach_file') {
        enqueueFileChipInsert(entry.action.filePath);
        return;
      }
      if (entry.mentionToken) {
        const curDraft = store.getActiveDraft();
        store.setDraftForActiveTarget(
          curDraft ? `${curDraft} @${entry.mentionToken} ` : `@${entry.mentionToken} `
        );
      }
    },
    [activeStandalone?.sessionId, enqueueFileChipInsert, isPocket, snapshot, store]
  );

  const handleCommandPaletteAction = (action: CommandPaletteItemAction) => {
    switch (action.kind) {
      case 'select_standalone':
        store.selectStandaloneSession(action.sessionId);
        return;
      case 'select_host_agent':
        void store.selectRemoteAgent(action.deviceId, action.projectId, action.agentId).catch(() => undefined);
        return;
      case 'select_project': {
        const cache = store.getSnapshot().hostWorkspaces[action.deviceId];
        const firstAgent = cache?.agentsByProject[action.projectId]?.[0];
        if (firstAgent) {
          void store.selectRemoteAgent(action.deviceId, action.projectId, firstAgent.agentId).catch(() => undefined);
        } else {
          void store.selectNode(action.deviceId).catch(() => undefined);
        }
        return;
      }
      case 'switch_host_engine':
        void store
          .switchThreadToHostEngine({
            deviceId: action.deviceId,
            engineType: action.engineType,
            modelId: action.modelId,
            mode: 'continue'
          })
          .catch(() => undefined);
        return;
      case 'switch_direct_model':
        store.setActiveDirectModel(action.modelId);
        return;
      case 'open_or_attach_file': {
        const matchingDiff = activeDiffs.find((d) => d.filePath === action.filePath);
        if (matchingDiff && isSplitView) {
          workbench.openWorkbenchTarget({ tab: 'changes', diffId: matchingDiff.id });
        } else {
          enqueueFileChipInsert(action.filePath);
        }
        return;
      }
      case 'quick_action':
        if (action.actionId === 'new_chat') handleNewChat();
        else if (action.actionId === 'toggle_sidebar') workbench.toggleLeftSidebar();
        else if (action.actionId === 'toggle_workbench') workbench.toggleRightWorkbench();
        else if (action.actionId === 'open_settings') openSettings('home');
        else if (action.actionId === 'toggle_theme') {
          store.setPreferences({ themePreference: palette.isDark ? 'light' : 'dark' });
        }
        return;
    }
  };

  const sharedWorkbenchProps = {
    visible: workbench.rightWorkbenchOpen,
    width: layout.rightWorkbenchWidth,
    topInset: insets.top,
    activeTab: workbench.activeTab,
    onSelectTab: workbench.setActiveTab,
    onClose: workbench.closeRightWorkbench,
    diffs: activeDiffs,
    selectedDiffId: workbench.selectedDiffId,
    onSelectDiffId: workbench.setSelectedDiffId,
    artifacts: activeArtifacts,
    selectedArtifactId: workbench.selectedArtifactId,
    onSelectArtifactId: workbench.setSelectedArtifactId,
    plan: activePlan,
    activeSwarm,
    toolSteps: activeToolSteps,
    selectedToolCallId: workbench.selectedToolCallId,
    isRunning,
    readOnlyOffline: isOfflinePocketFallback || isHostOfflineOrReconnecting,
    palette,
    typography,
    t,
    locale,
    hapticsEnabled: snapshot.hapticsEnabled,
    onConfirmExecutePlan: () => {
      void store
        .sendPrompt(
          locale === 'zh-CN'
            ? '确认当前方案，请开始执行。'
            : 'Approve this plan and proceed to build.'
        )
        .catch(() => undefined);
    },
    onAdjustPlanInComposer: () => {
      store.setDraftForActiveTarget(
        locale === 'zh-CN' ? '请调整当前方案：' : 'Adjust the plan: '
      );
    },
    onStopAllSwarm: () => {
      void store.stopAllSwarmOnHost().catch(() => undefined);
    }
  };

  const mainStageContent = (
    <View style={styles.flexOne}>
      <TopBar
        store={store}
        snapshot={snapshot}
        palette={palette}
        t={t}
        topInset={insets.top}
        isSplitView={isSplitView}
        leftSidebarOpen={workbench.leftSidebarOpen}
        rightWorkbenchOpen={workbench.rightWorkbenchOpen}
        workbenchBadgeCount={workbench.badgeCount}
        isRunning={isRunning}
        chatScrolled={chatScrolled}
        onOpenDrawer={() => animateDrawer(true)}
        onToggleLeftSidebar={workbench.toggleLeftSidebar}
        onToggleRightWorkbench={workbench.toggleRightWorkbench}
        onOpenModelSheet={() =>
          setModelSheetState({ visible: true, initialSegment: 'models' })
        }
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
            isSplitView={isSplitView}
            readingMaxWidth={layout.readingMaxWidth}
            stageHorizontalPadding={layout.stageHorizontalPadding}
            swarmSheetRequest={swarmSheetRequest}
            scrollToBottomRequestSeq={scrollToBottomSeq}
            onScrollElevatedChange={setChatScrolled}
            onOpenWorkbenchTarget={workbench.openWorkbenchTarget}
            onOpenConnectHost={openConnectHost}
            onOpenModelSheet={() =>
              setModelSheetState({ visible: true, initialSegment: 'models' })
            }
            onOpenQuickProvider={() => setQuickProviderOpen(true)}
            onOpenSettings={openSettings}
            onQuoteMessage={(msg) => setActiveQuote(createQuotedMessageContext(msg.id, msg.text))}
            defaultExpandPeerHandoff={Boolean(initialScenarioUi?.defaultExpandPeerHandoff)}
          />
        </View>

        {/* Centered BottomThumbDock (aligned to 688pt reading width on split/workbench viewports) */}
        <View
          style={[
            styles.bottomDockColumn,
            isSplitView
              ? [styles.bottomDockCentered, { maxWidth: layout.readingMaxWidth }]
              : null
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
            activeTargetKey={activeTargetKey}
            draftText={activeDraft}
            isRunning={isRunning}
            isPocketMode={isPocket || isOfflinePocketFallback}
            activeHostName={stage.hostDisplayName || undefined}
            activeMessages={activeMessages}
            activeSwarm={activeSwarm}
            queuedPrompts={queuedPrompts}
            pendingChoice={
              pendingApprovals.length === 0 ? pendingChoices[0] : undefined
            }
            readonlySetupMode={false}
            isUnconfigured={isUnconfigured}
            isWideComposer={isSplitView}
            wideToolbarModel={isSplitView ? wideToolbarModel : undefined}
            sendCommandSeq={sendCommandSeq}
            steerCommandSeq={steerCommandSeq}
            externalInsertCommand={externalInsertCommand}
            activeQuote={activeQuote}
            peerCandidates={collectSelectablePeerAgents(snapshot)}
            activePeerCapability={resolveActiveEnginePeerCapability(snapshot)}
            initialPeerChips={initialScenarioUi?.initialPeerChips}
            initialPastedSnippets={initialScenarioUi?.initialPastedSnippets}
            onClearQuote={() => setActiveQuote(null)}
            onConsumeRetractedAssets={() => store.consumeRetractedQueueAssets(activeTargetKey)}
            contextPillLabel={composerContextLabel}
            contextPillOnlineDot={composerContextOnlineDot}
            sttCredentials={sttCredentials}
            bottomInset={insets.bottom}
            offlinePocketBannerText={isOfflinePocketFallback ? t.pocketDirectFallbackBanner : undefined}
            summaryHandoffNotice={latestSummaryNotice}
            onDismissSummaryHandoff={(id) => setDismissedSummaryNoticeId(id)}
            onOpenModelSheet={() =>
              setModelSheetState({ visible: true, initialSegment: 'models' })
            }
            onOpenModelSheetSegment={(segment) =>
              setModelSheetState({ visible: true, initialSegment: segment })
            }
            onSelectReasoningEffort={(effort) => store.setActiveReasoningEffort(effort)}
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
            onSend={(text, attachments, fileAttachments, referencedPeerAgentIds, referencedPeers) => {
              void store
                .sendPrompt(text, {
                  ...(attachments.length > 0 ? { attachments } : {}),
                  ...(fileAttachments.length > 0 ? { fileAttachments } : {}),
                  ...(referencedPeerAgentIds && referencedPeerAgentIds.length > 0
                    ? { referencedPeerAgentIds }
                    : {}),
                  ...(referencedPeers && referencedPeers.length > 0
                    ? { referencedPeers }
                    : {})
                })
                .then(() => {
                  setScrollToBottomSeq((s) => s + 1);
                })
                .catch(() => undefined);
            }}
            onSteerSend={(text, attachments, fileAttachments, referencedPeerAgentIds, referencedPeers) => {
              void store
                .sendPrompt(text, {
                  ...(attachments.length > 0 ? { attachments } : {}),
                  ...(fileAttachments.length > 0 ? { fileAttachments } : {}),
                  ...(referencedPeerAgentIds && referencedPeerAgentIds.length > 0
                    ? { referencedPeerAgentIds }
                    : {}),
                  ...(referencedPeers && referencedPeers.length > 0
                    ? { referencedPeers }
                    : {}),
                  steerLive: true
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
              if (isSplitView) {
                workbench.openWorkbenchTarget({ tab: 'activity' });
                return;
              }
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
        /* Adaptive Split / Desktop Workbench (`width >= 768`): Collapsible Left Rail + Center Stage + Right Workbench */
        <View style={styles.flexOne}>
          <View style={styles.splitShellRow}>
            {workbench.leftSidebarOpen ? (
              <View
                style={[
                  styles.permanentRail,
                  {
                    width: layout.leftRailWidth,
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
            ) : null}

            <View style={styles.stageColumn}>{mainStageContent}</View>

            {layout.rightWorkbenchMode === 'inline' ? (
              <RightWorkbenchPanel mode="inline" {...sharedWorkbenchProps} />
            ) : null}
          </View>

          {layout.rightWorkbenchMode === 'overlay' ? (
            <RightWorkbenchPanel mode="overlay" {...sharedWorkbenchProps} />
          ) : null}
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

      {/* Global Centered ⌘K Command Palette */}
      <CommandPaletteModal
        visible={commandPaletteOpen}
        snapshot={snapshot}
        palette={palette}
        t={t}
        hapticsEnabled={snapshot.hapticsEnabled}
        isSplitView={isSplitView}
        onClose={() => setCommandPaletteOpen(false)}
        onExecuteAction={handleCommandPaletteAction}
        onInsertMention={handleInsertPaletteMention}
      />

      {/* Adaptive Unconfigured Send Action Dialog/Sheet */}
      <AdaptiveStartSetupSheet
        visible={startSetupSheetOpen}
        palette={palette}
        t={t}
        locale={locale}
        hapticsEnabled={snapshot.hapticsEnabled}
        onClose={() => setStartSetupSheetOpen(false)}
        onConnectComputer={() => openConnectHost('qr')}
        onAddModel={() => setQuickProviderOpen(true)}
        onSignInSync={() => openSettings('account_sync')}
      />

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

      {/* Adaptive Model & Engine Dialog/Sheet */}
      <ModelEngineSheet
        visible={modelSheetState.visible}
        initialSegment={modelSheetState.initialSegment}
        store={store}
        snapshot={snapshot}
        palette={palette}
        t={t}
        locale={locale}
        onClose={() => setModelSheetState((prev) => ({ ...prev, visible: false }))}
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
  }
});
