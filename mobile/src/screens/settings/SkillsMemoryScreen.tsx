import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  KeyboardAvoidingView,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View
} from 'react-native';
import {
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
  SettingsSegmentedControl,
  type SettingsSubScreenCommonProps
} from './SettingsShared';
import { GlobalMemoryEditor } from './skills-memory/GlobalMemoryEditor';
import {
  SkillDraftEditor,
  type SkillDraftState
} from './skills-memory/SkillDraftEditor';

type SkillsMemorySegment = 'skills' | 'memory';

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

  const skillTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const memoryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (skillTimerRef.current) clearTimeout(skillTimerRef.current);
      if (memoryTimerRef.current) clearTimeout(memoryTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (!memoryDirty) {
      setMemoryDraft(snapshot.globalMemory);
    }
  }, [memoryDirty, snapshot.globalMemory]);

  const filteredSkills = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return snapshot.globalSkills;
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
    if (!skillEditor || !skillEditor.name.trim()) return;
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
    if (skillTimerRef.current) clearTimeout(skillTimerRef.current);
    skillTimerRef.current = setTimeout(() => {
      setSkillSavedFlash(false);
      setSkillEditor(null);
    }, 600);
  };

  const handleSaveGlobalMemory = () => {
    store.updateGlobalMemory(memoryDraft);
    setMemoryDirty(false);
    setMemorySavedFlash(true);
    triggerSuccessHaptic(snapshot.hapticsEnabled);
    if (memoryTimerRef.current) clearTimeout(memoryTimerRef.current);
    memoryTimerRef.current = setTimeout(() => setMemorySavedFlash(false), 1800);
  };

  return (
    <KeyboardAvoidingView style={styles.flexOne} behavior="padding">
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
            <SkillDraftEditor
              draft={skillEditor}
              savedFlash={skillSavedFlash}
              palette={palette}
              t={t}
              locale={locale}
              onChange={setSkillEditor}
              onCancel={() => setSkillEditor(null)}
              onSave={handleSaveSkillDraft}
            />
          ) : (
            <>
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
                    style={[styles.searchInput, { color: palette.inkPrimary }]}
                  />
                  {searchQuery.length > 0 ? (
                    <Pressable
                      onPress={() => setSearchQuery('')}
                      hitSlop={10}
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
                            false: palette.settingsCard,
                            true: palette.ctaBg
                          }}
                          thumbColor="#FFFFFF"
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
        <GlobalMemoryEditor
          draft={memoryDraft}
          savedFlash={memorySavedFlash}
          shareCrossEngineMemory={snapshot.shareCrossEngineMemory}
          palette={palette}
          t={t}
          onToggleShareCrossEngineMemory={(next) => {
            triggerSelectionHaptic(snapshot.hapticsEnabled);
            store.setPreferences({ shareCrossEngineMemory: next });
          }}
          onChange={(txt) => {
            setMemoryDraft(txt);
            setMemoryDirty(true);
            setMemorySavedFlash(false);
          }}
          onSave={handleSaveGlobalMemory}
        />
      )}
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  flexOne: { flex: 1 },
  topSegmentWrap: {
    paddingHorizontal: STUDIO_SPACING.xl,
    paddingTop: STUDIO_SPACING.lg,
    paddingBottom: STUDIO_SPACING.xs
  },
  scroll: { flex: 1 },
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
  searchInput: { flex: 1, fontSize: 14.5, paddingVertical: STUDIO_SPACING.md },
  clearQueryBtn: {
    width: STUDIO_METRICS.platformTouchTarget,
    height: STUDIO_METRICS.platformTouchTarget,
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
  skillTapCol: { flex: 1, minWidth: 0, gap: 2 },
  skillTitle: { fontSize: 15, fontWeight: '600' },
  skillSubtitle: { fontSize: 12.5, lineHeight: 17 },
  emptySkillsBlock: {
    alignItems: 'center',
    paddingVertical: STUDIO_SPACING.section,
    gap: STUDIO_SPACING.lg
  },
  emptySkillsText: { fontSize: 14, textAlign: 'center' },
  createEmptyCta: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: STUDIO_METRICS.platformTouchTarget,
    paddingHorizontal: STUDIO_SPACING.xl,
    borderRadius: 14,
    gap: STUDIO_SPACING.md
  },
  createEmptyCtaText: { fontSize: 14, fontWeight: '600' }
});
