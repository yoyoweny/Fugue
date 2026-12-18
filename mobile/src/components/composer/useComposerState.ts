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
import type {
  ChatFileAttachment,
  ChatImageAttachment,
  MobileChatMessage,
  SwarmSessionSnapshot
} from '../../core';
import { translateToolActionVerb, type MobileStrings } from '../../i18n/mobile-i18n';
import {
  capturePhotoWithCamera,
  pickImageFromLibrary,
  pickTextOrCodeDocument,
  triggerSelectionHaptic
} from '../../utils/native-bridge';
import { summarizeToolTarget } from './ComposerCapsuleParts';

export interface UseComposerStateParams {
  isRunning: boolean;
  isVoiceActive: boolean;
  activeMessages: readonly MobileChatMessage[];
  activeSwarm?: SwarmSessionSnapshot | null;
  draftText: string;
  effectiveHaptics: boolean;
  t: MobileStrings;
  onChangeDraft: (text: string) => void;
}

/**
 * Local UI state, live execution summary, animations, and attachment pickers for MobileComposer.
 */
export function useComposerState({
  isRunning,
  isVoiceActive,
  activeMessages,
  activeSwarm,
  draftText,
  effectiveHaptics,
  t,
  onChangeDraft
}: UseComposerStateParams) {
  const [plusSheetOpen, setPlusSheetOpen] = useState(false);
  const [images, setImages] = useState<ChatImageAttachment[]>([]);
  const [files, setFiles] = useState<ChatFileAttachment[]>([]);
  const [keyboardVisible, setKeyboardVisible] = useState(false);
  const [nowTick, setNowTick] = useState(() => Date.now());
  const fallbackRunStartRef = useRef<number>(Date.now());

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
    setImages([]);
    setFiles([]);
    return { outImgs, outFiles };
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
    keyboardVisible,
    nowTick,
    pulseDotStyle,
    liveKind,
    liveLabel,
    liveStartTs: latestRunningAssistant?.startedAt ?? latestRunningAssistant?.createdAt ?? fallbackRunStartRef.current,
    consumeAttachments,
    handleCaptureCamera,
    handlePickPhoto,
    handlePickFile,
    handleInsertSlash
  };
}
