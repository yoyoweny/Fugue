import React from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import type { MobileStrings } from '../../i18n/mobile-i18n';
import { STUDIO_METRICS, STUDIO_SPACING, type StudioPalette } from '../../theme/monochrome-studio';
import { triggerSelectionHaptic } from '../../utils/native-bridge';
import { CloseIcon, EngineBrandIcon, FileDocIcon } from '../MobileIcons';
import type { PastedTextSnippet, QuotedMessageContext } from './paste-snippet-model';
import type { ReferencedPeerChip } from './peer-mention-model';

export interface ComposerSnippetQuoteStripProps {
  pastedSnippets: readonly PastedTextSnippet[];
  activeQuote?: QuotedMessageContext | null;
  peerChips?: readonly ReferencedPeerChip[];
  highlightedPeerId?: string | null;
  readOnlyNoticeVisible?: boolean;
  palette: StudioPalette;
  t: MobileStrings;
  hapticsEnabled: boolean;
  onPressSnippet: (snippet: PastedTextSnippet) => void;
  onRemoveSnippet: (snippetId: string) => void;
  onClearQuote?: () => void;
  onPressPeerChip?: (chip: ReferencedPeerChip) => void;
  onRemovePeerChip?: (agentId: string) => void;
  onDismissReadOnlyNotice?: () => void;
}

export function ComposerSnippetQuoteStrip({
  pastedSnippets,
  activeQuote,
  peerChips = [],
  highlightedPeerId,
  readOnlyNoticeVisible = false,
  palette,
  t,
  hapticsEnabled,
  onPressSnippet,
  onRemoveSnippet,
  onClearQuote,
  onPressPeerChip,
  onRemovePeerChip,
  onDismissReadOnlyNotice
}: ComposerSnippetQuoteStripProps) {
  if (pastedSnippets.length === 0 && !activeQuote && peerChips.length === 0) return null;
  const maxMult = STUDIO_METRICS.maxChromeFontMultiplier;

  return (
    <View style={styles.wrap}>
      {peerChips.length > 0 ? (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={styles.snippetRow}
        >
          {peerChips.map((chip) => {
            const isHighlighted = highlightedPeerId === chip.agentId;
            return (
              <View
                key={chip.agentId}
                style={[
                  styles.peerChip,
                  {
                    backgroundColor: chip.readOnly ? palette.field : palette.accentSoft,
                    borderColor: isHighlighted
                      ? palette.accentTint
                      : chip.readOnly
                        ? palette.hairline
                        : palette.accentTint
                  }
                ]}
              >
                <Pressable
                  onPress={() => {
                    triggerSelectionHaptic(hapticsEnabled);
                    onPressPeerChip?.(chip);
                  }}
                  hitSlop={4}
                  accessibilityRole="button"
                  style={styles.snippetMainBtn}
                >
                  <EngineBrandIcon
                    engineType={chip.engineType}
                    size={13}
                    color={chip.readOnly ? palette.inkSecondary : palette.accentTint}
                  />
                  <Text
                    numberOfLines={1}
                    maxFontSizeMultiplier={maxMult}
                    style={[
                      styles.snippetText,
                      { color: chip.readOnly ? palette.inkPrimary : palette.accentTint }
                    ]}
                  >
                    @{chip.displayName}
                  </Text>
                  {chip.readOnly ? (
                    <Text
                      numberOfLines={1}
                      maxFontSizeMultiplier={maxMult}
                      style={[styles.readOnlySuffix, { color: palette.inkSecondary }]}
                    >
                      {t.peerMentionReadOnlySuffix}
                    </Text>
                  ) : null}
                </Pressable>
                {onRemovePeerChip ? (
                  <Pressable
                    onPress={() => {
                      triggerSelectionHaptic(hapticsEnabled);
                      onRemovePeerChip(chip.agentId);
                    }}
                    hitSlop={6}
                    accessibilityRole="button"
                  >
                    <CloseIcon size={12} color={palette.inkMuted} />
                  </Pressable>
                ) : null}
              </View>
            );
          })}
        </ScrollView>
      ) : null}

      {readOnlyNoticeVisible ? (
        <Pressable
          onPress={() => {
            triggerSelectionHaptic(hapticsEnabled);
            onDismissReadOnlyNotice?.();
          }}
          style={[styles.readOnlyNotice, { backgroundColor: palette.field, borderColor: palette.hairline }]}
        >
          <Text maxFontSizeMultiplier={maxMult} style={[styles.readOnlyNoticeText, { color: palette.inkSecondary }]}>
            {t.peerMentionReadOnlyNotice}
          </Text>
        </Pressable>
      ) : null}
      {activeQuote ? (
        <View
          style={[
            styles.quoteChip,
            { backgroundColor: palette.field, borderColor: palette.hairline }
          ]}
        >
          <View style={[styles.quoteAccentBar, { backgroundColor: palette.accentTint }]} />
          <Text
            numberOfLines={1}
            maxFontSizeMultiplier={maxMult}
            style={[styles.quoteText, { color: palette.inkSecondary }]}
          >
            “{activeQuote.preview}”
          </Text>
          {onClearQuote ? (
            <Pressable
              onPress={() => {
                triggerSelectionHaptic(hapticsEnabled);
                onClearQuote();
              }}
              hitSlop={6}
              accessibilityRole="button"
              style={styles.closeBtn}
            >
              <CloseIcon size={13} color={palette.inkMuted} />
            </Pressable>
          ) : null}
        </View>
      ) : null}

      {pastedSnippets.length > 0 ? (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={styles.snippetRow}
        >
          {pastedSnippets.map((snippet) => (
            <View
              key={snippet.id}
              style={[
                styles.snippetChip,
                { backgroundColor: palette.field, borderColor: palette.hairline }
              ]}
            >
              <Pressable
                onPress={() => {
                  triggerSelectionHaptic(hapticsEnabled);
                  onPressSnippet(snippet);
                }}
                hitSlop={4}
                accessibilityRole="button"
                style={styles.snippetMainBtn}
              >
                <FileDocIcon size={13} color={palette.inkSecondary} />
                <Text
                  numberOfLines={1}
                  maxFontSizeMultiplier={maxMult}
                  style={[styles.snippetText, { color: palette.inkPrimary }]}
                >
                  {t.pastedSnippetChip(snippet.lineCount)}
                </Text>
              </Pressable>
              <Pressable
                onPress={() => {
                  triggerSelectionHaptic(hapticsEnabled);
                  onRemoveSnippet(snippet.id);
                }}
                hitSlop={6}
                accessibilityRole="button"
              >
                <CloseIcon size={12} color={palette.inkMuted} />
              </Pressable>
            </View>
          ))}
        </ScrollView>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    paddingHorizontal: STUDIO_SPACING.md,
    paddingTop: STUDIO_SPACING.sm,
    paddingBottom: 2,
    gap: STUDIO_SPACING.xs
  },
  quoteChip: {
    flexDirection: 'row',
    alignItems: 'center',
    borderRadius: 10,
    borderWidth: STUDIO_METRICS.hairlineWidth,
    paddingVertical: 5,
    paddingHorizontal: STUDIO_SPACING.sm,
    gap: STUDIO_SPACING.sm
  },
  quoteAccentBar: {
    width: 2.5,
    height: 14,
    borderRadius: 2
  },
  quoteText: {
    flex: 1,
    fontSize: 12.5,
    fontWeight: '500'
  },
  closeBtn: {
    padding: 2
  },
  snippetRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: STUDIO_SPACING.xs
  },
  snippetChip: {
    flexDirection: 'row',
    alignItems: 'center',
    height: 28,
    borderRadius: 8,
    borderWidth: STUDIO_METRICS.hairlineWidth,
    paddingHorizontal: STUDIO_SPACING.sm,
    gap: 6,
    maxWidth: 220
  },
  snippetMainBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    flexShrink: 1
  },
  snippetText: {
    fontSize: 12,
    fontWeight: '500',
    flexShrink: 1
  },
  peerChip: {
    flexDirection: 'row',
    alignItems: 'center',
    height: 28,
    borderRadius: 999,
    borderWidth: STUDIO_METRICS.hairlineWidth,
    paddingHorizontal: STUDIO_SPACING.sm + 2,
    gap: 6,
    maxWidth: 260
  },
  readOnlySuffix: {
    fontSize: 10.5,
    fontWeight: '500'
  },
  readOnlyNotice: {
    borderRadius: 8,
    borderWidth: STUDIO_METRICS.hairlineWidth,
    paddingHorizontal: STUDIO_SPACING.sm,
    paddingVertical: 6
  },
  readOnlyNoticeText: {
    fontSize: 11.5,
    lineHeight: 16
  }
});
