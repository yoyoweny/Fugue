import React from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import type { MobileStrings } from '../../i18n/mobile-i18n';
import { STUDIO_METRICS, STUDIO_SPACING, type StudioPalette } from '../../theme/monochrome-studio';
import { triggerLightImpactHaptic, triggerSelectionHaptic } from '../../utils/native-bridge';
import { AdaptiveSheetModal } from '../AdaptiveSheetModal';
import { CloseIcon } from '../MobileIcons';
import type { PastedTextSnippet } from './paste-snippet-model';

export interface PastedSnippetPreviewModalProps {
  snippet: PastedTextSnippet | null;
  palette: StudioPalette;
  t: MobileStrings;
  hapticsEnabled: boolean;
  onClose: () => void;
  onExpandInline: (snippet: PastedTextSnippet) => void;
  onRemove: (snippetId: string) => void;
}

export function PastedSnippetPreviewModal({
  snippet,
  palette,
  t,
  hapticsEnabled,
  onClose,
  onExpandInline,
  onRemove
}: PastedSnippetPreviewModalProps) {
  if (!snippet) return null;
  const maxMult = STUDIO_METRICS.maxChromeFontMultiplier;

  return (
    <AdaptiveSheetModal
      visible={Boolean(snippet)}
      onClose={onClose}
      palette={palette}
      dialogKind="plus"
      showGrabberOnPhone={true}
    >
      <View style={styles.container}>
        <View style={[styles.header, { borderBottomColor: palette.hairline }]}>
          <View style={styles.headerMetaCol}>
            <Text
              maxFontSizeMultiplier={maxMult}
              style={[styles.title, { color: palette.inkPrimary }]}
            >
              {t.pastedSnippetModalTitle}
            </Text>
            <Text
              maxFontSizeMultiplier={maxMult}
              style={[styles.subtitle, { color: palette.inkMuted }]}
            >
              {t.pastedSnippetMeta(snippet.lineCount, snippet.charCount)}
            </Text>
          </View>
          <Pressable
            onPress={() => {
              triggerSelectionHaptic(hapticsEnabled);
              onClose();
            }}
            hitSlop={8}
            accessibilityRole="button"
            style={styles.closeBtn}
          >
            <CloseIcon size={18} color={palette.inkSecondary} />
          </Pressable>
        </View>

        <ScrollView style={styles.scrollArea} contentContainerStyle={styles.scrollContent}>
          <Text
            selectable
            style={[
              styles.codeText,
              { color: palette.inkPrimary, fontFamily: STUDIO_METRICS.monoFont }
            ]}
          >
            {snippet.text}
          </Text>
        </ScrollView>

        <View style={[styles.footer, { borderTopColor: palette.hairline }]}>
          <Pressable
            onPress={() => {
              triggerSelectionHaptic(hapticsEnabled);
              onRemove(snippet.id);
              onClose();
            }}
            hitSlop={6}
            accessibilityRole="button"
            style={({ pressed }) => [
              styles.secondaryBtn,
              { backgroundColor: pressed ? palette.pressed : palette.field }
            ]}
          >
            <Text maxFontSizeMultiplier={maxMult} style={[styles.secondaryText, { color: palette.rose }]}>
              {t.pastedSnippetRemove}
            </Text>
          </Pressable>

          <Pressable
            onPress={() => {
              triggerLightImpactHaptic(hapticsEnabled);
              onExpandInline(snippet);
              onClose();
            }}
            hitSlop={6}
            accessibilityRole="button"
            style={({ pressed }) => [
              styles.primaryBtn,
              { backgroundColor: palette.ctaBg, opacity: pressed ? 0.85 : 1 }
            ]}
          >
            <Text maxFontSizeMultiplier={maxMult} style={[styles.primaryText, { color: palette.ctaFg }]}>
              {t.pastedSnippetExpandInline}
            </Text>
          </Pressable>
        </View>
      </View>
    </AdaptiveSheetModal>
  );
}

const styles = StyleSheet.create({
  container: { maxHeight: 460 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: STUDIO_SPACING.xl,
    paddingVertical: STUDIO_SPACING.lg,
    borderBottomWidth: STUDIO_METRICS.hairlineWidth
  },
  headerMetaCol: { flex: 1, gap: 2, marginRight: 12 },
  title: { fontSize: 16, fontWeight: '600' },
  subtitle: { fontSize: 12.5 },
  closeBtn: {
    width: 32,
    height: 32,
    alignItems: 'center',
    justifyContent: 'center'
  },
  scrollArea: { maxHeight: 310 },
  scrollContent: {
    paddingHorizontal: STUDIO_SPACING.xl,
    paddingVertical: STUDIO_SPACING.lg
  },
  codeText: {
    fontSize: 12.5,
    lineHeight: 18.5
  },
  footer: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'flex-end',
    gap: STUDIO_SPACING.md,
    paddingHorizontal: STUDIO_SPACING.xl,
    paddingVertical: STUDIO_SPACING.lg,
    borderTopWidth: STUDIO_METRICS.hairlineWidth
  },
  secondaryBtn: {
    height: 36,
    paddingHorizontal: STUDIO_SPACING.lg,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center'
  },
  secondaryText: { fontSize: 13.5, fontWeight: '600' },
  primaryBtn: {
    height: 36,
    paddingHorizontal: STUDIO_SPACING.lg,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center'
  },
  primaryText: { fontSize: 13.5, fontWeight: '600' }
});
