import React from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput } from 'react-native';
import { CheckIcon } from '../../../components/MobileIcons';
import type { MobileStrings } from '../../../i18n/mobile-i18n';
import {
  STUDIO_METRICS,
  STUDIO_SPACING,
  type StudioPalette
} from '../../../theme/monochrome-studio';
import { SettingsSectionHeader } from '../SettingsShared';

export interface GlobalMemoryEditorProps {
  draft: string;
  savedFlash: boolean;
  palette: StudioPalette;
  t: MobileStrings;
  onChange: (next: string) => void;
  onSave: () => void;
}

export function GlobalMemoryEditor({
  draft,
  savedFlash,
  palette,
  t,
  onChange,
  onSave
}: GlobalMemoryEditorProps) {
  return (
    <ScrollView
      style={styles.scroll}
      contentContainerStyle={styles.scrollContent}
      keyboardShouldPersistTaps="handled"
      showsVerticalScrollIndicator={false}
    >
      <SettingsSectionHeader
        title={t.globalMemoryLabel}
        palette={palette}
        rightAccessory={
          <Pressable
            onPress={onSave}
            hitSlop={8}
            style={({ pressed }) => [
              styles.topSaveChip,
              {
                backgroundColor: savedFlash
                  ? palette.emeraldSoft
                  : palette.settingsCardBg,
                opacity: pressed ? 0.82 : 1
              }
            ]}
          >
            {savedFlash ? (
              <CheckIcon size={13} color={palette.emerald} />
            ) : null}
            <Text
              maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
              style={[
                styles.topSaveChipText,
                {
                  color: savedFlash ? palette.emerald : palette.inkPrimary
                }
              ]}
            >
              {t.saveMemory}
            </Text>
          </Pressable>
        }
      />

      <TextInput
        value={draft}
        onChangeText={onChange}
        placeholder={t.globalMemoryPlaceholder}
        placeholderTextColor={palette.inkMuted}
        multiline
        textAlignVertical="top"
        style={[
          styles.memoryEditor,
          {
            backgroundColor: palette.settingsCardBg,
            color: palette.inkPrimary,
            fontFamily: STUDIO_METRICS.monoFont
          }
        ]}
      />

      <Pressable
        onPress={onSave}
        style={({ pressed }) => [
          styles.primarySaveBtn,
          {
            backgroundColor: palette.ctaBg,
            opacity: pressed ? 0.86 : 1
          }
        ]}
      >
        {savedFlash ? <CheckIcon size={16} color={palette.ctaFg} /> : null}
        <Text
          maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
          style={[styles.primarySaveText, { color: palette.ctaFg }]}
        >
          {t.saveMemory}
        </Text>
      </Pressable>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  scroll: { flex: 1 },
  scrollContent: {
    paddingHorizontal: STUDIO_SPACING.xl,
    paddingTop: STUDIO_SPACING.lg,
    paddingBottom: STUDIO_SPACING.section,
    gap: STUDIO_SPACING.xl
  },
  topSaveChip: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 36,
    paddingHorizontal: STUDIO_SPACING.lg,
    borderRadius: STUDIO_METRICS.radiusPill,
    gap: STUDIO_SPACING.xs
  },
  topSaveChipText: { fontSize: 12.5, fontWeight: '600' },
  memoryEditor: {
    minHeight: 300,
    borderRadius: 14,
    paddingHorizontal: STUDIO_SPACING.xl,
    paddingVertical: STUDIO_SPACING.xl,
    fontSize: 14,
    lineHeight: 22
  },
  primarySaveBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: Math.max(48, STUDIO_METRICS.platformTouchTarget),
    borderRadius: 14,
    gap: STUDIO_SPACING.md
  },
  primarySaveText: { fontSize: 15, fontWeight: '600' }
});
