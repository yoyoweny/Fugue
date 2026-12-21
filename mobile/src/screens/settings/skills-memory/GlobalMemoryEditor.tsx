import React from 'react';
import { Pressable, ScrollView, StyleSheet, Switch, Text, TextInput, View } from 'react-native';
import { CheckIcon } from '../../../components/MobileIcons';
import type { MobileStrings } from '../../../i18n/mobile-i18n';
import {
  STUDIO_METRICS,
  STUDIO_SPACING,
  type StudioPalette
} from '../../../theme/monochrome-studio';
import { SettingsGroupSurface, SettingsSectionHeader } from '../SettingsShared';

export interface GlobalMemoryEditorProps {
  draft: string;
  savedFlash: boolean;
  shareCrossEngineMemory: boolean;
  palette: StudioPalette;
  t: MobileStrings;
  onToggleShareCrossEngineMemory: (next: boolean) => void;
  onChange: (next: string) => void;
  onSave: () => void;
}

export function GlobalMemoryEditor({
  draft,
  savedFlash,
  shareCrossEngineMemory,
  palette,
  t,
  onToggleShareCrossEngineMemory,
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
      <SettingsGroupSurface palette={palette}>
        <View style={styles.switchRow}>
          <View style={styles.switchTextCol}>
            <Text
              maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
              style={[styles.switchTitle, { color: palette.inkPrimary }]}
            >
              {t.settingsShareCrossEngineMemory}
            </Text>
            <Text style={[styles.switchSub, { color: palette.inkMuted }]}>
              {t.settingsShareCrossEngineMemorySub}
            </Text>
          </View>
          <Switch
            value={shareCrossEngineMemory}
            onValueChange={onToggleShareCrossEngineMemory}
            trackColor={{ false: palette.settingsCard, true: palette.ctaBg }}
            thumbColor="#FFFFFF"
          />
        </View>
      </SettingsGroupSurface>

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
  primarySaveText: { fontSize: 15, fontWeight: '600' },
  switchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    minHeight: 54,
    paddingHorizontal: 16,
    paddingVertical: 11,
    gap: 12
  },
  switchTextCol: { flex: 1, minWidth: 0, gap: 2 },
  switchTitle: { fontSize: 15, fontWeight: '500' },
  switchSub: { fontSize: 12.5, lineHeight: 17 }
});
