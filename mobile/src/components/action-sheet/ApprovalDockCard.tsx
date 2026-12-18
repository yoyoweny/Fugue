import React, { useEffect, useState } from 'react';
import { Pressable, ScrollView, Text, TextInput, View } from 'react-native';
import type { PendingToolApproval } from '../../core';
import type { MobileStrings } from '../../i18n/mobile-i18n';
import { STUDIO_METRICS, type StudioPalette } from '../../theme/monochrome-studio';
import {
  triggerSelectionHaptic,
  triggerSuccessHaptic,
  triggerWarningHaptic
} from '../../utils/native-bridge';
import { EditPencilIcon, ShieldAlertIcon } from '../MobileIcons';
import { actionSheetStyles as styles } from './action-sheet-styles';

function formatToolArgsSummary(toolName: string, args: Record<string, unknown>): string {
  for (const key of ['command', 'CommandLine'] as const) {
    const val = args[key];
    if (typeof val === 'string' && val.trim()) return val.trim();
  }
  for (const key of ['path', 'filePath', 'Path', 'cwd', 'directory'] as const) {
    const val = args[key];
    if (typeof val === 'string' && val.trim()) return `${toolName} → ${val.trim()}`;
  }
  const compact = JSON.stringify(args);
  return compact.length > 320 ? `${compact.slice(0, 320)}…` : compact;
}

function extractApprovalDirectoryHint(args: Record<string, unknown>): string | null {
  for (const key of ['cwd', 'directory'] as const) {
    const raw = args[key];
    if (typeof raw === 'string' && raw.trim()) {
      const segs = raw.trim().replace(/\\/g, '/').split('/').filter(Boolean);
      return segs[segs.length - 1] ?? raw.trim();
    }
  }
  for (const key of ['path', 'filePath', 'Path'] as const) {
    const raw = args[key];
    if (typeof raw === 'string' && raw.trim()) {
      const segs = raw.trim().replace(/\\/g, '/').split('/').filter(Boolean);
      if (segs.length >= 2) return segs[segs.length - 2] ?? null;
    }
  }
  return null;
}

export interface ApprovalDockCardProps {
  approval: PendingToolApproval;
  totalQueued: number;
  maxTrayHeight: number;
  palette: StudioPalette;
  t: MobileStrings;
  hapticsEnabled: boolean;
  onRespondApproval: (params: {
    approval: PendingToolApproval;
    approved: boolean;
    rememberForSession?: boolean;
    feedback?: string;
  }) => void;
}

export function ApprovalDockCard({
  approval,
  totalQueued,
  maxTrayHeight,
  palette,
  t,
  hapticsEnabled,
  onRespondApproval
}: ApprovalDockCardProps) {
  const [showNote, setShowNote] = useState(false);
  const [feedbackText, setFeedbackText] = useState('');

  useEffect(() => {
    setShowNote(false);
    setFeedbackText('');
  }, [approval.callId]);

  const isZh = t.close === '关闭';
  const commandPreview = formatToolArgsSummary(approval.toolName, approval.args);
  const dirHint = extractApprovalDirectoryHint(approval.args);
  const allowDirLabel = isZh
    ? dirHint
      ? `本会话放行 · ${dirHint}`
      : '本会话放行此目录'
    : dirHint
      ? `Allow dir · ${dirHint}`
      : t.approveSessionShort;

  const submitDecision = (approved: boolean, rememberForSession?: boolean) => {
    const fb = feedbackText.trim();
    setShowNote(false);
    setFeedbackText('');
    onRespondApproval({
      approval,
      approved,
      ...(rememberForSession !== undefined ? { rememberForSession } : {}),
      ...(fb ? { feedback: fb } : {})
    });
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
                { color: palette.amber, fontFamily: STUDIO_METRICS.monoFont }
              ]}
            >
              {approval.toolName}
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
              setShowNote((v) => !v);
            }}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel={t.rejectReasonPlaceholder}
            style={[
              styles.headerNoteToggleBtn,
              { backgroundColor: showNote ? palette.elevated : palette.field }
            ]}
          >
            <EditPencilIcon
              size={14}
              color={showNote ? palette.inkPrimary : palette.inkSecondary}
            />
          </Pressable>
        </View>
      </View>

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
            { color: palette.inkPrimary, fontFamily: STUDIO_METRICS.monoFont }
          ]}
        >
          {commandPreview}
        </Text>
      </ScrollView>

      {showNote ? (
        <TextInput
          value={feedbackText}
          onChangeText={setFeedbackText}
          placeholder={t.rejectReasonPlaceholder}
          placeholderTextColor={palette.inkMuted}
          maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
          style={[
            styles.rejectInput,
            { backgroundColor: palette.field, color: palette.inkPrimary }
          ]}
        />
      ) : null}

      <View style={styles.actionsStack}>
        <Pressable
          onPress={() => {
            triggerSuccessHaptic(hapticsEnabled);
            submitDecision(true, false);
          }}
          accessibilityRole="button"
          style={({ pressed }) => [
            styles.primaryBtn,
            { backgroundColor: palette.ctaBg, opacity: pressed ? 0.86 : 1 }
          ]}
        >
          <Text
            numberOfLines={1}
            maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
            style={[styles.primaryBtnText, { color: palette.ctaFg }]}
          >
            {t.approveOnceShort}
          </Text>
        </Pressable>

        <View style={styles.actionsBottomRow}>
          <Pressable
            onPress={() => {
              triggerSuccessHaptic(hapticsEnabled);
              submitDecision(true, true);
            }}
            accessibilityRole="button"
            style={({ pressed }) => [
              styles.secondaryBtn,
              {
                backgroundColor: pressed ? palette.field : palette.elevated,
                borderColor: palette.hairline
              }
            ]}
          >
            <Text
              numberOfLines={1}
              maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
              style={[styles.secondaryBtnText, { color: palette.inkPrimary }]}
            >
              {allowDirLabel}
            </Text>
          </Pressable>

          <Pressable
            onPress={() => {
              triggerWarningHaptic(hapticsEnabled);
              submitDecision(false);
            }}
            onLongPress={() => {
              triggerSelectionHaptic(hapticsEnabled);
              setShowNote((v) => !v);
            }}
            accessibilityRole="button"
            style={({ pressed }) => [
              styles.rejectBtn,
              {
                backgroundColor: palette.roseSoft,
                opacity: pressed ? 0.82 : 1
              }
            ]}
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
    </View>
  );
}
