import React, { useState } from 'react';
import { StyleSheet, TextInput, View, type GestureResponderEvent } from 'react-native';
import type {
  ChatFileAttachment,
  ChatImageAttachment,
  ReasoningEffortLevel,
  VoiceTriggerMode
} from '../../core';
import type { MobileStrings, ResolvedMobileLocale } from '../../i18n/mobile-i18n';
import { STUDIO_METRICS, STUDIO_SPACING, type StudioPalette } from '../../theme/monochrome-studio';
import { ComposerAttachmentStrip, ComposerVoiceWaveformRow } from './ComposerCapsuleParts';
import { WideComposerToolbar } from './WideComposerToolbar';
import type { WideComposerToolbarModel } from './wide-composer-model';

export interface WideComposerBarProps {
  palette: StudioPalette;
  t: MobileStrings;
  locale: ResolvedMobileLocale;
  hapticsEnabled: boolean;
  draftText: string;
  placeholder: string;
  isRunning: boolean;
  isChoiceCustomState: boolean;
  hasSendableContent: boolean;
  images: readonly ChatImageAttachment[];
  files: readonly ChatFileAttachment[];
  headerStrip?: React.ReactNode;
  voiceMode: 'idle' | 'live_streaming' | 'cloud_recording' | 'transcribing';
  voiceMeter: number;
  voiceMeterBars?: readonly number[];
  voiceSeconds: number;
  voiceTriggerMode: VoiceTriggerMode;
  slideCancelling: boolean;
  toolbarModel: WideComposerToolbarModel;
  onChangeDraft: (text: string) => void;
  onOpenPlusSheet: () => void;
  onOpenModelSheetSegment: (segment: 'models' | 'computers') => void;
  onSelectReasoningEffort: (effort: ReasoningEffortLevel) => void;
  onRemoveImage: (index: number) => void;
  onRemoveFile: (index: number) => void;
  onCancelVoice: () => void;
  onFinishVoice: () => void;
  onMicPressIn: (e: GestureResponderEvent) => void;
  onMicTouchMove: (e: GestureResponderEvent) => void;
  onMicPressOut: () => void;
  onPressSendOrAction: () => void;
  onStop: () => void;
}

/**
 * Desktop-class 2-row wide composer (`width >= 768pt`):
 * - Top: multiline input (`44–180pt`) keeping bare `Enter` as newline (CJK IME safe)
 * - Bottom (`36pt` toolbar): `<= 4` real wired left controls + right `⌘⏎ Send` hint (`>= 1024pt`),
 *   voice, and terracotta Send/Stop/Steer seal.
 */
export function WideComposerBar({
  palette,
  t,
  locale,
  hapticsEnabled,
  draftText,
  placeholder,
  isRunning,
  isChoiceCustomState,
  hasSendableContent,
  images,
  files,
  headerStrip,
  voiceMode,
  voiceMeter,
  voiceMeterBars,
  voiceSeconds,
  voiceTriggerMode,
  slideCancelling,
  toolbarModel,
  onChangeDraft,
  onOpenPlusSheet,
  onOpenModelSheetSegment,
  onSelectReasoningEffort,
  onRemoveImage,
  onRemoveFile,
  onCancelVoice,
  onFinishVoice,
  onMicPressIn,
  onMicTouchMove,
  onMicPressOut,
  onPressSendOrAction,
  onStop
}: WideComposerBarProps) {
  const [focused, setFocused] = useState(false);
  const [effortMenuOpen, setEffortMenuOpen] = useState(false);

  const isVoiceActive = voiceMode !== 'idle';
  const hasAttachments = images.length > 0 || files.length > 0;
  const maxMult = STUDIO_METRICS.maxChromeFontMultiplier;
  const disabledSend = isChoiceCustomState && !draftText.trim();
  const isWaveformMode = voiceMode === 'cloud_recording' || voiceMode === 'transcribing';

  return (
    <View
      onTouchMove={isVoiceActive ? onMicTouchMove : undefined}
      onTouchEnd={isVoiceActive ? onMicPressOut : undefined}
      style={[
        styles.container,
        palette.isDark ? STUDIO_METRICS.composerShadowDark : STUDIO_METRICS.composerShadowLight,
        {
          backgroundColor:
            isVoiceActive && slideCancelling ? palette.roseSoft : palette.elevated,
          borderColor: isVoiceActive
            ? slideCancelling
              ? palette.rose
              : palette.accentTint
            : focused
              ? palette.accentTint
              : palette.hairlineStrong,
          borderTopColor:
            !isVoiceActive && !focused ? palette.specularTopEdge : undefined
        }
      ]}
    >
      {!isWaveformMode ? headerStrip : null}
      {hasAttachments && !isWaveformMode ? (
        <ComposerAttachmentStrip
          images={images}
          files={files}
          palette={palette}
          hapticsEnabled={hapticsEnabled}
          onRemoveImage={onRemoveImage}
          onRemoveFile={onRemoveFile}
        />
      ) : null}

      {isWaveformMode ? (
        <View style={styles.voiceRowWrap}>
          <ComposerVoiceWaveformRow
            isTranscribing={voiceMode === 'transcribing'}
            voiceMeter={voiceMeter}
            voiceMeterBars={voiceMeterBars}
            voiceSeconds={voiceSeconds}
            voiceTriggerMode={voiceTriggerMode}
            slideCancelling={slideCancelling}
            palette={palette}
            t={t}
            locale={locale}
            onCancel={onCancelVoice}
            onDone={onFinishVoice}
          />
        </View>
      ) : (
        <TextInput
          value={draftText}
          onChangeText={onChangeDraft}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          placeholder={placeholder}
          placeholderTextColor={palette.inkMuted}
          multiline
          maxLength={32_000}
          maxFontSizeMultiplier={maxMult}
          style={[styles.input, { color: palette.inkPrimary }]}
        />
      )}

      {!isWaveformMode ? (
        <WideComposerToolbar
          palette={palette}
          t={t}
          hapticsEnabled={hapticsEnabled}
          isRunning={isRunning}
          isVoiceActive={isVoiceActive}
          isLiveStreaming={voiceMode === 'live_streaming'}
          isChoiceCustomState={isChoiceCustomState}
          hasSendableContent={hasSendableContent}
          disabledSend={disabledSend}
          effortMenuOpen={effortMenuOpen}
          toolbarModel={toolbarModel}
          onToggleEffortMenu={() => setEffortMenuOpen((v) => !v)}
          onCloseEffortMenu={() => setEffortMenuOpen(false)}
          onSelectReasoningEffort={onSelectReasoningEffort}
          onOpenPlusSheet={onOpenPlusSheet}
          onOpenModelSheetSegment={onOpenModelSheetSegment}
          onFinishVoice={onFinishVoice}
          onMicPressIn={onMicPressIn}
          onMicTouchMove={onMicTouchMove}
          onMicPressOut={onMicPressOut}
          onPressSendOrAction={onPressSendOrAction}
          onStop={onStop}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    marginHorizontal: STUDIO_SPACING.lg,
    borderRadius: 24,
    borderWidth: STUDIO_METRICS.hairlineWidth,
    paddingHorizontal: STUDIO_SPACING.lg + 2,
    paddingTop: STUDIO_SPACING.md + 2,
    paddingBottom: STUDIO_SPACING.md
  },
  voiceRowWrap: { paddingVertical: STUDIO_SPACING.xs },
  input: {
    minHeight: 44,
    maxHeight: 180,
    fontSize: 15.5,
    lineHeight: 23,
    paddingHorizontal: STUDIO_SPACING.xs,
    paddingTop: 2,
    paddingBottom: STUDIO_SPACING.sm,
    textAlignVertical: 'top'
  }
});
