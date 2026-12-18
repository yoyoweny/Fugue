import React from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { CheckIcon } from '../../../components/MobileIcons';
import type { MobileStrings, ResolvedMobileLocale } from '../../../i18n/mobile-i18n';
import {
  STUDIO_METRICS,
  STUDIO_SPACING,
  type StudioPalette
} from '../../../theme/monochrome-studio';

export interface SkillDraftState {
  id?: string;
  slug?: string;
  name: string;
  description: string;
  enabled: boolean;
  content: string;
}

export interface SkillDraftEditorProps {
  draft: SkillDraftState;
  savedFlash: boolean;
  palette: StudioPalette;
  t: MobileStrings;
  locale: ResolvedMobileLocale;
  onChange: (next: SkillDraftState) => void;
  onCancel: () => void;
  onSave: () => void;
}

export function SkillDraftEditor({
  draft,
  savedFlash,
  palette,
  t,
  locale,
  onChange,
  onCancel,
  onSave
}: SkillDraftEditorProps) {
  const canSave = Boolean(draft.name.trim());

  return (
    <View style={styles.editorBlock}>
      <View style={styles.editorHeaderRow}>
        <Text style={[styles.editorHeading, { color: palette.inkPrimary }]}>
          {draft.id ? `${draft.slug}/SKILL.md` : 'SKILL.md'}
        </Text>
        <Pressable
          onPress={onCancel}
          hitSlop={8}
          style={styles.cancelLinkBtn}
        >
          <Text style={[styles.cancelLinkText, { color: palette.inkSecondary }]}>
            {t.cancel}
          </Text>
        </Pressable>
      </View>

      <TextInput
        value={draft.name}
        onChangeText={(name) => onChange({ ...draft, name })}
        placeholder={
          locale === 'zh-CN' ? '技能名称（必填）' : 'Skill name (required)'
        }
        placeholderTextColor={palette.inkMuted}
        autoCapitalize="none"
        style={[
          styles.singleLineInput,
          {
            backgroundColor: palette.settingsCardBg,
            color: palette.inkPrimary
          }
        ]}
      />

      <TextInput
        value={draft.description}
        onChangeText={(description) => onChange({ ...draft, description })}
        placeholder={
          locale === 'zh-CN'
            ? '一句话描述用途（可选）'
            : 'Brief summary (optional)'
        }
        placeholderTextColor={palette.inkMuted}
        style={[
          styles.singleLineInput,
          {
            backgroundColor: palette.settingsCardBg,
            color: palette.inkPrimary
          }
        ]}
      />

      <TextInput
        value={draft.content}
        onChangeText={(content) => onChange({ ...draft, content })}
        placeholder="# SKILL.md"
        placeholderTextColor={palette.inkMuted}
        multiline
        textAlignVertical="top"
        style={[
          styles.markdownEditorInput,
          {
            backgroundColor: palette.settingsCardBg,
            color: palette.inkPrimary,
            fontFamily: STUDIO_METRICS.monoFont
          }
        ]}
      />

      <Pressable
        disabled={!canSave}
        onPress={onSave}
        style={({ pressed }) => [
          styles.primarySaveBtn,
          {
            backgroundColor: canSave ? palette.ctaBg : palette.field,
            opacity: canSave && pressed ? 0.86 : 1
          }
        ]}
      >
        {savedFlash && canSave ? (
          <CheckIcon size={16} color={palette.ctaFg} />
        ) : null}
        <Text
          maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
          style={[
            styles.primarySaveText,
            { color: canSave ? palette.ctaFg : palette.inkMuted }
          ]}
        >
          {t.saveKey}
        </Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  editorBlock: { gap: STUDIO_SPACING.lg },
  editorHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    minHeight: STUDIO_METRICS.platformTouchTarget
  },
  editorHeading: { fontSize: 15, fontWeight: '600' },
  cancelLinkBtn: {
    minHeight: STUDIO_METRICS.platformTouchTarget,
    justifyContent: 'center',
    paddingHorizontal: STUDIO_SPACING.md
  },
  cancelLinkText: { fontSize: 14, fontWeight: '500' },
  singleLineInput: {
    minHeight: Math.max(46, STUDIO_METRICS.platformTouchTarget),
    borderRadius: 14,
    paddingHorizontal: STUDIO_SPACING.lg,
    fontSize: 14.5
  },
  markdownEditorInput: {
    minHeight: 240,
    borderRadius: 14,
    paddingHorizontal: STUDIO_SPACING.xl,
    paddingVertical: STUDIO_SPACING.lg,
    fontSize: 13.5,
    lineHeight: 21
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
