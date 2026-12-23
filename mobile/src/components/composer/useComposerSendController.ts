import { useCallback, useEffect, useRef } from 'react';
import { Keyboard } from 'react-native';
import type {
  ChatFileAttachment,
  ChatImageAttachment,
  MobileReferencedPeerSnapshot,
  QueuedMobilePrompt,
  UserChoiceRequest
} from '../../core';
import { triggerLightImpactHaptic, triggerMediumImpactHaptic, triggerSelectionHaptic } from '../../utils/native-bridge';
import {
  assemblePromptWithSnippetsAndQuote,
  type PastedTextSnippet,
  type QuotedMessageContext
} from './paste-snippet-model';

export interface UseComposerSendControllerParams {
  draftText: string;
  effectiveHaptics: boolean;
  isRunning: boolean;
  isChoiceCustomState: boolean;
  isUnconfigured: boolean;
  hasSendableContent: boolean;
  pendingChoice?: UserChoiceRequest;
  queuedPrompts: readonly QueuedMobilePrompt[];
  activeQuote?: QuotedMessageContext | null;
  sendCommandSeq: number;
  steerCommandSeq: number;
  consumeAttachments: () => {
    outImgs: ChatImageAttachment[];
    outFiles: ChatFileAttachment[];
    outSnippets: PastedTextSnippet[];
    outPeerIds?: string[];
    outPeerSnapshots?: MobileReferencedPeerSnapshot[];
  };
  onChangeDraft: (text: string) => void;
  onClearQuote?: () => void;
  onSend: (
    text: string,
    attachments: ChatImageAttachment[],
    fileAttachments: ChatFileAttachment[],
    referencedPeerAgentIds?: string[],
    referencedPeers?: MobileReferencedPeerSnapshot[]
  ) => void;
  onSteerSend?: (
    text: string,
    attachments: ChatImageAttachment[],
    fileAttachments: ChatFileAttachment[],
    referencedPeerAgentIds?: string[],
    referencedPeers?: MobileReferencedPeerSnapshot[]
  ) => void;
  onSubmitChoiceCustomAnswer?: (choice: UserChoiceRequest, customText: string) => void;
  onStop: () => void;
  onConvertQueuedToSteer: (queueId: string) => void;
  onUnconfiguredSendAttempt?: () => void;
}

export function useComposerSendController({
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
  consumeAttachments,
  onChangeDraft,
  onClearQuote,
  onSend,
  onSteerSend,
  onSubmitChoiceCustomAnswer,
  onStop,
  onConvertQueuedToSteer,
  onUnconfiguredSendAttempt
}: UseComposerSendControllerParams) {
  const dispatchComposedPrompt = useCallback(
    (asSteer = false) => {
      triggerLightImpactHaptic(effectiveHaptics);
      const { outImgs, outFiles, outSnippets, outPeerIds, outPeerSnapshots } = consumeAttachments();
      const assembled = assemblePromptWithSnippetsAndQuote(draftText, outSnippets, activeQuote);
      const peerIds = outPeerIds && outPeerIds.length > 0 ? outPeerIds : undefined;
      const peerSnapshots = outPeerSnapshots && outPeerSnapshots.length > 0 ? outPeerSnapshots : undefined;
      onClearQuote?.();
      if (asSteer && onSteerSend) onSteerSend(assembled, outImgs, outFiles, peerIds, peerSnapshots);
      else onSend(assembled, outImgs, outFiles, peerIds, peerSnapshots);
    },
    [activeQuote, consumeAttachments, draftText, effectiveHaptics, onClearQuote, onSend, onSteerSend]
  );

  const handlePressActionCircle = useCallback(() => {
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
      dispatchComposedPrompt(false);
      return;
    }
    if (isRunning) {
      triggerMediumImpactHaptic(effectiveHaptics);
      onStop();
    }
  }, [
    dispatchComposedPrompt,
    draftText,
    effectiveHaptics,
    hasSendableContent,
    isChoiceCustomState,
    isRunning,
    isUnconfigured,
    onChangeDraft,
    onSend,
    onStop,
    onSubmitChoiceCustomAnswer,
    onUnconfiguredSendAttempt,
    pendingChoice
  ]);

  const handledSendSeqRef = useRef(sendCommandSeq);
  useEffect(() => {
    if (sendCommandSeq > handledSendSeqRef.current) {
      handledSendSeqRef.current = sendCommandSeq;
      if (hasSendableContent || (isChoiceCustomState && Boolean(draftText.trim()))) {
        handlePressActionCircle();
      }
    }
  }, [draftText, handlePressActionCircle, hasSendableContent, isChoiceCustomState, sendCommandSeq]);

  const handledSteerSeqRef = useRef(steerCommandSeq);
  useEffect(() => {
    if (steerCommandSeq > handledSteerSeqRef.current) {
      handledSteerSeqRef.current = steerCommandSeq;
      if (hasSendableContent) dispatchComposedPrompt(true);
      else if (queuedPrompts[0]) onConvertQueuedToSteer(queuedPrompts[0].id);
    }
  }, [dispatchComposedPrompt, hasSendableContent, onConvertQueuedToSteer, queuedPrompts, steerCommandSeq]);

  return { handlePressActionCircle };
}
