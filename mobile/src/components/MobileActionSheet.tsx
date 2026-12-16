import React, { useState } from 'react';
import {
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View
} from 'react-native';
import type { PendingToolApproval, UserChoiceRequest } from '../core';
import type { MobileStrings } from '../i18n/mobile-i18n';
import { STUDIO_METRICS, type StudioPalette } from '../theme/monochrome-studio';
import {
  triggerSelectionHaptic,
  triggerSuccessHaptic,
  triggerWarningHaptic
} from '../utils/native-bridge';
import { CheckIcon, ShieldAlertIcon } from './MobileIcons';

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
  const compact = JSON.stringify(args);
  return compact.length > 260 ? `${compact.slice(0, 260)}…` : compact;
}

/**
 * Thumb-zone "One-Tap Approve / Select" dock anchored cleanly above `MobileComposer`.
 * Never clips bottom buttons and never locks out the composer below.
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
  const [selectedChoiceIds, setSelectedChoiceIds] = useState<string[]>([]);
  const [showRejectNote, setShowRejectNote] = useState(false);
  const [rejectFeedback, setRejectFeedback] = useState('');

  const activeApproval = pendingApprovals[0];
  const activeChoice = !activeApproval ? pendingChoices[0] : undefined;
  const totalQueued = pendingApprovals.length + pendingChoices.length;

  if (!activeApproval && !activeChoice) {
    return null;
  }

  if (activeApproval) {
    const commandPreview = formatToolArgsSummary(
      activeApproval.toolName,
      activeApproval.args
    );

    return (
      <View
        style={[
          styles.dock,
          {
            backgroundColor: palette.rail,
            borderTopColor: palette.hairline
          }
        ]}
      >
        <View style={styles.headerRow}>
          <View style={styles.titleGroup}>
            <ShieldAlertIcon size={16} color={palette.amber} />
            <Text style={[styles.headerTitle, { color: palette.inkPrimary }]}>
              {t.approvalRequired}
            </Text>
            <Text
              style={[
                styles.toolBadge,
                {
                  color: palette.amber,
                  backgroundColor: palette.amberSoft,
                  fontFamily: STUDIO_METRICS.monoFont
                }
              ]}
            >
              {activeApproval.toolName}
            </Text>
          </View>
          {totalQueued > 1 ? (
            <Text style={[styles.queueCounter, { color: palette.inkMuted }]}>
              1 / {totalQueued}
            </Text>
          ) : null}
        </View>

        <ScrollView
          style={[styles.commandBox, { backgroundColor: palette.codeSurface }]}
          nestedScrollEnabled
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
            style={[
              styles.rejectInput,
              {
                backgroundColor: palette.field,
                color: palette.inkPrimary
              }
            ]}
          />
        ) : null}

        {/* Large Thumb-Friendly Action Row (Never clipped!) */}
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
            style={[styles.primaryBtn, { backgroundColor: palette.ctaBg }]}
          >
            <Text style={[styles.primaryBtnText, { color: palette.ctaFg }]}>
              {t.approveOnce}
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
            style={[styles.secondaryBtn, { backgroundColor: palette.elevated }]}
          >
            <Text style={[styles.secondaryBtnText, { color: palette.inkPrimary }]}>
              {t.approveSession}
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
            onLongPress={() => setShowRejectNote((v) => !v)}
            style={[styles.rejectBtn, { backgroundColor: palette.roseSoft }]}
          >
            <Text style={[styles.rejectBtnText, { color: palette.rose }]}>
              {t.reject}
            </Text>
          </Pressable>
        </View>
      </View>
    );
  }

  // Multiple-Choice / Clarification Request (`UserChoiceRequest`)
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
        styles.dock,
        {
          backgroundColor: palette.rail,
          borderTopColor: palette.hairline
        }
      ]}
    >
      <View style={styles.headerRow}>
        <Text style={[styles.headerTitle, { color: palette.inkPrimary }]}>
          {choice.question || t.choiceRequired}
        </Text>
        {totalQueued > 1 ? (
          <Text style={[styles.queueCounter, { color: palette.inkMuted }]}>
            1 / {totalQueued}
          </Text>
        ) : null}
      </View>

      <ScrollView
        style={styles.optionsScroll}
        nestedScrollEnabled
        keyboardShouldPersistTaps="handled"
      >
        {choice.options.map((opt, index) => {
          const checked = selectedChoiceIds.includes(opt.id);
          return (
            <Pressable
              key={opt.id}
              onPress={() => handleToggleOption(opt.id)}
              style={({ pressed }) => [
                styles.optionRow,
                {
                  backgroundColor: checked || pressed ? palette.elevated : palette.field
                }
              ]}
            >
              <Text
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
                  <Text style={[styles.optionDesc, { color: palette.inkSecondary }]}>
                    {opt.description}
                  </Text>
                ) : null}
              </View>
              {isMulti && checked ? (
                <CheckIcon size={16} color={palette.emerald} />
              ) : null}
            </Pressable>
          );
        })}
      </ScrollView>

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
          style={[
            styles.primaryBtn,
            {
              backgroundColor: palette.ctaBg,
              opacity: selectedChoiceIds.length > 0 ? 1 : 0.45
            }
          ]}
        >
          <Text style={[styles.primaryBtnText, { color: palette.ctaFg }]}>
            {t.submitSelection} ({selectedChoiceIds.length})
          </Text>
        </Pressable>
      ) : (
        <Text style={[styles.customHint, { color: palette.inkMuted }]}>
          {t.customAnswerHint}
        </Text>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  dock: {
    borderTopWidth: STUDIO_METRICS.hairlineWidth,
    paddingHorizontal: 14,
    paddingTop: 12,
    paddingBottom: 10,
    gap: 10
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8
  },
  titleGroup: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    flexShrink: 1
  },
  headerTitle: {
    fontSize: 14,
    fontWeight: '600',
    flexShrink: 1
  },
  toolBadge: {
    fontSize: 11.5,
    fontWeight: '600',
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 6,
    overflow: 'hidden'
  },
  queueCounter: {
    fontSize: 12,
    fontVariant: ['tabular-nums']
  },
  commandBox: {
    maxHeight: 96,
    borderRadius: STUDIO_METRICS.radiusSm,
    paddingHorizontal: 11,
    paddingVertical: 9
  },
  commandText: {
    fontSize: 12.5,
    lineHeight: 18
  },
  rejectInput: {
    height: 38,
    borderRadius: STUDIO_METRICS.radiusSm,
    paddingHorizontal: 11,
    fontSize: 13
  },
  actionsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8
  },
  primaryBtn: {
    flex: 1.15,
    minHeight: STUDIO_METRICS.minTouchTarget,
    borderRadius: STUDIO_METRICS.radiusMd,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 10
  },
  primaryBtnText: {
    fontSize: 13.5,
    fontWeight: '600'
  },
  secondaryBtn: {
    flex: 1.25,
    minHeight: STUDIO_METRICS.minTouchTarget,
    borderRadius: STUDIO_METRICS.radiusMd,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 10
  },
  secondaryBtnText: {
    fontSize: 13,
    fontWeight: '500'
  },
  rejectBtn: {
    minWidth: 68,
    minHeight: STUDIO_METRICS.minTouchTarget,
    borderRadius: STUDIO_METRICS.radiusMd,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 12
  },
  rejectBtnText: {
    fontSize: 13.5,
    fontWeight: '600'
  },
  optionsScroll: {
    maxHeight: 210
  },
  optionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 46,
    borderRadius: STUDIO_METRICS.radiusSm,
    paddingHorizontal: 12,
    paddingVertical: 9,
    marginBottom: 6,
    gap: 10
  },
  optionIndex: {
    fontSize: 12.5,
    fontWeight: '600',
    width: 18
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
  customHint: {
    fontSize: 12
  }
});
