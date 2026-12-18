import React from 'react';
import { Pressable, Text, View } from 'react-native';
import Animated from 'react-native-reanimated';
import { AndroidSafeModal } from '../AndroidSafeModal';
import type { QueuedMobilePrompt } from '../../core';
import type { MobileStrings } from '../../i18n/mobile-i18n';
import { STUDIO_METRICS, STUDIO_SPACING, type StudioPalette } from '../../theme/monochrome-studio';
import { triggerLightImpactHaptic, triggerSelectionHaptic } from '../../utils/native-bridge';
import {
  CameraIcon,
  ChevronRightIcon,
  FileDocIcon,
  PhotoIcon,
  SparkleEngineIcon,
  SwarmNodesIcon,
  TerminalIcon
} from '../MobileIcons';
import { composerStyles as styles } from './composer-styles';
import { formatVoiceElapsed } from './VoiceOverlayBar';

export function QueuedPromptStrip({
  queuedPrompts,
  isPocketMode,
  palette,
  t,
  hapticsEnabled,
  onSendQueuedNow,
  onConvertQueuedToSteer,
  onRetractQueued
}: {
  queuedPrompts: readonly QueuedMobilePrompt[];
  isPocketMode: boolean;
  palette: StudioPalette;
  t: MobileStrings;
  hapticsEnabled: boolean;
  onSendQueuedNow: (queueId: string) => void;
  onConvertQueuedToSteer: (queueId: string) => void;
  onRetractQueued: (queueId: string) => void;
}) {
  const headQueued = queuedPrompts[0];
  if (!headQueued) return null;
  const maxMult = STUDIO_METRICS.maxChromeFontMultiplier;

  return (
    <View
      style={[
        styles.queuedStrip,
        { backgroundColor: palette.rail, borderColor: palette.hairline }
      ]}
    >
      <View style={styles.queuedTopRow}>
        <View style={[styles.queuedBadge, { backgroundColor: palette.elevated }]}>
          <Text
            maxFontSizeMultiplier={maxMult}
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
            maxFontSizeMultiplier={maxMult}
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
              maxFontSizeMultiplier={maxMult}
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
            maxFontSizeMultiplier={maxMult}
            style={[styles.queueChipText, { color: palette.inkSecondary }]}
          >
            {t.queueRetract}
          </Text>
        </Pressable>
      </View>
    </View>
  );
}

export function LiveActivityStrip({
  kind,
  label,
  startTs,
  nowTick,
  pulseDotStyle,
  palette,
  t,
  hapticsEnabled,
  onPressLiveActivity,
  onOpenSwarmBoard
}: {
  kind: 'swarm' | 'tool' | 'thinking';
  label: string;
  startTs: number;
  nowTick: number;
  pulseDotStyle: { opacity: number };
  palette: StudioPalette;
  t: MobileStrings;
  hapticsEnabled: boolean;
  onPressLiveActivity?: () => void;
  onOpenSwarmBoard?: () => void;
}) {
  const maxMult = STUDIO_METRICS.maxChromeFontMultiplier;
  const elapsedSec = Math.max(0, Math.floor((nowTick - startTs) / 1_000));

  return (
    <View
      style={[
        styles.liveStrip,
        { backgroundColor: palette.rail, borderColor: palette.hairline }
      ]}
    >
      <Pressable
        onPress={() => {
          triggerSelectionHaptic(hapticsEnabled);
          onPressLiveActivity?.();
        }}
        style={styles.liveStripMainBtn}
      >
        {kind === 'swarm' ? (
          <SwarmNodesIcon size={14} color={palette.accentTint} />
        ) : (
          <Animated.View
            style={[
              styles.livePulseDot,
              { backgroundColor: kind === 'tool' ? palette.emerald : palette.accentTint },
              pulseDotStyle
            ]}
          />
        )}
        <Text
          numberOfLines={1}
          maxFontSizeMultiplier={maxMult}
          style={[styles.liveActionText, { color: palette.inkSecondary }]}
        >
          {label}
        </Text>
      </Pressable>

      <View style={styles.liveStripRight}>
        {kind === 'swarm' && onOpenSwarmBoard ? (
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
              maxFontSizeMultiplier={maxMult}
              style={[styles.swarmBoardLinkText, { color: palette.accentTint }]}
            >
              {t.liveSwarmBoardCta}
            </Text>
            <ChevronRightIcon size={12} color={palette.accentTint} />
          </Pressable>
        ) : null}

        <Text
          maxFontSizeMultiplier={maxMult}
          style={[
            styles.liveTimerText,
            { color: palette.inkMuted, fontFamily: STUDIO_METRICS.monoFont }
          ]}
        >
          {formatVoiceElapsed(elapsedSec)}
        </Text>
      </View>
    </View>
  );
}

export function ComposerPlusSheet({
  visible,
  bottomInset,
  palette,
  t,
  onClose,
  onCaptureCamera,
  onPickPhoto,
  onPickFile,
  onInsertSlash
}: {
  visible: boolean;
  bottomInset: number;
  palette: StudioPalette;
  t: MobileStrings;
  onClose: () => void;
  onCaptureCamera: () => void;
  onPickPhoto: () => void;
  onPickFile: () => void;
  onInsertSlash: (cmd: string) => void;
}) {
  const maxMult = STUDIO_METRICS.maxChromeFontMultiplier;
  return (
    <AndroidSafeModal
      visible={visible}
      transparent
      statusBarTranslucent={true}
      animationType="slide"
      onRequestClose={onClose}
    >
      <View style={styles.sheetModalRoot}>
        <Pressable
          style={[styles.sheetScrim, { backgroundColor: palette.scrim }]}
          onPress={onClose}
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
            <View style={[styles.dragHandle, { backgroundColor: palette.hairlineStrong }]} />
          </View>

          <View style={styles.mediaTilesRow}>
            <Pressable
              onPress={onCaptureCamera}
              style={({ pressed }) => [
                styles.mediaTile,
                { backgroundColor: pressed ? palette.field : palette.elevated }
              ]}
            >
              <CameraIcon size={20} color={palette.inkPrimary} />
              <Text
                numberOfLines={1}
                maxFontSizeMultiplier={maxMult}
                style={[styles.mediaTileLabel, { color: palette.inkPrimary }]}
              >
                {t.attachCamera}
              </Text>
            </Pressable>

            <Pressable
              onPress={onPickPhoto}
              style={({ pressed }) => [
                styles.mediaTile,
                { backgroundColor: pressed ? palette.field : palette.elevated }
              ]}
            >
              <PhotoIcon size={20} color={palette.inkPrimary} />
              <Text
                numberOfLines={1}
                maxFontSizeMultiplier={maxMult}
                style={[styles.mediaTileLabel, { color: palette.inkPrimary }]}
              >
                {t.attachPhotos}
              </Text>
            </Pressable>

            <Pressable
              onPress={onPickFile}
              style={({ pressed }) => [
                styles.mediaTile,
                { backgroundColor: pressed ? palette.field : palette.elevated }
              ]}
            >
              <FileDocIcon size={20} color={palette.inkPrimary} />
              <Text
                numberOfLines={1}
                maxFontSizeMultiplier={maxMult}
                style={[styles.mediaTileLabel, { color: palette.inkPrimary }]}
              >
                {t.attachFile}
              </Text>
            </Pressable>
          </View>

          <View style={[styles.sheetHairline, { backgroundColor: palette.hairline }]} />

          <View style={styles.slashList}>
            <Pressable
              onPress={() => onInsertSlash('/plan')}
              style={({ pressed }) => [
                styles.slashRow,
                { backgroundColor: pressed ? palette.elevated : 'transparent' }
              ]}
            >
              <SparkleEngineIcon size={17} color={palette.inkPrimary} />
              <Text
                maxFontSizeMultiplier={maxMult}
                style={[styles.slashRowText, { color: palette.inkPrimary }]}
              >
                {t.slashPlan}
              </Text>
            </Pressable>

            <Pressable
              onPress={() => onInsertSlash('/swarm')}
              style={({ pressed }) => [
                styles.slashRow,
                { backgroundColor: pressed ? palette.elevated : 'transparent' }
              ]}
            >
              <SwarmNodesIcon size={17} color={palette.inkPrimary} />
              <Text
                maxFontSizeMultiplier={maxMult}
                style={[styles.slashRowText, { color: palette.inkPrimary }]}
              >
                {t.slashSwarm}
              </Text>
            </Pressable>

            <Pressable
              onPress={() => onInsertSlash('/compact')}
              style={({ pressed }) => [
                styles.slashRow,
                { backgroundColor: pressed ? palette.elevated : 'transparent' }
              ]}
            >
              <TerminalIcon size={17} color={palette.inkPrimary} />
              <Text
                maxFontSizeMultiplier={maxMult}
                style={[styles.slashRowText, { color: palette.inkPrimary }]}
              >
                {t.slashCompact}
              </Text>
            </Pressable>
          </View>
        </View>
      </View>
    </AndroidSafeModal>
  );
}
