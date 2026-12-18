import React from 'react';
import { Pressable, Text, View } from 'react-native';
import Animated from 'react-native-reanimated';
import type { VoiceTriggerMode } from '../../core';
import type { MobileStrings, ResolvedMobileLocale } from '../../i18n/mobile-i18n';
import { STUDIO_METRICS, type StudioPalette } from '../../theme/monochrome-studio';
import { openSystemAppSettings } from '../../utils/native-bridge';
import { CloseIcon } from '../MobileIcons';
import { composerStyles as styles } from './composer-styles';
import type { ComposerVoiceMode, ComposerVoiceNotice } from './useComposerVoice';

const MINI_WAVEFORM_WEIGHTS = [0.45, 0.85, 1.0, 0.72, 0.5] as const;

export function formatVoiceElapsed(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  return `${Math.floor(safe / 60)}:${String(safe % 60).padStart(2, '0')}`;
}

export interface VoiceOverlayBarProps {
  voiceMode: ComposerVoiceMode;
  voiceNotice: ComposerVoiceNotice;
  voiceMeter: number;
  voiceMeterBars?: readonly number[];
  voiceSeconds: number;
  voiceTriggerMode?: VoiceTriggerMode;
  slideCancelling: boolean;
  pulseDotStyle: { opacity: number };
  palette: StudioPalette;
  t: MobileStrings;
  locale: ResolvedMobileLocale;
  onCancelVoice: () => void;
  onDismissNotice: () => void;
  onRetryTranscribe: () => void;
  onOpenAddModel?: () => void;
}

export function VoiceOverlayBar({
  voiceMode,
  voiceNotice,
  voiceMeter,
  voiceMeterBars,
  voiceSeconds,
  voiceTriggerMode = 'hold',
  slideCancelling,
  pulseDotStyle,
  palette,
  t,
  locale,
  onCancelVoice,
  onDismissNotice,
  onRetryTranscribe,
  onOpenAddModel
}: VoiceOverlayBarProps) {
  const isZh = locale === 'zh-CN';
  const maxMult = STUDIO_METRICS.maxChromeFontMultiplier;

  if (voiceMode === 'live_streaming') {
    const activeColor = slideCancelling ? palette.rose : palette.accentTint;
    return (
      <View
        style={[
          styles.liveVoiceStrip,
          {
            backgroundColor: slideCancelling ? palette.roseSoft : palette.rail,
            borderColor: slideCancelling ? palette.rose : palette.hairline
          }
        ]}
      >
        <View style={styles.liveVoiceLeft}>
          <Animated.View
            style={[styles.livePulseDot, { backgroundColor: activeColor }, pulseDotStyle]}
          />
          <Text
            maxFontSizeMultiplier={maxMult}
            style={[styles.liveVoiceTitle, { color: slideCancelling ? palette.rose : palette.inkPrimary }]}
          >
            {slideCancelling
              ? isZh
                ? '松开取消'
                : 'Release to cancel'
              : `${voiceTriggerMode === 'hold' ? (isZh ? '上滑取消' : 'Slide up to cancel') : t.voiceListeningLive} · ${formatVoiceElapsed(voiceSeconds)}`}
          </Text>
          <View style={styles.miniWaveRow}>
            {MINI_WAVEFORM_WEIGHTS.map((weight, idx) => {
              const barSample = voiceMeterBars?.[idx + 1] ?? voiceMeterBars?.[idx];
              const h = barSample !== undefined
                ? Math.max(4, Math.round(4 + 11 * Math.max(0.16, Math.min(1, barSample))))
                : Math.max(4, Math.round(14 * Math.max(0.24, voiceMeter) * weight));
              return (
                <View
                  key={idx}
                  style={[
                    styles.miniWaveBar,
                    {
                      height: h,
                      backgroundColor: activeColor
                    }
                  ]}
                />
              );
            })}
          </View>
        </View>

        <Pressable
          onPress={onCancelVoice}
          hitSlop={8}
          accessibilityRole="button"
          style={({ pressed }) => [styles.liveVoiceCancelBtn, { opacity: pressed ? 0.65 : 1 }]}
        >
          <Text
            maxFontSizeMultiplier={maxMult}
            style={[styles.liveVoiceCancelText, { color: palette.inkSecondary }]}
          >
            {t.voiceCancelDictation}
          </Text>
        </Pressable>
      </View>
    );
  }

  if (!voiceNotice) {
    return null;
  }

  return (
    <View
      style={[
        styles.voiceNoticeStrip,
        { backgroundColor: palette.rail, borderColor: palette.hairline }
      ]}
    >
      <Text
        numberOfLines={2}
        maxFontSizeMultiplier={maxMult}
        style={[styles.voiceNoticeText, { color: palette.inkSecondary }]}
      >
        {voiceNotice.text}
      </Text>

      {voiceNotice.kind === 'retry' ? (
        <Pressable
          onPress={onRetryTranscribe}
          hitSlop={6}
          accessibilityRole="button"
          style={[styles.voiceNoticeActionPill, { backgroundColor: palette.ctaBg }]}
        >
          <Text
            maxFontSizeMultiplier={maxMult}
            style={[styles.voiceNoticeActionText, { color: palette.ctaFg }]}
          >
            {isZh ? '重试转写' : 'Retry'}
          </Text>
        </Pressable>
      ) : voiceNotice.kind === 'permission' ? (
        <Pressable
          onPress={() => {
            onDismissNotice();
            void openSystemAppSettings();
          }}
          hitSlop={6}
          accessibilityRole="button"
          style={[styles.voiceNoticeActionPill, { backgroundColor: palette.ctaBg }]}
        >
          <Text
            maxFontSizeMultiplier={maxMult}
            style={[styles.voiceNoticeActionText, { color: palette.ctaFg }]}
          >
            {t.voiceOpenSettingsCta}
          </Text>
        </Pressable>
      ) : voiceNotice.kind === 'needs_provider' && onOpenAddModel ? (
        <Pressable
          onPress={() => {
            onDismissNotice();
            onOpenAddModel();
          }}
          hitSlop={6}
          accessibilityRole="button"
          style={[styles.voiceNoticeActionPill, { backgroundColor: palette.ctaBg }]}
        >
          <Text
            maxFontSizeMultiplier={maxMult}
            style={[styles.voiceNoticeActionText, { color: palette.ctaFg }]}
          >
            {t.voiceAddModelCta}
          </Text>
        </Pressable>
      ) : null}

      <Pressable
        onPress={onDismissNotice}
        hitSlop={6}
        accessibilityRole="button"
        style={styles.voiceNoticeCloseBtn}
      >
        <CloseIcon size={13} color={palette.inkMuted} />
      </Pressable>
    </View>
  );
}
