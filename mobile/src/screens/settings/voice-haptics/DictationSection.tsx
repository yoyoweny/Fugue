import React, { useCallback, useEffect, useState } from 'react';
import { AppState, Pressable, StyleSheet, Text, View } from 'react-native';
import {
  MicIcon,
  ShieldAlertIcon,
  SlidersIcon,
  SparkleEngineIcon
} from '../../../components/MobileIcons';
import type {
  MobileStore,
  MobileStoreSnapshot,
  VoiceEngineMode,
  VoiceLanguageMode,
  VoiceTriggerMode
} from '../../../core';
import type { ResolvedMobileLocale } from '../../../i18n/mobile-i18n';
import { STUDIO_METRICS, STUDIO_SPACING, type StudioPalette } from '../../../theme/monochrome-studio';
import {
  checkSpeechRecognitionAvailabilityAsync,
  getMicrophonePermissionStatusAsync,
  openSystemAppSettings,
  requestMicrophonePermissionAsync,
  triggerSelectionHaptic,
  type VoicePermissionState
} from '../../../utils/native-bridge';
import {
  SettingsGroupSurface,
  SettingsHairline,
  SettingsSectionHeader,
  SettingsSegmentedControl
} from '../SettingsShared';
import { VoiceTestBar } from './VoiceTestBar';
import type { VoiceHapticsCopy } from './voice-copy';

export interface DictationSectionProps {
  store: MobileStore;
  snapshot: MobileStoreSnapshot;
  palette: StudioPalette;
  locale: ResolvedMobileLocale;
  copy: VoiceHapticsCopy;
}

export function DictationSection({
  store,
  snapshot,
  palette,
  locale,
  copy
}: DictationSectionProps) {
  const [micPermission, setMicPermission] = useState<VoicePermissionState>({
    granted: false,
    canAskAgain: true,
    status: 'undetermined'
  });
  const [systemSpeechAvailable, setSystemSpeechAvailable] = useState(true);

  const refreshReadOnlyStatuses = useCallback(async () => {
    const [perm, avail] = await Promise.all([
      getMicrophonePermissionStatusAsync(),
      checkSpeechRecognitionAvailabilityAsync()
    ]);
    setMicPermission(perm);
    setSystemSpeechAvailable(avail.systemAvailable);
  }, []);

  useEffect(() => {
    let mounted = true;
    void (async () => {
      const [perm, avail] = await Promise.all([
        getMicrophonePermissionStatusAsync(),
        checkSpeechRecognitionAvailabilityAsync()
      ]);
      if (mounted) {
        setMicPermission(perm);
        setSystemSpeechAvailable(avail.systemAvailable);
      }
    })();

    const sub = AppState.addEventListener('change', (nextState) => {
      if (nextState === 'active') {
        void refreshReadOnlyStatuses();
      }
    });
    return () => {
      mounted = false;
      sub.remove();
    };
  }, [refreshReadOnlyStatuses]);

  const voiceEngine: VoiceEngineMode = snapshot.voiceEngine ?? 'auto';
  const voiceLanguage: VoiceLanguageMode = snapshot.voiceLanguage ?? 'system';
  const voiceTriggerMode: VoiceTriggerMode = snapshot.voiceTriggerMode ?? 'hold';

  const cloudKeyConfigured = Boolean(
    snapshot.directCredentials.openai?.apiKey?.trim() ||
      snapshot.directCredentials.gemini?.apiKey?.trim() ||
      snapshot.directCredentials.custom?.apiKey?.trim()
  );

  const effectiveUsesCloud =
    voiceEngine === 'cloud' || (voiceEngine === 'auto' && !systemSpeechAvailable);
  const engineReady =
    voiceEngine === 'system'
      ? systemSpeechAvailable
      : effectiveUsesCloud
        ? cloudKeyConfigured
        : true;

  const handleEngineChange = (next: VoiceEngineMode) => {
    triggerSelectionHaptic(snapshot.hapticsEnabled);
    store.setPreferences({ voiceEngine: next });
  };

  const handleLanguageChange = (next: VoiceLanguageMode) => {
    triggerSelectionHaptic(snapshot.hapticsEnabled);
    store.setPreferences({ voiceLanguage: next });
  };

  const handleTriggerChange = (next: VoiceTriggerMode) => {
    triggerSelectionHaptic(snapshot.hapticsEnabled);
    store.setPreferences({ voiceTriggerMode: next });
  };

  const handleMicPermissionAction = async () => {
    triggerSelectionHaptic(snapshot.hapticsEnabled);
    if (!micPermission.canAskAgain) {
      await openSystemAppSettings();
      return;
    }
    const nextPerm = await requestMicrophonePermissionAsync();
    setMicPermission(nextPerm);
  };

  const micStatusLabel = micPermission.granted
    ? copy.micStatusGranted
    : micPermission.status === 'denied'
      ? copy.micStatusDenied
      : copy.micStatusUndetermined;

  return (
    <View>
      <SettingsSectionHeader
        title={copy.dictationSectionTitle}
        palette={palette}
      />
      <SettingsGroupSurface palette={palette}>
        {/* 1. Recognition Engine */}
        <View style={styles.blockRow}>
          <View style={styles.headerLine}>
            <View style={styles.iconWrap}>
              <SparkleEngineIcon size={18} color={palette.inkSecondary} />
            </View>
            <Text style={[styles.rowTitle, { color: palette.inkPrimary }]}>
              {copy.engineLabel}
            </Text>
            <View style={styles.statusCluster}>
              <View
                style={[
                  styles.statusDot,
                  {
                    backgroundColor: engineReady
                      ? palette.emerald
                      : palette.amber
                  }
                ]}
              />
              <Text
                numberOfLines={1}
                style={[
                  styles.statusText,
                  { color: engineReady ? palette.emerald : palette.inkMuted }
                ]}
              >
                {engineReady ? copy.engineStatusReady : copy.engineStatusKeyNeeded}
              </Text>
            </View>
          </View>

          <View style={styles.controlIndent}>
            <SettingsSegmentedControl<VoiceEngineMode>
              options={[
                { id: 'auto', label: copy.engineAuto },
                { id: 'system', label: copy.engineSystem },
                { id: 'cloud', label: copy.engineCloud }
              ]}
              value={voiceEngine}
              palette={palette}
              onChange={handleEngineChange}
            />
            {!systemSpeechAvailable && voiceEngine !== 'cloud' ? (
              <Text style={[styles.helperNote, { color: palette.inkSecondary }]}>
                {copy.engineSystemFallbackNote}
              </Text>
            ) : voiceEngine === 'cloud' ? (
              <Text style={[styles.helperNote, { color: palette.inkMuted }]}>
                {copy.engineCloudNote}
              </Text>
            ) : null}
          </View>
        </View>

        <SettingsHairline palette={palette} insetLeft={52} />

        {/* 2. Dictation Language */}
        <View style={styles.blockRow}>
          <View style={styles.headerLine}>
            <View style={styles.iconWrap}>
              <SlidersIcon size={18} color={palette.inkSecondary} />
            </View>
            <Text style={[styles.rowTitle, { color: palette.inkPrimary }]}>
              {copy.languageLabel}
            </Text>
          </View>
          <View style={styles.controlIndent}>
            <SettingsSegmentedControl<VoiceLanguageMode>
              options={[
                { id: 'system', label: copy.langSystem },
                { id: 'zh-CN', label: copy.langZh },
                { id: 'en', label: copy.langEn },
                { id: 'auto', label: copy.langAuto }
              ]}
              value={voiceLanguage}
              palette={palette}
              onChange={handleLanguageChange}
            />
          </View>
        </View>

        <SettingsHairline palette={palette} insetLeft={52} />

        {/* 3. Trigger Mode */}
        <View style={styles.blockRow}>
          <View style={styles.headerLine}>
            <View style={styles.iconWrap}>
              <MicIcon size={18} color={palette.inkSecondary} />
            </View>
            <Text style={[styles.rowTitle, { color: palette.inkPrimary }]}>
              {copy.triggerLabel}
            </Text>
          </View>
          <View style={styles.controlIndent}>
            <SettingsSegmentedControl<VoiceTriggerMode>
              options={[
                { id: 'hold', label: copy.triggerHold },
                { id: 'tap', label: copy.triggerTap }
              ]}
              value={voiceTriggerMode}
              palette={palette}
              onChange={handleTriggerChange}
            />
          </View>
        </View>

        <SettingsHairline palette={palette} insetLeft={52} />

        {/* 4. Microphone Permission (Strictly mutually exclusive single CTA) */}
        <View style={styles.inlineRow}>
          <View style={styles.iconWrap}>
            <ShieldAlertIcon
              size={18}
              color={micPermission.granted ? palette.emerald : palette.inkSecondary}
            />
          </View>
          <View style={styles.permissionTextCol}>
            <Text style={[styles.rowTitle, { color: palette.inkPrimary }]}>
              {copy.micPermissionLabel}
            </Text>
            <Text
              style={[
                styles.permissionSub,
                {
                  color: micPermission.granted
                    ? palette.emerald
                    : palette.inkMuted
                }
              ]}
            >
              {micStatusLabel}
            </Text>
          </View>

          {!micPermission.granted ? (
            <Pressable
              onPress={() => {
                void handleMicPermissionAction();
              }}
              hitSlop={6}
              style={({ pressed }) => [
                styles.permissionCta,
                {
                  backgroundColor: pressed
                    ? palette.pressed
                    : palette.accentSoft
                }
              ]}
            >
              <Text
                maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                style={[styles.permissionCtaText, { color: palette.accentTint }]}
              >
                {micPermission.canAskAgain === false
                  ? copy.micActionOpenSettings
                  : copy.micActionEnable}
              </Text>
            </Pressable>
          ) : null}
        </View>

        <SettingsHairline palette={palette} insetLeft={52} />

        {/* 5. Live Microphone & Transcription Test Bar */}
        <VoiceTestBar
          snapshot={snapshot}
          palette={palette}
          locale={locale}
          copy={copy}
          systemSpeechAvailable={systemSpeechAvailable}
          onPermissionUpdated={() => {
            void refreshReadOnlyStatuses();
          }}
        />
      </SettingsGroupSurface>
    </View>
  );
}

const styles = StyleSheet.create({
  blockRow: {
    paddingHorizontal: 16,
    paddingVertical: 12,
    gap: 10
  },
  inlineRow: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 54,
    paddingHorizontal: 16,
    paddingVertical: 10
  },
  headerLine: {
    flexDirection: 'row',
    alignItems: 'center'
  },
  iconWrap: {
    width: 24,
    height: 24,
    marginRight: 12,
    alignItems: 'center',
    justifyContent: 'center'
  },
  rowTitle: {
    flex: 1,
    fontSize: 15.5,
    fontWeight: '500'
  },
  statusCluster: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    maxWidth: '54%'
  },
  statusDot: {
    width: 6,
    height: 6,
    borderRadius: 3
  },
  statusText: {
    fontSize: 12.5,
    fontWeight: '500',
    flexShrink: 1
  },
  controlIndent: {
    paddingLeft: 36,
    gap: 6
  },
  helperNote: {
    fontSize: 12.5,
    lineHeight: 17
  },
  permissionTextCol: {
    flex: 1,
    minWidth: 0,
    gap: 2
  },
  permissionSub: {
    fontSize: 12.5
  },
  permissionCta: {
    minHeight: STUDIO_METRICS.platformTouchTarget,
    paddingHorizontal: STUDIO_SPACING.lg,
    borderRadius: STUDIO_METRICS.radiusPill,
    alignItems: 'center',
    justifyContent: 'center'
  },
  permissionCtaText: {
    fontSize: 13.5,
    fontWeight: '600'
  }
});
