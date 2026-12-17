import React, { useEffect, useState } from 'react';
import {
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  View
} from 'react-native';
import type { PendingToolApproval, UserChoiceRequest } from '../core';
import type { MobileStrings } from '../i18n/mobile-i18n';
import {
  STUDIO_METRICS,
  STUDIO_SPACING,
  type StudioPalette
} from '../theme/monochrome-studio';
import {
  triggerSelectionHaptic,
  triggerSuccessHaptic,
  triggerWarningHaptic
} from '../utils/native-bridge';
import {
  CheckboxCheckedIcon,
  CheckboxUncheckedIcon,
  EditPencilIcon,
  ShieldAlertIcon
} from './MobileIcons';

export interface MobileActionSheetProps {
  palette: StudioPalette;
  t: MobileStrings;
  hapticsEnabled: boolean;
  pendingApprovals: PendingToolApproval[];
  pendingChoices: UserChoiceRequest[];
  onRespondApproval: (params: {
    approval: PendingToolApproval;
    approved: boolean;
    rememberForSession?: boolean;
    feedback?: string;
  }) => void;
  onRespondChoice: (params: {
    choice: UserChoiceRequest;
    selectedOptionIds: string[];
    customText?: string;
  }) => void;
}

function formatToolArgsSummary(toolName: string, args: Record<string, unknown>): string {
  if (typeof args.command === 'string' && args.command.trim()) {
    return args.command.trim();
  }
  if (typeof args.CommandLine === 'string' && args.CommandLine.trim()) {
    return args.CommandLine.trim();
  }
  if (typeof args.path === 'string' && args.path.trim()) {
    return `${toolName} → ${args.path.trim()}`;
  }
  if (typeof args.filePath === 'string' && args.filePath.trim()) {
    return `${toolName} → ${args.filePath.trim()}`;
  }
  if (typeof args.Path === 'string' && args.Path.trim()) {
    return `${toolName} → ${args.Path.trim()}`;
  }
  const compact = JSON.stringify(args);
  return compact.length > 320 ? `${compact.slice(0, 320)}…` : compact;
}

/**
 * Layer C (`DockedApprovalOrChoiceTray`, §4.2):
 * Anchored cleanly above `LiveActivityStrip` & `MobileComposer`.
 * Strictly enforces `maxHeight: Math.min(screenHeight * 0.42, 320)`, internal scrolling
 * for previews/options, fixed unclipped `>= 44pt` bottom action buttons, and NEVER locks composer.
 */
export function MobileActionSheet({
  palette,
  t,
  hapticsEnabled,
  pendingApprovals,
  pendingChoices,
  onRespondApproval,
  onRespondChoice
}: MobileActionSheetProps) {
  const { height: screenHeight } = useWindowDimensions();
  const [selectedChoiceIds, setSelectedChoiceIds] = useState<string[]>([]);
  const [showRejectNote, setShowRejectNote] = useState(false);
  const [rejectFeedback, setRejectFeedback] = useState('');

  const activeApproval = pendingApprovals[0];
  const activeChoice = !activeApproval ? pendingChoices[0] : undefined;
  const totalQueued = pendingApprovals.length + pendingChoices.length;

  const activeCallKey = activeApproval?.callId ?? activeChoice?.callId ?? '';

  useEffect(() => {
    setSelectedChoiceIds([]);
    setShowRejectNote(false);
    setRejectFeedback('');
  }, [activeCallKey]);

  if (!activeApproval && !activeChoice) {
    return null;
  }

  const maxTrayHeight = Math.min(Math.round(screenHeight * 0.42), 320);

  if (activeApproval) {
    const commandPreview = formatToolArgsSummary(
      activeApproval.toolName,
      activeApproval.args
    );

    return (
      <View
        style={[
          styles.tray,
          {
            maxHeight: maxTrayHeight,
            backgroundColor: palette.rail,
            borderColor: palette.hairline
          }
        ]}
      >
        {/* Fixed Header Row (with right-side rejection reason pencil toggle) */}
        <View style={styles.headerRow}>
          <View style={styles.titleGroup}>
            <ShieldAlertIcon size={16} color={palette.amber} />
            <Text
              numberOfLines={1}
              maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
              style={[styles.headerTitle, { color: palette.inkPrimary }]}
            >
              {t.approvalTrayTitle}
            </Text>
            <View style={[styles.toolBadge, { backgroundColor: palette.amberSoft }]}>
              <Text
                numberOfLines={1}
                maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                style={[
                  styles.toolBadgeText,
                  {
                    color: palette.amber,
                    fontFamily: STUDIO_METRICS.monoFont
                  }
                ]}
              >
                {activeApproval.toolName}
              </Text>
            </View>
          </View>

          <View style={styles.headerRightControls}>
            {totalQueued > 1 ? (
              <Text
                maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                style={[styles.queueCounter, { color: palette.inkMuted }]}
              >
                1/{totalQueued}
              </Text>
            ) : null}

            <Pressable
              onPress={() => {
                triggerSelectionHaptic(hapticsEnabled);
                setShowRejectNote((v) => !v);
              }}
              hitSlop={8}
              accessibilityRole="button"
              accessibilityLabel={t.rejectReasonPlaceholder}
              style={[
                styles.headerNoteToggleBtn,
                {
                  backgroundColor: showRejectNote
                    ? palette.elevated
                    : palette.field
                }
              ]}
            >
              <EditPencilIcon
                size={14}
                color={showRejectNote ? palette.inkPrimary : palette.inkSecondary}
              />
            </Pressable>
          </View>
        </View>

        {/* Scrollable Command / Path Preview */}
        <ScrollView
          style={[styles.commandScroll, { backgroundColor: palette.codeSurface }]}
          contentContainerStyle={styles.commandScrollContent}
          nestedScrollEnabled
          keyboardShouldPersistTaps="handled"
        >
          <Text
            selectable
            style={[
              styles.commandText,
              {
                color: palette.inkPrimary,
                fontFamily: STUDIO_METRICS.monoFont
              }
            ]}
          >
            {commandPreview}
          </Text>
        </ScrollView>

        {showRejectNote ? (
          <TextInput
            value={rejectFeedback}
            onChangeText={setRejectFeedback}
            placeholder={t.rejectReasonPlaceholder}
            placeholderTextColor={palette.inkMuted}
            maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
            style={[
              styles.rejectInput,
              {
                backgroundColor: palette.field,
                color: palette.inkPrimary
              }
            ]}
          />
        ) : null}

        {/* Fixed Unclipped 3-Button Action Row (gap >= 8dp, minHeight 48 on Android / 44 on iOS) */}
        <View style={styles.actionsRow}>
          <Pressable
            onPress={() => {
              triggerSuccessHaptic(hapticsEnabled);
              setShowRejectNote(false);
              setRejectFeedback('');
              onRespondApproval({
                approval: activeApproval,
                approved: true,
                rememberForSession: false
              });
            }}
            accessibilityRole="button"
            style={[styles.primaryBtn, { backgroundColor: palette.ctaBg }]}
          >
            <Text
              numberOfLines={1}
              maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
              style={[styles.primaryBtnText, { color: palette.ctaFg }]}
            >
              {t.approveOnceShort}
            </Text>
          </Pressable>

          <Pressable
            onPress={() => {
              triggerSuccessHaptic(hapticsEnabled);
              setShowRejectNote(false);
              setRejectFeedback('');
              onRespondApproval({
                approval: activeApproval,
                approved: true,
                rememberForSession: true
              });
            }}
            accessibilityRole="button"
            style={[styles.secondaryBtn, { backgroundColor: palette.elevated }]}
          >
            <Text
              numberOfLines={1}
              maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
              style={[styles.secondaryBtnText, { color: palette.inkPrimary }]}
            >
              {t.approveSessionShort}
            </Text>
          </Pressable>

          <Pressable
            onPress={() => {
              triggerWarningHaptic(hapticsEnabled);
              const fb = rejectFeedback.trim();
              setShowRejectNote(false);
              setRejectFeedback('');
              onRespondApproval({
                approval: activeApproval,
                approved: false,
                ...(fb ? { feedback: fb } : {})
              });
            }}
            onLongPress={() => {
              triggerSelectionHaptic(hapticsEnabled);
              setShowRejectNote((v) => !v);
            }}
            accessibilityRole="button"
            style={[styles.rejectBtn, { backgroundColor: palette.roseSoft }]}
          >
            <Text
              numberOfLines={1}
              maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
              style={[styles.rejectBtnText, { color: palette.rose }]}
            >
              {t.rejectShort}
            </Text>
          </Pressable>
        </View>
      </View>
    );
  }

  // Numbered 1..N Single / Multi Choice Tray (`UserChoiceRequest`)
  const choice = activeChoice!;
  const isMulti = Boolean(choice.allowMultiple);

  const handleToggleOption = (optionId: string) => {
    triggerSelectionHaptic(hapticsEnabled);
    if (!isMulti) {
      triggerSuccessHaptic(hapticsEnabled);
      setSelectedChoiceIds([]);
      onRespondChoice({
        choice,
        selectedOptionIds: [optionId]
      });
      return;
    }
    setSelectedChoiceIds((prev) =>
      prev.includes(optionId)
        ? prev.filter((id) => id !== optionId)
        : [...prev, optionId]
    );
  };

  return (
    <View
      style={[
        styles.tray,
        {
          maxHeight: maxTrayHeight,
          backgroundColor: palette.rail,
          borderColor: palette.hairline
        }
      ]}
    >
      {/* Fixed Question Header */}
      <View style={styles.headerRow}>
        <Text
          numberOfLines={2}
          style={[styles.headerTitle, styles.flexOne, { color: palette.inkPrimary }]}
        >
          {choice.question || t.choiceRequired}
        </Text>
        {totalQueued > 1 ? (
          <Text
            maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
            style={[styles.queueCounter, { color: palette.inkMuted }]}
          >
            1/{totalQueued}
          </Text>
        ) : null}
      </View>

      {/* Scrollable Numbered 1..N Option Rows */}
      <ScrollView
        style={styles.optionsScroll}
        contentContainerStyle={styles.optionsScrollContent}
        nestedScrollEnabled
        keyboardShouldPersistTaps="handled"
      >
        {choice.options.map((opt, index) => {
          const checked = selectedChoiceIds.includes(opt.id);
          return (
            <Pressable
              key={opt.id}
              onPress={() => handleToggleOption(opt.id)}
              accessibilityRole="button"
              style={({ pressed }) => [
                styles.optionRow,
                {
                  backgroundColor:
                    checked || pressed ? palette.elevated : palette.field
                }
              ]}
            >
              <Text
                maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                style={[
                  styles.optionIndex,
                  {
                    color: palette.inkMuted,
                    fontFamily: STUDIO_METRICS.monoFont
                  }
                ]}
              >
                {index + 1}
              </Text>
              <View style={styles.optionTextCol}>
                <Text style={[styles.optionLabel, { color: palette.inkPrimary }]}>
                  {opt.label}
                </Text>
                {opt.description ? (
                  <Text
                    numberOfLines={2}
                    style={[styles.optionDesc, { color: palette.inkSecondary }]}
                  >
                    {opt.description}
                  </Text>
                ) : null}
              </View>
              {isMulti ? (
                checked ? (
                  <CheckboxCheckedIcon size={17} color={palette.emerald} />
                ) : (
                  <CheckboxUncheckedIcon size={17} color={palette.inkMuted} />
                )
              ) : null}
            </Pressable>
          );
        })}
      </ScrollView>

      {/* Fixed Unclipped Bottom Footer */}
      <View style={styles.choiceFooter}>
        {isMulti ? (
          <Pressable
            disabled={selectedChoiceIds.length === 0}
            onPress={() => {
              triggerSuccessHaptic(hapticsEnabled);
              const picked = [...selectedChoiceIds];
              setSelectedChoiceIds([]);
              onRespondChoice({
                choice,
                selectedOptionIds: picked
              });
            }}
            accessibilityRole="button"
            style={[
              styles.multiSubmitBtn,
              {
                backgroundColor:
                  selectedChoiceIds.length > 0 ? palette.ctaBg : palette.field
              }
            ]}
          >
            <Text
              maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
              style={[
                styles.primaryBtnText,
                {
                  color:
                    selectedChoiceIds.length > 0
                      ? palette.ctaFg
                      : palette.inkMuted
                }
              ]}
            >
              {t.confirmMultiSelection(selectedChoiceIds.length)}
            </Text>
          </Pressable>
        ) : null}

        <Text
          numberOfLines={1}
          maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
          style={[styles.customHint, { color: palette.inkMuted }]}
        >
          {t.customAnswerHint}
        </Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  tray: {
    marginHorizontal: STUDIO_SPACING.lg,
    marginBottom: STUDIO_SPACING.md,
    borderRadius: STUDIO_METRICS.radiusMd,
    borderWidth: STUDIO_METRICS.hairlineWidth,
    paddingHorizontal: STUDIO_SPACING.lg,
    paddingVertical: STUDIO_SPACING.lg,
    gap: STUDIO_SPACING.md
  },
  headerRow: {
    flexShrink: 0,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: STUDIO_SPACING.md
  },
  titleGroup: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: STUDIO_SPACING.sm
  },
  flexOne: {
    flex: 1
  },
  headerTitle: {
    fontSize: 14,
    fontWeight: '600',
    flexShrink: 1
  },
  toolBadge: {
    paddingHorizontal: STUDIO_SPACING.sm,
    paddingVertical: 2,
    borderRadius: STUDIO_METRICS.radiusXs,
    maxWidth: 140
  },
  toolBadgeText: {
    fontSize: 11.5,
    fontWeight: '600'
  },
  headerRightControls: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: STUDIO_SPACING.md
  },
  headerNoteToggleBtn: {
    width: 30,
    height: 30,
    borderRadius: 15,
    alignItems: 'center',
    justifyContent: 'center'
  },
  queueCounter: {
    fontSize: 12,
    fontWeight: '500',
    fontVariant: ['tabular-nums']
  },
  commandScroll: {
    flexShrink: 1,
    maxHeight: 96,
    borderRadius: STUDIO_METRICS.radiusSm
  },
  commandScrollContent: {
    paddingHorizontal: STUDIO_SPACING.lg,
    paddingVertical: STUDIO_SPACING.md
  },
  commandText: {
    fontSize: 12.5,
    lineHeight: 18
  },
  rejectInput: {
    flexShrink: 0,
    minHeight: 40,
    borderRadius: STUDIO_METRICS.radiusSm,
    paddingHorizontal: STUDIO_SPACING.lg,
    fontSize: 13
  },
  actionsRow: {
    flexShrink: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: STUDIO_SPACING.md
  },
  primaryBtn: {
    flex: 1.08,
    minHeight: Platform.OS === 'android' ? 48 : 44,
    borderRadius: STUDIO_METRICS.radiusSm,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: STUDIO_SPACING.md
  },
  primaryBtnText: {
    fontSize: 13.5,
    fontWeight: '600'
  },
  secondaryBtn: {
    flex: 1.15,
    minHeight: Platform.OS === 'android' ? 48 : 44,
    borderRadius: STUDIO_METRICS.radiusSm,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: STUDIO_SPACING.md
  },
  secondaryBtnText: {
    fontSize: 13,
    fontWeight: '500'
  },
  rejectBtn: {
    flex: 0.78,
    minWidth: 64,
    minHeight: Platform.OS === 'android' ? 48 : 44,
    borderRadius: STUDIO_METRICS.radiusSm,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: STUDIO_SPACING.md
  },
  rejectBtnText: {
    fontSize: 13.5,
    fontWeight: '600'
  },
  optionsScroll: {
    flexShrink: 1
  },
  optionsScrollContent: {
    gap: STUDIO_SPACING.sm
  },
  optionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: STUDIO_METRICS.minTouchTarget,
    borderRadius: STUDIO_METRICS.radiusSm,
    paddingHorizontal: STUDIO_SPACING.lg,
    paddingVertical: STUDIO_SPACING.md,
    gap: STUDIO_SPACING.md
  },
  optionIndex: {
    width: 18,
    fontSize: 12.5,
    fontWeight: '600',
    fontVariant: ['tabular-nums']
  },
  optionTextCol: {
    flex: 1,
    gap: 2
  },
  optionLabel: {
    fontSize: 14,
    fontWeight: '500'
  },
  optionDesc: {
    fontSize: 12,
    lineHeight: 16
  },
  choiceFooter: {
    flexShrink: 0,
    gap: STUDIO_SPACING.sm
  },
  multiSubmitBtn: {
    minHeight: Platform.OS === 'android' ? 48 : 44,
    borderRadius: STUDIO_METRICS.radiusSm,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: STUDIO_SPACING.lg
  },
  customHint: {
    fontSize: 12
  }
});
