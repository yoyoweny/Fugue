import { useEffect, useMemo, useRef, useState } from 'react';
import { Keyboard, Platform } from 'react-native';
import {
  cancelAnimation,
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withSequence,
  withTiming
} from 'react-native-reanimated';
import type { PeerCollabCapability } from '@fugue/protocol';
import type {
  ChatFileAttachment,
  ChatImageAttachment,
  MobileChatMessage,
  MobileReferencedPeerSnapshot,
  RetractedQueueAssets,
  SwarmSessionSnapshot
} from '../../core';
import type { ExternalComposerInsertCommand } from './composer-types';
import { translateToolActionVerb, type MobileStrings } from '../../i18n/mobile-i18n';
import {
  capturePhotoWithCamera,
  pickImageFromLibrary,
  pickTextOrCodeDocument,
  triggerSelectionHaptic
} from '../../utils/native-bridge';
import { summarizeToolTarget } from './ComposerCapsuleParts';
import {
  detectLargePasteChange,
  type PastedTextSnippet
} from './paste-snippet-model';
import {
  buildPeerChipFromCandidate,
  detectAtMentionTrigger,
  filterPeerMentionCandidates,
  stripTrailingMentionToken,
  upsertPeerChipDeduplicated,
  type PeerReferenceCandidate,
  type ReferencedPeerChip
} from './peer-mention-model';

export interface UseComposerStateParams {
  isRunning: boolean;
  isVoiceActive: boolean;
  activeTargetKey?: string;
  queuedPromptsCount?: number;
  externalInsertCommand?: ExternalComposerInsertCommand | null;
  onConsumeRetractedAssets?: () => RetractedQueueAssets | null;
  activeMessages: readonly MobileChatMessage[];
  activeSwarm?: SwarmSessionSnapshot | null;
  draftText: string;
  effectiveHaptics: boolean;
  peerCandidates?: readonly PeerReferenceCandidate[];
  activePeerCapability?: PeerCollabCapability;
  initialPeerChips?: readonly ReferencedPeerChip[];
  initialPastedSnippets?: readonly PastedTextSnippet[];
  t: MobileStrings;
  onChangeDraft: (text: string) => void;
}

/**
 * Local UI state, live execution summary, animations, and attachment pickers for MobileComposer.
 */
export function useComposerState({
  isRunning,
  isVoiceActive,
  activeTargetKey,
  queuedPromptsCount = 0,
  externalInsertCommand,
  onConsumeRetractedAssets,
  activeMessages,
  activeSwarm,
  draftText,
  effectiveHaptics,
  peerCandidates = [],
  activePeerCapability = 'bidirectional',
  initialPeerChips,
  initialPastedSnippets,
  t,
  onChangeDraft
}: UseComposerStateParams) {
  const [plusSheetOpen, setPlusSheetOpen] = useState(false);
  const [images, setImages] = useState<ChatImageAttachment[]>([]);
  const [files, setFiles] = useState<ChatFileAttachment[]>([]);
  const [pastedSnippets, setPastedSnippets] = useState<PastedTextSnippet[]>(() =>
    initialPastedSnippets ? [...initialPastedSnippets] : []
  );
  const [previewingSnippet, setPreviewingSnippet] = useState<PastedTextSnippet | null>(null);
  const [peerChips, setPeerChips] = useState<ReferencedPeerChip[]>(() =>
    initialPeerChips ? [...initialPeerChips] : []
  );
  const [manualPeerTrayOpen, setManualPeerTrayOpen] = useState(false);
  const [dismissedAtPos, setDismissedAtPos] = useState<number | null>(null);
  const [highlightedPeerId, setHighlightedPeerId] = useState<string | null>(null);
  const [readOnlyNoticeVisible, setReadOnlyNoticeVisible] = useState(false);
  const [keyboardVisible, setKeyboardVisible] = useState(false);
  const [nowTick, setNowTick] = useState(() => Date.now());
  const fallbackRunStartRef = useRef<number>(Date.now());
  const prevTargetKeyRef = useRef<string | undefined>(activeTargetKey);
  const handledExternalInsertSeqRef = useRef<number>(0);

  useEffect(() => {
    if (prevTargetKeyRef.current === activeTargetKey) return;
    prevTargetKeyRef.current = activeTargetKey;
    setPlusSheetOpen(false);
    setImages([]);
    setFiles([]);
    setPastedSnippets([]);
    setPreviewingSnippet(null);
    setPeerChips([]);
    setManualPeerTrayOpen(false);
    setDismissedAtPos(null);
    setHighlightedPeerId(null);
    setReadOnlyNoticeVisible(false);
  }, [activeTargetKey]);

  useEffect(() => {
    const restored = onConsumeRetractedAssets?.();
    if (!restored) return;
    if (restored.attachments?.length) {
      setImages((prev) => {
        const seen = new Set(prev.map((x) => x.id));
        return [...prev, ...restored.attachments!.filter((x) => !seen.has(x.id))];
      });
    }
    if (restored.fileAttachments?.length) {
      setFiles((prev) => {
        const seen = new Set(prev.map((x) => x.id));
        return [...prev, ...restored.fileAttachments!.filter((x) => !seen.has(x.id))];
      });
    }
    if (restored.referencedPeers?.length) {
      setPeerChips((prev) => {
        let next = [...prev];
        for (const peer of restored.referencedPeers!) {
          next = upsertPeerChipDeduplicated(next, {
            agentId: peer.agentId,
            displayName: peer.displayName,
            engineType: peer.engineType,
            projectId: peer.projectId ?? '',
            projectName: peer.projectName ?? '',
            readOnly: Boolean(peer.readOnly)
          }).next;
        }
        return next;
      });
    }
  }, [queuedPromptsCount, draftText, onConsumeRetractedAssets]);

  useEffect(() => {
    if (!externalInsertCommand || externalInsertCommand.seq <= handledExternalInsertSeqRef.current) {
      return;
    }
    handledExternalInsertSeqRef.current = externalInsertCommand.seq;
    if (externalInsertCommand.kind === 'peer') {
      const chip = buildPeerChipFromCandidate(externalInsertCommand.candidate, activePeerCapability);
      let dupId: string | null = null;
      setPeerChips((prev) => {
        const res = upsertPeerChipDeduplicated(prev, chip);
        dupId = res.duplicateId;
        return res.next;
      });
      if (dupId) {
        setHighlightedPeerId(dupId);
        setTimeout(() => setHighlightedPeerId((cur) => (cur === dupId ? null : cur)), 180);
      }
      return;
    }
    const rawName =
      externalInsertCommand.fileName ||
      externalInsertCommand.filePath.split('/').pop() ||
      externalInsertCommand.filePath;
    const dotIdx = rawName.lastIndexOf('.');
    const ext = dotIdx > 0 ? rawName.slice(dotIdx + 1).toLowerCase() : 'text';
    const format: ChatFileAttachment['format'] =
      ext === 'md' || ext === 'markdown' ? 'markdown' : ext === 'html' || ext === 'htm' ? 'html' : 'text';
    const content = externalInsertCommand.textContent ?? `@${externalInsertCommand.filePath}`;
    const doc: ChatFileAttachment = {
      id: `file-ref-${externalInsertCommand.filePath}`,
      fileName: rawName,
      format,
      textContent: content,
      sizeBytes: content.length
    };
    setFiles((prev) => (prev.some((f) => f.id === doc.id) ? prev : [...prev, doc]));
  }, [activePeerCapability, externalInsertCommand]);

  useEffect(() => {
    const showEvent = Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow';
    const hideEvent = Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide';
    const s1 = Keyboard.addListener(showEvent, () => setKeyboardVisible(true));
    const s2 = Keyboard.addListener(hideEvent, () => setKeyboardVisible(false));
    return () => {
      s1.remove();
      s2.remove();
    };
  }, []);

  useEffect(() => {
    if (!isRunning) return;
    fallbackRunStartRef.current = Date.now();
    setNowTick(Date.now());
    const interval = setInterval(() => setNowTick(Date.now()), 1_000);
    return () => clearInterval(interval);
  }, [isRunning]);

  const pulseOpacity = useSharedValue(1);
  useEffect(() => {
    if (isRunning || isVoiceActive) {
      pulseOpacity.value = withRepeat(
        withSequence(withTiming(0.35, { duration: 640 }), withTiming(1, { duration: 640 })),
        -1,
        false
      );
    } else {
      cancelAnimation(pulseOpacity);
      pulseOpacity.value = 1;
    }
  }, [isRunning, isVoiceActive, pulseOpacity]);
  const pulseDotStyle = useAnimatedStyle(() => ({ opacity: pulseOpacity.value }));

  const latestRunningAssistant = useMemo(() => {
    for (let i = activeMessages.length - 1; i >= 0; i -= 1) {
      const m = activeMessages[i];
      if (m?.role === 'assistant' && (m.streaming || m.toolSteps?.some((s) => s.status === 'running'))) {
        return m;
      }
    }
    return undefined;
  }, [activeMessages]);

  const runningTool = latestRunningAssistant?.toolSteps?.slice().reverse().find((s) => s.status === 'running');
  const liveKind: 'swarm' | 'tool' | 'thinking' =
    activeSwarm && activeSwarm.status === 'active' && activeSwarm.workers.length > 0
      ? 'swarm'
      : runningTool
        ? 'tool'
        : 'thinking';
  const liveLabel =
    liveKind === 'swarm' && activeSwarm
      ? t.liveSwarmWorking(
          activeSwarm.workers.filter((w) => w.state === 'working').length,
          activeSwarm.workers.length
        )
      : liveKind === 'tool' && runningTool
        ? t.toolRunningAction(translateToolActionVerb(runningTool.toolName, t), summarizeToolTarget(runningTool))
        : t.liveThinking;

  const consumeAttachments = () => {
    const outImgs = [...images];
    const outFiles = [...files];
    const outSnippets = [...pastedSnippets];
    const outPeerIds = peerChips.map((c) => c.agentId);
    const outPeerSnapshots: MobileReferencedPeerSnapshot[] = peerChips.map((c) => ({
      agentId: c.agentId,
      displayName: c.displayName,
      engineType: c.engineType,
      ...(c.projectId ? { projectId: c.projectId } : {}),
      ...(c.projectName ? { projectName: c.projectName } : {}),
      readOnly: c.readOnly
    }));
    setImages([]);
    setFiles([]);
    setPastedSnippets([]);
    setPeerChips([]);
    setPreviewingSnippet(null);
    setReadOnlyNoticeVisible(false);
    setManualPeerTrayOpen(false);
    return { outImgs, outFiles, outSnippets, outPeerIds, outPeerSnapshots };
  };

  const atMatch = useMemo(() => detectAtMentionTrigger(draftText), [draftText]);
  const isAtTriggered = atMatch !== null && dismissedAtPos !== atMatch.triggerStart;
  const peerTrayVisible = !isVoiceActive && (manualPeerTrayOpen || isAtTriggered);
  const filteredPeerCandidates = useMemo(
    () =>
      filterPeerMentionCandidates(
        peerCandidates,
        isAtTriggered && atMatch ? atMatch.query : ''
      ),
    [atMatch, isAtTriggered, peerCandidates]
  );

  const handleSelectPeerCandidate = (candidate: PeerReferenceCandidate) => {
    const nextChip = buildPeerChipFromCandidate(candidate, activePeerCapability);
    const { next, duplicateId } = upsertPeerChipDeduplicated(peerChips, nextChip);
    setPeerChips(next);
    if (duplicateId) {
      setHighlightedPeerId(duplicateId);
      setTimeout(() => setHighlightedPeerId((cur) => (cur === duplicateId ? null : cur)), 180);
    }
    if (isAtTriggered && atMatch) {
      onChangeDraft(stripTrailingMentionToken(draftText, atMatch.triggerStart));
    }
    setManualPeerTrayOpen(false);
    setDismissedAtPos(null);
  };

  const handleRemovePeerChip = (agentId: string) => {
    setPeerChips((prev) => prev.filter((c) => c.agentId !== agentId));
    setReadOnlyNoticeVisible(false);
  };

  const handlePressPeerChip = (chip: ReferencedPeerChip) => {
    if (chip.readOnly) {
      setReadOnlyNoticeVisible((v) => !v);
    }
  };

  const handleClosePeerTray = () => {
    setManualPeerTrayOpen(false);
    if (atMatch) setDismissedAtPos(atMatch.triggerStart);
  };

  const handleOpenPeerPickerFromPlus = () => {
    triggerSelectionHaptic(effectiveHaptics);
    setPlusSheetOpen(false);
    setManualPeerTrayOpen(true);
  };

  const handleDraftTextChange = (nextText: string) => {
    const detected = detectLargePasteChange(draftText, nextText);
    if (detected) {
      triggerSelectionHaptic(effectiveHaptics);
      setPastedSnippets((prev) => [...prev, detected.collapsedSnippet]);
      onChangeDraft(detected.remainingDraft);
      return;
    }
    onChangeDraft(nextText);
  };

  const handleRemoveSnippet = (snippetId: string) => {
    setPastedSnippets((prev) => prev.filter((s) => s.id !== snippetId));
  };

  const handleExpandSnippetInline = (snippet: PastedTextSnippet) => {
    setPastedSnippets((prev) => prev.filter((s) => s.id !== snippet.id));
    const trimmed = draftText;
    const nextDraft = trimmed ? `${snippet.text}\n\n${trimmed}` : snippet.text;
    onChangeDraft(nextDraft);
  };

  const handleCaptureCamera = async () => {
    triggerSelectionHaptic(effectiveHaptics);
    setPlusSheetOpen(false);
    const shot = await capturePhotoWithCamera();
    if (shot) setImages((prev) => [...prev, shot]);
  };

  const handlePickPhoto = async () => {
    triggerSelectionHaptic(effectiveHaptics);
    setPlusSheetOpen(false);
    const photo = await pickImageFromLibrary();
    if (photo) setImages((prev) => [...prev, photo]);
  };

  const handlePickFile = async () => {
    triggerSelectionHaptic(effectiveHaptics);
    setPlusSheetOpen(false);
    const doc = await pickTextOrCodeDocument();
    if (doc) setFiles((prev) => [...prev, doc]);
  };

  const handleInsertSlash = (cmd: string) => {
    triggerSelectionHaptic(effectiveHaptics);
    setPlusSheetOpen(false);
    const trimmed = draftText.trimStart();
    onChangeDraft(trimmed.startsWith('/') ? trimmed.replace(/^\/\S+\s*/, `${cmd} `) : `${cmd} ${trimmed}`);
  };

  return {
    plusSheetOpen,
    setPlusSheetOpen,
    images,
    setImages,
    files,
    setFiles,
    pastedSnippets,
    previewingSnippet,
    setPreviewingSnippet,
    peerChips,
    highlightedPeerId,
    readOnlyNoticeVisible,
    setReadOnlyNoticeVisible,
    peerTrayVisible,
    filteredPeerCandidates,
    keyboardVisible,
    nowTick,
    pulseDotStyle,
    liveKind,
    liveLabel,
    liveStartTs: latestRunningAssistant?.startedAt ?? latestRunningAssistant?.createdAt ?? fallbackRunStartRef.current,
    consumeAttachments,
    handleSelectPeerCandidate,
    handleRemovePeerChip,
    handlePressPeerChip,
    handleClosePeerTray,
    handleOpenPeerPickerFromPlus,
    handleDraftTextChange,
    handleRemoveSnippet,
    handleExpandSnippetInline,
    handleCaptureCamera,
    handlePickPhoto,
    handlePickFile,
    handleInsertSlash
  };
}
