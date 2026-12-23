import type { PeerCollabCapability } from '@fugue/protocol';
import React from 'react';
import { Pressable, Text, View } from 'react-native';
import type {
  ChatFileAttachment,
  ChatImageAttachment,
  HapticsIntensity,
  MobileChatMessage,
  QueuedMobilePrompt,
  ReasoningEffortLevel,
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
  type VoiceSttCredentials
} from '../utils/native-bridge';
import { SparkleEngineIcon } from './MobileIcons';
import {
  ComposerPlusSheet,
  LiveActivityStrip,
  QueuedPromptStrip
} from './composer/ComposerAuxTrays';
import { ComposerContextChip } from './composer/ComposerCapsuleParts';
import { ComposerNoticeStrips } from './composer/ComposerNoticeStrips';
import { ComposerSnippetQuoteStrip } from './composer/ComposerSnippetQuoteStrip';
import { PastedSnippetPreviewModal } from './composer/PastedSnippetPreviewModal';
import { PeerMentionTray } from './composer/PeerMentionTray';
import type { PastedTextSnippet, QuotedMessageContext } from './composer/paste-snippet-model';
import type { PeerReferenceCandidate, ReferencedPeerChip } from './composer/peer-mention-model';
import { useComposerSendController } from './composer/useComposerSendController';
import { composerStyles as styles } from './composer/composer-styles';
import { PhoneComposerCapsule } from './composer/PhoneComposerCapsule';
import { WideComposerBar } from './composer/WideComposerBar';
import type { WideComposerToolbarModel } from './composer/wide-composer-model';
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
  isWideComposer?: boolean;
  wideToolbarModel?: WideComposerToolbarModel;
  sendCommandSeq?: number;
  steerCommandSeq?: number;
  activeQuote?: QuotedMessageContext | null;
  peerCandidates?: readonly PeerReferenceCandidate[];
  activePeerCapability?: PeerCollabCapability;
  initialPeerChips?: readonly ReferencedPeerChip[];
  initialPastedSnippets?: readonly PastedTextSnippet[];
  onClearQuote?: () => void;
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
  onOpenModelSheetSegment?: (segment: 'models' | 'computers') => void;
  onSelectReasoningEffort?: (effort: ReasoningEffortLevel) => void;
  onOpenAddModel?: () => void;
  onSend: (
    text: string,
    attachments: ChatImageAttachment[],
    fileAttachments: ChatFileAttachment[],
    referencedPeerAgentIds?: string[]
  ) => void;
  onSteerSend?: (
    text: string,
    attachments: ChatImageAttachment[],
    fileAttachments: ChatFileAttachment[],
    referencedPeerAgentIds?: string[]
  ) => void;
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
 * Floating monochrome Studio composer supporting Phone single-row pill (`< 768pt`)
 * and desktop-class 2-row `WideComposerBar` (`>= 768pt`), with multimodal attachments,
 * streaming dictation, live execution strip, and queue/steer controls.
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
  isWideComposer = false,
  wideToolbarModel,
  sendCommandSeq = 0,
  steerCommandSeq = 0,
  activeQuote,
  peerCandidates = [],
  activePeerCapability = 'bidirectional',
  initialPeerChips,
  initialPastedSnippets,
  onClearQuote,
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
  onOpenModelSheetSegment,
  onSelectReasoningEffort,
  onOpenAddModel,
  onSend,
  onSteerSend,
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
    peerCandidates,
    activePeerCapability,
    initialPeerChips,
    initialPastedSnippets,
    t,
    onChangeDraft
  });

  const hasAttachments = ui.images.length > 0 || ui.files.length > 0;
  const hasCollapsedSnippets = ui.pastedSnippets.length > 0 || ui.peerChips.length > 0;
  const hasSendableContent =
    draftText.trim().length > 0 || hasAttachments || hasCollapsedSnippets || Boolean(activeQuote);
  const isChoiceCustomState = Boolean(pendingChoice);
  const resolvedPlaceholder = isChoiceCustomState
    ? t.composerChoiceCustomPlaceholder
    : isRunning
      ? t.composerRunningSteerOrQueue
      : isPocketMode || Boolean(offlinePocketBannerText) || !activeHostName
        ? t.composerIdleGeneral
        : t.composerIdleHost(activeHostName);
  const resolvedBottomPadding = ui.keyboardVisible ? STUDIO_SPACING.md : Math.max(16, bottomInset + 6);
  const isMultilineOrAttached =
    hasAttachments || hasCollapsedSnippets || Boolean(activeQuote) || draftText.includes('\n') || draftText.length > 36;

  const { handlePressActionCircle } = useComposerSendController({
    draftText,
    effectiveHaptics,
    isRunning,
    isChoiceCustomState,
    isUnconfigured,
    hasSendableContent,
    pendingChoice,
    queuedPrompts,
    activeQuote,
    sendCommandSeq,
    steerCommandSeq,
    consumeAttachments: ui.consumeAttachments,
    onChangeDraft,
    onClearQuote,
    onSend,
    onSteerSend,
    onSubmitChoiceCustomAnswer,
    onStop,
    onConvertQueuedToSteer,
    onUnconfiguredSendAttempt
  });

  const snippetAndQuoteStrip = (
    <ComposerSnippetQuoteStrip
      pastedSnippets={ui.pastedSnippets}
      activeQuote={activeQuote}
      peerChips={ui.peerChips}
      highlightedPeerId={ui.highlightedPeerId}
      readOnlyNoticeVisible={ui.readOnlyNoticeVisible}
      palette={palette}
      t={t}
      hapticsEnabled={effectiveHaptics}
      onPressSnippet={(s) => ui.setPreviewingSnippet(s)}
      onRemoveSnippet={ui.handleRemoveSnippet}
      onClearQuote={onClearQuote}
      onPressPeerChip={ui.handlePressPeerChip}
      onRemovePeerChip={ui.handleRemovePeerChip}
      onDismissReadOnlyNotice={() => ui.setReadOnlyNoticeVisible(false)}
    />
  );

  return (
    <View style={[styles.dockOuter, { backgroundColor: palette.canvas, paddingBottom: resolvedBottomPadding }]}>
      <PeerMentionTray
        visible={ui.peerTrayVisible}
        candidates={ui.filteredPeerCandidates}
        activeCapability={activePeerCapability}
        palette={palette}
        t={t}
        hapticsEnabled={effectiveHaptics}
        onSelectCandidate={ui.handleSelectPeerCandidate}
        onClose={ui.handleClosePeerTray}
      />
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
      {!isWideComposer && contextPillLabel && onOpenModelSheet && !isVoiceActive && !dockedTray && !readonlySetupMode ? (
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
      ) : isWideComposer && wideToolbarModel ? (
        <WideComposerBar
          palette={palette}
          t={t}
          locale={locale}
          hapticsEnabled={effectiveHaptics}
          draftText={draftText}
          placeholder={resolvedPlaceholder}
          isRunning={isRunning}
          isChoiceCustomState={isChoiceCustomState}
          hasSendableContent={hasSendableContent}
          images={ui.images}
          files={ui.files}
          headerStrip={snippetAndQuoteStrip}
          voiceMode={voice.voiceMode}
          voiceMeter={voice.voiceMeter}
          voiceMeterBars={voice.voiceMeterBars}
          voiceSeconds={voice.voiceSeconds}
          voiceTriggerMode={voiceTriggerMode}
          slideCancelling={voice.slideCancelling}
          toolbarModel={wideToolbarModel}
          onChangeDraft={ui.handleDraftTextChange}
          onOpenPlusSheet={() => ui.setPlusSheetOpen(true)}
          onOpenModelSheetSegment={(seg) => {
            if (onOpenModelSheetSegment) onOpenModelSheetSegment(seg);
            else onOpenModelSheet?.();
          }}
          onSelectReasoningEffort={(effort) => onSelectReasoningEffort?.(effort)}
          onRemoveImage={(idx) => ui.setImages((p) => p.filter((_, i) => i !== idx))}
          onRemoveFile={(idx) => ui.setFiles((p) => p.filter((_, i) => i !== idx))}
          onCancelVoice={() => void voice.handleCancelVoice()}
          onFinishVoice={() => void voice.handleFinishVoice()}
          onMicPressIn={voice.handleMicPressIn}
          onMicTouchMove={voice.handleMicTouchMove}
          onMicPressOut={voice.handleMicPressOut}
          onPressSendOrAction={handlePressActionCircle}
          onStop={() => {
            triggerMediumImpactHaptic(effectiveHaptics);
            onStop();
          }}
        />
      ) : (
        <PhoneComposerCapsule
          palette={palette}
          t={t}
          locale={locale}
          hapticsEnabled={effectiveHaptics}
          draftText={draftText}
          placeholder={resolvedPlaceholder}
          isRunning={isRunning}
          isChoiceCustomState={isChoiceCustomState}
          hasAttachments={hasAttachments}
          hasSendableContent={hasSendableContent}
          isMultilineOrAttached={isMultilineOrAttached}
          images={ui.images}
          files={ui.files}
          headerStrip={snippetAndQuoteStrip}
          voiceMode={voice.voiceMode}
          voiceMeter={voice.voiceMeter}
          voiceMeterBars={voice.voiceMeterBars}
          voiceSeconds={voice.voiceSeconds}
          voiceTriggerMode={voiceTriggerMode}
          slideCancelling={voice.slideCancelling}
          onChangeDraft={ui.handleDraftTextChange}
          onOpenPlusSheet={() => ui.setPlusSheetOpen(true)}
          onRemoveImage={(idx) => ui.setImages((p) => p.filter((_, i) => i !== idx))}
          onRemoveFile={(idx) => ui.setFiles((p) => p.filter((_, i) => i !== idx))}
          onCancelVoice={() => void voice.handleCancelVoice()}
          onFinishVoice={() => void voice.handleFinishVoice()}
          onMicPressIn={voice.handleMicPressIn}
          onMicTouchMove={voice.handleMicTouchMove}
          onMicPressOut={voice.handleMicPressOut}
          onPressActionCircle={handlePressActionCircle}
        />
      )}

      <PastedSnippetPreviewModal
        snippet={ui.previewingSnippet}
        palette={palette}
        t={t}
        hapticsEnabled={effectiveHaptics}
        onClose={() => ui.setPreviewingSnippet(null)}
        onExpandInline={ui.handleExpandSnippetInline}
        onRemove={ui.handleRemoveSnippet}
      />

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
        onPickPeerAgent={peerCandidates.length > 0 ? ui.handleOpenPeerPickerFromPlus : undefined}
      />
    </View>
  );
}
