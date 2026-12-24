import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import type { ChatFileAttachment, ChatImageAttachment } from '@fugue/protocol';
import { getMessages } from '../../i18n';
import { ownRecordGet } from '../../state/helpers/preferences-storage';
import type { ArtifactPreviewLanguage } from '../../state/workbench-types';
import {
  dedupeDiffCards,
  extractUserTurnEntries,
  mapResolvedChoicesToMessages,
  resolveWorkingStatusLabel
} from './thread-metrics';
import { BottomPinController } from './scroll-pin-controller';
import type { ChatStageProps } from './types';

export const BACK_TO_BOTTOM_THRESHOLD_PX = 120;

export interface UseStageControllerParams {
  props: ChatStageProps;
  composerKey: string;
  hasAnyActiveModel: boolean;
  scrollContainerRef: RefObject<HTMLDivElement | null>;
  scrollEndRef: RefObject<HTMLDivElement | null>;
  draftRef: RefObject<string>;
  clearDraftForKey: (targetKey: string) => void;
  setSubmitError: (next: string | null) => void;
  setRewindConfirmMsgId: (next: string | null) => void;
  setLightboxImage: (next: { src: string; alt: string } | null) => void;
}

export function useStageController({
  props,
  composerKey,
  hasAnyActiveModel,
  scrollContainerRef,
  scrollEndRef,
  draftRef,
  clearDraftForKey,
  setSubmitError,
  setRewindConfirmMsgId,
  setLightboxImage
}: UseStageControllerParams) {
  const {
    locale,
    activeAgent,
    messages,
    activeActivity,
    diffs,
    approvals,
    pendingChoices = [],
    resolvedChoices = [],
    initialScrollTop,
    onScrollTopChange,
    onCompactSession,
    onSendPrompt,
    onRetryFailedMessage,
    onForkFromMessage,
    onRewindToMessage,
    onOpenCitation,
    onPreviewArtifact,
    onOpenSettings,
    onNewStandaloneChat
  } = props;

  const m = getMessages(locale);
  const [submittingByKey, setSubmittingByKey] = useState<Record<string, boolean>>({});
  const [busyMsgActionId, setBusyMsgActionId] = useState<string | null>(null);
  const busyMsgActionRef = useRef(false);
  const [showBackToBottom, setShowBackToBottom] = useState(false);
  const [elapsedSec, setElapsedSec] = useState(0);
  const isNearBottomRef = useRef(true);
  const prevMessagesCountRef = useRef(messages.length);
  const bottomPinRef = useRef<BottomPinController | null>(null);
  if (!bottomPinRef.current) {
    bottomPinRef.current = new BottomPinController();
  }

  const callbacksRef = useRef({
    activeAgentId: activeAgent?.agentId,
    onScrollTopChange,
    onOpenCitation,
    onPreviewArtifact,
    onOpenSettings,
    onRetryFailedMessage,
    onSendPrompt,
    onForkFromMessage,
    onRewindToMessage
  });
  callbacksRef.current = {
    activeAgentId: activeAgent?.agentId,
    onScrollTopChange,
    onOpenCitation,
    onPreviewArtifact,
    onOpenSettings,
    onRetryFailedMessage,
    onSendPrompt,
    onForkFromMessage,
    onRewindToMessage
  };

  const stableOnOpenCitation = useCallback(
    (docId: string, startLine: number, endLine: number) =>
      callbacksRef.current.onOpenCitation(docId, startLine, endLine),
    []
  );
  const stableOnPreviewArtifact = useCallback(
    (lang: ArtifactPreviewLanguage, code: string) =>
      callbacksRef.current.onPreviewArtifact?.(lang, code),
    []
  );
  const stableOnOpenLightbox = useCallback(
    (src: string, alt: string) => setLightboxImage({ src, alt }),
    [setLightboxImage]
  );
  const stableOnOpenSettings = useCallback(() => callbacksRef.current.onOpenSettings(), []);
  const stableOnRetryError = useCallback((errorMsgId: string, prompt: string) => {
    if (callbacksRef.current.onRetryFailedMessage) {
      void callbacksRef.current.onRetryFailedMessage(errorMsgId, prompt);
    } else {
      void callbacksRef.current.onSendPrompt(prompt);
    }
  }, []);
  const stableOnForkFromMessage = useCallback(
    (messageId: string, meta?: { lastMessageId?: string; runId?: string }) => {
      const handler = callbacksRef.current.onForkFromMessage;
      if (!handler || busyMsgActionRef.current) return;
      busyMsgActionRef.current = true;
      setBusyMsgActionId(messageId);
      setSubmitError(null);
      void Promise.resolve(handler(messageId, meta))
        .catch((err) => setSubmitError(err instanceof Error ? err.message : String(err)))
        .finally(() => {
          busyMsgActionRef.current = false;
          setBusyMsgActionId((prev) => (prev === messageId ? null : prev));
        });
    },
    [setSubmitError]
  );
  const executeRewindToMessage = useCallback(
    (messageId: string, restoreFiles?: boolean) => {
      const handler = callbacksRef.current.onRewindToMessage;
      if (!handler || busyMsgActionRef.current) return;
      busyMsgActionRef.current = true;
      setBusyMsgActionId(messageId);
      setSubmitError(null);
      void Promise.resolve(
        handler(messageId, draftRef.current ?? '', restoreFiles ? { restoreFiles: true } : undefined)
      )
        .catch((err) => setSubmitError(err instanceof Error ? err.message : String(err)))
        .finally(() => {
          busyMsgActionRef.current = false;
          setBusyMsgActionId((prev) => (prev === messageId ? null : prev));
        });
    },
    [draftRef, setSubmitError]
  );
  const stableOnRewindToMessage = useCallback(
    (messageId: string, hasCheckpoint?: boolean) => {
      if (hasCheckpoint) {
        setRewindConfirmMsgId(messageId);
        return;
      }
      executeRewindToMessage(messageId, false);
    },
    [executeRewindToMessage, setRewindConfirmMsgId]
  );

  const pendingApprovals = useMemo(
    () => approvals.filter((a) => a.status === 'pending'),
    [approvals]
  );
  const activeAgentPendingApprovals = useMemo(
    () => (activeAgent ? pendingApprovals.filter((a) => a.agentId === activeAgent.agentId) : []),
    [activeAgent, pendingApprovals]
  );
  const isWorking = activeAgent?.lifecycleState === 'WORKING';
  const isAwaitingApproval = activeAgent?.lifecycleState === 'AWAITING_APPROVAL';
  const isSendBlocked = Boolean(ownRecordGet(submittingByKey, composerKey));
  const isComposerLocked = Boolean(isWorking || isSendBlocked);

  useEffect(() => {
    if (!isWorking) {
      setElapsedSec(0);
      return;
    }
    const baseStartedAt = activeActivity?.startedAt ?? Date.now();
    const update = () =>
      setElapsedSec(Math.max(0, Math.floor((Date.now() - baseStartedAt) / 1000)));
    update();
    const timer = window.setInterval(update, 1000);
    return () => window.clearInterval(timer);
  }, [isWorking, activeActivity?.startedAt]);

  const { dedupedDiffs, diffTotals } = useMemo(() => dedupeDiffCards(diffs), [diffs]);
  const { resolvedChoicesByMsgId, orphanResolvedChoices } = useMemo(
    () => mapResolvedChoicesToMessages(messages, resolvedChoices),
    [messages, resolvedChoices]
  );
  const { userTurns, userTurnIndexByMsgId } = useMemo(
    () => extractUserTurnEntries(messages),
    [messages]
  );

  const lastMessage = messages[messages.length - 1];
  const isStreamingLastMessage = Boolean(lastMessage?.role === 'assistant' && lastMessage.streaming);
  const hasActiveStreamingText = Boolean(
    lastMessage?.role === 'assistant' && lastMessage.streaming && lastMessage.text.trim().length > 0
  );
  const hasRunningToolStepInLastMessage = Boolean(
    lastMessage?.role === 'assistant' &&
      lastMessage.streaming &&
      lastMessage.toolSteps?.some((step) => step.status === 'running')
  );
  const hasCompletedToolsInLastMessage = Boolean(
    lastMessage?.role === 'assistant' &&
      lastMessage.streaming &&
      (lastMessage.toolSteps?.length ?? 0) > 0 &&
      !hasRunningToolStepInLastMessage
  );
  const showWorkingStatusRow = Boolean(
    isWorking &&
      !hasRunningToolStepInLastMessage &&
      (activeActivity?.phase === 'tool' || !hasActiveStreamingText) &&
      activeAgentPendingApprovals.length === 0 &&
      pendingChoices.length === 0
  );
  const workingLabel = resolveWorkingStatusLabel(activeActivity, hasCompletedToolsInLastMessage, m);
  const { lastUserPrompt, latestErrorMsgId } = useMemo(() => {
    let foundUserPrompt: string | undefined;
    let foundErrorId: string | undefined;
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      const item = messages[i];
      if (!item) continue;
      if (foundUserPrompt === undefined && item.role === 'user') foundUserPrompt = item.text;
      if (foundErrorId === undefined && item.kind === 'error') foundErrorId = item.id;
      if (foundUserPrompt !== undefined && foundErrorId !== undefined) break;
    }
    return { lastUserPrompt: foundUserPrompt, latestErrorMsgId: foundErrorId };
  }, [messages]);
  const streamScrollRafRef = useRef<number | null>(null);

  const syncNearBottomState = useCallback((container: Pick<HTMLDivElement, 'scrollHeight' | 'scrollTop' | 'clientHeight'>) => {
    const dist = container.scrollHeight - container.scrollTop - container.clientHeight;
    isNearBottomRef.current = dist <= 80;
    setShowBackToBottom(dist > BACK_TO_BOTTOM_THRESHOLD_PX);
  }, []);

  const handleMessagesScroll = useCallback(() => {
    const container = scrollContainerRef.current;
    if (!container) return;
    if (bottomPinRef.current?.isActive()) {
      isNearBottomRef.current = true;
      setShowBackToBottom(false);
      return;
    }
    syncNearBottomState(container);
    if (activeAgent?.agentId) {
      onScrollTopChange?.(activeAgent.agentId, container.scrollTop);
    }
  }, [activeAgent?.agentId, onScrollTopChange, scrollContainerRef, syncNearBottomState]);

  const scrollToBottom = useCallback(() => {
    const container = scrollContainerRef.current;
    if (!container) return;
    isNearBottomRef.current = true;
    setShowBackToBottom(false);
    bottomPinRef.current?.start(container, (reason, target) => {
      if (reason === 'user' || reason === 'disposed') return;
      syncNearBottomState(target);
      const agentId = callbacksRef.current.activeAgentId;
      if (agentId) callbacksRef.current.onScrollTopChange?.(agentId, target.scrollTop);
    });
  }, [scrollContainerRef, syncNearBottomState]);

  useEffect(() => () => {
    bottomPinRef.current?.dispose();
    if (streamScrollRafRef.current !== null && typeof window !== 'undefined') {
      window.cancelAnimationFrame(streamScrollRafRef.current);
      streamScrollRafRef.current = null;
    }
  }, []);

  const initialScrollTopRef = useRef(initialScrollTop);
  initialScrollTopRef.current = initialScrollTop;
  useEffect(() => {
    const container = scrollContainerRef.current;
    if (!container) {
      bottomPinRef.current?.dispose();
      isNearBottomRef.current = true;
      return;
    }
    const savedTop = initialScrollTopRef.current;
    if (typeof savedTop === 'number' && savedTop > 0) {
      bottomPinRef.current?.dispose();
      container.scrollTop = savedTop;
      syncNearBottomState(container);
    } else {
      scrollToBottom();
    }
    return () => bottomPinRef.current?.dispose();
  }, [activeAgent?.agentId, scrollContainerRef, scrollToBottom, syncNearBottomState]);

  useEffect(() => {
    const prevCount = prevMessagesCountRef.current;
    prevMessagesCountRef.current = messages.length;
    if (!isNearBottomRef.current || bottomPinRef.current?.isActive()) return;
    const container = scrollContainerRef.current;
    if (!container) return;
    if (isStreamingLastMessage) {
      if (streamScrollRafRef.current === null && typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
        streamScrollRafRef.current = window.requestAnimationFrame(() => {
          streamScrollRafRef.current = null;
          if (!isNearBottomRef.current || bottomPinRef.current?.isActive()) return;
          const el = scrollContainerRef.current;
          if (el) el.scrollTop = el.scrollHeight;
        });
      } else if (typeof window === 'undefined' || typeof window.requestAnimationFrame !== 'function') {
        container.scrollTop = container.scrollHeight;
      }
    } else if (prevCount === 0 && messages.length > 0) {
      scrollToBottom();
    } else if (
      messages.length > 0 ||
      showWorkingStatusRow ||
      activeAgentPendingApprovals.length > 0 ||
      pendingChoices.length > 0
    ) {
      scrollEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
    }
  }, [
    messages.length,
    lastMessage?.text.length,
    lastMessage?.thinking?.length,
    isStreamingLastMessage,
    showWorkingStatusRow,
    activeAgentPendingApprovals.length,
    pendingChoices.length,
    scrollContainerRef,
    scrollEndRef,
    scrollToBottom
  ]);

  const triggerPromptSend = async (
    promptText: string,
    clearDraft: boolean,
    promptAttachments?: readonly ChatImageAttachment[],
    promptFileAttachments?: readonly ChatFileAttachment[],
    referencedPeerAgentIds?: readonly string[],
    options?: { forceSteer?: boolean }
  ) => {
    const trimmed = promptText.trim();
    const attached = promptAttachments ?? [];
    const fileAttached = promptFileAttachments ?? [];
    const peerIds = referencedPeerAgentIds ?? [];
    if (
      (!trimmed && attached.length === 0 && fileAttached.length === 0 && peerIds.length === 0) ||
      isSendBlocked
    ) {
      return;
    }
    const sendingKey = composerKey;
    if ((trimmed === '/new' || trimmed === '/clear') && attached.length === 0 && fileAttached.length === 0) {
      if (clearDraft) clearDraftForKey(sendingKey);
      setSubmitError(null);
      onNewStandaloneChat();
      return;
    }
    if (/^\/compact(?:\s+|$)/i.test(trimmed) && attached.length === 0 && fileAttached.length === 0) {
      const focus = trimmed.replace(/^\/compact/i, '').trim() || undefined;
      if (clearDraft) clearDraftForKey(sendingKey);
      setSubmitError(null);
      if (onCompactSession) await onCompactSession(focus);
      return;
    }
    if (!hasAnyActiveModel) {
      onOpenSettings();
      return;
    }
    if (isWorking && !options?.forceSteer && props.onEnqueueMidRunFollowup) {
      props.onEnqueueMidRunFollowup({
        text: trimmed,
        ...(attached.length > 0 ? { attachments: attached } : {}),
        ...(fileAttached.length > 0 ? { fileAttachments: fileAttached } : {}),
        ...(referencedPeerAgentIds && referencedPeerAgentIds.length > 0
          ? { referencedPeerAgentIds }
          : {})
      });
      if (clearDraft) clearDraftForKey(sendingKey);
      setSubmitError(null);
      return;
    }
    setSubmitError(null);
    setSubmittingByKey((prev) => ({ ...prev, [sendingKey]: true }));
    try {
      await onSendPrompt(
        trimmed,
        attached.length > 0 ? attached : undefined,
        fileAttached.length > 0 ? fileAttached : undefined,
        referencedPeerAgentIds && referencedPeerAgentIds.length > 0
          ? referencedPeerAgentIds
          : undefined
      );
      if (clearDraft) clearDraftForKey(sendingKey);
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmittingByKey((prev) => {
        if (!Object.hasOwn(prev, sendingKey)) return prev;
        const copy = { ...prev };
        delete copy[sendingKey];
        return copy;
      });
    }
  };

  return {
    busyMsgActionId,
    showBackToBottom,
    elapsedSec,
    pendingApprovals,
    activeAgentPendingApprovals,
    isWorking,
    isAwaitingApproval,
    isSendBlocked,
    isComposerLocked,
    dedupedDiffs,
    diffTotals,
    showWorkingStatusRow,
    workingLabel,
    resolvedChoicesByMsgId,
    orphanResolvedChoices,
    userTurns,
    userTurnIndexByMsgId,
    lastUserPrompt,
    latestErrorMsgId,
    handleMessagesScroll,
    scrollToBottom,
    triggerPromptSend,
    executeRewindToMessage,
    stableOnOpenCitation,
    stableOnPreviewArtifact,
    stableOnOpenLightbox,
    stableOnOpenSettings,
    stableOnRetryError,
    stableOnForkFromMessage,
    stableOnRewindToMessage
  };
}
