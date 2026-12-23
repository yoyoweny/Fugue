import React from 'react';
import { Pressable, Text, View } from 'react-native';
import Animated from 'react-native-reanimated';
import { AdaptiveSheetModal, useIsCenteredDialog } from '../AdaptiveSheetModal';
import { HoverablePressable } from '../HoverablePressable';
import type { QueuedMobilePrompt } from '../../core';
import type { MobileStrings } from '../../i18n/mobile-i18n';
import { STUDIO_METRICS, STUDIO_SPACING, type StudioPalette } from '../../theme/monochrome-studio';
import { triggerLightImpactHaptic, triggerSelectionHaptic } from '../../utils/native-bridge';
import {
  BoltIcon,
  CameraIcon,
  ChevronRightIcon,
  FileDocIcon,
  PhotoIcon,
  SparkleEngineIcon,
  SwarmNodesIcon
} from '../MobileIcons';
import { composerStyles as styles } from './composer-styles';
import { formatVoiceElapsed } from './VoiceOverlayBar';

export function QueuedPromptStrip({
  queuedPrompts,
  palette,
  t,
  hapticsEnabled,
  onConvertQueuedToSteer,
  onRetractQueued
}: {
  queuedPrompts: readonly QueuedMobilePrompt[];
  isPocketMode?: boolean;
  palette: StudioPalette;
  t: MobileStrings;
  hapticsEnabled: boolean;
  onSendQueuedNow?: (queueId: string) => void;
  onConvertQueuedToSteer: (queueId: string) => void;
  onRetractQueued: (queueId: string) => void;
}) {
  if (queuedPrompts.length === 0) return null;
  const maxMult = STUDIO_METRICS.maxChromeFontMultiplier;
  const visiblePrompts = queuedPrompts.slice(0, 2);
  const overflowCount = Math.max(0, queuedPrompts.length - visiblePrompts.length);

  return (
    <View
      style={[
        styles.queuedStrip,
        { backgroundColor: palette.rail, borderColor: palette.hairline }
      ]}
    >
      {visiblePrompts.map((item, idx) => (
        <View
          key={item.id}
          style={[
            styles.queuedTopRow,
            idx > 0 ? { paddingTop: 6, borderTopWidth: STUDIO_METRICS.hairlineWidth, borderTopColor: palette.hairline } : null
          ]}
        >
          <Text
            numberOfLines={1}
            style={[styles.queuedPreviewText, { color: palette.inkPrimary }]}
          >
            {item.prompt}
          </Text>

          <Pressable
            onPress={() => {
              triggerLightImpactHaptic(hapticsEnabled);
              onConvertQueuedToSteer(item.id);
            }}
            hitSlop={6}
            accessibilityRole="button"
            style={[styles.queueChipPrimary, { backgroundColor: palette.ctaBg }]}
          >
            <Text
              maxFontSizeMultiplier={maxMult}
              style={[styles.queueChipPrimaryText, { color: palette.ctaFg }]}
            >
              {t.queueSteerNowAction}
            </Text>
          </Pressable>

          <Pressable
            onPress={() => {
              triggerSelectionHaptic(hapticsEnabled);
              onRetractQueued(item.id);
            }}
            hitSlop={6}
            accessibilityRole="button"
            style={[styles.queueChip, { backgroundColor: palette.elevated }]}
          >
            <Text
              maxFontSizeMultiplier={maxMult}
              style={[styles.queueChipText, { color: palette.inkSecondary }]}
            >
              {t.queueEditAction}
            </Text>
          </Pressable>
        </View>
      ))}

      {overflowCount > 0 ? (
        <View style={styles.queuedActionsRow}>
          <View style={[styles.queuedBadge, { backgroundColor: palette.elevated }]}>
              <Text
                maxFontSizeMultiplier={maxMult}
                style={[styles.queuedBadgeText, { color: palette.inkSecondary }]}
              >
                {t.queueOverflowChip(overflowCount)}
              </Text>
            </View>
          </View>
      ) : null}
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
  onInsertSlash,
  onPickPeerAgent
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
  onPickPeerAgent?: () => void;
}) {
  return (
    <AdaptiveSheetModal
      visible={visible}
      onClose={onClose}
      palette={palette}
      dialogKind="plus"
      keyboardAvoiding={false}
    >
      <ComposerPlusInner
        bottomInset={bottomInset}
        palette={palette}
        t={t}
        onCaptureCamera={onCaptureCamera}
        onPickPhoto={onPickPhoto}
        onPickFile={onPickFile}
        onInsertSlash={onInsertSlash}
        onPickPeerAgent={onPickPeerAgent}
      />
    </AdaptiveSheetModal>
  );
}

function ComposerPlusInner({
  bottomInset,
  palette,
  t,
  onCaptureCamera,
  onPickPhoto,
  onPickFile,
  onInsertSlash,
  onPickPeerAgent
}: {
  bottomInset: number;
  palette: StudioPalette;
  t: MobileStrings;
  onCaptureCamera: () => void;
  onPickPhoto: () => void;
  onPickFile: () => void;
  onInsertSlash: (cmd: string) => void;
  onPickPeerAgent?: () => void;
}) {
  const maxMult = STUDIO_METRICS.maxChromeFontMultiplier;
  const isCentered = useIsCenteredDialog();
  return (
    <View
      style={{
        paddingHorizontal: STUDIO_SPACING.xl,
        paddingTop: isCentered ? STUDIO_SPACING.xl : STUDIO_SPACING.sm,
        paddingBottom: isCentered
          ? STUDIO_SPACING.xl
          : Math.max(STUDIO_SPACING.xl, bottomInset + STUDIO_SPACING.md),
        gap: STUDIO_SPACING.lg
      }}
    >
      <View style={styles.mediaTilesRow}>
        <HoverablePressable
          onPress={onCaptureCamera}
          hoverColor={palette.field}
          pressedColor={palette.field}
          style={[styles.mediaTile, { backgroundColor: palette.elevated }]}
        >
          <CameraIcon size={20} color={palette.inkPrimary} />
          <Text
            numberOfLines={1}
            maxFontSizeMultiplier={maxMult}
            style={[styles.mediaTileLabel, { color: palette.inkPrimary }]}
          >
            {t.attachCamera}
          </Text>
        </HoverablePressable>

        <HoverablePressable
          onPress={onPickPhoto}
          hoverColor={palette.field}
          pressedColor={palette.field}
          style={[styles.mediaTile, { backgroundColor: palette.elevated }]}
        >
          <PhotoIcon size={20} color={palette.inkPrimary} />
          <Text
            numberOfLines={1}
            maxFontSizeMultiplier={maxMult}
            style={[styles.mediaTileLabel, { color: palette.inkPrimary }]}
          >
            {t.attachPhotos}
          </Text>
        </HoverablePressable>

        <HoverablePressable
          onPress={onPickFile}
          hoverColor={palette.field}
          pressedColor={palette.field}
          style={[styles.mediaTile, { backgroundColor: palette.elevated }]}
        >
          <FileDocIcon size={20} color={palette.inkPrimary} />
          <Text
            numberOfLines={1}
            maxFontSizeMultiplier={maxMult}
            style={[styles.mediaTileLabel, { color: palette.inkPrimary }]}
          >
            {t.attachFile}
          </Text>
        </HoverablePressable>
      </View>

      <View style={[styles.sheetHairline, { backgroundColor: palette.hairline }]} />

      <View style={styles.slashList}>
        {onPickPeerAgent ? (
          <HoverablePressable
            onPress={onPickPeerAgent}
            hoverColor={palette.elevated}
            pressedColor={palette.elevated}
            style={styles.slashRow}
          >
            <SwarmNodesIcon size={17} color={palette.accentTint} />
            <Text
              maxFontSizeMultiplier={maxMult}
              style={[styles.slashRowText, { color: palette.inkPrimary }]}
            >
              {t.peerMentionReferenceAction}
            </Text>
          </HoverablePressable>
        ) : null}

        <HoverablePressable
          onPress={() => onInsertSlash('/plan')}
          hoverColor={palette.elevated}
          pressedColor={palette.elevated}
          style={styles.slashRow}
        >
          <SparkleEngineIcon size={17} color={palette.inkPrimary} />
          <Text
            maxFontSizeMultiplier={maxMult}
            style={[styles.slashRowText, { color: palette.inkPrimary }]}
          >
            {t.slashPlan}
          </Text>
        </HoverablePressable>

        <HoverablePressable
          onPress={() => onInsertSlash('/swarm')}
          hoverColor={palette.elevated}
          pressedColor={palette.elevated}
          style={styles.slashRow}
        >
          <SwarmNodesIcon size={17} color={palette.inkPrimary} />
          <Text
            maxFontSizeMultiplier={maxMult}
            style={[styles.slashRowText, { color: palette.inkPrimary }]}
          >
            {t.slashSwarm}
          </Text>
        </HoverablePressable>

        <HoverablePressable
          onPress={() => onInsertSlash('/compact')}
          hoverColor={palette.elevated}
          pressedColor={palette.elevated}
          style={styles.slashRow}
        >
          <BoltIcon size={17} color={palette.inkPrimary} />
          <Text
            maxFontSizeMultiplier={maxMult}
            style={[styles.slashRowText, { color: palette.inkPrimary }]}
          >
            {t.slashCompact}
          </Text>
        </HoverablePressable>
      </View>
    </View>
  );
}
