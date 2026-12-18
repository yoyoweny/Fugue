import React, { useMemo } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import {
  BellIcon,
  ChevronRightIcon,
  InfoCircleIcon,
  LaptopHostIcon,
  SlidersIcon,
  SparkleEngineIcon,
  UserCircleIcon
} from '../../components/MobileIcons';
import { MOBILE_APP_VERSION, type MobileStoreSnapshot } from '../../core';
import type {
  MobileStrings,
  ResolvedMobileLocale
} from '../../i18n/mobile-i18n';
import {
  STUDIO_METRICS,
  STUDIO_SPACING,
  type StudioPalette
} from '../../theme/monochrome-studio';
import type { SettingsRouteId } from './SettingsNavigator';
import {
  DIRECT_VENDOR_CATALOG,
  SettingsGroupSurface,
  SettingsHairline,
  SettingsNavRow,
  SettingsSectionHeader
} from './SettingsShared';

export interface SettingsHomeViewProps {
  snapshot: MobileStoreSnapshot;
  palette: StudioPalette;
  t: MobileStrings;
  locale: ResolvedMobileLocale;
  onNavigate: (route: Exclude<SettingsRouteId, 'home'>) => void;
}

/**
 * Distilled 1st-Level Native Inset Grouped Home (Spec §2):
 * Strictly 1 Top Account Card + 3 Groups / 5 Primary Rows on `palette.settingsBg` + `palette.settingsCardBg`.
 */
export function SettingsHomeView({
  snapshot,
  palette,
  t,
  locale,
  onNavigate
}: SettingsHomeViewProps) {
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
    const shortLang = activeLang === 'zh-CN' ? '中文' : 'English';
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
            onPress={() => onNavigate('voice_haptics')}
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
