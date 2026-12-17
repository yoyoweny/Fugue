import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Image,
  Keyboard,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View
} from 'react-native';
import Animated, {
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
  PersistedToolStep,
  QueuedMobilePrompt,
  SwarmSessionSnapshot,
  UserChoiceRequest
} from '../core';
import {
  translateToolActionVerb,
  type MobileStrings,
  type ResolvedMobileLocale
} from '../i18n/mobile-i18n';
import {
  STUDIO_METRICS,
  STUDIO_SPACING,
  type StudioPalette
} from '../theme/monochrome-studio';
import {
  capturePhotoWithCamera,
  openSystemAppSettings,
  pickImageFromLibrary,
  pickTextOrCodeDocument,
  startCloudAudioDictation,
  startLiveSpeechDictation,
  triggerLightImpactHaptic,
  triggerMediumImpactHaptic,
  triggerSelectionHaptic,
  triggerSuccessHaptic,
  triggerWarningHaptic,
  type LiveDictationSession,
  type VoiceRecordingHandle,
  type VoiceSttCredentials
} from '../utils/native-bridge';
import {
  ArrowUpIcon,
  CameraIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CloseIcon,
  FileDocIcon,
  MicIcon,
  PhotoIcon,
  PlusIcon,
  SparkleEngineIcon,
  StopSquareIcon,
  SwarmNodesIcon,
  TerminalIcon
} from './MobileIcons';

export interface MobileComposerProps {
  palette: StudioPalette;
  t: MobileStrings;
  locale: ResolvedMobileLocale;
  hapticsEnabled: boolean;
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
  onChangeDraft: (text: string) => void;
  onOpenModelSheet?: () => void;
  onOpenAddModel?: () => void;
  onSend: (
    text: string,
    attachments: ChatImageAttachment[],
    fileAttachments: ChatFileAttachment[]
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

const WAVEFORM_WEIGHTS = [0.36, 0.62, 0.88, 1.0, 0.82, 0.58, 0.38] as const;
const MINI_WAVEFORM_WEIGHTS = [0.45, 0.85, 1.0, 0.72, 0.5] as const;

type ComposerVoiceMode =
  | 'idle'
  | 'live_streaming'
  | 'cloud_recording'
  | 'transcribing';

type ComposerVoiceNotice = {
  kind: 'permission' | 'needs_provider' | 'error';
  text: string;
} | null;

const MERGE_CJK_END_RE = /[\u4e00-\u9fff\u3040-\u30ff\uff00-\uffef，。！？、；：]$/;
const MERGE_CJK_START_RE = /^[\u4e00-\u9fff\u3040-\u30ff\uff00-\uffef，。！？、；：,.!?]/;

function mergeDictatedText(baseDraft: string, spoken: string): string {
  const cleanSpoken = spoken.trim();
  if (!cleanSpoken) return baseDraft;
  const trimmedEnd = baseDraft.trimEnd();
  if (!trimmedEnd) return cleanSpoken;
  const needsSpace =
    !MERGE_CJK_END_RE.test(trimmedEnd) && !MERGE_CJK_START_RE.test(cleanSpoken);
  return needsSpace ? `${trimmedEnd} ${cleanSpoken}` : `${trimmedEnd}${cleanSpoken}`;
}

function formatElapsedTimer(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

function summarizeRunningToolTarget(step: PersistedToolStep): string | undefined {
  const rawPath =
    step.filePath ??
    (typeof step.args.path === 'string'
      ? step.args.path
      : typeof step.args.filePath === 'string'
        ? step.args.filePath
        : typeof step.args.Path === 'string'
          ? step.args.Path
          : undefined);
  if (rawPath && rawPath.trim()) {
    const base = rawPath.trim().split(/[\\/]/).pop();
    if (base) {
      return base.length > 26 ? `${base.slice(0, 25)}…` : base;
    }
  }

  const rawCmd =
    typeof step.args.command === 'string'
      ? step.args.command
      : typeof step.args.CommandLine === 'string'
        ? step.args.CommandLine
        : undefined;
  if (rawCmd && rawCmd.trim()) {
    const firstLine = (rawCmd.trim().split('\n')[0] ?? '').trim();
    return firstLine.length > 24 ? `${firstLine.slice(0, 23)}…` : firstLine;
  }

  const rawQuery =
    typeof step.args.query === 'string'
      ? step.args.query
      : typeof step.args.pattern === 'string'
        ? step.args.pattern
        : undefined;
  if (rawQuery && rawQuery.trim()) {
    const clean = rawQuery.trim();
    return clean.length > 22 ? `${clean.slice(0, 21)}…` : clean;
  }

  return undefined;
}

export function MobileComposer({
  palette,
  t,
  locale,
  hapticsEnabled,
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
  const [plusSheetOpen, setPlusSheetOpen] = useState(false);
  const [images, setImages] = useState<ChatImageAttachment[]>([]);
  const [files, setFiles] = useState<ChatFileAttachment[]>([]);
  const [keyboardVisible, setKeyboardVisible] = useState(false);

  // Hands-free Tap-to-Dictate live STT & Cloud audio fallback state
  const [voiceMode, setVoiceMode] = useState<ComposerVoiceMode>('idle');
  const [voiceNotice, setVoiceNotice] = useState<ComposerVoiceNotice>(null);
  const [voiceMeter, setVoiceMeter] = useState(0.26);
  const [voiceSeconds, setVoiceSeconds] = useState(0);

  // LiveActivityStrip timer state
  const [nowTick, setNowTick] = useState(() => Date.now());
  const fallbackRunStartRef = useRef<number>(Date.now());

  const voiceModeRef = useRef<ComposerVoiceMode>('idle');
  const voiceAttemptSeqRef = useRef<number>(0);
  const liveSessionRef = useRef<LiveDictationSession | null>(null);
  const cloudHandleRef = useRef<VoiceRecordingHandle | null>(null);
  const preDictationDraftRef = useRef<string>('');
  const hasReceivedLiveTextRef = useRef(false);
  const voiceNoticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const isVoiceActive = voiceMode !== 'idle';
  const hasCloudStt = Boolean(
    sttCredentials?.openAi?.apiKey.trim() ||
      sttCredentials?.gemini?.apiKey.trim() ||
      sttCredentials?.custom?.apiKey.trim()
  );

  const setVoiceModeSynced = (next: ComposerVoiceMode) => {
    voiceModeRef.current = next;
    setVoiceMode(next);
  };

  useEffect(() => {
    return () => {
      if (voiceNoticeTimerRef.current) {
        clearTimeout(voiceNoticeTimerRef.current);
      }
      void liveSessionRef.current?.cancel().catch(() => undefined);
      void cloudHandleRef.current?.cancel().catch(() => undefined);
    };
  }, []);

  // iOS & Android Keyboard Safe Rule (P0.3 / §4.2):
  // On BOTH platforms, tighten bottom padding to 8pt when keyboard is visible (eliminating
  // both Android resize double-gap and iOS 34pt insets.bottom gap above keyboard!).
  useEffect(() => {
    const showEvent = Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow';
    const hideEvent = Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide';
    const showSub = Keyboard.addListener(showEvent, () => {
      setKeyboardVisible(true);
    });
    const hideSub = Keyboard.addListener(hideEvent, () => {
      setKeyboardVisible(false);
    });
    return () => {
      showSub.remove();
      hideSub.remove();
    };
  }, []);

  // Track run timer for `LiveActivityStrip`
  useEffect(() => {
    if (!isRunning) {
      return;
    }
    fallbackRunStartRef.current = Date.now();
    setNowTick(Date.now());
    const interval = setInterval(() => {
      setNowTick(Date.now());
    }, 1_000);
    return () => clearInterval(interval);
  }, [isRunning]);

  // Track voice dictation timer
  useEffect(() => {
    if (voiceMode !== 'live_streaming' && voiceMode !== 'cloud_recording') {
      setVoiceSeconds(0);
      return;
    }
    const started = Date.now();
    const timer = setInterval(() => {
      setVoiceSeconds(Math.floor((Date.now() - started) / 1_000));
    }, 250);
    return () => clearInterval(timer);
  }, [voiceMode]);

  const pulseOpacity = useSharedValue(1);
  useEffect(() => {
    if (isRunning || isVoiceActive) {
      pulseOpacity.value = withRepeat(
        withSequence(
          withTiming(0.35, { duration: 640 }),
          withTiming(1, { duration: 640 })
        ),
        -1,
        false
      );
    } else {
      cancelAnimation(pulseOpacity);
      pulseOpacity.value = 1;
    }
  }, [isRunning, isVoiceActive, pulseOpacity]);

  const pulseDotStyle = useAnimatedStyle(() => ({
    opacity: pulseOpacity.value
  }));

  const latestRunningAssistant = useMemo(() => {
    for (let i = activeMessages.length - 1; i >= 0; i -= 1) {
      const m = activeMessages[i];
      if (
        m &&
        m.role === 'assistant' &&
        (m.streaming || m.toolSteps?.some((s) => s.status === 'running'))
      ) {
        return m;
      }
    }
    return undefined;
  }, [activeMessages]);

  const runningToolStep = useMemo(() => {
    const steps = latestRunningAssistant?.toolSteps;
    if (!steps || steps.length === 0) return undefined;
    for (let i = steps.length - 1; i >= 0; i -= 1) {
      if (steps[i]?.status === 'running') {
        return steps[i];
      }
    }
    return undefined;
  }, [latestRunningAssistant]);

  const liveStripState = useMemo(() => {
    const startTs =
      latestRunningAssistant?.startedAt ??
      latestRunningAssistant?.createdAt ??
      fallbackRunStartRef.current;
    const elapsedSec = Math.max(0, Math.floor((nowTick - startTs) / 1_000));
    const timerText = formatElapsedTimer(elapsedSec);

    if (
      activeSwarm &&
      activeSwarm.status === 'active' &&
      activeSwarm.workers.length > 0
    ) {
      const workingCount = activeSwarm.workers.filter(
        (w) => w.state === 'working'
      ).length;
      return {
        kind: 'swarm' as const,
        label: t.liveSwarmWorking(workingCount, activeSwarm.workers.length),
        timerText
      };
    }

    if (runningToolStep) {
      const verb = translateToolActionVerb(runningToolStep.toolName, t);
      const target = summarizeRunningToolTarget(runningToolStep);
      return {
        kind: 'tool' as const,
        label: t.toolRunningAction(verb, target),
        timerText
      };
    }

    return {
      kind: 'thinking' as const,
      label: t.liveThinking,
      timerText
    };
  }, [activeSwarm, latestRunningAssistant, nowTick, runningToolStep, t]);

  const hasAttachments = images.length > 0 || files.length > 0;
  const hasSendableContent = draftText.trim().length > 0 || hasAttachments;
  const isChoiceCustomState = Boolean(pendingChoice);

  const resolvedPlaceholder = isChoiceCustomState
    ? t.composerChoiceCustomPlaceholder
    : isRunning
      ? t.composerRunningSteerOrQueue
      : isPocketMode
        ? t.composerIdleGeneral
        : t.composerIdleHost(activeHostName || 'Host');

  const resolvedBottomPadding = keyboardVisible
    ? STUDIO_SPACING.md
    : Math.max(16, bottomInset + 6);

  const handlePressActionCircle = () => {
    if (isChoiceCustomState && pendingChoice) {
      const trimmed = draftText.trim();
      if (!trimmed) return;
      triggerLightImpactHaptic(hapticsEnabled);
      onChangeDraft('');
      if (onSubmitChoiceCustomAnswer) {
        onSubmitChoiceCustomAnswer(pendingChoice, trimmed);
      } else {
        onSend(trimmed, [], []);
      }
      return;
    }

    if (hasSendableContent) {
      if (isUnconfigured && onUnconfiguredSendAttempt) {
        triggerSelectionHaptic(hapticsEnabled);
        Keyboard.dismiss();
        onUnconfiguredSendAttempt();
        return;
      }
      triggerLightImpactHaptic(hapticsEnabled);
      const outboundText = draftText;
      const outboundImages = [...images];
      const outboundFiles = [...files];
      setImages([]);
      setFiles([]);
      onSend(outboundText, outboundImages, outboundFiles);
      return;
    }

    if (isRunning) {
      triggerMediumImpactHaptic(hapticsEnabled);
      onStop();
    }
  };

  const showTimedVoiceNotice = (
    notice: NonNullable<ComposerVoiceNotice>,
    autoHideMs = 7_000
  ) => {
    if (voiceNoticeTimerRef.current) {
      clearTimeout(voiceNoticeTimerRef.current);
    }
    setVoiceNotice(notice);
    voiceNoticeTimerRef.current = setTimeout(() => {
      setVoiceNotice(null);
    }, autoHideMs);
  };

  const beginCloudRecordingFallback = async () => {
    if (!hasCloudStt) {
      setVoiceModeSynced('idle');
      showTimedVoiceNotice({
        kind: 'needs_provider',
        text: t.voiceNeedsProviderHint
      });
      return;
    }

    const attemptSeq = ++voiceAttemptSeqRef.current;
    setVoiceMeter(0.28);
    setVoiceModeSynced('cloud_recording');
    const cloudStart = await startCloudAudioDictation((level) => {
      setVoiceMeter(level);
    });
    if (!cloudStart.ok) {
      if (attemptSeq === voiceAttemptSeqRef.current) {
        setVoiceModeSynced('idle');
      }
      if (cloudStart.errorCode === 'permission_denied') {
        showTimedVoiceNotice({
          kind: 'permission',
          text: t.voicePermissionNeeded
        });
      } else {
        showTimedVoiceNotice(
          {
            kind: 'error',
            text: t.voiceTranscribeFailed
          },
          4_000
        );
      }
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
    if (voiceNoticeTimerRef.current) {
      clearTimeout(voiceNoticeTimerRef.current);
    }
    const attemptSeq = ++voiceAttemptSeqRef.current;
    setVoiceNotice(null);
    preDictationDraftRef.current = draftText;
    hasReceivedLiveTextRef.current = false;
    triggerMediumImpactHaptic(hapticsEnabled);
    setVoiceMeter(0.24);
    setVoiceModeSynced('live_streaming');

    const res = await startLiveSpeechDictation({
      locale,
      onTranscript: (fullText) => {
        if (voiceModeRef.current !== 'live_streaming') return;
        if (fullText.trim()) {
          hasReceivedLiveTextRef.current = true;
        }
        onChangeDraft(mergeDictatedText(preDictationDraftRef.current, fullText));
      },
      onMeterLevel: (level) => {
        setVoiceMeter(level);
      },
      onEnd: () => {
        liveSessionRef.current = null;
        if (voiceModeRef.current === 'live_streaming') {
          setVoiceModeSynced('idle');
        }
      },
      onError: (code) => {
        liveSessionRef.current = null;
        if (voiceModeRef.current !== 'live_streaming') return;
        if (
          !hasReceivedLiveTextRef.current &&
          (code === 'service_unavailable' || code === 'network_error') &&
          hasCloudStt
        ) {
          void beginCloudRecordingFallback();
          return;
        }
        setVoiceModeSynced('idle');
        if (code === 'permission_denied') {
          showTimedVoiceNotice({
            kind: 'permission',
            text: t.voicePermissionNeeded
          });
        } else if (code === 'service_unavailable' || code === 'network_error') {
          showTimedVoiceNotice({
            kind: 'needs_provider',
            text: t.voiceNeedsProviderHint
          });
        } else {
          showTimedVoiceNotice(
            { kind: 'error', text: t.voiceTranscribeFailed },
            3_800
          );
        }
      }
    });

    if (!res.ok) {
      if (attemptSeq !== voiceAttemptSeqRef.current) {
        return;
      }
      if (
        (res.errorCode === 'service_unavailable' ||
          res.errorCode === 'network_error') &&
        hasCloudStt
      ) {
        await beginCloudRecordingFallback();
        return;
      }
      setVoiceModeSynced('idle');
      if (res.errorCode === 'permission_denied') {
        showTimedVoiceNotice({
          kind: 'permission',
          text: t.voicePermissionNeeded
        });
      } else {
        showTimedVoiceNotice({
          kind: 'needs_provider',
          text: t.voiceNeedsProviderHint
        });
      }
      return;
    }

    if (attemptSeq !== voiceAttemptSeqRef.current) {
      await res.session.cancel();
      return;
    }
    liveSessionRef.current = res.session;
  };

  const handleFinishVoice = async () => {
    voiceAttemptSeqRef.current += 1;
    const mode = voiceModeRef.current;
    if (mode === 'live_streaming') {
      triggerSuccessHaptic(hapticsEnabled);
      const sess = liveSessionRef.current;
      liveSessionRef.current = null;
      setVoiceModeSynced('idle');
      await sess?.stop();
      return;
    }

    if (mode === 'cloud_recording') {
      triggerLightImpactHaptic(hapticsEnabled);
      const handle = cloudHandleRef.current;
      cloudHandleRef.current = null;
      if (!handle) {
        setVoiceModeSynced('idle');
        return;
      }
      setVoiceModeSynced('transcribing');
      const result = await handle.stopAndTranscribe(sttCredentials ?? {}, locale);
      setVoiceModeSynced('idle');
      if (result.ok && result.text.trim()) {
        triggerSuccessHaptic(hapticsEnabled);
        onChangeDraft(
          mergeDictatedText(preDictationDraftRef.current, result.text)
        );
      } else {
        triggerWarningHaptic(hapticsEnabled);
        showTimedVoiceNotice(
          { kind: 'error', text: t.voiceTranscribeFailed },
          4_000
        );
      }
    }
  };

  const handleCancelVoice = async () => {
    voiceAttemptSeqRef.current += 1;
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

  const insertSlashCommand = (slashCmd: string) => {
    triggerSelectionHaptic(hapticsEnabled);
    setPlusSheetOpen(false);
    const trimmed = draftText.trimStart();
    const next = trimmed.startsWith('/')
      ? trimmed.replace(/^\/\S+\s*/, `${slashCmd} `)
      : `${slashCmd} ${trimmed}`;
    onChangeDraft(next);
  };

  const headQueued = queuedPrompts[0];
  const isMultilineOrAttached = hasAttachments || draftText.includes('\n') || draftText.length > 36;

  return (
    <View
      style={[
        styles.dockOuter,
        {
          backgroundColor: palette.canvas,
          paddingBottom: resolvedBottomPadding
        }
      ]}
    >
      {/* Layer D: QueuedPromptStrip (§4.2 — floats above tray & live activity strip) */}
      {headQueued ? (
        <View
          style={[
            styles.queuedStrip,
            {
              backgroundColor: palette.rail,
              borderColor: palette.hairline
            }
          ]}
        >
          <View style={styles.queuedTopRow}>
            <View style={[styles.queuedBadge, { backgroundColor: palette.elevated }]}>
              <Text
                maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                style={[styles.queuedBadgeText, { color: palette.inkSecondary }]}
              >
                {queuedPrompts.length > 1
                  ? t.queueBadgeMultiple(1, queuedPrompts.length)
                  : t.queueBadgeSingle}
              </Text>
            </View>
            <Text
              numberOfLines={1}
              style={[styles.queuedPreviewText, { color: palette.inkPrimary }]}
            >
              {headQueued.prompt}
            </Text>
          </View>

          <View style={styles.queuedActionsRow}>
            <Pressable
              onPress={() => {
                triggerLightImpactHaptic(hapticsEnabled);
                onSendQueuedNow(headQueued.id);
              }}
              hitSlop={6}
              accessibilityRole="button"
              style={[styles.queueChipPrimary, { backgroundColor: palette.ctaBg }]}
            >
              <Text
                maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                style={[styles.queueChipPrimaryText, { color: palette.ctaFg }]}
              >
                {t.queueSendNow}
              </Text>
            </Pressable>

            {!isPocketMode ? (
              <Pressable
                onPress={() => {
                  triggerSelectionHaptic(hapticsEnabled);
                  onConvertQueuedToSteer(headQueued.id);
                }}
                hitSlop={6}
                accessibilityRole="button"
                style={[styles.queueChip, { backgroundColor: palette.elevated }]}
              >
                <Text
                  maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                  style={[styles.queueChipText, { color: palette.inkPrimary }]}
                >
                  {t.queueConvertToSteer}
                </Text>
              </Pressable>
            ) : null}

            <Pressable
              onPress={() => {
                triggerSelectionHaptic(hapticsEnabled);
                onRetractQueued(headQueued.id);
              }}
              hitSlop={6}
              accessibilityRole="button"
              style={[styles.queueChip, { backgroundColor: palette.elevated }]}
            >
              <Text
                maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                style={[styles.queueChipText, { color: palette.inkSecondary }]}
              >
                {t.queueRetract}
              </Text>
            </Pressable>
          </View>
        </View>
      ) : null}

      {/* Layer C: Optional DockedApprovalOrChoiceTray (`MobileActionSheet`) */}
      {dockedTray}

      {/* Layer B: 34pt LiveActivityStrip (§4.2 — floats 8pt above capsule when running) */}
      {isRunning ? (
        <View
          style={[
            styles.liveStrip,
            {
              backgroundColor: palette.rail,
              borderColor: palette.hairline
            }
          ]}
        >
          <Pressable
            onPress={() => {
              triggerSelectionHaptic(hapticsEnabled);
              onPressLiveActivity?.();
            }}
            style={styles.liveStripMainBtn}
          >
            {liveStripState.kind === 'swarm' ? (
              <SwarmNodesIcon size={14} color={palette.accentTint} />
            ) : (
              <Animated.View
                style={[
                  styles.livePulseDot,
                  {
                    backgroundColor:
                      liveStripState.kind === 'tool'
                        ? palette.emerald
                        : palette.accentTint
                  },
                  pulseDotStyle
                ]}
              />
            )}
            <Text
              numberOfLines={1}
              maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
              style={[styles.liveActionText, { color: palette.inkSecondary }]}
            >
              {liveStripState.label}
            </Text>
          </Pressable>

          <View style={styles.liveStripRight}>
            {liveStripState.kind === 'swarm' && onOpenSwarmBoard ? (
              <Pressable
                onPress={() => {
                  triggerSelectionHaptic(hapticsEnabled);
                  onOpenSwarmBoard();
                }}
                hitSlop={6}
                accessibilityRole="button"
                style={styles.swarmBoardLink}
              >
                <Text
                  maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                  style={[styles.swarmBoardLinkText, { color: palette.accentTint }]}
                >
                  {t.liveSwarmBoardCta}
                </Text>
                <ChevronRightIcon size={12} color={palette.accentTint} />
              </Pressable>
            ) : null}

            <Text
              maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
              style={[
                styles.liveTimerText,
                {
                  color: palette.inkMuted,
                  fontFamily: STUDIO_METRICS.monoFont
                }
              ]}
            >
              {liveStripState.timerText}
            </Text>
          </View>
        </View>
      ) : null}

      {voiceMode === 'live_streaming' ? (
        <View
          style={[
            styles.liveVoiceStrip,
            {
              backgroundColor: palette.rail,
              borderColor: palette.hairline
            }
          ]}
        >
          <View style={styles.liveVoiceLeft}>
            <Animated.View
              style={[
                styles.livePulseDot,
                { backgroundColor: palette.accentTint },
                pulseDotStyle
              ]}
            />
            <Text
              maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
              style={[styles.liveVoiceTitle, { color: palette.inkPrimary }]}
            >
              {t.voiceListeningLive} · {formatElapsedTimer(voiceSeconds)}
            </Text>
            <View style={styles.miniWaveRow}>
              {MINI_WAVEFORM_WEIGHTS.map((weight, idx) => (
                <View
                  key={idx}
                  style={[
                    styles.miniWaveBar,
                    {
                      height: Math.max(
                        4,
                        Math.round(14 * Math.max(0.24, voiceMeter) * weight)
                      ),
                      backgroundColor: palette.accentTint
                    }
                  ]}
                />
              ))}
            </View>
          </View>

          <Pressable
            onPress={() => void handleCancelVoice()}
            hitSlop={8}
            accessibilityRole="button"
            style={({ pressed }) => [
              styles.liveVoiceCancelBtn,
              { opacity: pressed ? 0.65 : 1 }
            ]}
          >
            <Text
              maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
              style={[styles.liveVoiceCancelText, { color: palette.inkSecondary }]}
            >
              {t.voiceCancelDictation}
            </Text>
          </Pressable>
        </View>
      ) : voiceNotice ? (
        <View
          style={[
            styles.voiceNoticeStrip,
            {
              backgroundColor: palette.rail,
              borderColor: palette.hairline
            }
          ]}
        >
          <Text
            numberOfLines={2}
            maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
            style={[styles.voiceNoticeText, { color: palette.inkSecondary }]}
          >
            {voiceNotice.text}
          </Text>

          {voiceNotice.kind === 'permission' ? (
            <Pressable
              onPress={() => {
                setVoiceNotice(null);
                void openSystemAppSettings();
              }}
              hitSlop={6}
              accessibilityRole="button"
              style={[
                styles.voiceNoticeActionPill,
                { backgroundColor: palette.ctaBg }
              ]}
            >
              <Text
                maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                style={[styles.voiceNoticeActionText, { color: palette.ctaFg }]}
              >
                {t.voiceOpenSettingsCta}
              </Text>
            </Pressable>
          ) : voiceNotice.kind === 'needs_provider' && onOpenAddModel ? (
            <Pressable
              onPress={() => {
                setVoiceNotice(null);
                onOpenAddModel();
              }}
              hitSlop={6}
              accessibilityRole="button"
              style={[
                styles.voiceNoticeActionPill,
                { backgroundColor: palette.ctaBg }
              ]}
            >
              <Text
                maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                style={[styles.voiceNoticeActionText, { color: palette.ctaFg }]}
              >
                {t.voiceAddModelCta}
              </Text>
            </Pressable>
          ) : null}

          <Pressable
            onPress={() => setVoiceNotice(null)}
            hitSlop={6}
            accessibilityRole="button"
            style={styles.voiceNoticeCloseBtn}
          >
            <CloseIcon size={13} color={palette.inkMuted} />
          </Pressable>
        </View>
      ) : null}

      {contextPillLabel &&
      onOpenModelSheet &&
      !isVoiceActive &&
      !dockedTray &&
      !readonlySetupMode ? (
        <View style={styles.contextChipRow}>
          <Pressable
            onPress={() => {
              triggerSelectionHaptic(hapticsEnabled);
              Keyboard.dismiss();
              onOpenModelSheet();
            }}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel={t.composerModelSwitchHint}
            style={({ pressed }) => [
              styles.contextChip,
              {
                backgroundColor: pressed ? palette.field : palette.rail,
                borderColor: palette.hairline
              }
            ]}
          >
            {contextPillOnlineDot !== undefined ? (
              <View
                style={[
                  styles.contextChipDot,
                  {
                    backgroundColor: contextPillOnlineDot
                      ? palette.emerald
                      : palette.inkMuted
                  }
                ]}
              />
            ) : (
              <SparkleEngineIcon size={12} color={palette.accentTint} />
            )}
            <Text
              numberOfLines={1}
              maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
              style={[styles.contextChipText, { color: palette.inkSecondary }]}
            >
              {contextPillLabel}
            </Text>
            <ChevronDownIcon size={11} color={palette.inkMuted} />
          </Pressable>
        </View>
      ) : null}

      {/* Layer A: 50pt SlimSingleRowComposer Capsule (or Read-Only Setup Guide Capsule per §3.2.3) */}
      {readonlySetupMode ? (
        <Pressable
          onPress={() => {
            triggerLightImpactHaptic(hapticsEnabled);
            onPressReadonlySetup?.();
          }}
          accessibilityRole="button"
          style={({ pressed }) => [
            styles.readonlySetupCapsule,
            {
              backgroundColor: pressed ? palette.field : palette.elevated,
              borderColor: palette.hairline
            }
          ]}
        >
          <SparkleEngineIcon size={15} color={palette.inkSecondary} />
          <Text
            numberOfLines={1}
            maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
            style={[styles.readonlySetupText, { color: palette.inkPrimary }]}
          >
            {t.onboardingReadonlyComposerHint}
          </Text>
        </Pressable>
      ) : (
        <View
          style={[
            styles.capsule,
            !palette.isDark ? STUDIO_METRICS.composerShadowLight : null,
            {
              backgroundColor: palette.elevated,
              borderColor:
                voiceMode === 'live_streaming'
                  ? palette.accentTint
                  : palette.hairline,
              borderRadius: isMultilineOrAttached
                ? 22
                : STUDIO_METRICS.ctaPillRadius
            }
          ]}
        >
          {/* Attachment Thumbnail Strip inside top of capsule ONLY when attached */}
          {hasAttachments &&
          voiceMode !== 'cloud_recording' &&
          voiceMode !== 'transcribing' ? (
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              keyboardShouldPersistTaps="handled"
              contentContainerStyle={styles.attachmentStrip}
            >
              {images.map((img, i) => (
                <View key={img.id ?? `img-${i}`} style={styles.thumbWrapper}>
                  <Image
                    source={{ uri: `data:${img.mimeType};base64,${img.dataBase64}` }}
                    style={styles.thumbImage}
                  />
                  <Pressable
                    onPress={() => {
                      triggerSelectionHaptic(hapticsEnabled);
                      setImages((prev) => prev.filter((_, idx) => idx !== i));
                    }}
                    hitSlop={6}
                    style={[
                      styles.thumbRemoveBadge,
                      { backgroundColor: palette.ctaBg }
                    ]}
                  >
                    <CloseIcon size={11} color={palette.ctaFg} />
                  </Pressable>
                </View>
              ))}

              {files.map((file, i) => (
                <View
                  key={file.id ?? `file-${i}`}
                  style={[styles.fileChip, { backgroundColor: palette.field }]}
                >
                  <FileDocIcon size={14} color={palette.inkSecondary} />
                  <Text
                    numberOfLines={1}
                    maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                    style={[styles.fileChipName, { color: palette.inkPrimary }]}
                  >
                    {file.fileName}
                  </Text>
                  <Pressable
                    onPress={() => {
                      triggerSelectionHaptic(hapticsEnabled);
                      setFiles((prev) => prev.filter((_, idx) => idx !== i));
                    }}
                    hitSlop={6}
                  >
                    <CloseIcon size={13} color={palette.inkMuted} />
                  </Pressable>
                </View>
              ))}
            </ScrollView>
          ) : null}

          {/* Single-Row Core: Live Streaming shows real editable TextInput; Cloud fallback shows Waveform + Check */}
          <View style={styles.singleRowCore}>
            {voiceMode === 'cloud_recording' || voiceMode === 'transcribing' ? (
              <View style={styles.voiceWaveformRow}>
                <Pressable
                  disabled={voiceMode === 'transcribing'}
                  onPress={() => void handleCancelVoice()}
                  hitSlop={6}
                  accessibilityRole="button"
                  accessibilityLabel={t.voiceCancelDictation}
                  style={({ pressed }) => [
                    styles.plusCircleBtn,
                    {
                      backgroundColor: pressed ? palette.field : 'transparent',
                      opacity: voiceMode === 'transcribing' ? 0.35 : 1
                    }
                  ]}
                >
                  <CloseIcon size={17} color={palette.inkSecondary} />
                </Pressable>

                {voiceMode === 'transcribing' ? (
                  <View style={styles.transcribingCenterRow}>
                    <ActivityIndicator size="small" color={palette.accentTint} />
                    <Text
                      numberOfLines={1}
                      maxFontSizeMultiplier={
                        STUDIO_METRICS.maxChromeFontMultiplier
                      }
                      style={[
                        styles.voiceStatusText,
                        { color: palette.inkSecondary }
                      ]}
                    >
                      {t.voiceTranscribing}
                    </Text>
                  </View>
                ) : (
                  <>
                    <View style={styles.waveformBarsGroup}>
                      {WAVEFORM_WEIGHTS.map((weight, idx) => (
                        <View
                          key={idx}
                          style={[
                            styles.waveBar,
                            {
                              height: Math.max(
                                6,
                                Math.round(
                                  24 * Math.max(0.2, voiceMeter) * weight
                                )
                              ),
                              backgroundColor: palette.accentTint
                            }
                          ]}
                        />
                      ))}
                    </View>

                    <Text
                      maxFontSizeMultiplier={
                        STUDIO_METRICS.maxChromeFontMultiplier
                      }
                      style={[
                        styles.voiceTimerText,
                        {
                          color: palette.inkPrimary,
                          fontFamily: STUDIO_METRICS.monoFont
                        }
                      ]}
                    >
                      {formatElapsedTimer(voiceSeconds)}
                    </Text>

                    <Text
                      numberOfLines={1}
                      maxFontSizeMultiplier={
                        STUDIO_METRICS.maxChromeFontMultiplier
                      }
                      style={[
                        styles.voiceStatusText,
                        { color: palette.inkSecondary }
                      ]}
                    >
                      {t.voiceRecordingCloud}
                    </Text>
                  </>
                )}

                <Pressable
                  disabled={voiceMode === 'transcribing'}
                  onPress={() => void handleFinishVoice()}
                  hitSlop={6}
                  accessibilityRole="button"
                  accessibilityLabel={t.voiceDoneDictation}
                  style={({ pressed }) => [
                    styles.rightActionCircle,
                    {
                      backgroundColor:
                        voiceMode === 'transcribing'
                          ? palette.field
                          : palette.ctaBg,
                      opacity: pressed ? 0.85 : 1
                    }
                  ]}
                >
                  <CheckIcon
                    size={16}
                    color={
                      voiceMode === 'transcribing'
                        ? palette.inkMuted
                        : palette.ctaFg
                    }
                  />
                </Pressable>
              </View>
            ) : (
              <>
                {/* Slot 1: Left `+` Circle Button */}
                <Pressable
                  onPress={() => {
                    triggerSelectionHaptic(hapticsEnabled);
                    Keyboard.dismiss();
                    setPlusSheetOpen(true);
                  }}
                  hitSlop={6}
                  accessibilityRole="button"
                  accessibilityLabel="Attachments and slash commands"
                  style={({ pressed }) => [
                    styles.plusCircleBtn,
                    {
                      backgroundColor: pressed ? palette.field : 'transparent'
                    }
                  ]}
                >
                  <PlusIcon size={19} color={palette.inkSecondary} />
                </Pressable>

                {/* Slot 2: Single-Row Expanding TextInput (streams live words during dictation!) */}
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

                {/* Slot 3: Dynamic Dictate / Finish / Send / Stop Actions */}
                {voiceMode === 'live_streaming' ? (
                  <Pressable
                    onPress={() => void handleFinishVoice()}
                    hitSlop={6}
                    accessibilityRole="button"
                    accessibilityLabel={t.voiceDoneDictation}
                    style={({ pressed }) => [
                      styles.rightActionCircle,
                      {
                        backgroundColor: palette.ctaBg,
                        opacity: pressed ? 0.85 : 1
                      }
                    ]}
                  >
                    <CheckIcon size={16} color={palette.ctaFg} />
                  </Pressable>
                ) : !isChoiceCustomState && !hasSendableContent && !isRunning ? (
                  <Pressable
                    onPress={() => void handleStartVoice()}
                    hitSlop={6}
                    accessibilityRole="button"
                    accessibilityLabel={t.voiceStartDictation}
                    style={({ pressed }) => [
                      styles.rightActionCircle,
                      {
                        backgroundColor: pressed
                          ? palette.pressed
                          : 'transparent'
                      }
                    ]}
                  >
                    <MicIcon size={19} color={palette.inkSecondary} />
                  </Pressable>
                ) : (
                  <View style={styles.rightActionsRow}>
                    {!isChoiceCustomState && !isRunning ? (
                      <Pressable
                        onPress={() => void handleStartVoice()}
                        hitSlop={4}
                        accessibilityRole="button"
                        accessibilityLabel={t.voiceStartDictation}
                        style={({ pressed }) => [
                          styles.inlineMicBtn,
                          {
                            backgroundColor: pressed
                              ? palette.pressed
                              : 'transparent'
                          }
                        ]}
                      >
                        <MicIcon size={17} color={palette.inkSecondary} />
                      </Pressable>
                    ) : null}

                    <Pressable
                      disabled={isChoiceCustomState && !draftText.trim()}
                      onPress={handlePressActionCircle}
                      hitSlop={6}
                      accessibilityRole="button"
                      accessibilityLabel={
                        hasSendableContent || isChoiceCustomState
                          ? 'Send message'
                          : 'Stop active run'
                      }
                      style={[
                        styles.rightActionCircle,
                        {
                          backgroundColor:
                            isChoiceCustomState && !draftText.trim()
                              ? palette.field
                              : palette.ctaBg
                        }
                      ]}
                    >
                      {hasSendableContent || isChoiceCustomState ? (
                        <ArrowUpIcon
                          size={17}
                          color={
                            isChoiceCustomState && !draftText.trim()
                              ? palette.inkMuted
                              : palette.ctaFg
                          }
                        />
                      ) : (
                        <StopSquareIcon size={13} color={palette.ctaFg} />
                      )}
                    </Pressable>
                  </View>
                )}
              </>
            )}
          </View>
        </View>
      )}

      {/* PlusActionsSheet Bottom Sheet (Camera, Photos, Code/Doc, /plan, /swarm, /compact) */}
      <Modal
        visible={plusSheetOpen}
        transparent
        statusBarTranslucent={true}
        animationType="slide"
        onRequestClose={() => setPlusSheetOpen(false)}
      >
        <View style={styles.sheetModalRoot}>
          <Pressable
            style={[styles.sheetScrim, { backgroundColor: palette.scrim }]}
            onPress={() => setPlusSheetOpen(false)}
          />

          <View
            style={[
              styles.plusSheet,
              {
                backgroundColor: palette.rail,
                borderTopColor: palette.hairline,
                paddingBottom: Math.max(STUDIO_SPACING.xl, bottomInset + STUDIO_SPACING.md)
              }
            ]}
          >
            <View style={styles.handleRow}>
              <View
                style={[styles.dragHandle, { backgroundColor: palette.hairlineStrong }]}
              />
            </View>

            {/* 3 Media & File Tiles (Single-layer surfaces, zero nested cards!) */}
            <View style={styles.mediaTilesRow}>
              <Pressable
                onPress={async () => {
                  triggerSelectionHaptic(hapticsEnabled);
                  setPlusSheetOpen(false);
                  const shot = await capturePhotoWithCamera();
                  if (shot) setImages((prev) => [...prev, shot]);
                }}
                style={({ pressed }) => [
                  styles.mediaTile,
                  { backgroundColor: pressed ? palette.field : palette.elevated }
                ]}
              >
                <CameraIcon size={20} color={palette.inkPrimary} />
                <Text
                  numberOfLines={1}
                  maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                  style={[styles.mediaTileLabel, { color: palette.inkPrimary }]}
                >
                  {t.attachCamera}
                </Text>
              </Pressable>

              <Pressable
                onPress={async () => {
                  triggerSelectionHaptic(hapticsEnabled);
                  setPlusSheetOpen(false);
                  const photo = await pickImageFromLibrary();
                  if (photo) setImages((prev) => [...prev, photo]);
                }}
                style={({ pressed }) => [
                  styles.mediaTile,
                  { backgroundColor: pressed ? palette.field : palette.elevated }
                ]}
              >
                <PhotoIcon size={20} color={palette.inkPrimary} />
                <Text
                  numberOfLines={1}
                  maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                  style={[styles.mediaTileLabel, { color: palette.inkPrimary }]}
                >
                  {t.attachPhotos}
                </Text>
              </Pressable>

              <Pressable
                onPress={async () => {
                  triggerSelectionHaptic(hapticsEnabled);
                  setPlusSheetOpen(false);
                  const doc = await pickTextOrCodeDocument();
                  if (doc) setFiles((prev) => [...prev, doc]);
                }}
                style={({ pressed }) => [
                  styles.mediaTile,
                  { backgroundColor: pressed ? palette.field : palette.elevated }
                ]}
              >
                <FileDocIcon size={20} color={palette.inkPrimary} />
                <Text
                  numberOfLines={1}
                  maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                  style={[styles.mediaTileLabel, { color: palette.inkPrimary }]}
                >
                  {t.attachFile}
                </Text>
              </Pressable>
            </View>

            <View
              style={[styles.sheetHairline, { backgroundColor: palette.hairline }]}
            />

            {/* Slash Command Quick Rows (/plan, /swarm, /compact) */}
            <View style={styles.slashList}>
              <Pressable
                onPress={() => insertSlashCommand('/plan')}
                style={({ pressed }) => [
                  styles.slashRow,
                  { backgroundColor: pressed ? palette.elevated : 'transparent' }
                ]}
              >
                <SparkleEngineIcon size={17} color={palette.inkPrimary} />
                <Text
                  maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                  style={[styles.slashRowText, { color: palette.inkPrimary }]}
                >
                  {t.slashPlan}
                </Text>
              </Pressable>

              <Pressable
                onPress={() => insertSlashCommand('/swarm')}
                style={({ pressed }) => [
                  styles.slashRow,
                  { backgroundColor: pressed ? palette.elevated : 'transparent' }
                ]}
              >
                <SwarmNodesIcon size={17} color={palette.inkPrimary} />
                <Text
                  maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                  style={[styles.slashRowText, { color: palette.inkPrimary }]}
                >
                  {t.slashSwarm}
                </Text>
              </Pressable>

              <Pressable
                onPress={() => insertSlashCommand('/compact')}
                style={({ pressed }) => [
                  styles.slashRow,
                  { backgroundColor: pressed ? palette.elevated : 'transparent' }
                ]}
              >
                <TerminalIcon size={17} color={palette.inkPrimary} />
                <Text
                  maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                  style={[styles.slashRowText, { color: palette.inkPrimary }]}
                >
                  {t.slashCompact}
                </Text>
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  dockOuter: {
    paddingTop: STUDIO_SPACING.xs
  },
  queuedStrip: {
    marginHorizontal: STUDIO_SPACING.lg,
    marginBottom: STUDIO_SPACING.sm,
    borderRadius: STUDIO_METRICS.radiusMd,
    borderWidth: STUDIO_METRICS.hairlineWidth,
    paddingHorizontal: STUDIO_SPACING.lg,
    paddingVertical: STUDIO_SPACING.md,
    gap: STUDIO_SPACING.md
  },
  queuedTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: STUDIO_SPACING.md
  },
  queuedBadge: {
    paddingHorizontal: STUDIO_SPACING.md,
    paddingVertical: 2,
    borderRadius: STUDIO_METRICS.radiusPill
  },
  queuedBadgeText: {
    fontSize: 11,
    fontWeight: '600',
    fontVariant: ['tabular-nums']
  },
  queuedPreviewText: {
    flex: 1,
    fontSize: 13,
    fontWeight: '500'
  },
  queuedActionsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: STUDIO_SPACING.md
  },
  queueChipPrimary: {
    height: 30,
    paddingHorizontal: STUDIO_SPACING.lg,
    borderRadius: STUDIO_METRICS.radiusPill,
    alignItems: 'center',
    justifyContent: 'center'
  },
  queueChipPrimaryText: {
    fontSize: 12,
    fontWeight: '600'
  },
  queueChip: {
    height: 30,
    paddingHorizontal: STUDIO_SPACING.lg,
    borderRadius: STUDIO_METRICS.radiusPill,
    alignItems: 'center',
    justifyContent: 'center'
  },
  queueChipText: {
    fontSize: 12,
    fontWeight: '500'
  },
  liveStrip: {
    height: STUDIO_METRICS.liveStripHeight,
    marginHorizontal: STUDIO_SPACING.xl,
    marginBottom: STUDIO_SPACING.md,
    borderRadius: 17,
    borderWidth: STUDIO_METRICS.hairlineWidth,
    paddingHorizontal: STUDIO_SPACING.lg,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: STUDIO_SPACING.md
  },
  liveStripMainBtn: {
    flex: 1,
    minWidth: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: STUDIO_SPACING.md
  },
  livePulseDot: {
    width: 6,
    height: 6,
    borderRadius: 3
  },
  liveActionText: {
    flex: 1,
    fontSize: 12.5,
    fontWeight: '500'
  },
  liveStripRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: STUDIO_SPACING.md
  },
  swarmBoardLink: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2
  },
  swarmBoardLinkText: {
    fontSize: 12,
    fontWeight: '600'
  },
  liveTimerText: {
    fontSize: 12,
    fontVariant: ['tabular-nums']
  },
  liveVoiceStrip: {
    marginHorizontal: STUDIO_SPACING.lg + 2,
    marginBottom: 8,
    minHeight: 36,
    borderRadius: 18,
    borderWidth: STUDIO_METRICS.hairlineWidth,
    paddingHorizontal: STUDIO_SPACING.lg,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: STUDIO_SPACING.md
  },
  liveVoiceLeft: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8
  },
  liveVoiceTitle: {
    fontSize: 12.5,
    fontWeight: '600',
    fontVariant: ['tabular-nums']
  },
  miniWaveRow: {
    flexDirection: 'row',
    alignItems: 'center',
    height: 16,
    gap: 2.5
  },
  miniWaveBar: {
    width: 2.5,
    borderRadius: 1.25
  },
  liveVoiceCancelBtn: {
    paddingHorizontal: 6,
    paddingVertical: 4
  },
  liveVoiceCancelText: {
    fontSize: 12.5,
    fontWeight: '500'
  },
  voiceNoticeStrip: {
    marginHorizontal: STUDIO_SPACING.lg + 2,
    marginBottom: 8,
    minHeight: 40,
    borderRadius: 16,
    borderWidth: STUDIO_METRICS.hairlineWidth,
    paddingLeft: STUDIO_SPACING.lg,
    paddingRight: STUDIO_SPACING.sm,
    paddingVertical: 6,
    flexDirection: 'row',
    alignItems: 'center',
    gap: STUDIO_SPACING.sm
  },
  voiceNoticeText: {
    flex: 1,
    fontSize: 12.5,
    lineHeight: 17,
    fontWeight: '500'
  },
  voiceNoticeActionPill: {
    height: 28,
    paddingHorizontal: 10,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center'
  },
  voiceNoticeActionText: {
    fontSize: 12,
    fontWeight: '600'
  },
  voiceNoticeCloseBtn: {
    width: 28,
    height: 28,
    alignItems: 'center',
    justifyContent: 'center'
  },
  rightActionsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4
  },
  inlineMicBtn: {
    width: 34,
    height: 34,
    borderRadius: 17,
    alignItems: 'center',
    justifyContent: 'center'
  },
  transcribingCenterRow: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: STUDIO_SPACING.sm
  },
  contextChipRow: {
    alignItems: 'flex-start',
    paddingHorizontal: STUDIO_SPACING.lg + 4,
    marginBottom: 6
  },
  contextChip: {
    height: 30,
    maxWidth: 260,
    borderRadius: 15,
    borderWidth: STUDIO_METRICS.hairlineWidth,
    paddingHorizontal: 10,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6
  },
  contextChipDot: {
    width: 6,
    height: 6,
    borderRadius: 3
  },
  contextChipText: {
    fontSize: 12,
    fontWeight: '500',
    flexShrink: 1
  },
  readonlySetupCapsule: {
    minHeight: STUDIO_METRICS.composerHeight,
    marginHorizontal: STUDIO_SPACING.lg,
    borderRadius: STUDIO_METRICS.ctaPillRadius,
    borderWidth: STUDIO_METRICS.hairlineWidth,
    paddingHorizontal: STUDIO_SPACING.xl,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: STUDIO_SPACING.md
  },
  readonlySetupText: {
    fontSize: 14,
    fontWeight: '600'
  },
  capsule: {
    marginHorizontal: STUDIO_SPACING.lg,
    minHeight: STUDIO_METRICS.composerHeight,
    borderWidth: STUDIO_METRICS.hairlineWidth,
    justifyContent: 'center'
  },
  attachmentStrip: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: STUDIO_SPACING.lg,
    paddingTop: STUDIO_SPACING.md,
    paddingBottom: STUDIO_SPACING.xs,
    gap: STUDIO_SPACING.md
  },
  thumbWrapper: {
    width: 44,
    height: 44
  },
  thumbImage: {
    width: 44,
    height: 44,
    borderRadius: STUDIO_METRICS.radiusSm
  },
  thumbRemoveBadge: {
    position: 'absolute',
    top: -4,
    right: -4,
    width: 18,
    height: 18,
    borderRadius: 9,
    alignItems: 'center',
    justifyContent: 'center'
  },
  fileChip: {
    flexDirection: 'row',
    alignItems: 'center',
    height: 36,
    maxWidth: 184,
    paddingHorizontal: STUDIO_SPACING.md,
    borderRadius: STUDIO_METRICS.radiusSm,
    gap: STUDIO_SPACING.sm
  },
  fileChipName: {
    flexShrink: 1,
    fontSize: 12,
    fontWeight: '500'
  },
  singleRowCore: {
    minHeight: STUDIO_METRICS.composerHeight,
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: STUDIO_SPACING.sm,
    gap: STUDIO_SPACING.xs
  },
  plusCircleBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center'
  },
  textInput: {
    flex: 1,
    minHeight: 40,
    maxHeight: STUDIO_METRICS.composerMaxHeight,
    paddingHorizontal: STUDIO_SPACING.xs,
    paddingTop: 10,
    paddingBottom: 10,
    fontSize: 15.5,
    lineHeight: 21
  },
  rightActionCircle: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center'
  },
  voiceWaveformRow: {
    flex: 1,
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    gap: STUDIO_SPACING.md
  },
  waveformBarsGroup: {
    flexDirection: 'row',
    alignItems: 'center',
    height: 26,
    gap: 3
  },
  waveBar: {
    width: 3,
    borderRadius: 1.5
  },
  voiceTimerText: {
    fontSize: 13,
    fontWeight: '600',
    fontVariant: ['tabular-nums']
  },
  voiceStatusText: {
    flex: 1,
    fontSize: 12.5,
    fontWeight: '500'
  },
  recordingLiveDot: {
    width: 7,
    height: 7,
    borderRadius: 3.5
  },
  sheetModalRoot: {
    flex: 1,
    justifyContent: 'flex-end'
  },
  sheetScrim: {
    ...StyleSheet.absoluteFillObject
  },
  plusSheet: {
    borderTopLeftRadius: STUDIO_METRICS.radiusLg,
    borderTopRightRadius: STUDIO_METRICS.radiusLg,
    borderTopWidth: STUDIO_METRICS.hairlineWidth,
    paddingHorizontal: STUDIO_SPACING.xl,
    paddingTop: STUDIO_SPACING.md,
    gap: STUDIO_SPACING.lg
  },
  handleRow: {
    alignItems: 'center',
    paddingVertical: STUDIO_SPACING.xs
  },
  dragHandle: {
    width: 36,
    height: 4,
    borderRadius: 2
  },
  mediaTilesRow: {
    flexDirection: 'row',
    gap: STUDIO_SPACING.md
  },
  mediaTile: {
    flex: 1,
    minHeight: 68,
    borderRadius: STUDIO_METRICS.radiusMd,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: STUDIO_SPACING.sm,
    paddingVertical: STUDIO_SPACING.lg,
    gap: STUDIO_SPACING.sm
  },
  mediaTileLabel: {
    fontSize: 12.5,
    fontWeight: '600'
  },
  sheetHairline: {
    height: STUDIO_METRICS.hairlineWidth
  },
  slashList: {
    gap: STUDIO_SPACING.xs
  },
  slashRow: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 48,
    paddingHorizontal: STUDIO_SPACING.lg,
    borderRadius: STUDIO_METRICS.radiusSm,
    gap: STUDIO_SPACING.lg
  },
  slashRowText: {
    fontSize: 14.5,
    fontWeight: '500'
  }
});
