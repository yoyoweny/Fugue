import React, { useEffect, useMemo, useState } from 'react';
import {
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View
} from 'react-native';
import {
  CheckIcon,
  CloseIcon,
  FileDocIcon,
  PlusIcon,
  SearchIcon
} from '../../components/MobileIcons';
import type { SyncedSkillEntry } from '../../core';
import { STUDIO_METRICS, STUDIO_SPACING } from '../../theme/monochrome-studio';
import {
  triggerSelectionHaptic,
  triggerSuccessHaptic
} from '../../utils/native-bridge';
import {
  SettingsGroupSurface,
  SettingsHairline,
  SettingsSectionHeader,
  SettingsSegmentedControl,
  type SettingsSubScreenCommonProps
} from './SettingsShared';

type SkillsMemorySegment = 'skills' | 'memory';

interface SkillDraftState {
  id?: string;
  slug?: string;
  name: string;
  description: string;
  enabled: boolean;
  content: string;
}

export function SkillsMemoryScreen({
  store,
  snapshot,
  palette,
  t,
  locale
}: SettingsSubScreenCommonProps) {
  const [segment, setSegment] = useState<SkillsMemorySegment>('skills');
  const [searchQuery, setSearchQuery] = useState('');
  const [skillEditor, setSkillEditor] = useState<SkillDraftState | null>(null);
  const [skillSavedFlash, setSkillSavedFlash] = useState(false);

  const [memoryDraft, setMemoryDraft] = useState(snapshot.globalMemory);
  const [memoryDirty, setMemoryDirty] = useState(false);
  const [memorySavedFlash, setMemorySavedFlash] = useState(false);

  useEffect(() => {
    if (!memoryDirty) {
      setMemoryDraft(snapshot.globalMemory);
    }
  }, [memoryDirty, snapshot.globalMemory]);

  const filteredSkills = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) {
      return snapshot.globalSkills;
    }
    return snapshot.globalSkills.filter(
      (sk) =>
        sk.name.toLowerCase().includes(q) ||
        sk.slug.toLowerCase().includes(q) ||
        sk.description.toLowerCase().includes(q)
    );
  }, [searchQuery, snapshot.globalSkills]);

  const handleOpenNewSkill = () => {
    triggerSelectionHaptic(snapshot.hapticsEnabled);
    setSkillSavedFlash(false);
    setSkillEditor({
      name: '',
      description: '',
      enabled: true,
      content: '# Skill Instructions\n\n'
    });
  };

  const handleOpenExistingSkill = (sk: SyncedSkillEntry) => {
    triggerSelectionHaptic(snapshot.hapticsEnabled);
    setSkillSavedFlash(false);
    setSkillEditor({
      id: sk.id,
      slug: sk.slug,
      name: sk.name,
      description: sk.description,
      enabled: sk.enabled,
      content: sk.content
    });
  };

  const handleSaveSkillDraft = () => {
    if (!skillEditor || !skillEditor.name.trim()) {
      return;
    }
    store.upsertGlobalSkill({
      ...(skillEditor.id ? { id: skillEditor.id } : {}),
      ...(skillEditor.slug ? { slug: skillEditor.slug } : {}),
      name: skillEditor.name.trim(),
      description: skillEditor.description.trim(),
      enabled: skillEditor.enabled,
      content: skillEditor.content
    });
    triggerSuccessHaptic(snapshot.hapticsEnabled);
    setSkillSavedFlash(true);
    setTimeout(() => {
      setSkillSavedFlash(false);
      setSkillEditor(null);
    }, 600);
  };

  const handleSaveGlobalMemory = () => {
    store.updateGlobalMemory(memoryDraft);
    setMemoryDirty(false);
    setMemorySavedFlash(true);
    triggerSuccessHaptic(snapshot.hapticsEnabled);
    setTimeout(() => setMemorySavedFlash(false), 1800);
  };

  const canSaveSkill = Boolean(skillEditor?.name.trim());

  return (
    <KeyboardAvoidingView
      style={styles.flexOne}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
      <View style={styles.topSegmentWrap}>
        <SettingsSegmentedControl<SkillsMemorySegment>
          options={[
            { id: 'skills', label: t.skillsSegmentTitle },
            { id: 'memory', label: t.memorySegmentTitle }
          ]}
          value={segment}
          palette={palette}
          onChange={(next) => {
            triggerSelectionHaptic(snapshot.hapticsEnabled);
            setSegment(next);
          }}
        />
      </View>

      {segment === 'skills' ? (
        <ScrollView
          style={styles.scroll}
          contentContainerStyle={styles.scrollContent}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
        >
          {skillEditor ? (
            /* Flat SKILL.md Inspector & Creator */
            <View style={styles.editorBlock}>
              <View style={styles.editorHeaderRow}>
                <Text
                  style={[styles.editorHeading, { color: palette.inkPrimary }]}
                >
                  {skillEditor.id ? `${skillEditor.slug}/SKILL.md` : 'SKILL.md'}
                </Text>
                <Pressable
                  onPress={() => setSkillEditor(null)}
                  hitSlop={8}
                  style={styles.cancelLinkBtn}
                >
                  <Text
                    style={[
                      styles.cancelLinkText,
                      { color: palette.inkSecondary }
                    ]}
                  >
                    {t.cancel}
                  </Text>
                </Pressable>
              </View>

              <TextInput
                value={skillEditor.name}
                onChangeText={(name) =>
                  setSkillEditor((prev) => (prev ? { ...prev, name } : null))
                }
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
                value={skillEditor.description}
                onChangeText={(description) =>
                  setSkillEditor((prev) =>
                    prev ? { ...prev, description } : null
                  )
                }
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
                value={skillEditor.content}
                onChangeText={(content) =>
                  setSkillEditor((prev) => (prev ? { ...prev, content } : null))
                }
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
                disabled={!canSaveSkill}
                onPress={handleSaveSkillDraft}
                style={({ pressed }) => [
                  styles.primarySaveBtn,
                  {
                    backgroundColor: canSaveSkill
                      ? palette.ctaBg
                      : palette.field,
                    opacity: canSaveSkill && pressed ? 0.86 : 1
                  }
                ]}
              >
                {skillSavedFlash && canSaveSkill ? (
                  <CheckIcon size={16} color={palette.ctaFg} />
                ) : null}
                <Text
                  maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                  style={[
                    styles.primarySaveText,
                    {
                      color: canSaveSkill ? palette.ctaFg : palette.inkMuted
                    }
                  ]}
                >
                  {t.saveKey}
                </Text>
              </Pressable>
            </View>
          ) : (
            <>
              {/* Search Filter + Create New SKILL.md Button */}
              <View style={styles.searchToolbar}>
                <View
                  style={[
                    styles.searchBar,
                    { backgroundColor: palette.settingsCardBg }
                  ]}
                >
                  <SearchIcon size={16} color={palette.inkMuted} />
                  <TextInput
                    value={searchQuery}
                    onChangeText={setSearchQuery}
                    placeholder={t.skillsSearchPlaceholder}
                    placeholderTextColor={palette.inkMuted}
                    autoCapitalize="none"
                    autoCorrect={false}
                    style={[
                      styles.searchInput,
                      { color: palette.inkPrimary }
                    ]}
                  />
                  {searchQuery.length > 0 ? (
                    <Pressable
                      onPress={() => setSearchQuery('')}
                      hitSlop={8}
                      style={styles.clearQueryBtn}
                    >
                      <CloseIcon size={15} color={palette.inkMuted} />
                    </Pressable>
                  ) : null}
                </View>

                <Pressable
                  onPress={handleOpenNewSkill}
                  style={({ pressed }) => [
                    styles.createSkillBtn,
                    {
                      backgroundColor: palette.settingsCardBg,
                      opacity: pressed ? 0.8 : 1
                    }
                  ]}
                  accessibilityLabel={
                    locale === 'zh-CN' ? '新建技能' : 'New skill'
                  }
                >
                  <PlusIcon size={18} color={palette.inkPrimary} />
                </Pressable>
              </View>

              {filteredSkills.length === 0 ? (
                <View style={styles.emptySkillsBlock}>
                  <FileDocIcon size={24} color={palette.inkMuted} />
                  <Text
                    style={[styles.emptySkillsText, { color: palette.inkMuted }]}
                  >
                    {t.skillsEmptyState}
                  </Text>
                  <Pressable
                    onPress={handleOpenNewSkill}
                    style={({ pressed }) => [
                      styles.createEmptyCta,
                      {
                        backgroundColor: palette.settingsCardBg,
                        opacity: pressed ? 0.82 : 1
                      }
                    ]}
                  >
                    <PlusIcon size={15} color={palette.inkPrimary} />
                    <Text
                      style={[
                        styles.createEmptyCtaText,
                        { color: palette.inkPrimary }
                      ]}
                    >
                      {locale === 'zh-CN' ? '新建技能' : 'New Skill'}
                    </Text>
                  </Pressable>
                </View>
              ) : (
                <SettingsGroupSurface palette={palette}>
                  {filteredSkills.map((sk, idx) => (
                    <React.Fragment key={sk.id}>
                      {idx > 0 ? (
                        <SettingsHairline palette={palette} insetLeft={16} />
                      ) : null}
                      <View style={styles.skillRow}>
                        <Pressable
                          onPress={() => handleOpenExistingSkill(sk)}
                          style={({ pressed }) => [
                            styles.skillTapCol,
                            { opacity: pressed ? 0.75 : 1 }
                          ]}
                        >
                          <Text
                            numberOfLines={1}
                            style={[
                              styles.skillTitle,
                              { color: palette.inkPrimary }
                            ]}
                          >
                            {sk.name}
                          </Text>
                          <Text
                            numberOfLines={2}
                            style={[
                              styles.skillSubtitle,
                              { color: palette.inkMuted }
                            ]}
                          >
                            {sk.description || `${sk.slug}/SKILL.md`}
                          </Text>
                        </Pressable>

                        <Switch
                          value={sk.enabled}
                          onValueChange={(nextEnabled) => {
                            triggerSelectionHaptic(snapshot.hapticsEnabled);
                            store.toggleGlobalSkill(sk.id, nextEnabled);
                          }}
                          trackColor={{
                            false: palette.field,
                            true: palette.accentTint
                          }}
                        />
                      </View>
                    </React.Fragment>
                  ))}
                </SettingsGroupSurface>
              )}
            </>
          )}
        </ScrollView>
      ) : (
        /* Segment 2: Distraction-Free MEMORY.md Editor */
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
                onPress={handleSaveGlobalMemory}
                hitSlop={8}
                style={({ pressed }) => [
                  styles.topSaveChip,
                  {
                    backgroundColor: memorySavedFlash
                      ? palette.emeraldSoft
                      : palette.settingsCardBg,
                    opacity: pressed ? 0.82 : 1
                  }
                ]}
              >
                {memorySavedFlash ? (
                  <CheckIcon size={13} color={palette.emerald} />
                ) : null}
                <Text
                  maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                  style={[
                    styles.topSaveChipText,
                    {
                      color: memorySavedFlash
                        ? palette.emerald
                        : palette.inkPrimary
                    }
                  ]}
                >
                  {t.saveMemory}
                </Text>
              </Pressable>
            }
          />

          <TextInput
            value={memoryDraft}
            onChangeText={(txt) => {
              setMemoryDraft(txt);
              setMemoryDirty(true);
              setMemorySavedFlash(false);
            }}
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
            onPress={handleSaveGlobalMemory}
            style={({ pressed }) => [
              styles.primarySaveBtn,
              {
                backgroundColor: palette.ctaBg,
                opacity: pressed ? 0.86 : 1
              }
            ]}
          >
            {memorySavedFlash ? (
              <CheckIcon size={16} color={palette.ctaFg} />
            ) : null}
            <Text
              maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
              style={[styles.primarySaveText, { color: palette.ctaFg }]}
            >
              {t.saveMemory}
            </Text>
          </Pressable>
        </ScrollView>
      )}
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  flexOne: {
    flex: 1
  },
  topSegmentWrap: {
    paddingHorizontal: STUDIO_SPACING.xl,
    paddingTop: STUDIO_SPACING.lg,
    paddingBottom: STUDIO_SPACING.xs
  },
  scroll: {
    flex: 1
  },
  scrollContent: {
    paddingHorizontal: STUDIO_SPACING.xl,
    paddingTop: STUDIO_SPACING.lg,
    paddingBottom: STUDIO_SPACING.section,
    gap: STUDIO_SPACING.xl
  },
  searchToolbar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: STUDIO_SPACING.md
  },
  searchBar: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: Math.max(46, STUDIO_METRICS.platformTouchTarget),
    borderRadius: 14,
    paddingHorizontal: STUDIO_SPACING.lg,
    gap: STUDIO_SPACING.md
  },
  searchInput: {
    flex: 1,
    fontSize: 14.5,
    paddingVertical: STUDIO_SPACING.md
  },
  clearQueryBtn: {
    width: 28,
    height: 28,
    alignItems: 'center',
    justifyContent: 'center'
  },
  createSkillBtn: {
    width: Math.max(46, STUDIO_METRICS.platformTouchTarget),
    height: Math.max(46, STUDIO_METRICS.platformTouchTarget),
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center'
  },
  skillRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    minHeight: 54,
    paddingHorizontal: 16,
    paddingVertical: STUDIO_SPACING.lg,
    gap: STUDIO_SPACING.lg
  },
  skillTapCol: {
    flex: 1,
    minWidth: 0,
    gap: 2
  },
  skillTitle: {
    fontSize: 15,
    fontWeight: '600'
  },
  skillSubtitle: {
    fontSize: 12.5,
    lineHeight: 17
  },
  emptySkillsBlock: {
    alignItems: 'center',
    paddingVertical: STUDIO_SPACING.section,
    gap: STUDIO_SPACING.lg
  },
  emptySkillsText: {
    fontSize: 14,
    textAlign: 'center'
  },
  createEmptyCta: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: STUDIO_METRICS.platformTouchTarget,
    paddingHorizontal: STUDIO_SPACING.xl,
    borderRadius: 14,
    gap: STUDIO_SPACING.md
  },
  createEmptyCtaText: {
    fontSize: 14,
    fontWeight: '600'
  },
  editorBlock: {
    gap: STUDIO_SPACING.lg
  },
  editorHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    minHeight: 36
  },
  editorHeading: {
    fontSize: 15,
    fontWeight: '600'
  },
  cancelLinkBtn: {
    minHeight: 36,
    justifyContent: 'center',
    paddingHorizontal: STUDIO_SPACING.md
  },
  cancelLinkText: {
    fontSize: 14,
    fontWeight: '500'
  },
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
  topSaveChip: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 32,
    paddingHorizontal: STUDIO_SPACING.lg,
    borderRadius: STUDIO_METRICS.radiusPill,
    gap: STUDIO_SPACING.xs
  },
  topSaveChipText: {
    fontSize: 12.5,
    fontWeight: '600'
  },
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
  primarySaveText: {
    fontSize: 15,
    fontWeight: '600'
  }
});
