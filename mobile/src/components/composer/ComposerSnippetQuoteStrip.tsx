import React from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import type { MobileStrings } from '../../i18n/mobile-i18n';
import { STUDIO_METRICS, STUDIO_SPACING, type StudioPalette } from '../../theme/monochrome-studio';
import { triggerSelectionHaptic } from '../../utils/native-bridge';
import { CloseIcon, FileDocIcon } from '../MobileIcons';
import type { PastedTextSnippet, QuotedMessageContext } from './paste-snippet-model';

export interface ComposerSnippetQuoteStripProps {
  pastedSnippets: readonly PastedTextSnippet[];
  activeQuote?: QuotedMessageContext | null;
  palette: StudioPalette;
  t: MobileStrings;
  hapticsEnabled: boolean;
  onPressSnippet: (snippet: PastedTextSnippet) => void;
  onRemoveSnippet: (snippetId: string) => void;
  onClearQuote?: () => void;
}

export function ComposerSnippetQuoteStrip({
  pastedSnippets,
  activeQuote,
  palette,
  t,
  hapticsEnabled,
  onPressSnippet,
  onRemoveSnippet,
  onClearQuote
}: ComposerSnippetQuoteStripProps) {
  if (pastedSnippets.length === 0 && !activeQuote) return null;
  const maxMult = STUDIO_METRICS.maxChromeFontMultiplier;

  return (
    <View style={styles.wrap}>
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
  }
});
