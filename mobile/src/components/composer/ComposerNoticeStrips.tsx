import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import type { MobileStrings } from '../../i18n/mobile-i18n';
import { STUDIO_METRICS, STUDIO_SPACING, type StudioPalette } from '../../theme/monochrome-studio';
import { triggerSelectionHaptic } from '../../utils/native-bridge';
import { CloseIcon } from '../MobileIcons';

export interface ComposerNoticeStripsProps {
  offlinePocketBannerText?: string;
  summaryHandoffNotice?: { id: string; text: string } | null;
  palette: StudioPalette;
  t: MobileStrings;
  hapticsEnabled: boolean;
  onDismissSummaryHandoff?: (id: string) => void;
}

/**
 * Flat single-line banners docked cleanly above the Composer capsule (`mobile-v1-spec` §5):
 * - Offline Pocket Direct fallback notice (computer offline, read-only local files/shell);
 * - Dismissible summary handoff soft strip (`已整理前 N 轮要点接续给 ...`).
 */
export function ComposerNoticeStrips({
  offlinePocketBannerText,
  summaryHandoffNotice,
  palette,
  t,
  hapticsEnabled,
  onDismissSummaryHandoff
}: ComposerNoticeStripsProps) {
  if (!offlinePocketBannerText && !summaryHandoffNotice) return null;

  return (
    <View style={styles.stack}>
      {summaryHandoffNotice ? (
        <View style={[styles.stripRow, { backgroundColor: palette.field }]}>
          <Text
            numberOfLines={2}
            maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
            style={[styles.summaryText, { color: palette.inkSecondary }]}
          >
            {summaryHandoffNotice.text}
          </Text>
          {onDismissSummaryHandoff ? (
            <Pressable
              onPress={() => {
                triggerSelectionHaptic(hapticsEnabled);
                onDismissSummaryHandoff(summaryHandoffNotice.id);
              }}
              hitSlop={10}
              accessibilityRole="button"
              accessibilityLabel={t.close}
              style={styles.dismissBtn}
            >
              <CloseIcon size={13} color={palette.inkMuted} />
            </Pressable>
          ) : null}
        </View>
      ) : null}

      {offlinePocketBannerText ? (
        <View style={[styles.stripRow, { backgroundColor: palette.amberSoft }]}>
          <View style={[styles.dot, { backgroundColor: palette.amber }]} />
          <Text
            numberOfLines={2}
            maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
            style={[styles.offlineText, { color: palette.inkPrimary }]}
          >
            {offlinePocketBannerText}
          </Text>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  stack: {
    paddingHorizontal: STUDIO_SPACING.lg,
    marginBottom: STUDIO_SPACING.xs,
    gap: STUDIO_SPACING.xs
  },
  stripRow: {
    minHeight: 34,
    borderRadius: 12,
    paddingHorizontal: STUDIO_SPACING.lg,
    paddingVertical: 6,
    flexDirection: 'row',
    alignItems: 'center',
    gap: STUDIO_SPACING.sm
  },
  dot: {
    width: 6,
    height: 6,
    borderRadius: 3
  },
  offlineText: {
    flex: 1,
    fontSize: 12,
    fontWeight: '500',
    lineHeight: 16
  },
  summaryText: {
    flex: 1,
    fontSize: 12,
    fontWeight: '500',
    lineHeight: 16
  },
  dismissBtn: {
    width: 28,
    height: 28,
    alignItems: 'center',
    justifyContent: 'center'
  }
});
