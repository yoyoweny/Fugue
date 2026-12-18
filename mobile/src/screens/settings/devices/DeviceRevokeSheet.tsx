import React from 'react';
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  View
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AndroidSafeModal } from '../../../components/AndroidSafeModal';
import { PlatformDeviceIcon, TrashIcon } from '../../../components/MobileIcons';
import type { CloudDeviceSummary } from '../../../core';
import {
  formatDevicePlatformLabel,
  type MobileStrings,
  type ResolvedMobileLocale
} from '../../../i18n/mobile-i18n';
import {
  STUDIO_METRICS,
  STUDIO_SPACING,
  type StudioPalette
} from '../../../theme/monochrome-studio';
import { formatRelativeTimestamp } from '../SettingsShared';

export interface DeviceRevokeSheetProps {
  device: CloudDeviceSummary | null;
  revokingDeviceId: string | null;
  palette: StudioPalette;
  t: MobileStrings;
  locale: ResolvedMobileLocale;
  onClose: () => void;
  onConfirmRevoke: (device: CloudDeviceSummary) => void;
}

export function DeviceRevokeSheet({
  device,
  revokingDeviceId,
  palette,
  t,
  locale,
  onClose,
  onConfirmRevoke
}: DeviceRevokeSheetProps) {
  const insets = useSafeAreaInsets();

  return (
    <AndroidSafeModal
      visible={device !== null}
      transparent
      statusBarTranslucent={true}
      animationType="fade"
      onRequestClose={onClose}
    >
      <View style={[styles.sheetScrim, { backgroundColor: palette.scrim }]}>
        <Pressable style={styles.flexOne} onPress={onClose} />
        {device ? (
          <View
            style={[
              styles.sheetContainer,
              {
                backgroundColor: palette.settingsCardBg,
                paddingBottom: Math.max(
                  STUDIO_SPACING.section,
                  insets.bottom + STUDIO_SPACING.lg
                )
              }
            ]}
          >
            <View
              style={[
                styles.sheetHandle,
                { backgroundColor: palette.hairlineStrong }
              ]}
            />

            <View style={styles.sheetDeviceHeader}>
              <PlatformDeviceIcon
                platform={device.platform}
                size={22}
                color={palette.inkPrimary}
              />
              <View style={styles.sheetHeaderTextCol}>
                <Text
                  style={[
                    styles.sheetDeviceTitle,
                    { color: palette.inkPrimary }
                  ]}
                >
                  {device.name}
                </Text>
                <Text
                  style={[
                    styles.sheetDeviceMeta,
                    {
                      color: palette.inkMuted,
                      fontFamily: STUDIO_METRICS.monoFont
                    }
                  ]}
                >
                  {formatDevicePlatformLabel(device.platform, t)} ·{' '}
                  {device.deviceId}
                </Text>
                <View style={styles.sheetPresenceRow}>
                  <View
                    style={[
                      styles.sheetPresenceDot,
                      {
                        backgroundColor: device.online
                          ? palette.emerald
                          : palette.inkMuted
                      }
                    ]}
                  />
                  <Text
                    style={[
                      styles.sheetPresenceText,
                      { color: palette.inkSecondary }
                    ]}
                  >
                    {device.online ? t.hostOnline : t.hostOffline}
                    {' · '}
                    {t.devicesLastActiveAt(
                      formatRelativeTimestamp(device.lastSeenAt, locale)
                    )}
                    {device.isHostNode ? ` · ${t.devicesHostNodeBadge}` : ''}
                  </Text>
                </View>
              </View>
            </View>

            <View
              style={[
                styles.sheetDivider,
                { backgroundColor: palette.hairline }
              ]}
            />

            <Text
              style={[styles.revokeConfirmTitle, { color: palette.inkPrimary }]}
            >
              {t.devicesRevokeConfirmTitle}
            </Text>
            <Text
              style={[
                styles.revokeConfirmDesc,
                { color: palette.inkSecondary }
              ]}
            >
              {t.devicesRevokeConfirmMessage(device.name)}
            </Text>

            <View style={styles.sheetActionsRow}>
              <Pressable
                disabled={revokingDeviceId !== null}
                onPress={onClose}
                style={({ pressed }) => [
                  styles.sheetCancelBtn,
                  {
                    backgroundColor: palette.field,
                    opacity: pressed ? 0.82 : 1
                  }
                ]}
              >
                <Text
                  maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                  style={[
                    styles.sheetCancelText,
                    { color: palette.inkPrimary }
                  ]}
                >
                  {t.cancel}
                </Text>
              </Pressable>

              <Pressable
                disabled={revokingDeviceId !== null}
                onPress={() => onConfirmRevoke(device)}
                style={({ pressed }) => [
                  styles.sheetRevokeBtn,
                  {
                    backgroundColor: '#BE123C',
                    opacity: pressed ? 0.85 : 1
                  }
                ]}
              >
                {revokingDeviceId === device.deviceId ? (
                  <ActivityIndicator size="small" color="#FFFFFF" />
                ) : (
                  <TrashIcon size={17} color="#FFFFFF" />
                )}
                <Text
                  maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                  style={[styles.sheetRevokeText, { color: '#FFFFFF' }]}
                >
                  {t.devicesRevokeButton}
                </Text>
              </Pressable>
            </View>
          </View>
        ) : null}
      </View>
    </AndroidSafeModal>
  );
}

const styles = StyleSheet.create({
  flexOne: { flex: 1 },
  sheetScrim: { flex: 1, justifyContent: 'flex-end' },
  sheetContainer: {
    borderTopLeftRadius: STUDIO_METRICS.radiusLg,
    borderTopRightRadius: STUDIO_METRICS.radiusLg,
    paddingHorizontal: STUDIO_SPACING.xl,
    paddingTop: STUDIO_SPACING.lg,
    gap: STUDIO_SPACING.lg
  },
  sheetHandle: {
    alignSelf: 'center',
    width: 36,
    height: 4,
    borderRadius: 2,
    marginBottom: STUDIO_SPACING.xs
  },
  sheetDeviceHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: STUDIO_SPACING.lg
  },
  sheetHeaderTextCol: { flex: 1, minWidth: 0, gap: STUDIO_SPACING.xs },
  sheetDeviceTitle: { fontSize: 16.5, fontWeight: '600' },
  sheetDeviceMeta: { fontSize: 12 },
  sheetPresenceRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: STUDIO_SPACING.sm,
    marginTop: 2
  },
  sheetPresenceDot: { width: 6, height: 6, borderRadius: 3 },
  sheetPresenceText: { flex: 1, fontSize: 12.5, lineHeight: 18 },
  sheetDivider: { height: STUDIO_METRICS.hairlineWidth },
  revokeConfirmTitle: { fontSize: 15, fontWeight: '600' },
  revokeConfirmDesc: { fontSize: 13.5, lineHeight: 20 },
  sheetActionsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: STUDIO_SPACING.md,
    marginTop: STUDIO_SPACING.xs
  },
  sheetCancelBtn: {
    flex: 1,
    minHeight: Math.max(48, STUDIO_METRICS.platformTouchTarget),
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center'
  },
  sheetCancelText: { fontSize: 14.5, fontWeight: '600' },
  sheetRevokeBtn: {
    flex: 1.3,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: Math.max(48, STUDIO_METRICS.platformTouchTarget),
    borderRadius: 14,
    gap: STUDIO_SPACING.md
  },
  sheetRevokeText: { fontSize: 14.5, fontWeight: '600' }
});
