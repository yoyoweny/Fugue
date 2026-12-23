import type { PeerHandoffMetadata } from '@fugue/protocol';
import React, { useState } from 'react';
import { LayoutAnimation, Pressable, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import {
  ChevronDownIcon,
  ChevronRightIcon,
  EngineBrandIcon
} from '../../components/MobileIcons';
import { RichMarkdown } from '../../components/RichMarkdown';
import { formatEngineBadgeLabel } from '../../core';
import type { MobileStrings } from '../../i18n/mobile-i18n';
import {
  STUDIO_METRICS,
  STUDIO_SPACING,
  type StudioPalette,
  type StudioTypographyScale
} from '../../theme/monochrome-studio';
import { triggerSelectionHaptic } from '../../utils/native-bridge';

export interface PeerHandoffCardProps {
  handoff: PeerHandoffMetadata;
  sentText?: string;
  replyText?: string;
  defaultExpanded?: boolean;
  palette: StudioPalette;
  typography: StudioTypographyScale;
  t: MobileStrings;
  hapticsEnabled: boolean;
  onOpenPeerAgent?: (peerAgentId: string) => void;
}

/**
 * Single-layer flat cross-agent handoff round-trip card (`§2` — strictly zero nested bordered cards).
 * Supports collapsed `→ Delegated to Name (Engine)` strip + `↗ Open` jump and 200ms inline accordion.
 */
export function PeerHandoffCard({
  handoff,
  sentText,
  replyText,
  defaultExpanded = false,
  palette,
  typography,
  t,
  hapticsEnabled,
  onOpenPeerAgent
}: PeerHandoffCardProps) {
  const [expanded, setExpanded] = useState(defaultExpanded);
  const [sentExpanded, setSentExpanded] = useState(false);
  const { width: viewportWidth } = useWindowDimensions();
  const maxMult = STUDIO_METRICS.maxChromeFontMultiplier;

  const statusColor =
    handoff.status === 'replied'
      ? palette.emerald
      : handoff.status === 'failed'
        ? palette.rose
        : palette.accentTint;
  const statusLabel =
    handoff.status === 'replied'
      ? t.peerHandoffStatusReplied
      : handoff.status === 'failed'
        ? t.peerHandoffStatusFailed
        : t.peerHandoffStatusPending;

  const resolvedSent = sentText?.trim() || handoff.summary?.trim() || '';
  const resolvedReply = replyText?.trim() || (handoff.status === 'replied' ? handoff.summary?.trim() : '') || '';
  const canExpand = Boolean(resolvedSent || resolvedReply);
  const engineLabel = formatEngineBadgeLabel(handoff.peerEngineType);
  const headerTitle =
    viewportWidth < 520
      ? `→ ${handoff.peerDisplayName} (${engineLabel})`
      : t.peerHandoffDelegatedTo(handoff.peerDisplayName, engineLabel);

  const toggleExpand = () => {
    if (!canExpand) return;
    triggerSelectionHaptic(hapticsEnabled);
    LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut);
    setExpanded((v) => !v);
  };

  return (
    <View
      style={[
        styles.card,
        { backgroundColor: palette.elevated, borderColor: palette.hairline }
      ]}
    >
      <View style={styles.headerRow}>
        <Pressable
          onPress={toggleExpand}
          disabled={!canExpand}
          accessibilityRole="button"
          style={styles.headerMainBtn}
        >
          <EngineBrandIcon
            engineType={handoff.peerEngineType}
            size={15}
            color={palette.inkSecondary}
          />
          <Text
            numberOfLines={1}
            maxFontSizeMultiplier={maxMult}
            style={[styles.headerTitle, { color: palette.inkPrimary }]}
          >
            {headerTitle}
          </Text>
          <View style={styles.statusGroup}>
            <View style={[styles.statusDot, { backgroundColor: statusColor }]} />
            <Text
              maxFontSizeMultiplier={maxMult}
              style={[styles.statusText, { color: palette.inkMuted }]}
            >
              {statusLabel}
            </Text>
          </View>
          {canExpand ? (
            expanded ? (
              <ChevronDownIcon size={13} color={palette.inkMuted} />
            ) : (
              <ChevronRightIcon size={13} color={palette.inkMuted} />
            )
          ) : null}
        </Pressable>

        {onOpenPeerAgent ? (
          <Pressable
            onPress={() => {
              triggerSelectionHaptic(hapticsEnabled);
              onOpenPeerAgent(handoff.peerAgentId);
            }}
            hitSlop={8}
            accessibilityRole="button"
            style={({ pressed }) => [styles.openLinkBtn, { opacity: pressed ? 0.65 : 1 }]}
          >
            <Text
              maxFontSizeMultiplier={maxMult}
              style={[styles.openLinkText, { color: palette.accentTint }]}
            >
              {t.peerHandoffOpenLink}
            </Text>
          </Pressable>
        ) : null}
      </View>

      {expanded && canExpand ? (
        <View style={[styles.accordionBody, { borderTopColor: palette.hairline }]}>
          {resolvedSent ? (
            <Pressable
              onPress={() => setSentExpanded((v) => !v)}
              style={styles.sectionBlock}
            >
              <Text maxFontSizeMultiplier={maxMult} style={[styles.sectionLabel, { color: palette.inkMuted }]}>
                {t.peerHandoffSentHeading}
              </Text>
              <Text
                numberOfLines={sentExpanded ? undefined : 3}
                style={[styles.sentBodyText, { color: palette.inkSecondary }]}
              >
                {resolvedSent}
              </Text>
            </Pressable>
          ) : null}

          {resolvedSent && resolvedReply ? (
            <View style={[styles.innerHairline, { backgroundColor: palette.hairline }]} />
          ) : null}

          {resolvedReply ? (
            <View style={styles.sectionBlock}>
              <Text maxFontSizeMultiplier={maxMult} style={[styles.sectionLabel, { color: palette.inkMuted }]}>
                {t.peerHandoffReplyHeading}
              </Text>
              <RichMarkdown
                text={resolvedReply}
                palette={palette}
                typography={typography}
                t={t}
                hapticsEnabled={hapticsEnabled}
              />
            </View>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    borderRadius: 14,
    borderWidth: STUDIO_METRICS.hairlineWidth,
    overflow: 'hidden',
    marginTop: 6
  },
  headerRow: {
    minHeight: 40,
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: STUDIO_SPACING.md + 2,
    paddingVertical: STUDIO_SPACING.sm + 2,
    gap: 8
  },
  headerMainBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7
  },
  headerTitle: {
    flexShrink: 1,
    fontSize: 13,
    fontWeight: '500'
  },
  statusGroup: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4
  },
  statusDot: {
    width: 6,
    height: 6,
    borderRadius: 3
  },
  statusText: {
    fontSize: 11.5,
    fontWeight: '500'
  },
  openLinkBtn: {
    paddingLeft: 4,
    paddingVertical: 2
  },
  openLinkText: {
    fontSize: 12,
    fontWeight: '600'
  },
  accordionBody: {
    borderTopWidth: STUDIO_METRICS.hairlineWidth,
    paddingHorizontal: STUDIO_SPACING.md + 2,
    paddingVertical: STUDIO_SPACING.sm + 2,
    gap: STUDIO_SPACING.sm
  },
  sectionBlock: {
    gap: 3
  },
  sectionLabel: {
    fontSize: 11,
    fontWeight: '600'
  },
  sentBodyText: {
    fontSize: 13,
    lineHeight: 18.5
  },
  innerHairline: {
    height: STUDIO_METRICS.hairlineWidth,
    marginVertical: 2
  }
});
