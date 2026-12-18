import React, { useMemo } from 'react';
import { ScrollView, StyleSheet, Switch, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  BellIcon,
  ShieldAlertIcon,
  SlidersIcon,
  SwarmNodesIcon
} from '../../components/MobileIcons';
import type { HapticsIntensity } from '../../core';
import { STUDIO_SPACING } from '../../theme/monochrome-studio';
import {
  registerDevicePushTokenAsync,
  triggerIntensityHaptic,
  triggerSelectionHaptic
} from '../../utils/native-bridge';
import {
  SettingsGroupSurface,
  SettingsHairline,
  SettingsSectionHeader,
  SettingsSegmentedControl,
  type SettingsSubScreenCommonProps
} from './SettingsShared';
import { DictationSection } from './voice-haptics/DictationSection';
import { resolveVoiceHapticsCopy } from './voice-haptics/voice-copy';

export function VoiceHapticsScreen({
  store,
  snapshot,
  palette,
  locale
}: SettingsSubScreenCommonProps) {
  const insets = useSafeAreaInsets();
  const copy = useMemo(() => resolveVoiceHapticsCopy(locale), [locale]);

  const currentIntensity: HapticsIntensity = snapshot.hapticsEnabled
    ? snapshot.hapticsIntensity && snapshot.hapticsIntensity !== 'off'
      ? snapshot.hapticsIntensity
      : 'medium'
    : 'off';

  const handleToggleHapticsMaster = (nextEnabled: boolean) => {
    const nextIntensity: HapticsIntensity = nextEnabled
      ? snapshot.hapticsIntensity && snapshot.hapticsIntensity !== 'off'
        ? snapshot.hapticsIntensity
        : 'medium'
      : 'off';
    store.setPreferences({
      hapticsEnabled: nextEnabled,
      hapticsIntensity: nextIntensity
    });
    if (nextEnabled) {
      triggerIntensityHaptic(nextIntensity);
    }
  };

  const handleSelectHapticsIntensity = (nextIntensity: HapticsIntensity) => {
    const nextEnabled = nextIntensity !== 'off';
    store.setPreferences({
      hapticsEnabled: nextEnabled,
      hapticsIntensity: nextIntensity
    });
    triggerIntensityHaptic(nextIntensity);
  };

  const handleToggleNotification = (
    patch: Partial<typeof snapshot.pushNotifications>,
    turningOn: boolean
  ) => {
    const hadAnyEnabledBefore =
      snapshot.pushNotifications.approvals ||
      snapshot.pushNotifications.runCompleted ||
      snapshot.pushNotifications.swarmAlerts;

    triggerSelectionHaptic(snapshot.hapticsEnabled);
    store.setPreferences({ pushNotifications: patch });

    if (turningOn && !hadAnyEnabledBefore) {
      void (async () => {
        try {
          const reg = await registerDevicePushTokenAsync({
            requestPermission: true
          });
          const auth = store.getSnapshot().authSession;
          if (reg && auth) {
            await store
              .getCloudApiClient()
              .registerPushToken(auth.accessToken, {
                deviceId: store.getSnapshot().deviceId,
                ...reg
              });
          }
        } catch {
          // Best-effort push token registration on first notification enable.
        }
      })();
    }
  };

  return (
    <ScrollView
      style={styles.scroll}
      contentContainerStyle={[
        styles.scrollContent,
        { paddingBottom: Math.max(STUDIO_SPACING.section, insets.bottom + 24) + 24 }
      ]}
      showsVerticalScrollIndicator={false}
    >
      {/* 1. Voice Dictation */}
      <DictationSection
        store={store}
        snapshot={snapshot}
        palette={palette}
        locale={locale}
        copy={copy}
      />

      {/* 2. Tactile Haptics */}
      <View>
        <SettingsSectionHeader
          title={copy.hapticsSectionTitle}
          palette={palette}
        />
        <SettingsGroupSurface palette={palette}>
          <View style={styles.switchRow}>
            <View style={styles.iconWrap}>
              <SlidersIcon size={18} color={palette.inkSecondary} />
            </View>
            <View style={styles.textCol}>
              <Text style={[styles.rowTitle, { color: palette.inkPrimary }]}>
                {copy.hapticsToggleLabel}
              </Text>
              <Text style={[styles.rowSubtitle, { color: palette.inkMuted }]}>
                {copy.hapticsToggleNote}
              </Text>
            </View>
            <Switch
              value={snapshot.hapticsEnabled}
              onValueChange={handleToggleHapticsMaster}
              trackColor={{ false: palette.hairlineStrong, true: palette.emerald }}
              thumbColor="#FFFFFF"
            />
          </View>

          <SettingsHairline palette={palette} insetLeft={52} />

          <View style={styles.intensityBlock}>
            <Text style={[styles.intensityLabel, { color: palette.inkSecondary }]}>
              {copy.hapticsIntensityLabel}
            </Text>
            <SettingsSegmentedControl<HapticsIntensity>
              options={[
                { id: 'off', label: copy.intensityOff },
                { id: 'light', label: copy.intensityLight },
                { id: 'medium', label: copy.intensityMedium },
                { id: 'strong', label: copy.intensityStrong }
              ]}
              value={currentIntensity}
              palette={palette}
              onChange={handleSelectHapticsIntensity}
            />
          </View>
        </SettingsGroupSurface>
      </View>

      {/* 3. Notifications */}
      <View>
        <SettingsSectionHeader
          title={copy.notificationsSectionTitle}
          palette={palette}
        />
        <SettingsGroupSurface palette={palette}>
          <View style={styles.switchRow}>
            <View style={styles.iconWrap}>
              <ShieldAlertIcon size={18} color={palette.inkSecondary} />
            </View>
            <View style={styles.textCol}>
              <Text style={[styles.rowTitle, { color: palette.inkPrimary }]}>
                {copy.notifApprovalsTitle}
              </Text>
              <Text style={[styles.rowSubtitle, { color: palette.inkMuted }]}>
                {copy.notifApprovalsNote}
              </Text>
            </View>
            <Switch
              value={snapshot.pushNotifications.approvals}
              onValueChange={(val) =>
                handleToggleNotification({ approvals: val }, val)
              }
              trackColor={{ false: palette.hairlineStrong, true: palette.emerald }}
              thumbColor="#FFFFFF"
            />
          </View>

          <SettingsHairline palette={palette} insetLeft={52} />

          <View style={styles.switchRow}>
            <View style={styles.iconWrap}>
              <BellIcon size={18} color={palette.inkSecondary} />
            </View>
            <View style={styles.textCol}>
              <Text style={[styles.rowTitle, { color: palette.inkPrimary }]}>
                {copy.notifCompletedTitle}
              </Text>
              <Text style={[styles.rowSubtitle, { color: palette.inkMuted }]}>
                {copy.notifCompletedNote}
              </Text>
            </View>
            <Switch
              value={snapshot.pushNotifications.runCompleted}
              onValueChange={(val) =>
                handleToggleNotification({ runCompleted: val }, val)
              }
              trackColor={{ false: palette.hairlineStrong, true: palette.emerald }}
              thumbColor="#FFFFFF"
            />
          </View>

          <SettingsHairline palette={palette} insetLeft={52} />

          <View style={styles.switchRow}>
            <View style={styles.iconWrap}>
              <SwarmNodesIcon size={18} color={palette.inkSecondary} />
            </View>
            <View style={styles.textCol}>
              <Text style={[styles.rowTitle, { color: palette.inkPrimary }]}>
                {copy.notifOfflineTitle}
              </Text>
              <Text style={[styles.rowSubtitle, { color: palette.inkMuted }]}>
                {copy.notifOfflineNote}
              </Text>
            </View>
            <Switch
              value={snapshot.pushNotifications.swarmAlerts}
              onValueChange={(val) =>
                handleToggleNotification({ swarmAlerts: val }, val)
              }
              trackColor={{ false: palette.hairlineStrong, true: palette.emerald }}
              thumbColor="#FFFFFF"
            />
          </View>
        </SettingsGroupSurface>
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  scroll: {
    flex: 1
  },
  scrollContent: {
    paddingHorizontal: STUDIO_SPACING.xl,
    paddingTop: STUDIO_SPACING.xl,
    paddingBottom: STUDIO_SPACING.section + 24,
    gap: STUDIO_SPACING.xxl
  },
  switchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 54,
    paddingHorizontal: 16,
    paddingVertical: 11
  },
  iconWrap: {
    width: 24,
    height: 24,
    marginRight: 12,
    alignItems: 'center',
    justifyContent: 'center'
  },
  textCol: {
    flex: 1,
    minWidth: 0,
    marginRight: 12,
    gap: 2
  },
  rowTitle: {
    fontSize: 15.5,
    fontWeight: '500'
  },
  rowSubtitle: {
    fontSize: 12.5,
    lineHeight: 17
  },
  intensityBlock: {
    paddingHorizontal: 16,
    paddingVertical: 12,
    gap: 8
  },
  intensityLabel: {
    fontSize: 13,
    fontWeight: '500'
  }
});
