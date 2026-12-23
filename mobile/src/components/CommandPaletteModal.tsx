import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View
} from 'react-native';
import { resolveSnapshotScenario, type MobileStoreSnapshot } from '../core';
import type { MobileStrings } from '../i18n/mobile-i18n';
import { STUDIO_METRICS, STUDIO_SPACING, type StudioPalette } from '../theme/monochrome-studio';
import { triggerSelectionHaptic } from '../utils/native-bridge';
import { AdaptiveSheetModal } from './AdaptiveSheetModal';
import {
  buildCommandPaletteGroups,
  type CommandPaletteEntry,
  type CommandPaletteGroupId,
  type CommandPaletteItemAction
} from './command-palette-model';
import { EngineBrandIcon } from './EngineBrandIcon';
import {
  BoltIcon,
  CloseIcon,
  FileDocIcon,
  LaptopHostIcon,
  SearchIcon
} from './MobileIcons';

export interface CommandPaletteModalProps {
  visible: boolean;
  snapshot: MobileStoreSnapshot;
  palette: StudioPalette;
  t: MobileStrings;
  hapticsEnabled: boolean;
  isSplitView: boolean;
  onClose: () => void;
  onExecuteAction: (action: CommandPaletteItemAction) => void;
  onInsertMention?: (mentionText: string) => void;
}

export function CommandPaletteModal({
  visible,
  snapshot,
  palette,
  t,
  hapticsEnabled,
  isSplitView,
  onClose,
  onExecuteAction,
  onInsertMention
}: CommandPaletteModalProps) {
  const [query, setQuery] = useState('');
  const inputRef = useRef<TextInput>(null);
  const maxMult = STUDIO_METRICS.maxChromeFontMultiplier;

  useEffect(() => {
    if (visible) {
      setQuery('');
      if (resolveSnapshotScenario() === 'command_palette') {
        return undefined;
      }
      const timer = setTimeout(() => {
        inputRef.current?.focus();
      }, 60);
      return () => clearTimeout(timer);
    }
    return undefined;
  }, [visible]);

  const groups = useMemo(
    () =>
      buildCommandPaletteGroups(snapshot, query, {
        toggleThemeTitle: t.commandPaletteToggleThemeAction(palette.isDark),
        newChatTitle: t.newSession,
        toggleSidebarTitle: t.workbenchLeftSidebarToggleLabel,
        toggleWorkbenchTitle: t.workbenchToggleLabel,
        openSettingsTitle: t.settingsTitle
      }),
    [palette.isDark, query, snapshot, t]
  );

  const firstItem = groups[0]?.items[0];

  const resolveGroupTitle = (groupId: CommandPaletteGroupId): string => {
    switch (groupId) {
      case 'recent':
        return t.commandPaletteRecentGroup;
      case 'threads':
        return t.commandPaletteThreadsGroup;
      case 'projects':
        return t.commandPaletteProjectsGroup;
      case 'engines':
        return t.commandPaletteEnginesGroup;
      case 'files':
        return t.commandPaletteFilesGroup;
      case 'actions':
        return t.commandPaletteActionsGroup;
    }
  };

  const renderEntryIcon = (entry: CommandPaletteEntry) => {
    if (entry.group === 'engines' || entry.engineType) {
      return <EngineBrandIcon engineType={entry.engineType} size={16} color={palette.inkSecondary} />;
    }
    if (entry.group === 'projects') {
      return <LaptopHostIcon size={15} color={palette.inkSecondary} />;
    }
    if (entry.group === 'files') {
      return <FileDocIcon size={15} color={palette.inkSecondary} />;
    }
    return <BoltIcon size={15} color={palette.inkSecondary} />;
  };

  const triggerItem = (entry: CommandPaletteEntry) => {
    triggerSelectionHaptic(hapticsEnabled);
    onClose();
    onExecuteAction(entry.action);
  };

  return (
    <AdaptiveSheetModal
      visible={visible}
      onClose={onClose}
      palette={palette}
      dialogKind="command"
      fillHeightOnDialog
      sheetStyle={{ height: '72%' }}
      showGrabberOnPhone={false}
    >
      <View style={styles.container}>
        <View style={[styles.searchRow, { borderBottomColor: palette.hairline }]}>
          <SearchIcon size={17} color={palette.inkMuted} />
          <TextInput
            ref={inputRef}
            value={query}
            onChangeText={setQuery}
            placeholder={t.commandPalettePlaceholder}
            placeholderTextColor={palette.inkMuted}
            returnKeyType="go"
            autoCorrect={false}
            autoCapitalize="none"
            onSubmitEditing={() => {
              if (firstItem) triggerItem(firstItem);
            }}
            maxFontSizeMultiplier={maxMult}
            style={[styles.searchInput, { color: palette.inkPrimary }]}
          />
          {isSplitView && !query ? (
            <View style={[styles.kbdHint, { backgroundColor: palette.field }]}>
              <Text maxFontSizeMultiplier={maxMult} style={[styles.kbdHintText, { color: palette.inkMuted }]}>
                ⌘K
              </Text>
            </View>
          ) : null}
          {query ? (
            <Pressable
              onPress={() => setQuery('')}
              hitSlop={8}
              accessibilityRole="button"
              style={styles.clearBtn}
            >
              <CloseIcon size={15} color={palette.inkMuted} />
            </Pressable>
          ) : null}
        </View>

        <ScrollView
          style={styles.resultsScroll}
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={styles.resultsContent}
        >
          {groups.length === 0 ? (
            <View style={styles.emptyBox}>
              <Text maxFontSizeMultiplier={maxMult} style={[styles.emptyText, { color: palette.inkMuted }]}>
                {t.commandPaletteEmpty}
              </Text>
            </View>
          ) : (
            groups.map((group, gIdx) => (
              <View
                key={group.groupId}
                style={[
                  styles.groupSection,
                  gIdx > 0 ? { borderTopWidth: STUDIO_METRICS.hairlineWidth, borderTopColor: palette.hairline } : null
                ]}
              >
                <Text maxFontSizeMultiplier={maxMult} style={[styles.groupTitle, { color: palette.inkMuted }]}>
                  {resolveGroupTitle(group.groupId)}
                </Text>

                {group.items.map((entry, idx) => (
                  <Pressable
                    key={entry.id}
                    onPress={() => triggerItem(entry)}
                    accessibilityRole="button"
                    style={({ pressed }) => [
                      styles.itemRow,
                      {
                        backgroundColor:
                          pressed || (gIdx === 0 && idx === 0 && Boolean(query.trim()))
                            ? palette.field
                            : 'transparent'
                      }
                    ]}
                  >
                    <View style={styles.itemIconSlot}>{renderEntryIcon(entry)}</View>
                    <View style={styles.itemTextCol}>
                      <Text
                        numberOfLines={1}
                        maxFontSizeMultiplier={maxMult}
                        style={[styles.itemTitle, { color: palette.inkPrimary }]}
                      >
                        {entry.title}
                      </Text>
                      {entry.subtitle ? (
                        <Text
                          numberOfLines={1}
                          maxFontSizeMultiplier={maxMult}
                          style={[styles.itemSub, { color: palette.inkMuted }]}
                        >
                          {entry.subtitle}
                        </Text>
                      ) : null}
                    </View>

                    {entry.mentionToken && onInsertMention ? (
                      <Pressable
                        onPress={(e) => {
                          e.stopPropagation();
                          triggerSelectionHaptic(hapticsEnabled);
                          onClose();
                          onInsertMention(`@${entry.mentionToken} `);
                        }}
                        hitSlop={6}
                        accessibilityRole="button"
                        style={[styles.mentionBtn, { backgroundColor: palette.elevated, borderColor: palette.hairline }]}
                      >
                        <Text maxFontSizeMultiplier={maxMult} style={[styles.mentionText, { color: palette.inkSecondary }]}>
                          {t.commandPaletteMentionAction}
                        </Text>
                      </Pressable>
                    ) : entry.shortcut ? (
                      <Text maxFontSizeMultiplier={maxMult} style={[styles.shortcutText, { color: palette.inkMuted }]}>
                        {entry.shortcut}
                      </Text>
                    ) : null}
                  </Pressable>
                ))}
              </View>
            ))
          )}
        </ScrollView>
      </View>
    </AdaptiveSheetModal>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  searchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    height: 50,
    paddingHorizontal: STUDIO_SPACING.xl,
    gap: STUDIO_SPACING.md,
    borderBottomWidth: STUDIO_METRICS.hairlineWidth
  },
  searchInput: {
    flex: 1,
    fontSize: 15.5,
    fontWeight: '400',
    paddingVertical: 0
  },
  kbdHint: {
    borderRadius: 6,
    paddingHorizontal: 7,
    paddingVertical: 3
  },
  kbdHintText: { fontSize: 11.5, fontWeight: '600' },
  clearBtn: { padding: 4 },
  resultsScroll: { flex: 1 },
  resultsContent: { paddingBottom: STUDIO_SPACING.lg },
  emptyBox: { paddingVertical: 40, alignItems: 'center' },
  emptyText: { fontSize: 14 },
  groupSection: {
    paddingTop: STUDIO_SPACING.md,
    paddingBottom: STUDIO_SPACING.xs
  },
  groupTitle: {
    fontSize: 11.5,
    fontWeight: '600',
    letterSpacing: 0.3,
    paddingHorizontal: STUDIO_SPACING.xl,
    paddingBottom: 4
  },
  itemRow: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 44,
    paddingHorizontal: STUDIO_SPACING.xl,
    paddingVertical: 7,
    gap: STUDIO_SPACING.md
  },
  itemIconSlot: { width: 20, alignItems: 'center', justifyContent: 'center' },
  itemTextCol: { flex: 1, gap: 1 },
  itemTitle: { fontSize: 14.5, fontWeight: '500' },
  itemSub: { fontSize: 12 },
  mentionBtn: {
    height: 24,
    paddingHorizontal: 8,
    borderRadius: 6,
    borderWidth: STUDIO_METRICS.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center'
  },
  mentionText: { fontSize: 11.5, fontWeight: '500' },
  shortcutText: { fontSize: 12, fontWeight: '500' }
});
