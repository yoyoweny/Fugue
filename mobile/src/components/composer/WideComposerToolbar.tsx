import React from 'react';
import { Keyboard, Pressable, StyleSheet, Text, View, type GestureResponderEvent } from 'react-native';
import type { ReasoningEffortLevel } from '../../core';
import { formatShortReasoningEffort, type MobileStrings } from '../../i18n/mobile-i18n';
import { STUDIO_METRICS, STUDIO_SPACING, type StudioPalette } from '../../theme/monochrome-studio';
import { triggerSelectionHaptic } from '../../utils/native-bridge';
import { HoverablePressable } from '../HoverablePressable';
import {
  ArrowUpIcon,
  CheckIcon,
  ChevronDownIcon,
  EngineBrandIcon,
  MicIcon,
  PlusIcon,
  StopSquareIcon
} from '../MobileIcons';
import { EFFORT_LEVELS } from '../model-engine/model-engine-styles';
import type { WideComposerToolbarModel } from './wide-composer-model';

export interface WideComposerToolbarProps {
  palette: StudioPalette;
  t: MobileStrings;
  hapticsEnabled: boolean;
  isRunning: boolean;
  isVoiceActive: boolean;
  isLiveStreaming: boolean;
  isChoiceCustomState: boolean;
  hasSendableContent: boolean;
  disabledSend: boolean;
  effortMenuOpen: boolean;
  toolbarModel: WideComposerToolbarModel;
  onToggleEffortMenu: () => void;
  onCloseEffortMenu: () => void;
  onSelectReasoningEffort: (effort: ReasoningEffortLevel) => void;
  onOpenPlusSheet: () => void;
  onOpenModelSheetSegment: (segment: 'models' | 'computers') => void;
  onFinishVoice: () => void;
  onMicPressIn: (e: GestureResponderEvent) => void;
  onMicTouchMove: (e: GestureResponderEvent) => void;
  onMicPressOut: () => void;
  onPressSendOrAction: () => void;
  onStop: () => void;
}

/**
 * Effort selector popover strip + 36pt bottom toolbar for `WideComposerBar`.
 */
export function WideComposerToolbar({
  palette,
  t,
  hapticsEnabled,
  isRunning,
  isVoiceActive,
  isLiveStreaming,
  isChoiceCustomState,
  hasSendableContent,
  disabledSend,
  effortMenuOpen,
  toolbarModel,
  onToggleEffortMenu,
  onCloseEffortMenu,
  onSelectReasoningEffort,
  onOpenPlusSheet,
  onOpenModelSheetSegment,
  onFinishVoice,
  onMicPressIn,
  onMicTouchMove,
  onMicPressOut,
  onPressSendOrAction,
  onStop
}: WideComposerToolbarProps) {
  const maxMult = STUDIO_METRICS.maxChromeFontMultiplier;
  const effortLabel =
    formatShortReasoningEffort(toolbarModel.currentEffort, t) ?? t.effortShortMedium;

  return (
    <>
      {toolbarModel.supportsThinking && effortMenuOpen && !isVoiceActive ? (
        <View style={[styles.effortTray, { borderTopColor: palette.hairline }]}>
          <Text
            maxFontSizeMultiplier={maxMult}
            style={[styles.effortTrayCaption, { color: palette.inkMuted }]}
          >
            {t.workbenchReasoningLabel}
          </Text>
          <View style={styles.effortPillsRow}>
            {EFFORT_LEVELS.map((lvl) => {
              const selected = toolbarModel.currentEffort === lvl;
              const lbl = formatShortReasoningEffort(lvl, t) ?? lvl;
              return (
                <HoverablePressable
                  key={lvl}
                  onPress={() => {
                    triggerSelectionHaptic(hapticsEnabled);
                    onSelectReasoningEffort(lvl);
                    onCloseEffortMenu();
                  }}
                  hoverColor={selected ? palette.accentSoft : palette.pressed}
                  pressedColor={selected ? palette.accentSoft : palette.pressed}
                  baseColor={selected ? palette.accentSoft : palette.field}
                  accessibilityRole="button"
                  accessibilityState={{ selected }}
                  style={styles.effortOptionPill}
                >
                  <Text
                    maxFontSizeMultiplier={maxMult}
                    style={[
                      styles.effortOptionText,
                      { color: selected ? palette.accentTint : palette.inkSecondary }
                    ]}
                  >
                    {lbl}
                  </Text>
                </HoverablePressable>
              );
            })}
          </View>
        </View>
      ) : null}

      <View style={styles.toolbarRow}>
        <View style={styles.toolbarLeftCluster}>
          <HoverablePressable
            onPress={() => {
              triggerSelectionHaptic(hapticsEnabled);
              Keyboard.dismiss();
              onOpenPlusSheet();
            }}
            hitSlop={6}
            hoverColor={palette.field}
            pressedColor={palette.field}
            accessibilityRole="button"
            accessibilityLabel="Attachments and slash commands"
            style={styles.plusBtn}
          >
            <PlusIcon size={17} color={palette.inkSecondary} />
          </HoverablePressable>

          <HoverablePressable
            onPress={() => {
              triggerSelectionHaptic(hapticsEnabled);
              Keyboard.dismiss();
              onOpenModelSheetSegment('models');
            }}
            hitSlop={4}
            hoverColor={palette.field}
            pressedColor={palette.field}
            accessibilityRole="button"
            accessibilityLabel={t.composerModelSwitchHint}
            style={styles.toolbarChip}
          >
            <EngineBrandIcon
              engineType={toolbarModel.engineType}
              size={13}
              color={palette.inkPrimary}
            />
            <Text
              numberOfLines={1}
              maxFontSizeMultiplier={maxMult}
              style={[styles.toolbarChipText, { color: palette.inkPrimary }]}
            >
              {toolbarModel.engineModelLabel}
            </Text>
            <ChevronDownIcon size={11} color={palette.inkMuted} />
          </HoverablePressable>

          {toolbarModel.supportsThinking ? (
            <HoverablePressable
              onPress={() => {
                triggerSelectionHaptic(hapticsEnabled);
                onToggleEffortMenu();
              }}
              hitSlop={4}
              hoverColor={effortMenuOpen ? palette.accentSoft : palette.field}
              pressedColor={effortMenuOpen ? palette.accentSoft : palette.field}
              baseColor={effortMenuOpen ? palette.accentSoft : 'transparent'}
              accessibilityRole="button"
              accessibilityState={{ expanded: effortMenuOpen }}
              style={styles.toolbarChip}
            >
              <Text
                numberOfLines={1}
                maxFontSizeMultiplier={maxMult}
                style={[
                  styles.toolbarChipText,
                  { color: effortMenuOpen ? palette.accentTint : palette.inkSecondary }
                ]}
              >
                {`${t.workbenchReasoningLabel}: ${effortLabel}`}
              </Text>
              <ChevronDownIcon
                size={11}
                color={effortMenuOpen ? palette.accentTint : palette.inkMuted}
              />
            </HoverablePressable>
          ) : null}

          {toolbarModel.pairedHostChip ? (
            <HoverablePressable
              onPress={() => {
                triggerSelectionHaptic(hapticsEnabled);
                Keyboard.dismiss();
                onOpenModelSheetSegment('computers');
              }}
              hitSlop={4}
              hoverColor={palette.field}
              pressedColor={palette.field}
              accessibilityRole="button"
              style={styles.toolbarChip}
            >
              <View
                style={[
                  styles.hostDot,
                  {
                    backgroundColor: toolbarModel.pairedHostChip.online
                      ? palette.emerald
                      : palette.inkMuted
                  }
                ]}
              />
              <Text
                numberOfLines={1}
                maxFontSizeMultiplier={maxMult}
                style={[styles.toolbarChipText, { color: palette.inkSecondary }]}
              >
                {toolbarModel.pairedHostChip.name}
              </Text>
            </HoverablePressable>
          ) : null}
        </View>

        <View style={styles.toolbarRightCluster}>
          {toolbarModel.showShortcutHint && !isVoiceActive ? (
            <Text maxFontSizeMultiplier={maxMult} style={[styles.shortcutHint, { color: palette.inkMuted }]}>
              {t.workbenchSendShortcutHint}
            </Text>
          ) : null}

          {isLiveStreaming ? (
            <Pressable
              onPress={onFinishVoice}
              hitSlop={6}
              accessibilityRole="button"
              accessibilityLabel={t.voiceDoneDictation}
              style={({ pressed }) => [styles.sealBtn, { backgroundColor: palette.ctaBg, opacity: pressed ? 0.85 : 1 }]}
            >
              <CheckIcon size={15} color={palette.ctaFg} />
            </Pressable>
          ) : (
            <>
              {!isChoiceCustomState ? (
                <HoverablePressable
                  onPressIn={onMicPressIn}
                  onTouchMove={onMicTouchMove}
                  onPressOut={onMicPressOut}
                  hitSlop={6}
                  hoverColor={palette.field}
                  pressedColor={palette.field}
                  accessibilityRole="button"
                  accessibilityLabel={t.voiceStartDictation}
                  style={styles.micBtn}
                >
                  <MicIcon size={17} color={palette.inkSecondary} />
                </HoverablePressable>
              ) : null}

              {isRunning && hasSendableContent ? (
                <HoverablePressable
                  onPress={onStop}
                  hitSlop={6}
                  hoverColor={palette.field}
                  pressedColor={palette.field}
                  baseColor={palette.field}
                  accessibilityRole="button"
                  accessibilityLabel="Stop active run"
                  style={styles.sealBtn}
                >
                  <StopSquareIcon size={12} color={palette.inkPrimary} />
                </HoverablePressable>
              ) : null}

              <Pressable
                disabled={!isRunning && !hasSendableContent}
                onPress={onPressSendOrAction}
                hitSlop={6}
                accessibilityRole="button"
                accessibilityLabel={
                  hasSendableContent || isChoiceCustomState ? 'Send message' : 'Stop active run'
                }
                style={({ pressed }) => [
                  styles.sealBtn,
                  {
                    backgroundColor:
                      disabledSend || (!isRunning && !hasSendableContent)
                        ? palette.field
                        : palette.ctaBg,
                    opacity: pressed ? 0.85 : 1
                  }
                ]}
              >
                {hasSendableContent || isChoiceCustomState || !isRunning ? (
                  <ArrowUpIcon
                    size={16}
                    color={
                      disabledSend || (!isRunning && !hasSendableContent)
                        ? palette.inkMuted
                        : palette.ctaFg
                    }
                  />
                ) : (
                  <StopSquareIcon size={12} color={palette.ctaFg} />
                )}
              </Pressable>
            </>
          )}
        </View>
      </View>
    </>
  );
}

const styles = StyleSheet.create({
  effortTray: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: STUDIO_SPACING.md,
    paddingVertical: STUDIO_SPACING.sm,
    borderTopWidth: STUDIO_METRICS.hairlineWidth
  },
  effortTrayCaption: { fontSize: 11.5, fontWeight: '600' },
  effortPillsRow: { flexDirection: 'row', alignItems: 'center', gap: STUDIO_SPACING.xs },
  effortOptionPill: {
    height: 28,
    paddingHorizontal: STUDIO_SPACING.md + 2,
    borderRadius: STUDIO_METRICS.radiusPill,
    alignItems: 'center',
    justifyContent: 'center'
  },
  effortOptionText: { fontSize: 12, fontWeight: '600' },
  toolbarRow: {
    height: 36,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: STUDIO_SPACING.md
  },
  toolbarLeftCluster: {
    flex: 1,
    minWidth: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4
  },
  plusBtn: {
    width: 32,
    height: 32,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0
  },
  toolbarChip: {
    height: 30,
    paddingHorizontal: STUDIO_SPACING.md + 2,
    borderRadius: 15,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    flexShrink: 1
  },
  toolbarChipText: { fontSize: 12.5, fontWeight: '500', flexShrink: 1 },
  hostDot: { width: 6, height: 6, borderRadius: 3, flexShrink: 0 },
  toolbarRightCluster: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    flexShrink: 0
  },
  shortcutHint: { fontSize: 11.5, fontWeight: '500', marginRight: 2 },
  micBtn: {
    width: 34,
    height: 34,
    borderRadius: 17,
    alignItems: 'center',
    justifyContent: 'center'
  },
  sealBtn: {
    width: 34,
    height: 34,
    borderRadius: 17,
    alignItems: 'center',
    justifyContent: 'center'
  }
});
