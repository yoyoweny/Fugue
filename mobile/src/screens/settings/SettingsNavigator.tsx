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
  useWindowDimensions
} from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import {
  initialWindowMetrics,
  SafeAreaProvider,
  SafeAreaView,
  useSafeAreaInsets
} from 'react-native-safe-area-context';
import type {
  DirectVendorSlotId,
  MobileStore,
  MobileStoreSnapshot
} from '../../core';
import type { MobileStrings, ResolvedMobileLocale } from '../../i18n/mobile-i18n';
import { STUDIO_METRICS, type StudioPalette } from '../../theme/monochrome-studio';
import { triggerSelectionHaptic } from '../../utils/native-bridge';
import { AccountSyncScreen } from './AccountSyncScreen';
import { AppearanceSettingsScreen } from './AppearanceSettingsScreen';
import { DiagnosticsAboutScreen } from './DiagnosticsAboutScreen';
import { HostsSettingsScreen } from './HostsSettingsScreen';
import { LoggedInDevicesScreen } from './LoggedInDevicesScreen';
import { ProviderDetailScreen } from './ProviderDetailScreen';
import { ProvidersSettingsScreen } from './ProvidersSettingsScreen';
import { SettingsHeaderBar } from './SettingsHeaderBar';
import { SettingsHomeView } from './SettingsHomeView';
import { getVendorDisplayTitle } from './SettingsShared';
import { SkillsMemoryScreen } from './SkillsMemoryScreen';
import { VoiceHapticsScreen } from './VoiceHapticsScreen';

export type SettingsRouteId =
  | 'home' | 'hosts' | 'providers' | 'provider_detail' | 'skills_memory' | 'appearance'
  | 'voice_haptics' | 'notifications' | 'account_sync' | 'logged_in_devices'
  | 'diagnostics_about' | 'diagnostic_logs';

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

function buildInitialRouteStack(initialRoute?: SettingsRouteId): SettingsRouteId[] {
  if (!initialRoute || initialRoute === 'home') return ['home'];
  if (initialRoute === 'account_sync') return ['account_sync'];
  if (initialRoute === 'provider_detail') return ['home', 'providers', 'provider_detail'];
  if (initialRoute === 'diagnostic_logs') return ['home', 'diagnostics_about', 'diagnostic_logs'];
  return ['home', initialRoute];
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
    (nextRoute: SettingsRouteId, providerSlot?: DirectVendorSlotId) => {
      triggerSelectionHaptic(snapshot.hapticsEnabled);
      if (providerSlot) setActiveProviderSlot(providerSlot);
      setRouteStack((prev) => {
        if (prev[prev.length - 1] === nextRoute && !providerSlot) return prev;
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

  const headerTitle = useMemo(() => {
    switch (currentRoute) {
      case 'home': return t.settingsTitle;
      case 'hosts': return t.settingsRowComputers;
      case 'providers': return t.settingsRowModels;
      case 'provider_detail': return getVendorDisplayTitle(activeProviderSlot, locale);
      case 'skills_memory': return t.settingsNavSkillsMemory;
      case 'appearance': return t.settingsRowAppearanceLanguage;
      case 'voice_haptics':
      case 'notifications': return t.settingsRowVoiceNotifications;
      case 'account_sync':
        return snapshot.authSession ? (locale === 'zh-CN' ? '账号与设备' : 'Account & Devices') : '';
      case 'logged_in_devices': return t.settingsNavDevices;
      case 'diagnostics_about': return t.settingsRowAboutFugue;
      case 'diagnostic_logs': return t.settingsRowDiagnosticLogs;
    }
  }, [activeProviderSlot, currentRoute, locale, snapshot.authSession, t]);

  const isSignedOutAccountRoute = currentRoute === 'account_sync' && !snapshot.authSession;
  const activeRootBg = isSignedOutAccountRoute ? palette.canvas : palette.settingsBg;
  const commonSubProps = { store, snapshot, palette, t, locale };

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
        {currentRoute === 'home' ? (
          <SettingsHomeView
            snapshot={snapshot}
            palette={palette}
            t={t}
            locale={locale}
            onNavigate={(route) => pushRoute(route)}
          />
        ) : currentRoute === 'hosts' ? (
          <HostsSettingsScreen
            {...commonSubProps}
            onClose={onClose}
            onOpenConnectHost={onOpenConnectHost}
            onOpenAccountSync={() => pushRoute('account_sync')}
          />
        ) : currentRoute === 'providers' ? (
          <ProvidersSettingsScreen
            {...commonSubProps}
            onSelectProvider={(slotId) => pushRoute('provider_detail', slotId)}
            onOpenSkillsMemory={() => pushRoute('skills_memory')}
          />
        ) : currentRoute === 'provider_detail' ? (
          <ProviderDetailScreen {...commonSubProps} slotId={activeProviderSlot} />
        ) : currentRoute === 'skills_memory' ? (
          <SkillsMemoryScreen {...commonSubProps} />
        ) : currentRoute === 'appearance' ? (
          <AppearanceSettingsScreen {...commonSubProps} />
        ) : currentRoute === 'voice_haptics' || currentRoute === 'notifications' ? (
          <VoiceHapticsScreen {...commonSubProps} />
        ) : currentRoute === 'account_sync' ? (
          <AccountSyncScreen
            {...commonSubProps}
            onOpenLoggedInDevices={() => pushRoute('logged_in_devices')}
            onRegisterBackInterceptor={handleRegisterBackInterceptor}
          />
        ) : currentRoute === 'logged_in_devices' ? (
          <LoggedInDevicesScreen
            {...commonSubProps}
            onOpenAccountSync={() => pushRoute('account_sync')}
          />
        ) : currentRoute === 'diagnostic_logs' ? (
          <DiagnosticsAboutScreen {...commonSubProps} mode="logs" />
        ) : (
          <DiagnosticsAboutScreen
            {...commonSubProps}
            mode="about"
            onOpenDiagnosticLogs={() => pushRoute('diagnostic_logs')}
          />
        )}
      </Animated.View>
    </>
  );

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
          <SafeAreaView
            edges={['top', 'bottom', 'left', 'right']}
            style={[styles.root, { backgroundColor: activeRootBg }]}
          >
            {navigatorInnerContent}
          </SafeAreaView>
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
