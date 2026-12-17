import React from 'react';
import {
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  View
} from 'react-native';
import {
  BellIcon,
  MicIcon,
  ShieldAlertIcon,
  SlidersIcon,
  SwarmNodesIcon
} from '../../components/MobileIcons';
import { STUDIO_SPACING } from '../../theme/monochrome-studio';
import {
  registerDevicePushTokenAsync,
  triggerSelectionHaptic
} from '../../utils/native-bridge';
import {
  SettingsGroupSurface,
  SettingsHairline,
  SettingsSectionHeader,
  type SettingsSubScreenCommonProps
} from './SettingsShared';

export function NotificationsSettingsScreen({
  store,
  snapshot,
  palette,
  t,
  locale
}: SettingsSubScreenCommonProps) {
  const whisperReady = Boolean(
    snapshot.directCredentials.openai?.apiKey?.trim() ||
      snapshot.directCredentials.custom?.apiKey?.trim()
  );

  const handleTogglePush = (
    patch: Partial<typeof snapshot.pushNotifications>,
    turningOn: boolean
  ) => {
    triggerSelectionHaptic(snapshot.hapticsEnabled);
    store.setPreferences({ pushNotifications: patch });
    if (turningOn) {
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
          // Best-effort push token registration.
        }
      })();
    }
  };

  return (
    <ScrollView
      style={styles.scroll}
      contentContainerStyle={styles.scrollContent}
      showsVerticalScrollIndicator={false}
    >
      {/* 1. Voice Dictation & Tactile Haptics */}
      <View>
        <SettingsSectionHeader
          title={t.voiceDictationSectionTitle}
          palette={palette}
        />
        <SettingsGroupSurface palette={palette}>
          <View style={styles.switchRow}>
            <View style={styles.iconWrap}>
              <SlidersIcon size={18} color={palette.inkSecondary} />
            </View>
            <Text style={[styles.switchLabel, { color: palette.inkPrimary }]}>
              {t.hapticsLabel}
            </Text>
            <Switch
              value={snapshot.hapticsEnabled}
              onValueChange={(nextVal) => {
                store.setPreferences({ hapticsEnabled: nextVal });
                if (nextVal) {
                  triggerSelectionHaptic(true);
                }
              }}
              trackColor={{ false: palette.field, true: palette.accentTint }}
            />
          </View>

          <SettingsHairline palette={palette} insetLeft={52} />

          <View style={styles.whisperRow}>
            <View style={styles.iconWrap}>
              <MicIcon
                size={18}
                color={whisperReady ? palette.emerald : palette.inkSecondary}
              />
            </View>
            <View style={styles.whisperTextCol}>
              <View style={styles.whisperTitleLine}>
                <Text
                  style={[styles.switchLabel, { color: palette.inkPrimary }]}
                >
                  {t.holdToTalk}
                </Text>
                <View
                  style={[
                    styles.statusDot,
                    {
                      backgroundColor: whisperReady
                        ? palette.emerald
                        : palette.inkMuted
                    }
                  ]}
                />
                <Text
                  style={[
                    styles.whisperStatusLabel,
                    {
                      color: whisperReady ? palette.emerald : palette.inkMuted
                    }
                  ]}
                >
                  {whisperReady
                    ? locale === 'zh-CN'
                      ? '已就绪'
                      : 'Ready'
                    : locale === 'zh-CN'
                      ? '需配置 OpenAI'
                      : 'OpenAI key needed'}
                </Text>
              </View>
              <Text
                style={[styles.whisperNote, { color: palette.inkSecondary }]}
              >
                {t.voiceWhisperNote}
              </Text>
            </View>
          </View>
        </SettingsGroupSurface>
      </View>

      {/* 2. Push Notification Alerts */}
      <View>
        <SettingsSectionHeader
          title={locale === 'zh-CN' ? '推送提醒' : 'Notifications'}
          palette={palette}
        />
        <SettingsGroupSurface palette={palette}>
          <View style={styles.switchRow}>
            <View style={styles.iconWrap}>
              <ShieldAlertIcon size={18} color={palette.inkSecondary} />
            </View>
            <Text style={[styles.switchLabel, { color: palette.inkPrimary }]}>
              {t.pushApprovalsLabel}
            </Text>
            <Switch
              value={snapshot.pushNotifications.approvals}
              onValueChange={(val) => handleTogglePush({ approvals: val }, val)}
              trackColor={{ false: palette.field, true: palette.accentTint }}
            />
          </View>

          <SettingsHairline palette={palette} insetLeft={52} />

          <View style={styles.switchRow}>
            <View style={styles.iconWrap}>
              <BellIcon size={18} color={palette.inkSecondary} />
            </View>
            <Text style={[styles.switchLabel, { color: palette.inkPrimary }]}>
              {t.pushCompletedLabel}
            </Text>
            <Switch
              value={snapshot.pushNotifications.runCompleted}
              onValueChange={(val) =>
                handleTogglePush({ runCompleted: val }, val)
              }
              trackColor={{ false: palette.field, true: palette.accentTint }}
            />
          </View>

          <SettingsHairline palette={palette} insetLeft={52} />

          <View style={styles.switchRow}>
            <View style={styles.iconWrap}>
              <SwarmNodesIcon size={18} color={palette.inkSecondary} />
            </View>
            <Text style={[styles.switchLabel, { color: palette.inkPrimary }]}>
              {t.pushSwarmLabel}
            </Text>
            <Switch
              value={snapshot.pushNotifications.swarmAlerts}
              onValueChange={(val) =>
                handleTogglePush({ swarmAlerts: val }, val)
              }
              trackColor={{ false: palette.field, true: palette.accentTint }}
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
    paddingBottom: STUDIO_SPACING.section,
    gap: STUDIO_SPACING.xxl
  },
  switchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 50,
    paddingHorizontal: 16,
    paddingVertical: STUDIO_SPACING.md
  },
  whisperRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    paddingHorizontal: 16,
    paddingVertical: 14
  },
  iconWrap: {
    width: 24,
    height: 24,
    marginRight: 12,
    alignItems: 'center',
    justifyContent: 'center'
  },
  switchLabel: {
    flex: 1,
    fontSize: 15.5,
    fontWeight: '500'
  },
  whisperTextCol: {
    flex: 1,
    minWidth: 0,
    gap: 4
  },
  whisperTitleLine: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: STUDIO_SPACING.sm
  },
  statusDot: {
    width: 6,
    height: 6,
    borderRadius: 3
  },
  whisperStatusLabel: {
    fontSize: 12.5,
    fontWeight: '500'
  },
  whisperNote: {
    fontSize: 13,
    lineHeight: 19
  }
});
