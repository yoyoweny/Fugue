import React from 'react';
import { Keyboard, Pressable, Text, TextInput, View } from 'react-native';
import type {
  ChatFileAttachment,
  ChatImageAttachment,
  HapticsIntensity,
  MobileChatMessage,
  QueuedMobilePrompt,
  SwarmSessionSnapshot,
  UserChoiceRequest,
  VoiceEngineMode,
  VoiceLanguageMode,
  VoiceTriggerMode
} from '../core';
import type { MobileStrings, ResolvedMobileLocale } from '../i18n/mobile-i18n';
import { STUDIO_METRICS, STUDIO_SPACING, type StudioPalette } from '../theme/monochrome-studio';
import {
  triggerLightImpactHaptic,
  triggerMediumImpactHaptic,
  triggerSelectionHaptic,
  type VoiceSttCredentials
} from '../utils/native-bridge';
import { PlusIcon, SparkleEngineIcon } from './MobileIcons';
import {
  ComposerPlusSheet,
  LiveActivityStrip,
  QueuedPromptStrip
} from './composer/ComposerAuxTrays';
import {
  ComposerAttachmentStrip,
  ComposerContextChip,
  ComposerRightControls,
  ComposerVoiceWaveformRow
} from './composer/ComposerCapsuleParts';
import { ComposerNoticeStrips } from './composer/ComposerNoticeStrips';
import { composerStyles as styles } from './composer/composer-styles';
import { useComposerState } from './composer/useComposerState';
import { useComposerVoice } from './composer/useComposerVoice';
import { VoiceOverlayBar } from './composer/VoiceOverlayBar';

export interface MobileComposerProps {
  palette: StudioPalette;
  t: MobileStrings;
  locale: ResolvedMobileLocale;
  hapticsEnabled: boolean;
  hapticsIntensity?: HapticsIntensity;
  voiceEngine?: VoiceEngineMode;
  voiceLanguage?: VoiceLanguageMode;
  voiceTriggerMode?: VoiceTriggerMode;
  draftText: string;
  isRunning: boolean;
  isPocketMode: boolean;
  activeHostName?: string;
  activeMessages: readonly MobileChatMessage[];
  activeSwarm?: SwarmSessionSnapshot | null;
  queuedPrompts: readonly QueuedMobilePrompt[];
  pendingChoice?: UserChoiceRequest;
  readonlySetupMode?: boolean;
  isUnconfigured?: boolean;
  contextPillLabel?: string;
  contextPillOnlineDot?: boolean;
  sttCredentials?: VoiceSttCredentials;
  bottomInset: number;
  dockedTray?: React.ReactNode;
  offlinePocketBannerText?: string;
  summaryHandoffNotice?: { id: string; text: string } | null;
  onDismissSummaryHandoff?: (id: string) => void;
  onChangeDraft: (text: string) => void;
  onOpenModelSheet?: () => void;
  onOpenAddModel?: () => void;
  onSend: (text: string, attachments: ChatImageAttachment[], fileAttachments: ChatFileAttachment[]) => void;
  onSubmitChoiceCustomAnswer?: (choice: UserChoiceRequest, customText: string) => void;
  onStop: () => void;
  onSendQueuedNow: (queueId: string) => void;
  onConvertQueuedToSteer: (queueId: string) => void;
  onRetractQueued: (queueId: string) => void;
  onOpenSwarmBoard?: () => void;
  onPressLiveActivity?: () => void;
  onPressReadonlySetup?: () => void;
  onUnconfiguredSendAttempt?: () => void;
}

/**
 * Floating monochrome Studio pill composer supporting multimodal attachments, streaming dictation,
 * slide-to-cancel, live execution strip, and queue/steer controls.
 */
export function MobileComposer({
  palette,
  t,
  locale,
  hapticsEnabled,
  hapticsIntensity,
  voiceEngine = 'auto',
  voiceLanguage = 'system',
  voiceTriggerMode = 'hold',
  draftText,
  isRunning,
  isPocketMode,
  activeHostName,
  activeMessages,
  activeSwarm,
  queuedPrompts,
  pendingChoice,
  readonlySetupMode = false,
  isUnconfigured = false,
  contextPillLabel,
  contextPillOnlineDot,
  sttCredentials,
  bottomInset,
  dockedTray,
  offlinePocketBannerText,
  summaryHandoffNotice,
  onDismissSummaryHandoff,
  onChangeDraft,
  onOpenModelSheet,
  onOpenAddModel,
  onSend,
  onSubmitChoiceCustomAnswer,
  onStop,
  onSendQueuedNow,
  onConvertQueuedToSteer,
  onRetractQueued,
  onOpenSwarmBoard,
  onPressLiveActivity,
  onPressReadonlySetup,
  onUnconfiguredSendAttempt
}: MobileComposerProps) {
  const effectiveHaptics = hapticsIntensity ? hapticsIntensity !== 'off' : hapticsEnabled;
  const voice = useComposerVoice({
    locale,
    voiceEngine,
    voiceLanguage,
    voiceTriggerMode,
    hapticsEnabled: effectiveHaptics,
    draftText,
    sttCredentials,
    t,
    onChangeDraft
  });
  const isVoiceActive = voice.voiceMode !== 'idle';
  const ui = useComposerState({
    isRunning,
    isVoiceActive,
    activeMessages,
    activeSwarm,
    draftText,
    effectiveHaptics,
    t,
    onChangeDraft
  });

  const hasAttachments = ui.images.length > 0 || ui.files.length > 0;
  const hasSendableContent = draftText.trim().length > 0 || hasAttachments;
  const isChoiceCustomState = Boolean(pendingChoice);
  const resolvedPlaceholder = isChoiceCustomState
    ? t.composerChoiceCustomPlaceholder
    : isRunning
      ? t.composerRunningSteerOrQueue
      : isPocketMode || Boolean(offlinePocketBannerText) || !activeHostName
        ? t.composerIdleGeneral
        : t.composerIdleHost(activeHostName);
  const resolvedBottomPadding = ui.keyboardVisible ? STUDIO_SPACING.md : Math.max(16, bottomInset + 6);
  const isMultilineOrAttached = hasAttachments || draftText.includes('\n') || draftText.length > 36;

  const handlePressActionCircle = () => {
    if (isChoiceCustomState && pendingChoice) {
      const trimmed = draftText.trim();
      if (!trimmed) return;
      triggerLightImpactHaptic(effectiveHaptics);
      onChangeDraft('');
      if (onSubmitChoiceCustomAnswer) onSubmitChoiceCustomAnswer(pendingChoice, trimmed);
      else onSend(trimmed, [], []);
      return;
    }
    if (hasSendableContent) {
      if (isUnconfigured && onUnconfiguredSendAttempt) {
        triggerSelectionHaptic(effectiveHaptics);
        Keyboard.dismiss();
        onUnconfiguredSendAttempt();
        return;
      }
      triggerLightImpactHaptic(effectiveHaptics);
      const { outImgs, outFiles } = ui.consumeAttachments();
      onSend(draftText, outImgs, outFiles);
      return;
    }
    if (isRunning) {
      triggerMediumImpactHaptic(effectiveHaptics);
      onStop();
    }
  };

  return (
    <View style={[styles.dockOuter, { backgroundColor: palette.canvas, paddingBottom: resolvedBottomPadding }]}>
      <QueuedPromptStrip
        queuedPrompts={queuedPrompts}
        isPocketMode={isPocketMode}
        palette={palette}
        t={t}
        hapticsEnabled={effectiveHaptics}
        onSendQueuedNow={onSendQueuedNow}
        onConvertQueuedToSteer={onConvertQueuedToSteer}
        onRetractQueued={onRetractQueued}
      />
      {dockedTray}
      <ComposerNoticeStrips
        offlinePocketBannerText={offlinePocketBannerText}
        summaryHandoffNotice={summaryHandoffNotice}
        palette={palette}
        t={t}
        hapticsEnabled={effectiveHaptics}
        onDismissSummaryHandoff={onDismissSummaryHandoff}
      />
      {isRunning ? (
        <LiveActivityStrip
          kind={ui.liveKind}
          label={ui.liveLabel}
          startTs={ui.liveStartTs}
          nowTick={ui.nowTick}
          pulseDotStyle={ui.pulseDotStyle}
          palette={palette}
          t={t}
          hapticsEnabled={effectiveHaptics}
          onPressLiveActivity={onPressLiveActivity}
          onOpenSwarmBoard={onOpenSwarmBoard}
        />
      ) : null}
      <VoiceOverlayBar
        voiceMode={voice.voiceMode}
        voiceNotice={voice.voiceNotice}
        voiceMeter={voice.voiceMeter}
        voiceMeterBars={voice.voiceMeterBars}
        voiceSeconds={voice.voiceSeconds}
        voiceTriggerMode={voiceTriggerMode}
        slideCancelling={voice.slideCancelling}
        pulseDotStyle={ui.pulseDotStyle}
        palette={palette}
        t={t}
        locale={locale}
        onCancelVoice={() => void voice.handleCancelVoice()}
        onDismissNotice={voice.dismissVoiceNotice}
        onRetryTranscribe={() => void voice.handleRetryCloudTranscribe()}
        onOpenAddModel={onOpenAddModel}
      />
      {contextPillLabel && onOpenModelSheet && !isVoiceActive && !dockedTray && !readonlySetupMode ? (
        <ComposerContextChip
          label={contextPillLabel}
          onlineDot={contextPillOnlineDot}
          palette={palette}
          t={t}
          hapticsEnabled={effectiveHaptics}
          onPress={onOpenModelSheet}
        />
      ) : null}

      {readonlySetupMode ? (
        <Pressable
          onPress={() => {
            triggerLightImpactHaptic(effectiveHaptics);
            onPressReadonlySetup?.();
          }}
          accessibilityRole="button"
          style={({ pressed }) => [
            styles.readonlySetupCapsule,
            { backgroundColor: pressed ? palette.field : palette.elevated, borderColor: palette.hairline }
          ]}
        >
          <SparkleEngineIcon size={15} color={palette.inkSecondary} />
          <Text numberOfLines={1} maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier} style={[styles.readonlySetupText, { color: palette.inkPrimary }]}>
            {t.onboardingReadonlyComposerHint}
          </Text>
        </Pressable>
      ) : (
        <View
          onTouchMove={isVoiceActive ? voice.handleMicTouchMove : undefined}
          onTouchEnd={isVoiceActive ? voice.handleMicPressOut : undefined}
          style={[
            styles.capsule,
            palette.isDark ? STUDIO_METRICS.composerShadowDark : STUDIO_METRICS.composerShadowLight,
            {
              backgroundColor:
                isVoiceActive && voice.slideCancelling ? palette.roseSoft : palette.elevated,
              borderColor: isVoiceActive
                ? voice.slideCancelling
                  ? palette.rose
                  : palette.accentTint
                : palette.hairlineStrong,
              borderTopColor: !isVoiceActive ? palette.specularTopEdge : undefined,
              borderRadius: isMultilineOrAttached ? 22 : STUDIO_METRICS.ctaPillRadius
            }
          ]}
        >
          {hasAttachments && voice.voiceMode !== 'cloud_recording' && voice.voiceMode !== 'transcribing' ? (
            <ComposerAttachmentStrip
              images={ui.images}
              files={ui.files}
              palette={palette}
              hapticsEnabled={effectiveHaptics}
              onRemoveImage={(idx) => ui.setImages((p) => p.filter((_, i) => i !== idx))}
              onRemoveFile={(idx) => ui.setFiles((p) => p.filter((_, i) => i !== idx))}
            />
          ) : null}

          <View style={styles.singleRowCore}>
            {voice.voiceMode === 'cloud_recording' || voice.voiceMode === 'transcribing' ? (
              <ComposerVoiceWaveformRow
                isTranscribing={voice.voiceMode === 'transcribing'}
                voiceMeter={voice.voiceMeter}
                voiceMeterBars={voice.voiceMeterBars}
                voiceSeconds={voice.voiceSeconds}
                voiceTriggerMode={voiceTriggerMode}
                slideCancelling={voice.slideCancelling}
                palette={palette}
                t={t}
                locale={locale}
                onCancel={() => void voice.handleCancelVoice()}
                onDone={() => void voice.handleFinishVoice()}
              />
            ) : (
              <>
                <Pressable
                  onPress={() => {
                    triggerSelectionHaptic(effectiveHaptics);
                    Keyboard.dismiss();
                    ui.setPlusSheetOpen(true);
                  }}
                  hitSlop={6}
                  accessibilityRole="button"
                  accessibilityLabel="Attachments and slash commands"
                  style={({ pressed }) => [styles.plusCircleBtn, { backgroundColor: pressed ? palette.field : 'transparent' }]}
                >
                  <PlusIcon size={19} color={palette.inkSecondary} />
                </Pressable>
                <TextInput
                  value={draftText}
                  onChangeText={onChangeDraft}
                  placeholder={resolvedPlaceholder}
                  placeholderTextColor={palette.inkMuted}
                  multiline
                  maxLength={32_000}
                  maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                  style={[styles.textInput, { color: palette.inkPrimary }]}
                />
                <ComposerRightControls
                  isLiveStreaming={voice.voiceMode === 'live_streaming'}
                  isChoiceCustomState={isChoiceCustomState}
                  hasSendableContent={hasSendableContent}
                  isRunning={isRunning}
                  draftEmpty={!draftText.trim()}
                  palette={palette}
                  t={t}
                  onFinishVoice={() => void voice.handleFinishVoice()}
                  onMicPressIn={voice.handleMicPressIn}
                  onMicTouchMove={voice.handleMicTouchMove}
                  onMicPressOut={voice.handleMicPressOut}
                  onPressActionCircle={handlePressActionCircle}
                />
              </>
            )}
          </View>
        </View>
      )}

      <ComposerPlusSheet
        visible={ui.plusSheetOpen}
        bottomInset={bottomInset}
        palette={palette}
        t={t}
        onClose={() => ui.setPlusSheetOpen(false)}
        onCaptureCamera={() => void ui.handleCaptureCamera()}
        onPickPhoto={() => void ui.handlePickPhoto()}
        onPickFile={() => void ui.handlePickFile()}
        onInsertSlash={ui.handleInsertSlash}
      />
    </View>
  );
}
