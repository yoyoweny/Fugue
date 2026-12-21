import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import type { MobileStrings } from '../../i18n/mobile-i18n';
import { STUDIO_METRICS, STUDIO_SPACING, type StudioPalette } from '../../theme/monochrome-studio';
import { triggerSelectionHaptic } from '../../utils/native-bridge';
import { CloseIcon, SparkleEngineIcon } from '../MobileIcons';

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
function formatCompactHandoffPillText(raw: string): string {
  return raw
    .replace(/（完整记录保留）\s*$/, '')
    .replace(/\s*\(full history kept\)\s*$/i, '')
    .trim();
}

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
        <View
          accessibilityLabel={summaryHandoffNotice.text}
          style={[
            styles.handoffPill,
            !palette.isDark ? STUDIO_METRICS.cardShadowLight : null,
            {
              backgroundColor: palette.elevated,
              borderColor: palette.hairline,
              borderTopColor: palette.specularTopEdge
            }
          ]}
        >
          <SparkleEngineIcon size={11} color={palette.accentTint} />
          <Text
            numberOfLines={1}
            ellipsizeMode="tail"
            maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
            style={[styles.summaryText, { color: palette.inkSecondary }]}
          >
            {formatCompactHandoffPillText(summaryHandoffNotice.text)}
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
              <CloseIcon size={12} color={palette.inkMuted} />
            </Pressable>
          ) : null}
        </View>
      ) : null}

      {offlinePocketBannerText ? (
        <View
          style={[
            styles.offlinePill,
            {
              backgroundColor: palette.amberSoft,
              borderColor: palette.hairline
            }
          ]}
        >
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
    marginTop: STUDIO_SPACING.xs,
    marginBottom: STUDIO_SPACING.sm,
    alignItems: 'center',
    gap: STUDIO_SPACING.xs
  },
  handoffPill: {
    height: 28,
    maxWidth: '92%',
    borderRadius: STUDIO_METRICS.radiusPill,
    borderWidth: STUDIO_METRICS.hairlineWidth,
    paddingLeft: 12,
    paddingRight: 8,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6
  },
  offlinePill: {
    minHeight: 28,
    maxWidth: '94%',
    borderRadius: 14,
    borderWidth: STUDIO_METRICS.hairlineWidth,
    paddingHorizontal: 12,
    paddingVertical: 4,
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
    flexShrink: 1,
    fontSize: 11.5,
    fontWeight: '500',
    lineHeight: 16
  },
  summaryText: {
    flexShrink: 1,
    fontSize: 11.5,
    fontWeight: '500'
  },
  dismissBtn: {
    width: 22,
    height: 22,
    alignItems: 'center',
    justifyContent: 'center'
  }
});
