import React, { useRef } from 'react';
import {
  KeyboardAvoidingView,
  Platform,
  Pressable,
  Text,
  TextInput,
  View
} from 'react-native';
import { Swipeable } from 'react-native-gesture-handler';
import { AndroidSafeModal } from '../AndroidSafeModal';
import type { StandaloneMobileSession } from '../../core';
import type { MobileStrings } from '../../i18n/mobile-i18n';
import { STUDIO_METRICS, type StudioPalette } from '../../theme/monochrome-studio';
import { TrashIcon } from '../MobileIcons';
import { drawerStyles as styles } from './drawer-styles';

function SwipeableSessionRow({
  displayTitle,
  active,
  palette,
  t,
  onSelect,
  onLongPressRename,
  onDelete
}: {
  displayTitle: string;
  active: boolean;
  palette: StudioPalette;
  t: MobileStrings;
  onSelect: () => void;
  onLongPressRename: () => void;
  onDelete: () => void;
}) {
  const swipeableRef = useRef<Swipeable | null>(null);

  return (
    <Swipeable
      ref={swipeableRef}
      overshootRight={false}
      friction={2}
      rightThreshold={36}
      renderRightActions={() => (
        <Pressable
          onPress={() => {
            swipeableRef.current?.close();
            onDelete();
          }}
          accessibilityRole="button"
          accessibilityLabel={t.drawerDeleteAction}
          style={[styles.swipeDeleteBtn, { backgroundColor: '#BE123C' }]}
        >
          <TrashIcon size={15} color="#FFFFFF" />
          <Text
            maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
            style={styles.swipeDeleteText}
          >
            {t.drawerDeleteAction}
          </Text>
        </Pressable>
      )}
    >
      <Pressable
        onPress={onSelect}
        onLongPress={onLongPressRename}
        delayLongPress={280}
        accessibilityRole="button"
        style={({ pressed }) => [
          styles.sessionRow,
          { backgroundColor: active || pressed ? palette.elevated : palette.rail },
          active && !palette.isDark ? STUDIO_METRICS.cardShadowLight : null
        ]}
      >
        <Text
          numberOfLines={1}
          style={[
            styles.sessionRowTitle,
            {
              color: active ? palette.inkPrimary : palette.inkSecondary,
              fontWeight: active ? '600' : '400'
            }
          ]}
        >
          {displayTitle}
        </Text>
      </Pressable>
    </Swipeable>
  );
}

export interface SessionTimeGroup {
  key: string;
  label: string;
  items: StandaloneMobileSession[];
}

export function DrawerConversationsSection({
  groups,
  isPocket,
  activeSessionId,
  palette,
  t,
  onSelectSession,
  onLongPressRename,
  onDeleteSession
}: {
  groups: readonly SessionTimeGroup[];
  isPocket: boolean;
  activeSessionId: string;
  palette: StudioPalette;
  t: MobileStrings;
  onSelectSession: (sessionId: string) => void;
  onLongPressRename: (session: StandaloneMobileSession) => void;
  onDeleteSession: (sessionId: string) => void;
}) {
  const maxMult = STUDIO_METRICS.maxChromeFontMultiplier;
  return (
    <>
      <View style={styles.sectionHeaderRow}>
        <Text maxFontSizeMultiplier={maxMult} style={[styles.sectionTitle, { color: palette.inkMuted }]}>
          {t.drawerRecentChatsSection}
        </Text>
      </View>

      {groups.map((group) => (
        <View key={group.key} style={styles.timeGroupBlock}>
          <Text maxFontSizeMultiplier={maxMult} style={[styles.timeGroupLabel, { color: palette.inkMuted }]}>
            {group.label}
          </Text>
          {group.items.map((sess) => {
            const active = isPocket && activeSessionId === sess.sessionId;
            const displayTitle =
              !sess.title || sess.title === 'New Conversation' ? t.newSession : sess.title;
            return (
              <SwipeableSessionRow
                key={sess.sessionId}
                displayTitle={displayTitle}
                active={active}
                palette={palette}
                t={t}
                onSelect={() => onSelectSession(sess.sessionId)}
                onLongPressRename={() => onLongPressRename(sess)}
                onDelete={() => onDeleteSession(sess.sessionId)}
              />
            );
          })}
        </View>
      ))}
    </>
  );
}

export function DrawerRenameModal({
  renameTarget,
  renameInput,
  palette,
  t,
  onChangeInput,
  onClose,
  onConfirm,
  onDelete
}: {
  renameTarget: StandaloneMobileSession | null;
  renameInput: string;
  palette: StudioPalette;
  t: MobileStrings;
  onChangeInput: (val: string) => void;
  onClose: () => void;
  onConfirm: () => void;
  onDelete: (sessionId: string) => void;
}) {
  const canConfirmRename = Boolean(renameInput.trim());
  const maxMult = STUDIO_METRICS.maxChromeFontMultiplier;

  return (
    <AndroidSafeModal
      visible={renameTarget !== null}
      transparent
      statusBarTranslucent={true}
      animationType="fade"
      onRequestClose={onClose}
    >
      <KeyboardAvoidingView
        style={styles.renameModalRoot}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        <Pressable
          style={[styles.renameScrim, { backgroundColor: palette.scrim }]}
          onPress={onClose}
        />
        <View
          style={[
            styles.renameSheet,
            { backgroundColor: palette.rail, borderColor: palette.hairline }
          ]}
        >
          <Text maxFontSizeMultiplier={maxMult} style={[styles.renameTitle, { color: palette.inkPrimary }]}>
            {t.drawerRenameTitle}
          </Text>

          <TextInput
            value={renameInput}
            onChangeText={onChangeInput}
            placeholder={t.drawerRenamePlaceholder}
            placeholderTextColor={palette.inkMuted}
            autoFocus
            onSubmitEditing={onConfirm}
            style={[styles.renameInput, { backgroundColor: palette.field, color: palette.inkPrimary }]}
          />

          <View style={styles.renameActionsRow}>
            {renameTarget ? (
              <Pressable
                onPress={() => onDelete(renameTarget.sessionId)}
                accessibilityRole="button"
                accessibilityLabel={t.drawerDeleteAction}
                style={[styles.renameDeleteBtn, { backgroundColor: palette.roseSoft }]}
              >
                <TrashIcon size={16} color={palette.rose} />
              </Pressable>
            ) : null}

            <View style={styles.renameRightBtns}>
              <Pressable
                onPress={onClose}
                style={[styles.renameSecondaryBtn, { backgroundColor: palette.elevated }]}
              >
                <Text
                  maxFontSizeMultiplier={maxMult}
                  style={[styles.renameSecondaryText, { color: palette.inkSecondary }]}
                >
                  {t.cancel}
                </Text>
              </Pressable>

              <Pressable
                disabled={!canConfirmRename}
                onPress={onConfirm}
                style={[
                  styles.renamePrimaryBtn,
                  { backgroundColor: canConfirmRename ? palette.ctaBg : palette.field }
                ]}
              >
                <Text
                  maxFontSizeMultiplier={maxMult}
                  style={[
                    styles.renamePrimaryText,
                    { color: canConfirmRename ? palette.ctaFg : palette.inkMuted }
                  ]}
                >
                  {t.confirm}
                </Text>
              </Pressable>
            </View>
          </View>
        </View>
      </KeyboardAvoidingView>
    </AndroidSafeModal>
  );
}
