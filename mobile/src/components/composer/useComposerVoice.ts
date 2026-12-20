import { useEffect, useRef, useState } from 'react';
import type { GestureResponderEvent } from 'react-native';
import {
  trackVoiceDictationUsed,
  type VoiceEngineMode,
  type VoiceLanguageMode,
  type VoiceTriggerMode
} from '../../core';
import type { MobileStrings, ResolvedMobileLocale } from '../../i18n/mobile-i18n';
import {
  getMicrophonePermissionStatusAsync,
  startCloudAudioDictation,
  startLiveSpeechDictation,
  triggerLightImpactHaptic,
  triggerMediumImpactHaptic,
  triggerSuccessHaptic,
  triggerWarningHaptic,
  type LiveDictationSession,
  type VoiceRecordingHandle,
  type VoiceSttCredentials
} from '../../utils/native-bridge';

export type ComposerVoiceMode = 'idle' | 'live_streaming' | 'cloud_recording' | 'transcribing';

export type ComposerVoiceNotice = {
  kind: 'permission' | 'needs_provider' | 'error' | 'retry';
  canAskAgain?: boolean;
  text: string;
} | null;

const MERGE_CJK_END_RE = /[\u4e00-\u9fff\u3040-\u30ff\uff00-\uffef，。！？、；：]$/;
const MERGE_CJK_START_RE = /^[\u4e00-\u9fff\u3040-\u30ff\uff00-\uffef，。！？、；：,.!?]/;

const DEFAULT_VOICE_METER_BARS = [0.34, 0.56, 0.82, 0.94, 0.72, 0.48, 0.36] as const;

export function mergeDictatedText(baseDraft: string, spoken: string): string {
  const cleanSpoken = spoken.trim();
  if (!cleanSpoken) return baseDraft;
  const trimmedEnd = baseDraft.trimEnd();
  if (!trimmedEnd) return cleanSpoken;
  const needsSpace = !MERGE_CJK_END_RE.test(trimmedEnd) && !MERGE_CJK_START_RE.test(cleanSpoken);
  return needsSpace ? `${trimmedEnd} ${cleanSpoken}` : `${trimmedEnd}${cleanSpoken}`;
}

export interface UseComposerVoiceParams {
  locale: ResolvedMobileLocale;
  voiceEngine?: VoiceEngineMode;
  voiceLanguage?: VoiceLanguageMode;
  voiceTriggerMode?: VoiceTriggerMode;
  hapticsEnabled: boolean;
  draftText: string;
  sttCredentials?: VoiceSttCredentials;
  t: MobileStrings;
  onChangeDraft: (text: string) => void;
}

export function useComposerVoice({
  locale,
  voiceEngine = 'auto',
  voiceLanguage = 'system',
  voiceTriggerMode = 'hold',
  hapticsEnabled,
  draftText,
  sttCredentials,
  t,
  onChangeDraft
}: UseComposerVoiceParams) {
  const [voiceMode, setVoiceMode] = useState<ComposerVoiceMode>('idle');
  const [voiceNotice, setVoiceNotice] = useState<ComposerVoiceNotice>(null);
  const [voiceMeter, setVoiceMeter] = useState(0.26);
  const [voiceMeterBars, setVoiceMeterBars] = useState<number[]>(() => [...DEFAULT_VOICE_METER_BARS]);
  const [voiceSeconds, setVoiceSeconds] = useState(0);
  const [slideCancelling, setSlideCancelling] = useState(false);

  const voiceModeRef = useRef<ComposerVoiceMode>('idle');
  const voiceAttemptSeqRef = useRef<number>(0);
  const activeSessionSeqRef = useRef<number>(0);
  const committedSessionSeqRef = useRef<number>(-1);
  const isFinishingRef = useRef<boolean>(false);
  const latestMeterRef = useRef<number>(0.32);
  const meterTickRef = useRef<number>(0);
  const liveSessionRef = useRef<LiveDictationSession | null>(null);
  const cloudHandleRef = useRef<VoiceRecordingHandle | null>(null);
  const retryHandleRef = useRef<VoiceRecordingHandle | null>(null);
  const preDictationDraftRef = useRef<string>('');
  const hasReceivedLiveTextRef = useRef(false);
  const voiceNoticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pressStartYRef = useRef<number | null>(null);
  const pressStartedAtRef = useRef<number>(0);
  const slideCancellingRef = useRef(false);

  const resolvedLocale: 'zh-CN' | 'en' =
    voiceLanguage === 'zh-CN' || voiceLanguage === 'en' ? voiceLanguage : locale;

  const hasCloudStt = Boolean(
    sttCredentials?.openAi?.apiKey.trim() ||
      sttCredentials?.gemini?.apiKey.trim() ||
      sttCredentials?.custom?.apiKey.trim()
  );

  const setVoiceModeSynced = (next: ComposerVoiceMode) => {
    voiceModeRef.current = next;
    setVoiceMode(next);
  };

  const updateMeterSample = (level: number) => {
    const safe = Math.max(0.16, Math.min(1, level));
    latestMeterRef.current = safe;
    setVoiceMeter(safe);
  };

  useEffect(() => {
    return () => {
      if (voiceNoticeTimerRef.current) clearTimeout(voiceNoticeTimerRef.current);
      void liveSessionRef.current?.cancel().catch(() => undefined);
      void cloudHandleRef.current?.cancel().catch(() => undefined);
      void retryHandleRef.current?.cancel().catch(() => undefined);
    };
  }, []);

  useEffect(() => {
    if (voiceMode !== 'live_streaming' && voiceMode !== 'cloud_recording') {
      setVoiceSeconds(0);
      setVoiceMeterBars([...DEFAULT_VOICE_METER_BARS]);
      return;
    }
    const started = Date.now();
    const timer = setInterval(() => {
      setVoiceSeconds(Math.floor((Date.now() - started) / 1_000));
    }, 250);
    const waveTimer = setInterval(() => {
      meterTickRef.current += 1;
      const tick = meterTickRef.current;
      const amp = Math.max(0.22, latestMeterRef.current);
      setVoiceMeterBars(
        DEFAULT_VOICE_METER_BARS.map((weight, idx) => {
          const harmonic = 0.72 + 0.28 * Math.sin(tick * 0.75 + idx * 1.05);
          return Math.max(0.16, Math.min(1, amp * weight * harmonic));
        })
      );
    }, 110);
    return () => {
      clearInterval(timer);
      clearInterval(waveTimer);
    };
  }, [voiceMode]);

  const showTimedVoiceNotice = (notice: NonNullable<ComposerVoiceNotice>, autoHideMs = 7_500) => {
    if (voiceNoticeTimerRef.current) clearTimeout(voiceNoticeTimerRef.current);
    setVoiceNotice(notice);
    if (autoHideMs > 0) {
      voiceNoticeTimerRef.current = setTimeout(() => setVoiceNotice(null), autoHideMs);
    }
  };

  const reportPermissionDenied = async () => {
    const perm = await getMicrophonePermissionStatusAsync().catch(() => ({
      granted: false,
      canAskAgain: false,
      status: 'denied' as const
    }));
    showTimedVoiceNotice({
      kind: 'permission',
      canAskAgain: perm.canAskAgain,
      text: t.voicePermissionNeeded
    });
  };

  const beginCloudRecordingFallback = async () => {
    if (!hasCloudStt) {
      setVoiceModeSynced('idle');
      showTimedVoiceNotice({ kind: 'needs_provider', text: t.voiceNeedsProviderHint });
      return;
    }
    void retryHandleRef.current?.cancel().catch(() => undefined);
    retryHandleRef.current = null;
    const attemptSeq = ++voiceAttemptSeqRef.current;
    activeSessionSeqRef.current = attemptSeq;
    updateMeterSample(0.28);
    setVoiceModeSynced('cloud_recording');
    const cloudStart = await startCloudAudioDictation((level) => updateMeterSample(level));
    if (!cloudStart.ok) {
      if (attemptSeq === voiceAttemptSeqRef.current) setVoiceModeSynced('idle');
      if (cloudStart.errorCode === 'permission_denied') await reportPermissionDenied();
      else showTimedVoiceNotice({ kind: 'error', text: t.voiceTranscribeFailed }, 4_000);
      return;
    }
    if (attemptSeq !== voiceAttemptSeqRef.current) {
      await cloudStart.handle.cancel();
      return;
    }
    cloudHandleRef.current = cloudStart.handle;
  };

  const handleStartVoice = async () => {
    if (voiceModeRef.current !== 'idle') return;
    if (voiceNoticeTimerRef.current) clearTimeout(voiceNoticeTimerRef.current);
    void retryHandleRef.current?.cancel().catch(() => undefined);
    retryHandleRef.current = null;
    const attemptSeq = ++voiceAttemptSeqRef.current;
    activeSessionSeqRef.current = attemptSeq;
    setVoiceNotice(null);
    setSlideCancelling(false);
    slideCancellingRef.current = false;
    preDictationDraftRef.current = draftText;
    hasReceivedLiveTextRef.current = false;
    triggerMediumImpactHaptic(hapticsEnabled);

    if (voiceEngine === 'cloud') {
      await beginCloudRecordingFallback();
      return;
    }

    updateMeterSample(0.24);
    setVoiceModeSynced('live_streaming');

    const res = await startLiveSpeechDictation({
      locale: resolvedLocale,
      onTranscript: (fullText) => {
        if (voiceModeRef.current !== 'live_streaming') return;
        if (fullText.trim()) hasReceivedLiveTextRef.current = true;
        onChangeDraft(mergeDictatedText(preDictationDraftRef.current, fullText));
      },
      onMeterLevel: (level) => updateMeterSample(level),
      onEnd: () => {
        liveSessionRef.current = null;
        if (voiceModeRef.current === 'live_streaming') setVoiceModeSynced('idle');
      },
      onError: (code) => {
        liveSessionRef.current = null;
        if (voiceModeRef.current !== 'live_streaming') return;
        const allowCloudFallback = voiceEngine === 'auto' && hasCloudStt;
        if (!hasReceivedLiveTextRef.current && (code === 'service_unavailable' || code === 'network_error') && allowCloudFallback) {
          void beginCloudRecordingFallback();
          return;
        }
        setVoiceModeSynced('idle');
        if (code === 'permission_denied') void reportPermissionDenied();
        else if (code === 'service_unavailable' || code === 'network_error') {
          showTimedVoiceNotice({ kind: 'needs_provider', text: t.voiceNeedsProviderHint });
        } else {
          showTimedVoiceNotice({ kind: 'error', text: t.voiceTranscribeFailed }, 3_800);
        }
      }
    });

    if (!res.ok) {
      if (attemptSeq !== voiceAttemptSeqRef.current) return;
      const allowCloudFallback = voiceEngine === 'auto' && hasCloudStt;
      if ((res.errorCode === 'service_unavailable' || res.errorCode === 'network_error') && allowCloudFallback) {
        await beginCloudRecordingFallback();
        return;
      }
      setVoiceModeSynced('idle');
      if (res.errorCode === 'permission_denied') await reportPermissionDenied();
      else showTimedVoiceNotice({ kind: 'needs_provider', text: t.voiceNeedsProviderHint });
      return;
    }

    if (attemptSeq !== voiceAttemptSeqRef.current) {
      await res.session.cancel();
      return;
    }
    liveSessionRef.current = res.session;
  };

  const handleFinishVoice = async () => {
    if (isFinishingRef.current) return;
    isFinishingRef.current = true;
    try {
      voiceAttemptSeqRef.current += 1;
      setSlideCancelling(false);
      slideCancellingRef.current = false;
      const mode = voiceModeRef.current;
      if (mode === 'live_streaming') {
        triggerSuccessHaptic(hapticsEnabled);
        if (hasReceivedLiveTextRef.current) {
          trackVoiceDictationUsed('live', voiceTriggerMode);
        }
        const sess = liveSessionRef.current;
        liveSessionRef.current = null;
        setVoiceModeSynced('idle');
        await sess?.stop();
        return;
      }
      if (mode === 'cloud_recording') {
        triggerLightImpactHaptic(hapticsEnabled);
        const sessionSeq = activeSessionSeqRef.current;
        const handle = cloudHandleRef.current;
        cloudHandleRef.current = null;
        if (!handle) {
          setVoiceModeSynced('idle');
          return;
        }
        setVoiceModeSynced('transcribing');
        const result = await handle.stopAndTranscribe(sttCredentials ?? {}, resolvedLocale);
        setVoiceModeSynced('idle');
        if (result.ok && result.text.trim()) {
          if (committedSessionSeqRef.current !== sessionSeq) {
            committedSessionSeqRef.current = sessionSeq;
            triggerSuccessHaptic(hapticsEnabled);
            onChangeDraft(mergeDictatedText(preDictationDraftRef.current, result.text));
            trackVoiceDictationUsed('cloud', voiceTriggerMode);
          }
        } else {
          triggerWarningHaptic(hapticsEnabled);
          if (!result.ok && result.errorCode === 'transcription_failed' && handle.retryLastTranscribe) {
            retryHandleRef.current = handle;
            showTimedVoiceNotice({ kind: 'retry', text: t.voiceTranscribeFailed }, 0);
          } else {
            showTimedVoiceNotice({ kind: 'error', text: t.voiceTranscribeFailed }, 4_000);
          }
        }
      }
    } finally {
      isFinishingRef.current = false;
    }
  };

  const handleCancelVoice = async () => {
    voiceAttemptSeqRef.current += 1;
    setSlideCancelling(false);
    slideCancellingRef.current = false;
    const mode = voiceModeRef.current;
    triggerWarningHaptic(hapticsEnabled);
    const savedDraft = preDictationDraftRef.current;
    if (mode === 'live_streaming') {
      const sess = liveSessionRef.current;
      liveSessionRef.current = null;
      setVoiceModeSynced('idle');
      await sess?.cancel();
      onChangeDraft(savedDraft);
      return;
    }
    if (mode === 'cloud_recording') {
      const handle = cloudHandleRef.current;
      cloudHandleRef.current = null;
      setVoiceModeSynced('idle');
      await handle?.cancel();
    }
  };

  const handleRetryCloudTranscribe = async () => {
    const handle = retryHandleRef.current;
    if (!handle?.retryLastTranscribe) return;
    setVoiceNotice(null);
    setVoiceModeSynced('transcribing');
    const result = await handle.retryLastTranscribe(sttCredentials ?? {}, resolvedLocale);
    setVoiceModeSynced('idle');
    if (result.ok && result.text.trim()) {
      retryHandleRef.current = null;
      triggerSuccessHaptic(hapticsEnabled);
      onChangeDraft(mergeDictatedText(preDictationDraftRef.current, result.text));
      trackVoiceDictationUsed('cloud', voiceTriggerMode);
    } else {
      triggerWarningHaptic(hapticsEnabled);
      showTimedVoiceNotice({ kind: 'retry', text: t.voiceTranscribeFailed }, 0);
    }
  };

  const handleMicPressIn = (e: GestureResponderEvent) => {
    pressStartYRef.current = e.nativeEvent.pageY;
    pressStartedAtRef.current = Date.now();
    slideCancellingRef.current = false;
    setSlideCancelling(false);
    if (voiceModeRef.current === 'idle') {
      void handleStartVoice();
    } else if (voiceTriggerMode === 'tap') {
      void handleFinishVoice();
    }
  };

  const handleMicTouchMove = (e: GestureResponderEvent) => {
    if (pressStartYRef.current === null || voiceModeRef.current === 'idle') return;
    const deltaY = e.nativeEvent.pageY - pressStartYRef.current;
    const shouldCancel = deltaY < -44;
    if (shouldCancel !== slideCancellingRef.current) {
      slideCancellingRef.current = shouldCancel;
      setSlideCancelling(shouldCancel);
      if (shouldCancel) triggerWarningHaptic(hapticsEnabled);
    }
  };

  const handleMicPressOut = () => {
    const startedAt = pressStartedAtRef.current;
    pressStartYRef.current = null;
    if (slideCancellingRef.current) {
      void handleCancelVoice();
      return;
    }
    if (voiceTriggerMode === 'hold' && Date.now() - startedAt > 360 && voiceModeRef.current !== 'idle') {
      void handleFinishVoice();
    }
  };

  return {
    voiceMode,
    voiceNotice,
    voiceMeter,
    voiceMeterBars,
    voiceSeconds,
    slideCancelling,
    dismissVoiceNotice: () => setVoiceNotice(null),
    handleFinishVoice,
    handleCancelVoice,
    handleRetryCloudTranscribe,
    handleMicPressIn,
    handleMicTouchMove,
    handleMicPressOut
  };
}
