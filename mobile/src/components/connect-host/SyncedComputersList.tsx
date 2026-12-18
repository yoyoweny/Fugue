import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import type { HostNodeSummary } from '../../core';
import type { MobileStrings } from '../../i18n/mobile-i18n';
import {
  STUDIO_METRICS,
  STUDIO_SPACING,
  type StudioPalette
} from '../../theme/monochrome-studio';
import { CheckIcon, PlatformDeviceIcon } from '../MobileIcons';

export interface SyncedComputersListProps {
  hosts: readonly HostNodeSummary[];
  selectedNodeId: string;
  palette: StudioPalette;
  t: MobileStrings;
  onSelectHost: (hostId: string) => void;
}

export function SyncedComputersList({
  hosts,
  selectedNodeId,
  palette,
  t,
  onSelectHost
}: SyncedComputersListProps) {
  if (hosts.length === 0) return null;

  return (
    <View style={styles.syncedGroupBlock}>
      <Text
        maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
        style={[styles.sectionCaption, { color: palette.inkMuted }]}
      >
        {t.connectSyncedComputersSection}
      </Text>

      <View
        style={[styles.syncedListSurface, { backgroundColor: palette.elevated }]}
      >
        {hosts.map((host, idx) => {
          const isSelected = selectedNodeId === host.deviceId;
          return (
            <View key={host.deviceId}>
              {idx > 0 ? (
                <View
                  style={[
                    styles.rowInsetDivider,
                    { backgroundColor: palette.hairline }
                  ]}
                />
              ) : null}
              <Pressable
                onPress={() => onSelectHost(host.deviceId)}
                accessibilityRole="button"
                style={({ pressed }) => [
                  styles.syncedHostRow,
                  { backgroundColor: pressed ? palette.field : 'transparent' }
                ]}
              >
                <PlatformDeviceIcon
                  platform={host.platform}
                  size={18}
                  color={host.online ? palette.inkPrimary : palette.inkSecondary}
                />
                <Text
                  numberOfLines={1}
                  style={[
                    styles.syncedHostName,
                    {
                      color: host.online
                        ? palette.inkPrimary
                        : palette.inkSecondary
                    }
                  ]}
                >
                  {host.name}
                </Text>

                <View style={styles.syncedStatusWrap}>
                  <View
                    style={[
                      styles.statusDot,
                      {
                        backgroundColor: host.online
                          ? palette.emerald
                          : palette.inkMuted
                      }
                    ]}
                  />
                  <Text
                    maxFontSizeMultiplier={
                      STUDIO_METRICS.maxChromeFontMultiplier
                    }
                    style={[
                      styles.syncedStatusLabel,
                      {
                        color: host.online ? palette.emerald : palette.inkMuted
                      }
                    ]}
                  >
                    {host.online ? t.hostOnline : t.hostOffline}
                  </Text>
                </View>

                {isSelected ? (
                  <CheckIcon size={16} color={palette.emerald} />
                ) : null}
              </Pressable>
            </View>
          );
        })}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  syncedGroupBlock: { gap: STUDIO_SPACING.sm },
  sectionCaption: {
    fontSize: 12,
    fontWeight: '600',
    letterSpacing: 0.3,
    paddingHorizontal: STUDIO_SPACING.xs
  },
  syncedListSurface: { borderRadius: 14, overflow: 'hidden' },
  rowInsetDivider: { height: STUDIO_METRICS.hairlineWidth, marginLeft: 46 },
  syncedHostRow: {
    minHeight: 50,
    paddingHorizontal: STUDIO_SPACING.lg,
    flexDirection: 'row',
    alignItems: 'center',
    gap: STUDIO_SPACING.md
  },
  syncedHostName: { flex: 1, fontSize: 14.5, fontWeight: '600' },
  syncedStatusWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: STUDIO_SPACING.xs
  },
  statusDot: { width: 6, height: 6, borderRadius: 3 },
  syncedStatusLabel: { fontSize: 12, fontWeight: '500' }
});
