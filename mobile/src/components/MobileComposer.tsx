import React, { useRef, useState } from 'react';
import {
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View
} from 'react-native';
import type {
  ChatFileAttachment,
  ChatImageAttachment,
  MobileDirectModelSpec,
  ReasoningEffortLevel
} from '../core';
import type { MobileStrings, ResolvedMobileLocale } from '../i18n/mobile-i18n';
import { STUDIO_METRICS, type StudioPalette } from '../theme/monochrome-studio';
import {
  capturePhotoWithCamera,
  pickImageFromLibrary,
  pickTextOrCodeDocument,
  startHoldToTalkRecording,
  triggerLightImpactHaptic,
  triggerMediumImpactHaptic,
  triggerSelectionHaptic,
  triggerWarningHaptic,
  type VoiceRecordingHandle
} from '../utils/native-bridge';
import {
  ArrowUpIcon,
  CameraIcon,
  ChevronDownIcon,
  CloseIcon,
  FileDocIcon,
  MicIcon,
  PhotoIcon,
  PlusIcon,
  StopSquareIcon
} from './MobileIcons';

export interface MobileComposerProps {
  palette: StudioPalette;
  t: MobileStrings;
  locale: ResolvedMobileLocale;
  hapticsEnabled: boolean;
  draftText: string;
  placeholder: string;
  isRunning: boolean;
  isPocketMode: boolean;
  activeModelLabel: string;
  activeEffort: ReasoningEffortLevel;
  availableModels: MobileDirectModelSpec[];
  openAiWhisperCredential?: { apiKey: string; baseUrl?: string };
  bottomInset: number;
  onChangeDraft: (text: string) => void;
  onSelectModel: (modelId: string) => void;
  onSelectEffort: (effort: ReasoningEffortLevel) => void;
  onSend: (
    text: string,
    attachments: ChatImageAttachment[],
    fileAttachments: ChatFileAttachment[]
  ) => void;
  onStop: () => void;
}

const EFFORT_OPTIONS: readonly ReasoningEffortLevel[] = ['low', 'medium', 'high', 'max'];

export function MobileComposer({
  palette,
  t,
  locale,
  hapticsEnabled,
  draftText,
  placeholder,
  isRunning,
  isPocketMode,
  activeModelLabel,
  activeEffort,
  availableModels,
  openAiWhisperCredential,
  bottomInset,
  onChangeDraft,
  onSelectModel,
  onSelectEffort,
  onSend,
  onStop
}: MobileComposerProps) {
  const [trayMode, setTrayMode] = useState<'none' | 'plus' | 'model'>('none');
  const [images, setImages] = useState<ChatImageAttachment[]>([]);
  const [files, setFiles] = useState<ChatFileAttachment[]>([]);
  const [isRecordingVoice, setIsRecordingVoice] = useState(false);
  const [voiceMeter, setVoiceMeter] = useState(0.25);
  const [slideCancelArmed, setSlideCancelArmed] = useState(false);

  const voiceHandleRef = useRef<VoiceRecordingHandle | null>(null);
  const touchStartXRef = useRef<number>(0);

  const hasSendableContent =
    draftText.trim().length > 0 || images.length > 0 || files.length > 0;

  const handlePressPrimaryAction = () => {
    // Never lock out input: if user typed text while a run is active, send live mid-run steering!
    if (hasSendableContent) {
      triggerLightImpactHaptic(hapticsEnabled);
      const outboundText = draftText;
      const outboundImages = [...images];
      const outboundFiles = [...files];
      setImages([]);
      setFiles([]);
      setTrayMode('none');
      onSend(outboundText, outboundImages, outboundFiles);
      return;
    }
    if (isRunning) {
      triggerMediumImpactHaptic(hapticsEnabled);
      onStop();
    }
  };

  const insertSlashPrefix = (slashCmd: string) => {
    triggerSelectionHaptic(hapticsEnabled);
    const trimmed = draftText.trimStart();
    const next = trimmed.startsWith('/')
      ? trimmed.replace(/^\/\S+\s*/, `${slashCmd} `)
      : `${slashCmd} ${trimmed}`;
    onChangeDraft(next);
    setTrayMode('none');
  };

  const handleVoicePressIn = async (pageX: number) => {
    touchStartXRef.current = pageX;
    setSlideCancelArmed(false);
    triggerMediumImpactHaptic(hapticsEnabled);
    setIsRecordingVoice(true);
    setVoiceMeter(0.3);
    const handle = await startHoldToTalkRecording((level) => {
      setVoiceMeter(level);
    });
    voiceHandleRef.current = handle;
  };

  const handleVoiceTouchMove = (pageX: number) => {
    if (!isRecordingVoice) return;
    const dx = pageX - touchStartXRef.current;
    const shouldCancel = dx < -56;
    if (shouldCancel !== slideCancelArmed) {
      setSlideCancelArmed(shouldCancel);
      triggerSelectionHaptic(hapticsEnabled);
    }
  };

  const handleVoicePressOut = async () => {
    if (!isRecordingVoice) return;
    const shouldCancel = slideCancelArmed;
    setIsRecordingVoice(false);
    setSlideCancelArmed(false);
    const handle = voiceHandleRef.current;
    voiceHandleRef.current = null;

    if (shouldCancel) {
      triggerWarningHaptic(hapticsEnabled);
      await handle?.cancel();
      return;
    }

    triggerLightImpactHaptic(hapticsEnabled);
    if (handle) {
      const text = await handle.stopAndTranscribe({
        openAiApiKey: openAiWhisperCredential?.apiKey,
        openAiBaseUrl: openAiWhisperCredential?.baseUrl,
        locale
      });
      if (text) {
        const prefix = draftText.trim().length > 0 ? `${draftText.trimEnd()} ` : '';
        onChangeDraft(`${prefix}${text}`);
      }
    }
  };

  return (
    <View
      style={[
        styles.wrapper,
        {
          backgroundColor: palette.canvas,
          paddingBottom: Math.max(10, bottomInset)
        }
      ]}
    >
      {/* Inline Flat `+` Attachment & Slash Tray */}
      {trayMode === 'plus' ? (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={styles.inlineTray}
        >
          <Pressable
            onPress={async () => {
              triggerSelectionHaptic(hapticsEnabled);
              const shot = await capturePhotoWithCamera();
              if (shot) setImages((prev) => [...prev, shot]);
              setTrayMode('none');
            }}
            style={[styles.trayChip, { backgroundColor: palette.elevated }]}
          >
            <CameraIcon size={15} color={palette.inkPrimary} />
            <Text style={[styles.trayChipText, { color: palette.inkPrimary }]}>
              {t.attachCamera}
            </Text>
          </Pressable>

          <Pressable
            onPress={async () => {
              triggerSelectionHaptic(hapticsEnabled);
              const photo = await pickImageFromLibrary();
              if (photo) setImages((prev) => [...prev, photo]);
              setTrayMode('none');
            }}
            style={[styles.trayChip, { backgroundColor: palette.elevated }]}
          >
            <PhotoIcon size={15} color={palette.inkPrimary} />
            <Text style={[styles.trayChipText, { color: palette.inkPrimary }]}>
              {t.attachPhotos}
            </Text>
          </Pressable>

          <Pressable
            onPress={async () => {
              triggerSelectionHaptic(hapticsEnabled);
              const doc = await pickTextOrCodeDocument();
              if (doc) setFiles((prev) => [...prev, doc]);
              setTrayMode('none');
            }}
            style={[styles.trayChip, { backgroundColor: palette.elevated }]}
          >
            <FileDocIcon size={15} color={palette.inkPrimary} />
            <Text style={[styles.trayChipText, { color: palette.inkPrimary }]}>
              {t.attachFile}
            </Text>
          </Pressable>

          <Pressable
            onPress={() => insertSlashPrefix('/plan')}
            style={[styles.trayChip, { backgroundColor: palette.elevated }]}
          >
            <Text style={[styles.trayChipText, { color: palette.inkSecondary }]}>
              {t.slashPlan}
            </Text>
          </Pressable>

          {!isPocketMode ? (
            <Pressable
              onPress={() => insertSlashPrefix('/swarm')}
              style={[styles.trayChip, { backgroundColor: palette.elevated }]}
            >
              <Text style={[styles.trayChipText, { color: palette.inkSecondary }]}>
                {t.slashSwarm}
              </Text>
            </Pressable>
          ) : null}

          <Pressable
            onPress={() => insertSlashPrefix('/compact')}
            style={[styles.trayChip, { backgroundColor: palette.elevated }]}
          >
            <Text style={[styles.trayChipText, { color: palette.inkSecondary }]}>
              {t.slashCompact}
            </Text>
          </Pressable>
        </ScrollView>
      ) : null}

      {/* Inline Flat Model & Reasoning Effort Tray */}
      {trayMode === 'model' ? (
        <View style={styles.modelTrayContainer}>
          {isPocketMode ? (
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              keyboardShouldPersistTaps="handled"
              contentContainerStyle={styles.inlineTray}
            >
              {availableModels
                .filter((m) => m.enabled)
                .map((m) => {
                  const active = m.displayName === activeModelLabel || m.modelId === activeModelLabel;
                  return (
                    <Pressable
                      key={m.modelId}
                      onPress={() => {
                        triggerSelectionHaptic(hapticsEnabled);
                        onSelectModel(m.modelId);
                        setTrayMode('none');
                      }}
                      style={[
                        styles.trayChip,
                        {
                          backgroundColor: active ? palette.ctaBg : palette.elevated
                        }
                      ]}
                    >
                      <Text
                        style={[
                          styles.trayChipText,
                          { color: active ? palette.ctaFg : palette.inkPrimary }
                        ]}
                      >
                        {m.displayName}
                      </Text>
                    </Pressable>
                  );
                })}
            </ScrollView>
          ) : null}

          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            keyboardShouldPersistTaps="handled"
            contentContainerStyle={styles.inlineTray}
          >
            <Text style={[styles.effortPrefix, { color: palette.inkMuted }]}>
              {t.effortLabel}
            </Text>
            {EFFORT_OPTIONS.map((eff) => {
              const selected = activeEffort === eff;
              return (
                <Pressable
                  key={eff}
                  onPress={() => {
                    triggerSelectionHaptic(hapticsEnabled);
                    onSelectEffort(eff);
                  }}
                  style={[
                    styles.effortChip,
                    {
                      backgroundColor: selected ? palette.ctaBg : palette.elevated
                    }
                  ]}
                >
                  <Text
                    style={[
                      styles.effortChipText,
                      { color: selected ? palette.ctaFg : palette.inkSecondary }
                    ]}
                  >
                    {eff.toUpperCase()}
                  </Text>
                </Pressable>
              );
            })}
          </ScrollView>
        </View>
      ) : null}

      {/* Main Single-Surface Floating Input Pod (Zero nested boxes!) */}
      <View style={[styles.pod, { backgroundColor: palette.elevated }]}>
        {/* Attached Image & File Chips */}
        {images.length > 0 || files.length > 0 ? (
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.attachmentsRow}
          >
            {images.map((img, i) => (
              <View
                key={img.id ?? `img-${i}`}
                style={[styles.attachmentTag, { backgroundColor: palette.field }]}
              >
                <PhotoIcon size={13} color={palette.inkSecondary} />
                <Text
                  numberOfLines={1}
                  style={[styles.attachmentName, { color: palette.inkPrimary }]}
                >
                  {img.fileName ?? `Image ${i + 1}`}
                </Text>
                <Pressable
                  hitSlop={8}
                  onPress={() =>
                    setImages((prev) => prev.filter((_, idx) => idx !== i))
                  }
                >
                  <CloseIcon size={13} color={palette.inkMuted} />
                </Pressable>
              </View>
            ))}
            {files.map((f, i) => (
              <View
                key={f.id ?? `file-${i}`}
                style={[styles.attachmentTag, { backgroundColor: palette.field }]}
              >
                <FileDocIcon size={13} color={palette.inkSecondary} />
                <Text
                  numberOfLines={1}
                  style={[styles.attachmentName, { color: palette.inkPrimary }]}
                >
                  {f.fileName}
                </Text>
                <Pressable
                  hitSlop={8}
                  onPress={() =>
                    setFiles((prev) => prev.filter((_, idx) => idx !== i))
                  }
                >
                  <CloseIcon size={13} color={palette.inkMuted} />
                </Pressable>
              </View>
            ))}
          </ScrollView>
        ) : null}

        {isRecordingVoice ? (
          <View style={styles.voiceActiveBar}>
            <View style={styles.waveformBars}>
              {[0.45, 0.85, 1, 0.7, 0.5].map((weight, idx) => (
                <View
                  key={idx}
                  style={[
                    styles.waveBar,
                    {
                      height: Math.max(6, Math.round(22 * voiceMeter * weight)),
                      backgroundColor: slideCancelArmed ? palette.rose : palette.emerald
                    }
                  ]}
                />
              ))}
            </View>
            <Text
              style={[
                styles.voiceHintText,
                { color: slideCancelArmed ? palette.rose : palette.inkPrimary }
              ]}
            >
              {slideCancelArmed
                ? t.slideLeftToCancel
                : `${t.releaseToInsert} · ${t.slideLeftToCancel}`}
            </Text>
          </View>
        ) : (
          <TextInput
            value={draftText}
            onChangeText={onChangeDraft}
            placeholder={isRunning ? t.composerSteerPlaceholder : placeholder}
            placeholderTextColor={palette.inkMuted}
            multiline
            maxLength={32_000}
            style={[styles.input, { color: palette.inkPrimary }]}
          />
        )}

        {/* Ergonomic 44pt Thumb Control Row */}
        <View style={styles.bottomRow}>
          <View style={styles.leftControls}>
            <Pressable
              onPress={() => {
                triggerSelectionHaptic(hapticsEnabled);
                setTrayMode((m) => (m === 'plus' ? 'none' : 'plus'));
              }}
              hitSlop={6}
              accessibilityRole="button"
              accessibilityLabel="Attachments and slash commands"
              style={[
                styles.iconCircleBtn,
                {
                  backgroundColor:
                    trayMode === 'plus' ? palette.field : 'transparent'
                }
              ]}
            >
              <PlusIcon size={19} color={palette.inkSecondary} />
            </Pressable>

            <Pressable
              onPress={() => {
                triggerSelectionHaptic(hapticsEnabled);
                setTrayMode((m) => (m === 'model' ? 'none' : 'model'));
              }}
              hitSlop={6}
              style={[
                styles.modelPill,
                {
                  backgroundColor:
                    trayMode === 'model' ? palette.field : 'transparent'
                }
              ]}
            >
              <Text
                numberOfLines={1}
                style={[styles.modelPillText, { color: palette.inkSecondary }]}
              >
                {activeModelLabel}
              </Text>
              {activeEffort && activeEffort !== 'default' && activeEffort !== 'none' ? (
                <Text style={[styles.effortBadge, { color: palette.inkMuted }]}>
                  {activeEffort}
                </Text>
              ) : null}
              <ChevronDownIcon size={12} color={palette.inkMuted} />
            </Pressable>
          </View>

          <View style={styles.rightControls}>
            {/* Hold-to-Talk Voice Dictation Button */}
            <Pressable
              onPressIn={(e) => void handleVoicePressIn(e.nativeEvent.pageX)}
              onTouchMove={(e) => handleVoiceTouchMove(e.nativeEvent.pageX)}
              onPressOut={() => void handleVoicePressOut()}
              hitSlop={6}
              accessibilityRole="button"
              accessibilityLabel={t.holdToTalk}
              style={[
                styles.iconCircleBtn,
                {
                  backgroundColor: isRecordingVoice
                    ? palette.emeraldSoft
                    : 'transparent'
                }
              ]}
            >
              <MicIcon
                size={18}
                color={isRecordingVoice ? palette.emerald : palette.inkSecondary}
              />
            </Pressable>

            {/* High-Contrast Monochrome Send / <16ms Optimistic Stop Button */}
            <Pressable
              onPress={handlePressPrimaryAction}
              disabled={!hasSendableContent && !isRunning}
              hitSlop={6}
              accessibilityRole="button"
              accessibilityLabel={
                hasSendableContent ? 'Send message' : isRunning ? 'Stop run' : 'Send'
              }
              style={[
                styles.sendStopBtn,
                {
                  backgroundColor:
                    hasSendableContent || isRunning ? palette.ctaBg : palette.field,
                  opacity: hasSendableContent || isRunning ? 1 : 0.55
                }
              ]}
            >
              {hasSendableContent ? (
                <ArrowUpIcon
                  size={17}
                  color={hasSendableContent ? palette.ctaFg : palette.inkMuted}
                />
              ) : isRunning ? (
                <StopSquareIcon size={13} color={palette.ctaFg} />
              ) : (
                <ArrowUpIcon size={17} color={palette.inkMuted} />
              )}
            </Pressable>
          </View>
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrapper: {
    paddingHorizontal: 12,
    paddingTop: 6
  },
  inlineTray: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 4,
    paddingBottom: 8
  },
  modelTrayContainer: {
    gap: 2
  },
  trayChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    height: 36,
    paddingHorizontal: 12,
    borderRadius: STUDIO_METRICS.radiusPill
  },
  trayChipText: {
    fontSize: 13,
    fontWeight: '500'
  },
  effortPrefix: {
    fontSize: 12,
    fontWeight: '500',
    marginRight: 2
  },
  effortChip: {
    height: 30,
    paddingHorizontal: 11,
    borderRadius: STUDIO_METRICS.radiusPill,
    alignItems: 'center',
    justifyContent: 'center'
  },
  effortChipText: {
    fontSize: 11.5,
    fontWeight: '600'
  },
  pod: {
    borderRadius: 22,
    paddingHorizontal: 12,
    paddingTop: 10,
    paddingBottom: 8
  },
  attachmentsRow: {
    flexDirection: 'row',
    gap: 8,
    paddingBottom: 8
  },
  attachmentTag: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    maxWidth: 180,
    height: 30,
    paddingHorizontal: 10,
    borderRadius: STUDIO_METRICS.radiusSm
  },
  attachmentName: {
    fontSize: 12,
    flexShrink: 1
  },
  input: {
    minHeight: 38,
    maxHeight: 132,
    paddingHorizontal: 4,
    paddingTop: 4,
    paddingBottom: 6,
    fontSize: 15.5,
    lineHeight: 21
  },
  voiceActiveBar: {
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 6
  },
  waveformBars: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    height: 24
  },
  waveBar: {
    width: 3.5,
    borderRadius: 2
  },
  voiceHintText: {
    fontSize: 13.5,
    fontWeight: '500'
  },
  bottomRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 2
  },
  leftControls: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    flexShrink: 1
  },
  rightControls: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6
  },
  iconCircleBtn: {
    width: 38,
    height: 38,
    borderRadius: 19,
    alignItems: 'center',
    justifyContent: 'center'
  },
  modelPill: {
    flexDirection: 'row',
    alignItems: 'center',
    height: 34,
    maxWidth: 195,
    paddingHorizontal: 10,
    borderRadius: STUDIO_METRICS.radiusPill,
    gap: 5
  },
  modelPillText: {
    fontSize: 12.5,
    fontWeight: '500',
    flexShrink: 1
  },
  effortBadge: {
    fontSize: 11,
    textTransform: 'uppercase',
    fontWeight: '600'
  },
  sendStopBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center'
  }
});
