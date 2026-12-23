import React from 'react';
import {
  Keyboard,
  Pressable,
  TextInput,
  View,
  type GestureResponderEvent
} from 'react-native';
import type {
  ChatFileAttachment,
  ChatImageAttachment,
  VoiceTriggerMode
} from '../../core';
import type { MobileStrings, ResolvedMobileLocale } from '../../i18n/mobile-i18n';
import { STUDIO_METRICS, type StudioPalette } from '../../theme/monochrome-studio';
import { triggerSelectionHaptic } from '../../utils/native-bridge';
import { PlusIcon } from '../MobileIcons';
import {
  ComposerAttachmentStrip,
  ComposerRightControls,
  ComposerVoiceWaveformRow
} from './ComposerCapsuleParts';
import { composerStyles as styles } from './composer-styles';

export interface PhoneComposerCapsuleProps {
  palette: StudioPalette;
  t: MobileStrings;
  locale: ResolvedMobileLocale;
  hapticsEnabled: boolean;
  draftText: string;
  placeholder: string;
  isRunning: boolean;
  isChoiceCustomState: boolean;
  hasAttachments: boolean;
  hasSendableContent: boolean;
  isMultilineOrAttached: boolean;
  images: readonly ChatImageAttachment[];
  files: readonly ChatFileAttachment[];
  headerStrip?: React.ReactNode;
  voiceMode: 'idle' | 'live_streaming' | 'cloud_recording' | 'transcribing';
  voiceMeter: number;
  voiceMeterBars?: readonly number[];
  voiceSeconds: number;
  voiceTriggerMode: VoiceTriggerMode;
  slideCancelling: boolean;
  onChangeDraft: (text: string) => void;
  onOpenPlusSheet: () => void;
  onRemoveImage: (idx: number) => void;
  onRemoveFile: (idx: number) => void;
  onCancelVoice: () => void;
  onFinishVoice: () => void;
  onMicPressIn: (e: GestureResponderEvent) => void;
  onMicTouchMove: (e: GestureResponderEvent) => void;
  onMicPressOut: () => void;
  onPressActionCircle: () => void;
}

/**
 * Compact `< 768pt` Phone single-row monochrome studio pill composer.
 */
export function PhoneComposerCapsule({
  palette,
  t,
  locale,
  hapticsEnabled,
  draftText,
  placeholder,
  isRunning,
  isChoiceCustomState,
  hasAttachments,
  hasSendableContent,
  isMultilineOrAttached,
  images,
  files,
  headerStrip,
  voiceMode,
  voiceMeter,
  voiceMeterBars,
  voiceSeconds,
  voiceTriggerMode,
  slideCancelling,
  onChangeDraft,
  onOpenPlusSheet,
  onRemoveImage,
  onRemoveFile,
  onCancelVoice,
  onFinishVoice,
  onMicPressIn,
  onMicTouchMove,
  onMicPressOut,
  onPressActionCircle
}: PhoneComposerCapsuleProps) {
  const isVoiceActive = voiceMode !== 'idle';
  return (
    <View
      onTouchMove={isVoiceActive ? onMicTouchMove : undefined}
      onTouchEnd={isVoiceActive ? onMicPressOut : undefined}
      style={[
        styles.capsule,
        palette.isDark ? STUDIO_METRICS.composerShadowDark : STUDIO_METRICS.composerShadowLight,
        {
          backgroundColor:
            isVoiceActive && slideCancelling ? palette.roseSoft : palette.elevated,
          borderColor: isVoiceActive
            ? slideCancelling
              ? palette.rose
              : palette.accentTint
            : palette.hairlineStrong,
          borderTopColor: !isVoiceActive ? palette.specularTopEdge : undefined,
          borderRadius: isMultilineOrAttached ? 22 : STUDIO_METRICS.ctaPillRadius
        }
      ]}
    >
      {headerStrip}
      {hasAttachments && voiceMode !== 'cloud_recording' && voiceMode !== 'transcribing' ? (
        <ComposerAttachmentStrip
          images={images}
          files={files}
          palette={palette}
          hapticsEnabled={hapticsEnabled}
          onRemoveImage={onRemoveImage}
          onRemoveFile={onRemoveFile}
        />
      ) : null}

      <View style={styles.singleRowCore}>
        {voiceMode === 'cloud_recording' || voiceMode === 'transcribing' ? (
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
        ) : (
          <>
            <Pressable
              onPress={() => {
                triggerSelectionHaptic(hapticsEnabled);
                Keyboard.dismiss();
                onOpenPlusSheet();
              }}
              hitSlop={6}
              accessibilityRole="button"
              accessibilityLabel="Attachments and slash commands"
              style={({ pressed }) => [
                styles.plusCircleBtn,
                { backgroundColor: pressed ? palette.field : 'transparent' }
              ]}
            >
              <PlusIcon size={19} color={palette.inkSecondary} />
            </Pressable>
            <TextInput
              value={draftText}
              onChangeText={onChangeDraft}
              placeholder={placeholder}
              placeholderTextColor={palette.inkMuted}
              multiline
              maxLength={32_000}
              maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
              style={[styles.textInput, { color: palette.inkPrimary }]}
            />
            <ComposerRightControls
              isLiveStreaming={voiceMode === 'live_streaming'}
              isChoiceCustomState={isChoiceCustomState}
              hasSendableContent={hasSendableContent}
              isRunning={isRunning}
              draftEmpty={!draftText.trim()}
              palette={palette}
              t={t}
              onFinishVoice={onFinishVoice}
              onMicPressIn={onMicPressIn}
              onMicTouchMove={onMicTouchMove}
              onMicPressOut={onMicPressOut}
              onPressActionCircle={onPressActionCircle}
            />
          </>
        )}
      </View>
    </View>
  );
}
