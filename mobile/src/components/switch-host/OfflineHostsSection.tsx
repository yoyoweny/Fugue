import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import type { HostNodeSummary } from '../../core';
import type { MobileStrings } from '../../i18n/mobile-i18n';
import {
  STUDIO_METRICS,
  STUDIO_SPACING,
  type StudioPalette
} from '../../theme/monochrome-studio';
import {
  ChevronDownIcon,
  ChevronRightIcon,
  PlatformDeviceIcon
} from '../MobileIcons';

export interface OfflineHostsSectionProps {
  offlineHosts: readonly HostNodeSummary[];
  hasOnlineHostsAbove: boolean;
  showOfflineRows: boolean;
  selectedNodeId: string;
  palette: StudioPalette;
  t: MobileStrings;
  onToggleExpanded: () => void;
  onSelectHost: (host: HostNodeSummary) => void;
}

export function OfflineHostsSection({
  offlineHosts,
  hasOnlineHostsAbove,
  showOfflineRows,
  selectedNodeId,
  palette,
  t,
  onToggleExpanded,
  onSelectHost
}: OfflineHostsSectionProps) {
  if (offlineHosts.length === 0) return null;

  return (
    <View style={styles.offlineContainer}>
      {hasOnlineHostsAbove ? (
        <View style={[styles.hostDivider, { backgroundColor: palette.hairline }]} />
      ) : null}

      <Pressable onPress={onToggleExpanded} style={styles.offlineToggleRow}>
        <Text
          maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
          style={[styles.offlineToggleText, { color: palette.inkMuted }]}
        >
          {t.switchHostOfflineCollapsed(offlineHosts.length)}
        </Text>
        {showOfflineRows ? (
          <ChevronDownIcon size={13} color={palette.inkMuted} />
        ) : (
          <ChevronRightIcon size={13} color={palette.inkMuted} />
        )}
      </Pressable>

      {showOfflineRows
        ? offlineHosts.map((host) => {
            const isSelected = selectedNodeId === host.deviceId;
            return (
              <Pressable
                key={host.deviceId}
                onPress={() => onSelectHost(host)}
                style={({ pressed }) => [
                  styles.hostHeaderRow,
                  {
                    backgroundColor:
                      isSelected || pressed ? palette.elevated : 'transparent',
                    opacity: 0.78
                  }
                ]}
              >
                <View
                  style={[styles.onlineDot, { backgroundColor: palette.inkMuted }]}
                />
                <PlatformDeviceIcon
                  platform={host.platform}
                  size={17}
                  color={palette.inkSecondary}
                />
                <Text
                  numberOfLines={1}
                  style={[styles.hostNameText, { color: palette.inkSecondary }]}
                >
                  {host.name}
                </Text>
                <Text
                  maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                  style={[styles.offlineStatusLabel, { color: palette.inkMuted }]}
                >
                  {t.hostOffline}
                </Text>
              </Pressable>
            );
          })
        : null}
    </View>
  );
}

const styles = StyleSheet.create({
  offlineContainer: { gap: 2 },
  hostDivider: {
    height: STUDIO_METRICS.hairlineWidth,
    marginVertical: STUDIO_SPACING.sm,
    marginHorizontal: STUDIO_SPACING.md
  },
  offlineToggleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: STUDIO_METRICS.platformTouchTarget,
    paddingHorizontal: STUDIO_SPACING.lg,
    gap: STUDIO_SPACING.sm
  },
  offlineToggleText: { fontSize: 12.5, fontWeight: '500' },
  hostHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 48,
    paddingHorizontal: STUDIO_SPACING.lg,
    borderRadius: STUDIO_METRICS.radiusSm,
    gap: STUDIO_SPACING.md
  },
  onlineDot: { width: 6, height: 6, borderRadius: 3 },
  hostNameText: { flex: 1, fontSize: 14.5, fontWeight: '600' },
  offlineStatusLabel: { fontSize: 11.5 }
});
