import React from 'react';
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  View
} from 'react-native';
import {
  CheckIcon,
  PlatformDeviceIcon,
  RefreshIcon,
  TrashIcon
} from '../../../components/MobileIcons';
import type { HostNodeSummary } from '../../../core';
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
import { SettingsHairline } from '../SettingsShared';

export interface HostDeviceRowProps {
  host: HostNodeSummary;
  index: number;
  isSelected: boolean;
  isProbing: boolean;
  canRemove: boolean;
  palette: StudioPalette;
  t: MobileStrings;
  locale: ResolvedMobileLocale;
  onSelect: (host: HostNodeSummary) => void;
  onProbe: (host: HostNodeSummary) => void;
  onRemove?: (host: HostNodeSummary) => void;
}

export function HostDeviceRow({
  host,
  index,
  isSelected,
  isProbing,
  canRemove,
  palette,
  t,
  locale,
  onSelect,
  onProbe,
  onRemove
}: HostDeviceRowProps) {
  const activeTasksPart =
    host.activeRunCount > 0 ? ` · ${t.runningTasks(host.activeRunCount)}` : '';

  return (
    <>
      {index > 0 ? <SettingsHairline palette={palette} insetLeft={52} /> : null}
      <View style={styles.hostRow}>
        <Pressable
          onPress={() => onSelect(host)}
          style={({ pressed }) => [
            styles.hostSelectArea,
            { opacity: pressed ? 0.76 : 1 }
          ]}
        >
          <View style={styles.hostIconSlot}>
            <PlatformDeviceIcon
              platform={host.platform}
              size={19}
              color={host.online ? palette.inkPrimary : palette.inkMuted}
            />
            {host.online ? (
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

          <View style={styles.hostTextCol}>
            <View style={styles.hostTitleLine}>
              <Text
                numberOfLines={1}
                style={[
                  styles.hostName,
                  {
                    color: host.online
                      ? palette.inkPrimary
                      : palette.inkSecondary
                  }
                ]}
              >
                {host.name}
              </Text>
              {isSelected ? (
                <CheckIcon size={15} color={palette.emerald} />
              ) : null}
            </View>

            <Text
              numberOfLines={1}
              style={[
                styles.hostMeta,
                {
                  color: palette.inkMuted,
                  fontFamily: STUDIO_METRICS.monoFont
                }
              ]}
            >
              {formatDevicePlatformLabel(host.platform, t)} ·{' '}
              {t.switchHostTransportCloud}
              {activeTasksPart}
            </Text>
          </View>
        </Pressable>

        <View style={styles.hostActionsCluster}>
          <Pressable
            disabled={isProbing}
            onPress={() => onProbe(host)}
            hitSlop={4}
            style={({ pressed }) => [
              styles.iconActionBtn,
              { backgroundColor: pressed ? palette.pressed : 'transparent' }
            ]}
            accessibilityLabel={
              locale === 'zh-CN' ? '重新连接电脑' : 'Reconnect computer'
            }
          >
            {isProbing ? (
              <ActivityIndicator size="small" color={palette.inkSecondary} />
            ) : (
              <RefreshIcon size={17} color={palette.inkSecondary} />
            )}
          </Pressable>

          {canRemove && onRemove ? (
            <Pressable
              onPress={() => onRemove(host)}
              hitSlop={4}
              style={({ pressed }) => [
                styles.iconActionBtn,
                { backgroundColor: pressed ? palette.roseSoft : 'transparent' }
              ]}
              accessibilityLabel={
                locale === 'zh-CN' ? '移除电脑' : 'Remove computer'
              }
            >
              <TrashIcon size={17} color={palette.rose} />
            </Pressable>
          ) : null}
        </View>
      </View>
    </>
  );
}

const styles = StyleSheet.create({
  hostRow: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 54,
    paddingLeft: 16,
    paddingRight: STUDIO_SPACING.md,
    paddingVertical: STUDIO_SPACING.md,
    gap: STUDIO_SPACING.md
  },
  hostSelectArea: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: STUDIO_METRICS.platformTouchTarget
  },
  hostIconSlot: {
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
  hostTextCol: {
    flex: 1,
    minWidth: 0,
    gap: 2
  },
  hostTitleLine: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: STUDIO_SPACING.sm
  },
  hostName: {
    fontSize: 15,
    fontWeight: '600',
    flexShrink: 1
  },
  hostMeta: {
    fontSize: 12,
    fontVariant: ['tabular-nums']
  },
  hostActionsCluster: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: STUDIO_SPACING.xs
  },
  iconActionBtn: {
    width: STUDIO_METRICS.platformTouchTarget,
    height: STUDIO_METRICS.platformTouchTarget,
    borderRadius: STUDIO_METRICS.radiusSm,
    alignItems: 'center',
    justifyContent: 'center'
  }
});
