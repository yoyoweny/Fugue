import React, { useCallback, useEffect, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { TrashIcon } from '../../../components/MobileIcons';
import { formatByteSizeCompact, MAX_CACHED_CONVERSATION_DOCS } from '../../../store/document-lru';
import { STUDIO_METRICS, STUDIO_SPACING } from '../../../theme/monochrome-studio';
import { triggerLightImpactHaptic, triggerSuccessHaptic } from '../../../utils/native-bridge';
import {
  SettingsGroupSurface,
  SettingsHairline,
  SettingsSectionHeader,
  type SettingsSubScreenCommonProps
} from '../SettingsShared';

export function StorageCacheSection({
  store,
  snapshot,
  palette,
  t
}: SettingsSubScreenCommonProps) {
  const [stats, setStats] = useState({ conversationDocCount: 0, totalBytes: 0 });
  const [clearing, setClearing] = useState(false);
  const [statusNote, setStatusNote] = useState<string | null>(null);
  const maxMult = STUDIO_METRICS.maxChromeFontMultiplier;

  const refreshStats = useCallback(() => {
    void store
      .getStorageCacheStats()
      .then((next) => setStats(next))
      .catch(() => undefined);
  }, [store]);

  const totalMsgActivity = snapshot.standaloneSessions.reduce(
    (sum, s) => sum + Math.max(s.messages.length, s.messageCount ?? 0),
    0
  );

  useEffect(() => {
    refreshStats();
  }, [refreshStats, snapshot.standaloneSessions.length, snapshot.activeStandaloneSessionId, totalMsgActivity]);

  const handleClearCache = async () => {
    if (clearing) return;
    setClearing(true);
    triggerLightImpactHaptic(snapshot.hapticsEnabled);
    try {
      const res = await store.clearLocalDocumentCache();
      triggerSuccessHaptic(snapshot.hapticsEnabled);
      setStatusNote(
        t.storageCacheClearedToast(res.evictedCount, formatByteSizeCompact(res.freedBytes))
      );
      refreshStats();
    } finally {
      setClearing(false);
    }
  };

  const sizeLabel = formatByteSizeCompact(stats.totalBytes);
  return (
    <View>
      <SettingsSectionHeader title={t.storageCacheSectionTitle} palette={palette} />
      <SettingsGroupSurface palette={palette}>
        <View style={styles.summaryRow}>
          <Text
            maxFontSizeMultiplier={maxMult}
            style={[styles.summaryLabel, { color: palette.inkPrimary }]}
          >
            {t.storageCacheStatsSummary(
              stats.conversationDocCount,
              MAX_CACHED_CONVERSATION_DOCS,
              sizeLabel
            )}
          </Text>
        </View>
        <SettingsHairline palette={palette} insetLeft={16} />
        <Pressable
          onPress={() => void handleClearCache()}
          disabled={clearing}
          accessibilityRole="button"
          style={({ pressed }) => [
            styles.clearBtnRow,
            { backgroundColor: pressed ? palette.field : 'transparent' }
          ]}
        >
          <TrashIcon size={16} color={palette.inkSecondary} />
          <Text
            maxFontSizeMultiplier={maxMult}
            style={[styles.clearBtnText, { color: palette.inkPrimary }]}
          >
            {t.storageCacheClearButton}
          </Text>
        </Pressable>
      </SettingsGroupSurface>
      <Text style={[styles.footnote, { color: palette.inkMuted }]}>
        {statusNote ?? t.storageCacheFootnote}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  summaryRow: {
    minHeight: 46,
    paddingHorizontal: STUDIO_SPACING.lg,
    justifyContent: 'center'
  },
  summaryLabel: {
    fontSize: 14.5,
    fontWeight: '500'
  },
  clearBtnRow: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 48,
    paddingHorizontal: STUDIO_SPACING.lg,
    gap: 10
  },
  clearBtnText: {
    fontSize: 15,
    fontWeight: '500'
  },
  footnote: {
    paddingHorizontal: STUDIO_SPACING.lg,
    marginTop: 8,
    fontSize: 12,
    lineHeight: 17
  }
});
