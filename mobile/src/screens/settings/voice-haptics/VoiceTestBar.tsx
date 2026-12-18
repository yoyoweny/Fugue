import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { MicIcon, StopSquareIcon } from '../../../components/MobileIcons';
import type { MobileStoreSnapshot, VoiceEngineMode, VoiceLanguageMode } from '../../../core';
import type { ResolvedMobileLocale } from '../../../i18n/mobile-i18n';
import { STUDIO_METRICS, STUDIO_SPACING, type StudioPalette } from '../../../theme/monochrome-studio';
import {
  startCloudAudioDictation,
  startLiveSpeechDictation,
  triggerSelectionHaptic,
  type LiveDictationSession,
  type VoiceRecordingHandle,
  type VoiceSttCredentials
} from '../../../utils/native-bridge';
import type { VoiceHapticsCopy } from './voice-copy';

const METER_BAR_MULTIPLIERS = [0.45, 0.72, 1, 0.85, 0.62, 0.94, 0.76, 0.5] as const;

export interface VoiceTestBarProps {
  snapshot: MobileStoreSnapshot;
  palette: StudioPalette;
  locale: ResolvedMobileLocale;
  copy: VoiceHapticsCopy;
  systemSpeechAvailable: boolean;
  onPermissionUpdated?: () => void;
}

export function VoiceTestBar({
  snapshot,
  palette,
  locale,
  copy,
  systemSpeechAvailable,
  onPermissionUpdated
}: VoiceTestBarProps) {
  const [phase, setPhase] = useState<'idle' | 'listening' | 'transcribing'>('idle');
  const [meterLevel, setMeterLevel] = useState(0.16);
  const [transcript, setTranscript] = useState('');
  const [errorNote, setErrorNote] = useState<string | null>(null);

  const mountedRef = useRef(true);
  const liveSessionRef = useRef<LiveDictationSession | null>(null);
  const cloudHandleRef = useRef<VoiceRecordingHandle | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      const live = liveSessionRef.current;
      liveSessionRef.current = null;
      if (live) void live.cancel().catch(() => undefined);
      const cloud = cloudHandleRef.current;
      cloudHandleRef.current = null;
      if (cloud) void cloud.cancel().catch(() => undefined);
    };
  }, []);

  const resolveDictationLocale = useCallback((): 'zh-CN' | 'en' => {
    const pref: VoiceLanguageMode = snapshot.voiceLanguage ?? 'system';
    if (pref === 'zh-CN') return 'zh-CN';
    if (pref === 'en') return 'en';
    return locale;
  }, [locale, snapshot.voiceLanguage]);

  const buildCloudCredentials = useCallback((): VoiceSttCredentials => {
    const { openai, gemini, custom } = snapshot.directCredentials;
    return {
      ...(openai?.apiKey?.trim()
        ? { openAi: { apiKey: openai.apiKey.trim(), baseUrl: openai.baseUrl } }
        : {}),
      ...(gemini?.apiKey?.trim()
        ? { gemini: { apiKey: gemini.apiKey.trim(), baseUrl: gemini.baseUrl } }
        : {}),
      ...(custom?.apiKey?.trim()
        ? { custom: { apiKey: custom.apiKey.trim(), baseUrl: custom.baseUrl } }
        : {})
    };
  }, [snapshot.directCredentials]);

  const hasCloudKey = Boolean(
    snapshot.directCredentials.openai?.apiKey?.trim() ||
      snapshot.directCredentials.gemini?.apiKey?.trim() ||
      snapshot.directCredentials.custom?.apiKey?.trim()
  );

  const stopActiveSession = useCallback(async () => {
    const live = liveSessionRef.current;
    if (live) {
      liveSessionRef.current = null;
      await live.stop().catch(() => undefined);
      if (mountedRef.current) {
        setPhase('idle');
        setMeterLevel(0.16);
      }
      return;
    }
    const cloud = cloudHandleRef.current;
    if (cloud) {
      cloudHandleRef.current = null;
      if (mountedRef.current) setPhase('transcribing');
      const res = await cloud.stopAndTranscribe(
        buildCloudCredentials(),
        resolveDictationLocale()
      );
      if (!mountedRef.current) return;
      setPhase('idle');
      setMeterLevel(0.16);
      if (res.ok) {
        setTranscript(res.text);
      } else {
        setErrorNote(
          res.errorCode === 'no_speech' ? copy.testBarNoSpeech : copy.testBarFailed
        );
      }
    }
  }, [buildCloudCredentials, copy.testBarFailed, copy.testBarNoSpeech, resolveDictationLocale]);

  const startCloudFallback = useCallback(async () => {
    if (!hasCloudKey) {
      if (mountedRef.current) {
        setPhase('idle');
        setErrorNote(copy.testBarCloudKeyMissing);
      }
      return;
    }
    const cloudRes = await startCloudAudioDictation((lvl) => {
      if (mountedRef.current) setMeterLevel(lvl);
    });
    onPermissionUpdated?.();
    if (!mountedRef.current) {
      if (cloudRes.ok) void cloudRes.handle.cancel();
      return;
    }
    if (!cloudRes.ok) {
      setPhase('idle');
      setErrorNote(copy.testBarFailed);
      return;
    }
    cloudHandleRef.current = cloudRes.handle;
    setPhase('listening');
  }, [copy.testBarCloudKeyMissing, copy.testBarFailed, hasCloudKey, onPermissionUpdated]);

  const handleToggleTest = useCallback(async () => {
    triggerSelectionHaptic(snapshot.hapticsEnabled);
    if (phase === 'transcribing') return;
    if (phase === 'listening') {
      await stopActiveSession();
      return;
    }
    setErrorNote(null);
    setTranscript('');
    const engineMode: VoiceEngineMode = snapshot.voiceEngine ?? 'auto';
    if (engineMode === 'cloud' || (engineMode === 'auto' && !systemSpeechAvailable)) {
      await startCloudFallback();
      return;
    }

    const liveRes = await startLiveSpeechDictation({
      locale: resolveDictationLocale(),
      onTranscript: (fullText) => {
        if (mountedRef.current) setTranscript(fullText);
      },
      onMeterLevel: (lvl) => {
        if (mountedRef.current) setMeterLevel(lvl);
      },
      onEnd: () => {
        liveSessionRef.current = null;
        if (mountedRef.current) {
          setPhase('idle');
          setMeterLevel(0.16);
        }
      },
      onError: (code) => {
        liveSessionRef.current = null;
        if (!mountedRef.current) return;
        setPhase('idle');
        setMeterLevel(0.16);
        if (code === 'no_speech') setErrorNote(copy.testBarNoSpeech);
        else if (code !== 'permission_denied') setErrorNote(copy.testBarFailed);
      }
    });
    onPermissionUpdated?.();

    if (!mountedRef.current) {
      if (liveRes.ok) void liveRes.session.cancel();
      return;
    }
    if (liveRes.ok) {
      liveSessionRef.current = liveRes.session;
      setPhase('listening');
      return;
    }
    if (liveRes.errorCode === 'service_unavailable' && engineMode === 'auto') {
      await startCloudFallback();
      return;
    }
    setPhase('idle');
    if (liveRes.errorCode !== 'permission_denied') setErrorNote(copy.testBarFailed);
  }, [
    copy.testBarFailed,
    copy.testBarNoSpeech,
    onPermissionUpdated,
    phase,
    resolveDictationLocale,
    snapshot.hapticsEnabled,
    snapshot.voiceEngine,
    startCloudFallback,
    stopActiveSession,
    systemSpeechAvailable
  ]);

  const isListening = phase === 'listening';

  return (
    <View style={styles.container}>
      <Pressable
        onPress={() => void handleToggleTest()}
        hitSlop={4}
        style={({ pressed }) => [
          styles.mainButton,
          { backgroundColor: pressed ? palette.pressed : 'transparent' }
        ]}
      >
        <View
          style={[
            styles.micBadge,
            { backgroundColor: isListening ? palette.emeraldSoft : palette.field }
          ]}
        >
          {isListening ? (
            <StopSquareIcon size={13} color={palette.emerald} />
          ) : (
            <MicIcon size={17} color={palette.inkPrimary} />
          )}
        </View>

        <View style={styles.centerCol}>
          <Text
            numberOfLines={1}
            maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
            style={[
              styles.titleText,
              { color: isListening ? palette.emerald : palette.inkPrimary }
            ]}
          >
            {isListening
              ? copy.testBarListening
              : phase === 'transcribing'
                ? copy.testBarTranscribing
                : copy.testBarIdleTitle}
          </Text>

          {isListening ? (
            <View style={styles.meterRow}>
              {METER_BAR_MULTIPLIERS.map((mult, idx) => (
                <View
                  key={idx}
                  style={[
                    styles.meterBar,
                    {
                      height: Math.max(4, Math.round(18 * meterLevel * mult)),
                      backgroundColor: palette.emerald
                    }
                  ]}
                />
              ))}
            </View>
          ) : (
            <Text numberOfLines={1} style={[styles.hintText, { color: palette.inkMuted }]}>
              {copy.testBarIdleHint}
            </Text>
          )}
        </View>
      </Pressable>

      {transcript || errorNote ? (
        <View style={styles.outputWrap}>
          <Text
            style={[
              styles.outputText,
              { color: errorNote ? palette.rose : palette.inkSecondary }
            ]}
          >
            {errorNote ?? transcript}
          </Text>
          {phase === 'idle' ? (
            <Pressable
              onPress={() => {
                setTranscript('');
                setErrorNote(null);
              }}
              hitSlop={10}
              style={styles.clearBtn}
            >
              <Text style={[styles.clearText, { color: palette.inkMuted }]}>
                {copy.testBarClearCta}
              </Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { width: '100%' },
  mainButton: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 54,
    paddingHorizontal: 16,
    paddingVertical: 10
  },
  micBadge: {
    width: 30,
    height: 30,
    borderRadius: 15,
    marginRight: 10,
    alignItems: 'center',
    justifyContent: 'center'
  },
  centerCol: { flex: 1, minWidth: 0, gap: 4 },
  titleText: { fontSize: 15, fontWeight: '500' },
  hintText: { fontSize: 12.5 },
  meterRow: { flexDirection: 'row', alignItems: 'center', height: 18, gap: 4 },
  meterBar: { width: 3, borderRadius: 1.5 },
  outputWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingLeft: 52,
    paddingRight: 16,
    paddingBottom: 12,
    gap: STUDIO_SPACING.sm
  },
  outputText: { flex: 1, fontSize: 13.5, lineHeight: 19 },
  clearBtn: {
    minHeight: STUDIO_METRICS.platformTouchTarget,
    justifyContent: 'center',
    paddingHorizontal: STUDIO_SPACING.sm
  },
  clearText: { fontSize: 12.5, fontWeight: '500' }
});
