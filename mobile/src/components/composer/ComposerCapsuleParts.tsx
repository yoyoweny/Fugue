import React from 'react';
import {
  ActivityIndicator,
  type GestureResponderEvent,
  Image,
  Keyboard,
  Pressable,
  ScrollView,
  Text,
  View
} from 'react-native';
import type {
  ChatFileAttachment,
  ChatImageAttachment,
  PersistedToolStep,
  VoiceTriggerMode
} from '../../core';
import type { MobileStrings, ResolvedMobileLocale } from '../../i18n/mobile-i18n';
import { STUDIO_METRICS, type StudioPalette } from '../../theme/monochrome-studio';
import { triggerSelectionHaptic } from '../../utils/native-bridge';
import {
  ArrowUpIcon,
  CheckIcon,
  ChevronDownIcon,
  CloseIcon,
  FileDocIcon,
  MicIcon,
  SparkleEngineIcon,
  StopSquareIcon
} from '../MobileIcons';
import { composerStyles as styles } from './composer-styles';
import { formatVoiceElapsed } from './VoiceOverlayBar';

const WAVEFORM_WEIGHTS = [0.36, 0.62, 0.88, 1.0, 0.82, 0.58, 0.38] as const;

export function summarizeToolTarget(step: PersistedToolStep): string | undefined {
  const rawPath =
    step.filePath ??
    (typeof step.args.path === 'string'
      ? step.args.path
      : typeof step.args.filePath === 'string'
        ? step.args.filePath
        : typeof step.args.Path === 'string'
          ? step.args.Path
          : undefined);
  if (rawPath?.trim()) {
    const base = rawPath.trim().split(/[\\/]/).pop();
    if (base) return base.length > 26 ? `${base.slice(0, 25)}…` : base;
  }
  const rawCmd =
    typeof step.args.command === 'string'
      ? step.args.command
      : typeof step.args.CommandLine === 'string'
        ? step.args.CommandLine
        : undefined;
  if (rawCmd?.trim()) {
    const first = (rawCmd.trim().split('\n')[0] ?? '').trim();
    return first.length > 24 ? `${first.slice(0, 23)}…` : first;
  }
  return undefined;
}

export function ComposerContextChip({
  label,
  onlineDot,
  palette,
  t,
  hapticsEnabled,
  onPress
}: {
  label: string;
  onlineDot?: boolean;
  palette: StudioPalette;
  t: MobileStrings;
  hapticsEnabled: boolean;
  onPress: () => void;
}) {
  return (
    <View style={styles.contextChipRow}>
      <Pressable
        onPress={() => {
          triggerSelectionHaptic(hapticsEnabled);
          Keyboard.dismiss();
          onPress();
        }}
        hitSlop={8}
        accessibilityRole="button"
        accessibilityLabel={t.composerModelSwitchHint}
        style={({ pressed }) => [
          styles.contextChip,
          { backgroundColor: pressed ? palette.field : palette.rail, borderColor: palette.hairline }
        ]}
      >
        {onlineDot !== undefined ? (
          <View style={[styles.contextChipDot, { backgroundColor: onlineDot ? palette.emerald : palette.inkMuted }]} />
        ) : (
          <SparkleEngineIcon size={12} color={palette.accentTint} />
        )}
        <Text numberOfLines={1} maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier} style={[styles.contextChipText, { color: palette.inkSecondary }]}>
          {label}
        </Text>
        <ChevronDownIcon size={11} color={palette.inkMuted} />
      </Pressable>
    </View>
  );
}

export function ComposerAttachmentStrip({
  images,
  files,
  palette,
  hapticsEnabled,
  onRemoveImage,
  onRemoveFile
}: {
  images: readonly ChatImageAttachment[];
  files: readonly ChatFileAttachment[];
  palette: StudioPalette;
  hapticsEnabled: boolean;
  onRemoveImage: (index: number) => void;
  onRemoveFile: (index: number) => void;
}) {
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled" contentContainerStyle={styles.attachmentStrip}>
      {images.map((img, i) => (
        <View key={img.id ?? `img-${i}`} style={styles.thumbWrapper}>
          <Image source={{ uri: `data:${img.mimeType};base64,${img.dataBase64}` }} style={styles.thumbImage} />
          <Pressable
            onPress={() => {
              triggerSelectionHaptic(hapticsEnabled);
              onRemoveImage(i);
            }}
            hitSlop={6}
            style={[styles.thumbRemoveBadge, { backgroundColor: palette.ctaBg }]}
          >
            <CloseIcon size={11} color={palette.ctaFg} />
          </Pressable>
        </View>
      ))}
      {files.map((file, i) => (
        <View key={file.id ?? `file-${i}`} style={[styles.fileChip, { backgroundColor: palette.field }]}>
          <FileDocIcon size={14} color={palette.inkSecondary} />
          <Text numberOfLines={1} maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier} style={[styles.fileChipName, { color: palette.inkPrimary }]}>
            {file.fileName}
          </Text>
          <Pressable
            onPress={() => {
              triggerSelectionHaptic(hapticsEnabled);
              onRemoveFile(i);
            }}
            hitSlop={6}
          >
            <CloseIcon size={13} color={palette.inkMuted} />
          </Pressable>
        </View>
      ))}
    </ScrollView>
  );
}

export function ComposerVoiceWaveformRow({
  isTranscribing,
  voiceMeter,
  voiceMeterBars,
  voiceSeconds,
  voiceTriggerMode = 'hold',
  slideCancelling,
  palette,
  t,
  locale,
  onCancel,
  onDone
}: {
  isTranscribing: boolean;
  voiceMeter: number;
  voiceMeterBars?: readonly number[];
  voiceSeconds: number;
  voiceTriggerMode?: VoiceTriggerMode;
  slideCancelling: boolean;
  palette: StudioPalette;
  t: MobileStrings;
  locale: ResolvedMobileLocale;
  onCancel: () => void;
  onDone: () => void;
}) {
  return (
    <View style={styles.voiceWaveformRow}>
      <Pressable
        disabled={isTranscribing}
        onPress={onCancel}
        hitSlop={6}
        accessibilityRole="button"
        accessibilityLabel={t.voiceCancelDictation}
        style={({ pressed }) => [
          styles.plusCircleBtn,
          { backgroundColor: pressed ? palette.field : 'transparent', opacity: isTranscribing ? 0.35 : 1 }
        ]}
      >
        <CloseIcon size={17} color={palette.inkSecondary} />
      </Pressable>
      {isTranscribing ? (
        <View style={styles.transcribingCenterRow}>
          <ActivityIndicator size="small" color={palette.accentTint} />
          <Text numberOfLines={1} maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier} style={[styles.voiceStatusText, { color: palette.inkSecondary }]}>
            {t.voiceTranscribing}
          </Text>
        </View>
      ) : (
        <>
          <View style={styles.waveformBarsGroup}>
            {WAVEFORM_WEIGHTS.map((weight, idx) => {
              const sample = voiceMeterBars?.[idx];
              const h =
                sample !== undefined
                  ? Math.round(6 + 18 * Math.max(0.12, Math.min(1, sample)))
                  : Math.max(6, Math.round(24 * Math.max(0.2, voiceMeter) * weight));
              return (
                <View
                  key={idx}
                  style={[
                    styles.waveBar,
                    {
                      height: h,
                      backgroundColor: slideCancelling ? palette.rose : palette.accentTint
                    }
                  ]}
                />
              );
            })}
          </View>
          <Text
            maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
            style={[styles.voiceTimerText, { color: slideCancelling ? palette.rose : palette.inkPrimary, fontFamily: STUDIO_METRICS.monoFont }]}
          >
            {formatVoiceElapsed(voiceSeconds)}
          </Text>
          <Text numberOfLines={1} maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier} style={[styles.voiceStatusText, { color: slideCancelling ? palette.rose : palette.inkSecondary }]}>
            {slideCancelling
              ? locale === 'zh-CN'
                ? '松开取消'
                : 'Release to cancel'
              : voiceTriggerMode === 'hold'
                ? locale === 'zh-CN'
                  ? '上滑取消'
                  : 'Slide up to cancel'
                : t.voiceRecordingCloud}
          </Text>
        </>
      )}
      <Pressable
        disabled={isTranscribing}
        onPress={onDone}
        hitSlop={6}
        accessibilityRole="button"
        accessibilityLabel={t.voiceDoneDictation}
        style={({ pressed }) => [
          styles.rightActionCircle,
          { backgroundColor: isTranscribing ? palette.field : palette.ctaBg, opacity: pressed ? 0.85 : 1 }
        ]}
      >
        <CheckIcon size={16} color={isTranscribing ? palette.inkMuted : palette.ctaFg} />
      </Pressable>
    </View>
  );
}

export function ComposerRightControls({
  isLiveStreaming,
  isChoiceCustomState,
  hasSendableContent,
  isRunning,
  draftEmpty,
  palette,
  t,
  onFinishVoice,
  onMicPressIn,
  onMicTouchMove,
  onMicPressOut,
  onPressActionCircle
}: {
  isLiveStreaming: boolean;
  isChoiceCustomState: boolean;
  hasSendableContent: boolean;
  isRunning: boolean;
  draftEmpty: boolean;
  palette: StudioPalette;
  t: MobileStrings;
  onFinishVoice: () => void;
  onMicPressIn: (e: GestureResponderEvent) => void;
  onMicTouchMove: (e: GestureResponderEvent) => void;
  onMicPressOut: () => void;
  onPressActionCircle: () => void;
}) {
  if (isLiveStreaming) {
    return (
      <Pressable
        onPress={onFinishVoice}
        hitSlop={6}
        accessibilityRole="button"
        accessibilityLabel={t.voiceDoneDictation}
        style={({ pressed }) => [styles.rightActionCircle, { backgroundColor: palette.ctaBg, opacity: pressed ? 0.85 : 1 }]}
      >
        <CheckIcon size={16} color={palette.ctaFg} />
      </Pressable>
    );
  }
  if (!isChoiceCustomState && !hasSendableContent && !isRunning) {
    return (
      <Pressable
        onPressIn={onMicPressIn}
        onTouchMove={onMicTouchMove}
        onPressOut={onMicPressOut}
        hitSlop={6}
        accessibilityRole="button"
        accessibilityLabel={t.voiceStartDictation}
        style={({ pressed }) => [styles.rightActionCircle, { backgroundColor: pressed ? palette.pressed : 'transparent' }]}
      >
        <MicIcon size={19} color={palette.inkSecondary} />
      </Pressable>
    );
  }
  const disabledSend = isChoiceCustomState && draftEmpty;
  return (
    <View style={styles.rightActionsRow}>
      {!isChoiceCustomState && !isRunning ? (
        <Pressable
          onPressIn={onMicPressIn}
          onTouchMove={onMicTouchMove}
          onPressOut={onMicPressOut}
          hitSlop={4}
          accessibilityRole="button"
          accessibilityLabel={t.voiceStartDictation}
          style={({ pressed }) => [styles.inlineMicBtn, { backgroundColor: pressed ? palette.pressed : 'transparent' }]}
        >
          <MicIcon size={17} color={palette.inkSecondary} />
        </Pressable>
      ) : null}
      <Pressable
        disabled={disabledSend}
        onPress={onPressActionCircle}
        hitSlop={6}
        accessibilityRole="button"
        accessibilityLabel={hasSendableContent || isChoiceCustomState ? 'Send message' : 'Stop active run'}
        style={[styles.rightActionCircle, { backgroundColor: disabledSend ? palette.field : palette.ctaBg }]}
      >
        {hasSendableContent || isChoiceCustomState ? (
          <ArrowUpIcon size={17} color={disabledSend ? palette.inkMuted : palette.ctaFg} />
        ) : (
          <StopSquareIcon size={13} color={palette.ctaFg} />
        )}
      </Pressable>
    </View>
  );
}
