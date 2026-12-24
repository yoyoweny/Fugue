import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AccessibilityInfo,
  Animated,
  BackHandler,
  Easing,
  Keyboard,
  Modal,
  Platform,
  StyleSheet,
  useWindowDimensions,
  View
} from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import {
  initialWindowMetrics,
  SafeAreaProvider,
  SafeAreaView,
  useSafeAreaInsets
} from 'react-native-safe-area-context';
import { AdaptiveSheetModal } from '../../components/AdaptiveSheetModal';
import { ModalPortalProvider } from '../../components/AndroidSafeModal';
import type {
  DirectVendorSlotId,
  MobileStore,
  MobileStoreSnapshot
} from '../../core';
import type { MobileStrings, ResolvedMobileLocale } from '../../i18n/mobile-i18n';
import { STUDIO_METRICS, type StudioPalette } from '../../theme/monochrome-studio';
import { triggerSelectionHaptic } from '../../utils/native-bridge';
import {
  buildInitialRouteStack,
  resolveSettingsHeaderTitle,
  type SettingsRouteId
} from './settings-route-helpers';
import { SettingsHeaderBar } from './SettingsHeaderBar';
import { SettingsRouteStage } from './SettingsRouteStage';

export type { SettingsRouteId };

export interface SettingsNavigatorProps {
  visible: boolean;
  initialRoute?: SettingsRouteId;
  initialProviderSlot?: DirectVendorSlotId;
  store: MobileStore;
  snapshot: MobileStoreSnapshot;
  palette: StudioPalette;
  t: MobileStrings;
  locale: ResolvedMobileLocale;
  onClose: () => void;
  onOpenConnectHost: (initialTab?: 'qr' | 'lan' | 'cloud') => void;
}

export function SettingsNavigator({
  visible, initialRoute, initialProviderSlot, store, snapshot, palette, t, locale, onClose, onOpenConnectHost
}: SettingsNavigatorProps) {
  const { width } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const isWideViewport = width >= STUDIO_METRICS.splitBreakpoint;

  const [routeStack, setRouteStack] = useState<SettingsRouteId[]>(() =>
    buildInitialRouteStack(initialRoute)
  );
  const [activeProviderSlot, setActiveProviderSlot] = useState<DirectVendorSlotId>(
    initialProviderSlot ?? 'deepseek'
  );
  const [activeHostAgentEngine, setActiveHostAgentEngine] = useState<string | null>(null);
  const [activeHostAgentTitle, setActiveHostAgentTitle] = useState<string | undefined>(undefined);
  const [reduceMotion, setReduceMotion] = useState(false);

  const slideAnim = useRef(new Animated.Value(0)).current;
  const fadeAnim = useRef(new Animated.Value(1)).current;
  const androidOverlayOpacity = useRef(new Animated.Value(0)).current;
  const androidOverlayTranslateY = useRef(new Animated.Value(20)).current;
  const prevVisibleRef = useRef(false);
  const lastBackTimestampRef = useRef(0);
  const subScreenBackInterceptorRef = useRef<(() => boolean) | null>(null);

  const handleRegisterBackInterceptor = useCallback((handler: (() => boolean) | null) => {
    subScreenBackInterceptorRef.current = handler;
  }, []);

  useEffect(() => {
    let mounted = true;
    AccessibilityInfo.isReduceMotionEnabled()
      .then((enabled) => {
        if (mounted) setReduceMotion(Boolean(enabled));
      })
      .catch(() => undefined);
    const sub = AccessibilityInfo.addEventListener('reduceMotionChanged', (enabled) => {
      setReduceMotion(Boolean(enabled));
    });
    return () => {
      mounted = false;
      sub.remove();
    };
  }, []);

  useEffect(() => {
    if (visible && !prevVisibleRef.current) {
      setRouteStack(buildInitialRouteStack(initialRoute));
      if (initialProviderSlot) setActiveProviderSlot(initialProviderSlot);
      slideAnim.setValue(0);
      fadeAnim.setValue(1);

      if (Platform.OS !== 'ios') {
        Keyboard.dismiss();
        if (reduceMotion) {
          androidOverlayTranslateY.setValue(0);
          androidOverlayOpacity.setValue(0.85);
          Animated.timing(androidOverlayOpacity, {
            toValue: 1,
            duration: 130,
            useNativeDriver: true
          }).start();
        } else {
          androidOverlayOpacity.setValue(0);
          androidOverlayTranslateY.setValue(20);
          Animated.parallel([
            Animated.timing(androidOverlayOpacity, {
              toValue: 1,
              duration: 180,
              easing: Easing.out(Easing.cubic),
              useNativeDriver: true
            }),
            Animated.timing(androidOverlayTranslateY, {
              toValue: 0,
              duration: 180,
              easing: Easing.out(Easing.cubic),
              useNativeDriver: true
            })
          ]).start();
        }
      }
    } else if (visible) {
      if (initialProviderSlot) setActiveProviderSlot(initialProviderSlot);
      if (initialRoute && initialRoute !== 'home') {
        setRouteStack(buildInitialRouteStack(initialRoute));
      }
    } else {
      subScreenBackInterceptorRef.current = null;
    }
    prevVisibleRef.current = visible;
  }, [
    androidOverlayOpacity,
    androidOverlayTranslateY,
    fadeAnim,
    initialProviderSlot,
    initialRoute,
    reduceMotion,
    slideAnim,
    visible
  ]);

  const animateRouteTransition = useCallback(
    (direction: 'push' | 'pop') => {
      if (reduceMotion) {
        slideAnim.setValue(0);
        fadeAnim.setValue(0.88);
        Animated.timing(fadeAnim, { toValue: 1, duration: 140, useNativeDriver: true }).start();
        return;
      }
      slideAnim.setValue(direction === 'push' ? 22 : -18);
      fadeAnim.setValue(0.84);
      Animated.parallel([
        Animated.timing(slideAnim, {
          toValue: 0,
          duration: 190,
          easing: Easing.out(Easing.cubic),
          useNativeDriver: true
        }),
        Animated.timing(fadeAnim, {
          toValue: 1,
          duration: 180,
          easing: Easing.out(Easing.quad),
          useNativeDriver: true
        })
      ]).start();
    },
    [fadeAnim, reduceMotion, slideAnim]
  );

  const pushRoute = useCallback(
    (
      nextRoute: SettingsRouteId,
      providerSlot?: DirectVendorSlotId,
      hostAgent?: { engineType: string; displayName: string }
    ) => {
      triggerSelectionHaptic(snapshot.hapticsEnabled);
      if (providerSlot) setActiveProviderSlot(providerSlot);
      if (hostAgent) {
        setActiveHostAgentEngine(hostAgent.engineType);
        setActiveHostAgentTitle(hostAgent.displayName);
      }
      setRouteStack((prev) => {
        if (prev[prev.length - 1] === nextRoute && !providerSlot && !hostAgent) return prev;
        return [...prev, nextRoute];
      });
      animateRouteTransition('push');
    },
    [animateRouteTransition, snapshot.hapticsEnabled]
  );

  const popRouteOrClose = useCallback((): boolean => {
    const now = Date.now();
    if (now - lastBackTimestampRef.current < 80) return true;
    lastBackTimestampRef.current = now;

    if (subScreenBackInterceptorRef.current?.()) {
      triggerSelectionHaptic(snapshot.hapticsEnabled);
      return true;
    }
    if (routeStack.length > 1) {
      triggerSelectionHaptic(snapshot.hapticsEnabled);
      setRouteStack((prev) => (prev.length > 1 ? prev.slice(0, -1) : prev));
      animateRouteTransition('pop');
      return true;
    }
    triggerSelectionHaptic(snapshot.hapticsEnabled);
    onClose();
    return true;
  }, [animateRouteTransition, onClose, routeStack.length, snapshot.hapticsEnabled]);

  useEffect(() => {
    if (!visible || Platform.OS !== 'android') return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => popRouteOrClose());
    return () => sub.remove();
  }, [popRouteOrClose, visible]);

  const currentRoute: SettingsRouteId = routeStack[routeStack.length - 1] ?? 'home';

  const headerTitle = useMemo(
    () =>
      resolveSettingsHeaderTitle({
        route: currentRoute,
        activeProviderSlot,
        activeHostAgentTitle,
        locale,
        hasAuthSession: Boolean(snapshot.authSession),
        t
      }),
    [activeHostAgentTitle, activeProviderSlot, currentRoute, locale, snapshot.authSession, t]
  );

  const isSignedOutAccountRoute = currentRoute === 'account_sync' && !snapshot.authSession;
  const activeRootBg = isSignedOutAccountRoute ? palette.canvas : palette.settingsBg;

  const navigatorInnerContent = (
    <>
      <SettingsHeaderBar
        isHome={currentRoute === 'home'}
        title={headerTitle}
        backgroundColor={activeRootBg}
        hideBorder={isSignedOutAccountRoute}
        palette={palette}
        backAccessibilityLabel={t.back}
        closeAccessibilityLabel={t.close}
        onBack={() => {
          popRouteOrClose();
        }}
        onClose={() => {
          triggerSelectionHaptic(snapshot.hapticsEnabled);
          onClose();
        }}
      />

      <Animated.View
        style={[
          styles.stageContainer,
          isWideViewport ? styles.stageWideCenter : null,
          { opacity: fadeAnim, transform: [{ translateX: slideAnim }] }
        ]}
      >
        <SettingsRouteStage
          currentRoute={currentRoute}
          activeProviderSlot={activeProviderSlot}
          activeHostAgentEngine={activeHostAgentEngine}
          store={store}
          snapshot={snapshot}
          palette={palette}
          t={t}
          locale={locale}
          onPushRoute={pushRoute}
          onClose={onClose}
          onOpenConnectHost={onOpenConnectHost}
          onRegisterBackInterceptor={handleRegisterBackInterceptor}
        />
      </Animated.View>
    </>
  );

  if (isWideViewport) {
    return (
      <AdaptiveSheetModal
        visible={visible}
        onClose={() => {
          triggerSelectionHaptic(snapshot.hapticsEnabled);
          onClose();
        }}
        palette={palette}
        dialogKind="settings"
        fillHeightOnDialog
        keyboardAvoiding={false}
        backgroundColor={activeRootBg}
      >
        <View style={[styles.root, { backgroundColor: activeRootBg }]}>
          <ModalPortalProvider forcePortal={Platform.OS === 'ios'}>
            {navigatorInnerContent}
          </ModalPortalProvider>
        </View>
      </AdaptiveSheetModal>
    );
  }

  if (Platform.OS !== 'ios') {
    if (!visible) return null;
    return (
      <Animated.View
        style={[
          StyleSheet.absoluteFill,
          styles.androidOverlayRoot,
          {
            backgroundColor: activeRootBg,
            paddingTop: insets.top,
            paddingBottom: insets.bottom,
            paddingLeft: insets.left,
            paddingRight: insets.right,
            opacity: androidOverlayOpacity,
            transform: [{ translateY: androidOverlayTranslateY }]
          }
        ]}
      >
        {navigatorInnerContent}
      </Animated.View>
    );
  }

  return (
    <Modal
      visible={visible}
      statusBarTranslucent={true}
      animationType="slide"
      presentationStyle="pageSheet"
      onRequestClose={() => {
        popRouteOrClose();
      }}
    >
      <GestureHandlerRootView style={styles.flexOne}>
        <SafeAreaProvider initialMetrics={initialWindowMetrics}>
          <ModalPortalProvider forcePortal>
            <SafeAreaView
              edges={['top', 'bottom', 'left', 'right']}
              style={[styles.root, { backgroundColor: activeRootBg }]}
            >
              {navigatorInnerContent}
            </SafeAreaView>
          </ModalPortalProvider>
        </SafeAreaProvider>
      </GestureHandlerRootView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  flexOne: { flex: 1 },
  root: { flex: 1 },
  androidOverlayRoot: { zIndex: 60, elevation: 60 },
  stageContainer: { flex: 1, width: '100%' },
  stageWideCenter: { maxWidth: STUDIO_METRICS.maxReadingWidth, alignSelf: 'center' }
});
