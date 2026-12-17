import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AccessibilityInfo,
  Animated,
  BackHandler,
  Easing,
  Keyboard,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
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
import {
  BellIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CloseIcon,
  InfoCircleIcon,
  LaptopHostIcon,
  SlidersIcon,
  SparkleEngineIcon,
  UserCircleIcon
} from '../../components/MobileIcons';
import {
  MOBILE_APP_VERSION,
  type DirectVendorSlotId,
  type MobileStore,
  type MobileStoreSnapshot
} from '../../core';
import type {
  MobileStrings,
  ResolvedMobileLocale
} from '../../i18n/mobile-i18n';
import {
  STUDIO_METRICS,
  STUDIO_SPACING,
  type StudioPalette
} from '../../theme/monochrome-studio';
import { triggerSelectionHaptic } from '../../utils/native-bridge';
import { AccountSyncScreen } from './AccountSyncScreen';
import { AppearanceSettingsScreen } from './AppearanceSettingsScreen';
import { DiagnosticsAboutScreen } from './DiagnosticsAboutScreen';
import { HostsSettingsScreen } from './HostsSettingsScreen';
import { LoggedInDevicesScreen } from './LoggedInDevicesScreen';
import { NotificationsSettingsScreen } from './NotificationsSettingsScreen';
import { ProviderDetailScreen } from './ProviderDetailScreen';
import { ProvidersSettingsScreen } from './ProvidersSettingsScreen';
import {
  DIRECT_VENDOR_CATALOG,
  getVendorDisplayTitle,
  SettingsGroupSurface,
  SettingsHairline,
  SettingsNavRow,
  SettingsSectionHeader
} from './SettingsShared';
import { SkillsMemoryScreen } from './SkillsMemoryScreen';

export type SettingsRouteId =
  | 'home'
  | 'hosts'
  | 'providers'
  | 'provider_detail'
  | 'skills_memory'
  | 'appearance'
  | 'voice_haptics'
  | 'notifications'
  | 'account_sync'
  | 'logged_in_devices'
  | 'diagnostics_about'
  | 'diagnostic_logs';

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

function buildInitialRouteStack(
  initialRoute?: SettingsRouteId
): SettingsRouteId[] {
  if (!initialRoute || initialRoute === 'home') {
    return ['home'];
  }
  if (initialRoute === 'account_sync') {
    return ['account_sync'];
  }
  if (initialRoute === 'provider_detail') {
    return ['home', 'providers', 'provider_detail'];
  }
  if (initialRoute === 'diagnostic_logs') {
    return ['home', 'diagnostics_about', 'diagnostic_logs'];
  }
  return ['home', initialRoute];
}

export function SettingsNavigator({
  visible,
  initialRoute,
  initialProviderSlot,
  store,
  snapshot,
  palette,
  t,
  locale,
  onClose,
  onOpenConnectHost
}: SettingsNavigatorProps) {
  const { width } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const isWideViewport = width >= STUDIO_METRICS.splitBreakpoint;

  const [routeStack, setRouteStack] = useState<SettingsRouteId[]>(() =>
    buildInitialRouteStack(initialRoute)
  );
  const [activeProviderSlot, setActiveProviderSlot] =
    useState<DirectVendorSlotId>(initialProviderSlot ?? 'deepseek');
  const [reduceMotion, setReduceMotion] = useState(false);

  const slideAnim = useRef(new Animated.Value(0)).current;
  const fadeAnim = useRef(new Animated.Value(1)).current;
  const androidOverlayOpacity = useRef(new Animated.Value(0)).current;
  const androidOverlayTranslateY = useRef(new Animated.Value(20)).current;
  const prevVisibleRef = useRef(false);
  const lastBackTimestampRef = useRef(0);
  const subScreenBackInterceptorRef = useRef<(() => boolean) | null>(null);

  const handleRegisterBackInterceptor = useCallback(
    (handler: (() => boolean) | null) => {
      subScreenBackInterceptorRef.current = handler;
    },
    []
  );

  useEffect(() => {
    let mounted = true;
    AccessibilityInfo.isReduceMotionEnabled()
      .then((enabled) => {
        if (mounted) {
          setReduceMotion(Boolean(enabled));
        }
      })
      .catch(() => undefined);
    const sub = AccessibilityInfo.addEventListener(
      'reduceMotionChanged',
      (enabled) => {
        setReduceMotion(Boolean(enabled));
      }
    );
    return () => {
      mounted = false;
      sub.remove();
    };
  }, []);

  useEffect(() => {
    if (visible && !prevVisibleRef.current) {
      setRouteStack(buildInitialRouteStack(initialRoute));
      if (initialProviderSlot) {
        setActiveProviderSlot(initialProviderSlot);
      }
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
      if (initialProviderSlot) {
        setActiveProviderSlot(initialProviderSlot);
      }
      if (initialRoute && initialRoute !== 'home') {
        setRouteStack(buildInitialRouteStack(initialRoute));
      }
    } else if (!visible) {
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
        Animated.timing(fadeAnim, {
          toValue: 1,
          duration: 140,
          useNativeDriver: true
        }).start();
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
      if (providerSlot) {
        setActiveProviderSlot(providerSlot);
      }
      setRouteStack((prev) => {
        const top = prev[prev.length - 1];
        if (top === nextRoute && !providerSlot) {
          return prev;
        }
        return [...prev, nextRoute];
      });
      animateRouteTransition('push');
    },
    [animateRouteTransition, snapshot.hapticsEnabled]
  );

  const popRouteOrClose = useCallback((): boolean => {
    const now = Date.now();
    if (now - lastBackTimestampRef.current < 80) {
      return true;
    }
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
  }, [
    animateRouteTransition,
    onClose,
    routeStack.length,
    snapshot.hapticsEnabled
  ]);

  useEffect(() => {
    if (!visible || Platform.OS !== 'android') {
      return;
    }
    const sub = BackHandler.addEventListener('hardwareBackPress', () =>
      popRouteOrClose()
    );
    return () => sub.remove();
  }, [popRouteOrClose, visible]);

  const currentRoute: SettingsRouteId =
    routeStack[routeStack.length - 1] ?? 'home';

  const headerTitle = useMemo(() => {
    switch (currentRoute) {
      case 'home':
        return t.settingsTitle;
      case 'hosts':
        return t.settingsRowComputers;
      case 'providers':
        return t.settingsRowModels;
      case 'provider_detail':
        return getVendorDisplayTitle(activeProviderSlot, locale);
      case 'skills_memory':
        return t.settingsNavSkillsMemory;
      case 'appearance':
        return t.settingsRowAppearanceLanguage;
      case 'voice_haptics':
      case 'notifications':
        return t.settingsRowVoiceNotifications;
      case 'account_sync':
        return snapshot.authSession
          ? locale === 'zh-CN'
            ? '账号与设备'
            : 'Account & Devices'
          : '';
      case 'logged_in_devices':
        return t.settingsNavDevices;
      case 'diagnostics_about':
        return t.settingsRowAboutFugue;
      case 'diagnostic_logs':
        return t.settingsRowDiagnosticLogs;
    }
  }, [
    activeProviderSlot,
    currentRoute,
    locale,
    snapshot.authSession,
    t
  ]);

  const isSignedOutAccountRoute =
    currentRoute === 'account_sync' && !snapshot.authSession;
  const activeRootBg = isSignedOutAccountRoute
    ? palette.canvas
    : palette.settingsBg;

  const commonSubProps = {
    store,
    snapshot,
    palette,
    t,
    locale
  };

  const navigatorInnerContent = (
    <>
      {/* Native 2-Level Navigation Header */}
      <View
        style={[
          styles.topBar,
          {
            backgroundColor: activeRootBg,
            borderBottomColor: isSignedOutAccountRoute
              ? 'transparent'
              : palette.hairline
          }
        ]}
      >
        {currentRoute !== 'home' ? (
          <Pressable
            onPress={() => {
              popRouteOrClose();
            }}
            hitSlop={6}
            style={({ pressed }) => [
              styles.headerNavBtn,
              { opacity: pressed ? 0.65 : 1 }
            ]}
            accessibilityLabel={t.back}
          >
            <ChevronLeftIcon size={21} color={palette.inkPrimary} />
          </Pressable>
        ) : (
          <View style={styles.headerNavSpacer} />
        )}

        <Text
          numberOfLines={1}
          maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
          style={[styles.headerTitle, { color: palette.inkPrimary }]}
        >
          {headerTitle}
        </Text>

        {currentRoute === 'home' ? (
          <Pressable
            onPress={() => {
              triggerSelectionHaptic(snapshot.hapticsEnabled);
              onClose();
            }}
            hitSlop={6}
            style={({ pressed }) => [
              styles.headerNavBtn,
              { opacity: pressed ? 0.65 : 1 }
            ]}
            accessibilityLabel={t.close}
          >
            <CloseIcon size={19} color={palette.inkPrimary} />
          </Pressable>
        ) : (
          <View style={styles.headerNavSpacer} />
        )}
      </View>

      {/* Active Screen Stage */}
      <Animated.View
        style={[
          styles.stageContainer,
          isWideViewport ? styles.stageWideCenter : null,
          {
            opacity: fadeAnim,
            transform: [{ translateX: slideAnim }]
          }
        ]}
      >
        {currentRoute === 'home' ? (
          <SettingsHomeScreen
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
            onSelectProvider={(slotId) =>
              pushRoute('provider_detail', slotId)
            }
            onOpenSkillsMemory={() => pushRoute('skills_memory')}
          />
        ) : currentRoute === 'provider_detail' ? (
          <ProviderDetailScreen
            {...commonSubProps}
            slotId={activeProviderSlot}
          />
        ) : currentRoute === 'skills_memory' ? (
          <SkillsMemoryScreen {...commonSubProps} />
        ) : currentRoute === 'appearance' ? (
          <AppearanceSettingsScreen {...commonSubProps} />
        ) : currentRoute === 'voice_haptics' ||
          currentRoute === 'notifications' ? (
          <NotificationsSettingsScreen {...commonSubProps} />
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
    if (!visible) {
      return null;
    }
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

interface SettingsHomeScreenProps {
  snapshot: MobileStoreSnapshot;
  palette: StudioPalette;
  t: MobileStrings;
  locale: ResolvedMobileLocale;
  onNavigate: (route: Exclude<SettingsRouteId, 'home'>) => void;
}

/**
 * Distilled 1st-Level Native Inset Grouped Home (Spec §2.2):
 * Strictly 1 Top Account Card + 3 Groups / 5 Primary Rows on `palette.settingsBg` + `palette.settingsCardBg`.
 */
function SettingsHomeScreen({
  snapshot,
  palette,
  t,
  locale,
  onNavigate
}: SettingsHomeScreenProps) {
  const onlineHostsCount = useMemo(
    () => snapshot.hostDevices.filter((h) => h.online).length,
    [snapshot.hostDevices]
  );

  const configuredProvidersCount = useMemo(
    () =>
      DIRECT_VENDOR_CATALOG.filter((vendor) =>
        Boolean(snapshot.directCredentials[vendor.slotId]?.apiKey?.trim())
      ).length,
    [snapshot.directCredentials]
  );

  const isRealtimeSynced = Boolean(
    snapshot.authSession && snapshot.e2eeUnlocked
  );

  const appearanceLanguageSummary = useMemo(() => {
    const tintText =
      snapshot.themeTint === 'mist'
        ? t.themeTintMist
        : snapshot.themeTint === 'paper'
          ? t.themeTintPaper
          : snapshot.themeTint === 'oled'
            ? t.themeTintOled
            : t.themeTintGraphite;
    const activeLang =
      snapshot.localePreference === 'zh-CN'
        ? 'zh-CN'
        : snapshot.localePreference === 'en'
          ? 'en'
          : locale;
    const shortLang =
      activeLang === 'zh-CN'
        ? locale === 'zh-CN'
          ? '中文'
          : '中文'
        : 'English';
    return `${tintText} · ${shortLang}`;
  }, [locale, snapshot.localePreference, snapshot.themeTint, t]);

  const anyPushEnabled =
    snapshot.pushNotifications.approvals ||
    snapshot.pushNotifications.runCompleted ||
    snapshot.pushNotifications.swarmAlerts;

  const loggedInDeviceCount = useMemo(() => {
    if (!snapshot.authSession) {
      return 0;
    }
    return Math.max(
      1,
      snapshot.accountDevices.some((d) => d.deviceId === snapshot.deviceId)
        ? snapshot.accountDevices.length
        : snapshot.accountDevices.length + 1
    );
  }, [snapshot.accountDevices, snapshot.authSession, snapshot.deviceId]);

  const hasNewUpdate = Boolean(snapshot.latestUpdateInfo?.hasUpdate);

  const userDisplayName =
    snapshot.authSession?.user.displayName?.trim() ||
    snapshot.authSession?.user.email?.trim() ||
    '';
  const userInitial = userDisplayName
    ? userDisplayName.slice(0, 1).toUpperCase()
    : '';

  const signedInSubtitle = useMemo(() => {
    if (!snapshot.authSession) {
      return t.settingsAccountCardGuestSub;
    }
    if (locale === 'zh-CN') {
      const syncStatus = snapshot.e2eeUnlocked ? '已同步' : '待输入同步密码';
      return `${loggedInDeviceCount} 台设备 · ${syncStatus}`;
    }
    const devLabel =
      loggedInDeviceCount === 1
        ? '1 device'
        : `${loggedInDeviceCount} devices`;
    const syncStatus = snapshot.e2eeUnlocked ? 'Synced' : 'Sync locked';
    return `${devLabel} · ${syncStatus}`;
  }, [
    locale,
    loggedInDeviceCount,
    snapshot.authSession,
    snapshot.e2eeUnlocked,
    t.settingsAccountCardGuestSub
  ]);

  return (
    <ScrollView
      style={styles.homeScroll}
      contentContainerStyle={styles.homeScrollContent}
      showsVerticalScrollIndicator={false}
    >
      {/* Top Account & Devices Card */}
      <SettingsGroupSurface palette={palette}>
        <Pressable
          onPress={() => onNavigate('account_sync')}
          style={({ pressed }) => [
            styles.accountHeroCard,
            {
              backgroundColor: pressed ? palette.pressed : 'transparent'
            }
          ]}
        >
          <View
            style={[
              styles.accountAvatarCircle,
              {
                backgroundColor: snapshot.authSession
                  ? palette.accentSoft
                  : palette.field
              }
            ]}
          >
            {snapshot.authSession && userInitial ? (
              <Text
                maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                style={[
                  styles.accountAvatarInitial,
                  { color: palette.accentTint }
                ]}
              >
                {userInitial}
              </Text>
            ) : (
              <UserCircleIcon size={22} color={palette.inkSecondary} />
            )}
          </View>

          <View style={styles.accountTextCol}>
            <Text
              numberOfLines={1}
              maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
              style={[styles.accountCardTitle, { color: palette.inkPrimary }]}
            >
              {snapshot.authSession
                ? userDisplayName
                : t.settingsAccountCardGuestTitle}
            </Text>
            <Text
              numberOfLines={1}
              maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
              style={[
                styles.accountCardSubtitle,
                { color: palette.inkSecondary }
              ]}
            >
              {signedInSubtitle}
            </Text>
          </View>

          <View style={styles.accountRightCluster}>
            {snapshot.authSession ? (
              <View
                style={[
                  styles.accountSyncDot,
                  {
                    backgroundColor: snapshot.e2eeUnlocked
                      ? palette.emerald
                      : palette.amber
                  }
                ]}
              />
            ) : null}
            <ChevronRightIcon size={15} color={palette.inkMuted} />
          </View>
        </Pressable>
      </SettingsGroupSurface>

      {/* Group 1: Workspace (Models, Computers) */}
      <View>
        <SettingsSectionHeader
          title={t.settingsGroupWorkspace}
          palette={palette}
        />
        <SettingsGroupSurface palette={palette}>
          <SettingsNavRow
            icon={<SparkleEngineIcon size={18} color={palette.inkSecondary} />}
            title={t.settingsRowModels}
            statusDotColor={
              configuredProvidersCount > 0 ? palette.emerald : undefined
            }
            summary={t.settingsNavProvidersSummary(
              configuredProvidersCount,
              isRealtimeSynced
            )}
            palette={palette}
            onPress={() => onNavigate('providers')}
          />

          <SettingsHairline palette={palette} insetLeft={52} />

          <SettingsNavRow
            icon={<LaptopHostIcon size={18} color={palette.inkSecondary} />}
            title={t.settingsRowComputers}
            statusDotColor={
              onlineHostsCount > 0 ? palette.emerald : undefined
            }
            summary={
              onlineHostsCount > 0
                ? t.settingsNavHostsOnlineSummary(onlineHostsCount)
                : t.settingsNavHostsNoneSummary
            }
            palette={palette}
            onPress={() => onNavigate('hosts')}
          />
        </SettingsGroupSurface>
      </View>

      {/* Group 2: General (Appearance & Language, Voice & Notifications) */}
      <View>
        <SettingsSectionHeader
          title={t.settingsGroupGeneral}
          palette={palette}
        />
        <SettingsGroupSurface palette={palette}>
          <SettingsNavRow
            icon={<SlidersIcon size={18} color={palette.inkSecondary} />}
            title={t.settingsRowAppearanceLanguage}
            summary={appearanceLanguageSummary}
            palette={palette}
            onPress={() => onNavigate('appearance')}
          />

          <SettingsHairline palette={palette} insetLeft={52} />

          <SettingsNavRow
            icon={<BellIcon size={18} color={palette.inkSecondary} />}
            title={t.settingsRowVoiceNotifications}
            summary={
              anyPushEnabled || snapshot.hapticsEnabled
                ? t.settingsNavNotificationsOn
                : t.settingsNavNotificationsOff
            }
            palette={palette}
            onPress={() => onNavigate('notifications')}
          />
        </SettingsGroupSurface>
      </View>

      {/* Group 3: More (About Fugue) */}
      <View>
        <SettingsSectionHeader title={t.settingsGroupMore} palette={palette} />
        <SettingsGroupSurface palette={palette}>
          <SettingsNavRow
            icon={<InfoCircleIcon size={18} color={palette.inkSecondary} />}
            title={t.settingsRowAboutFugue}
            statusDotColor={hasNewUpdate ? palette.emerald : undefined}
            badgeText={hasNewUpdate ? t.settingsNewVersionDot : undefined}
            badgeBgColor={palette.emeraldSoft}
            badgeFgColor={palette.emerald}
            summary={`v${MOBILE_APP_VERSION}`}
            palette={palette}
            onPress={() => onNavigate('diagnostics_about')}
          />
        </SettingsGroupSurface>
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  flexOne: {
    flex: 1
  },
  root: {
    flex: 1
  },
  androidOverlayRoot: {
    zIndex: 60,
    elevation: 60
  },
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    height: STUDIO_METRICS.topBarHeight,
    paddingHorizontal: STUDIO_SPACING.md,
    borderBottomWidth: STUDIO_METRICS.hairlineWidth
  },
  headerNavBtn: {
    width: STUDIO_METRICS.platformTouchTarget,
    height: STUDIO_METRICS.platformTouchTarget,
    alignItems: 'center',
    justifyContent: 'center'
  },
  headerNavSpacer: {
    width: STUDIO_METRICS.platformTouchTarget,
    height: STUDIO_METRICS.platformTouchTarget
  },
  headerTitle: {
    flex: 1,
    fontSize: 16.5,
    fontWeight: '600',
    textAlign: 'center',
    paddingHorizontal: STUDIO_SPACING.md
  },
  stageContainer: {
    flex: 1,
    width: '100%'
  },
  stageWideCenter: {
    maxWidth: STUDIO_METRICS.maxReadingWidth,
    alignSelf: 'center'
  },
  homeScroll: {
    flex: 1
  },
  homeScrollContent: {
    paddingHorizontal: STUDIO_SPACING.xl,
    paddingTop: STUDIO_SPACING.xl,
    paddingBottom: STUDIO_SPACING.section,
    gap: STUDIO_SPACING.xxl
  },
  accountHeroCard: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 68,
    paddingHorizontal: 16,
    paddingVertical: 14,
    gap: 12
  },
  accountAvatarCircle: {
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: 'center',
    justifyContent: 'center'
  },
  accountAvatarInitial: {
    fontSize: 16,
    fontWeight: '600'
  },
  accountTextCol: {
    flex: 1,
    minWidth: 0,
    gap: 2
  },
  accountCardTitle: {
    fontSize: 16,
    fontWeight: '600'
  },
  accountCardSubtitle: {
    fontSize: 13,
    lineHeight: 18
  },
  accountRightCluster: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: STUDIO_SPACING.sm
  },
  accountSyncDot: {
    width: 6,
    height: 6,
    borderRadius: 3
  }
});
