import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Swipeable } from 'react-native-gesture-handler';
import {
  ChevronRightIcon,
  PlatformDeviceIcon,
  TrashIcon
} from '../../../components/MobileIcons';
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
import { formatRelativeTimestamp, SettingsHairline } from '../SettingsShared';

export interface SwipeableOtherDeviceRowProps {
  device: CloudDeviceSummary;
  index: number;
  palette: StudioPalette;
  t: MobileStrings;
  locale: ResolvedMobileLocale;
  onBindRef: (deviceId: string, instance: Swipeable | null) => void;
  onWillOpen: (deviceId: string) => void;
  onInspect: (device: CloudDeviceSummary) => void;
  onSwipeRevoke: (device: CloudDeviceSummary) => void;
}

export function SwipeableOtherDeviceRow({
  device,
  index,
  palette,
  t,
  locale,
  onBindRef,
  onWillOpen,
  onInspect,
  onSwipeRevoke
}: SwipeableOtherDeviceRowProps) {
  const statusSummary = device.online
    ? t.devicesOnlineActiveNow
    : t.devicesLastActiveAt(
        formatRelativeTimestamp(device.lastSeenAt, locale)
      );

  return (
    <>
      {index > 0 ? <SettingsHairline palette={palette} insetLeft={52} /> : null}
      <Swipeable
        ref={(inst) => onBindRef(device.deviceId, inst)}
        onSwipeableWillOpen={() => onWillOpen(device.deviceId)}
        overshootRight={false}
        renderRightActions={() => (
          <Pressable
            onPress={() => onSwipeRevoke(device)}
            style={[styles.swipeRevokeAction, { backgroundColor: '#BE123C' }]}
          >
            <TrashIcon size={17} color="#FFFFFF" />
            <Text
              maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
              style={styles.swipeRevokeText}
            >
              {t.devicesSwipeRevoke}
            </Text>
          </Pressable>
        )}
      >
        <Pressable
          onPress={() => onInspect(device)}
          style={({ pressed }) => [
            styles.deviceRow,
            {
              backgroundColor: pressed
                ? palette.pressed
                : palette.settingsCardBg
            }
          ]}
        >
          <View style={styles.deviceIconWrap}>
            <PlatformDeviceIcon
              platform={device.platform}
              size={20}
              color={device.online ? palette.inkPrimary : palette.inkSecondary}
            />
            {device.online ? (
              <View
                style={[
                  styles.onlineCornerDot,
                  {
                    backgroundColor: palette.emerald,
                    borderColor: palette.settingsCardBg
                  }
                ]}
              />
            ) : null}
          </View>

          <View style={styles.deviceTextCol}>
            <View style={styles.deviceTitleRow}>
              <Text
                numberOfLines={1}
                style={[
                  styles.deviceName,
                  {
                    color: device.online
                      ? palette.inkPrimary
                      : palette.inkSecondary
                  }
                ]}
              >
                {device.name}
              </Text>

              {device.isHostNode ? (
                <View
                  style={[
                    styles.microTag,
                    { backgroundColor: palette.field }
                  ]}
                >
                  <Text
                    maxFontSizeMultiplier={
                      STUDIO_METRICS.maxChromeFontMultiplier
                    }
                    style={[
                      styles.microTagText,
                      { color: palette.inkSecondary }
                    ]}
                  >
                    {t.devicesHostNodeBadge}
                  </Text>
                </View>
              ) : null}
            </View>

            <Text
              numberOfLines={1}
              style={[
                styles.deviceSubText,
                { color: device.online ? palette.inkSecondary : palette.inkMuted }
              ]}
            >
              {formatDevicePlatformLabel(device.platform, t)} · {statusSummary}
            </Text>
          </View>

          <ChevronRightIcon size={14} color={palette.inkMuted} />
        </Pressable>
      </Swipeable>
    </>
  );
}

const styles = StyleSheet.create({
  deviceRow: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 56,
    paddingHorizontal: 16,
    paddingVertical: 12
  },
  deviceIconWrap: {
    width: 24,
    height: 24,
    marginRight: 12,
    alignItems: 'center',
    justifyContent: 'center'
  },
  onlineCornerDot: {
    position: 'absolute',
    right: -2,
    bottom: -2,
    width: 8,
    height: 8,
    borderRadius: 4,
    borderWidth: 1.5
  },
  deviceTextCol: { flex: 1, minWidth: 0, gap: 2 },
  deviceTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: STUDIO_SPACING.sm
  },
  deviceName: { fontSize: 15, fontWeight: '600', flexShrink: 1 },
  microTag: {
    paddingHorizontal: STUDIO_SPACING.md,
    paddingVertical: 2,
    borderRadius: STUDIO_METRICS.radiusPill
  },
  microTagText: { fontSize: 11, fontWeight: '600' },
  deviceSubText: { fontSize: 12.5, flexShrink: 1 },
  swipeRevokeAction: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: STUDIO_SPACING.xl,
    gap: STUDIO_SPACING.xs
  },
  swipeRevokeText: { color: '#FFFFFF', fontSize: 13.5, fontWeight: '600' }
});
