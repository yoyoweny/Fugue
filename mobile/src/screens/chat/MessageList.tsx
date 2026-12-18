import React from 'react';
import {
  FlatList,
  Image,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  Pressable,
  StyleSheet,
  Text,
  View
} from 'react-native';
import { ChevronDownIcon, FileDocIcon } from '../../components/MobileIcons';
import type {
  ChatImageAttachment,
  MobileArtifactItem,
  MobileChatMessage,
  MobileDiffEntry,
  PersistedToolStep,
  SwarmSessionSnapshot
} from '../../core';
import type { MobileStrings, ResolvedMobileLocale } from '../../i18n/mobile-i18n';
import {
  STUDIO_METRICS,
  STUDIO_SPACING,
  type StudioPalette,
  type StudioTypographyScale
} from '../../theme/monochrome-studio';
import { triggerLightImpactHaptic, triggerSelectionHaptic } from '../../utils/native-bridge';
import { MessagePartView } from './MessagePartView';

export interface MessageListProps {
  listRef: React.RefObject<FlatList<MobileChatMessage>>;
  messages: readonly MobileChatMessage[];
  artifactsByMessage: Map<string, MobileArtifactItem[]>;
  activeSwarm: SwarmSessionSnapshot | null | undefined;
  swarmOwnerMessageId: string | null;
  latestAssistantId: string | null;
  isRunning: boolean;
  isOtherDeviceGenerating: boolean;
  liveNowMs: number;
  frozenThinkingMsMap: Readonly<Record<string, number>>;
  showScrollToBottomPill: boolean;
  palette: StudioPalette;
  typography: StudioTypographyScale;
  t: MobileStrings;
  locale: ResolvedMobileLocale;
  hapticsEnabled: boolean;
  nearBottomRef: React.MutableRefObject<boolean>;
  resolveTurnDiffs: (item: MobileChatMessage) => MobileDiffEntry[];
  resolveTurnModelShortLabel: (item: MobileChatMessage) => string;
  hasPrecedingUserPrompt: (index: number) => boolean;
  onScroll: (e: NativeSyntheticEvent<NativeScrollEvent>) => void;
  onPreviewImage: (att: ChatImageAttachment) => void;
  onSelectToolStep: (step: PersistedToolStep) => void;
  onOpenDiffs: (diffs: MobileDiffEntry[], initialDiffId: string | null) => void;
  onOpenArtifact: (artifact: MobileArtifactItem) => void;
  onOpenSwarm: () => void;
  onOpenShareSheet: (message: MobileChatMessage) => void;
  onRegenerateAtIndex: (index: number) => void;
  errorNode?: React.ReactNode;
}

export function MessageList({
  listRef,
  messages,
  artifactsByMessage,
  activeSwarm,
  swarmOwnerMessageId,
  latestAssistantId,
  isRunning,
  isOtherDeviceGenerating,
  liveNowMs,
  frozenThinkingMsMap,
  showScrollToBottomPill,
  palette,
  typography,
  t,
  locale,
  hapticsEnabled,
  nearBottomRef,
  resolveTurnDiffs,
  resolveTurnModelShortLabel,
  hasPrecedingUserPrompt,
  onScroll,
  onPreviewImage,
  onSelectToolStep,
  onOpenDiffs,
  onOpenArtifact,
  onOpenSwarm,
  onOpenShareSheet,
  onRegenerateAtIndex,
  errorNode
}: MessageListProps) {
  const renderMessage = ({
    item,
    index
  }: {
    item: MobileChatMessage;
    index: number;
  }) => {
    const prevMsg = index > 0 ? messages[index - 1] : undefined;
    const topGap =
      index === 0
        ? 0
        : item.role === 'assistant' && prevMsg?.role === 'user'
          ? typography.intraTurnGap
          : item.role === 'system'
            ? typography.intraTurnGap
            : typography.turnGap;

    if (item.role === 'system') {
      return (
        <View style={[styles.readingColumn, { marginTop: topGap }]}>
          <View style={styles.systemRow}>
            <Text style={[styles.systemText, { color: palette.inkMuted }]}>{item.text}</Text>
          </View>
        </View>
      );
    }

    if (item.role === 'user') {
      const imageAttachments = item.attachments ?? [];
      const docAttachments = item.fileAttachments ?? [];
      return (
        <View style={[styles.readingColumn, { marginTop: topGap }]}>
          <View style={styles.userTurnRow}>
            <View style={[styles.userBubble, { backgroundColor: palette.userBubble }]}>
              {imageAttachments.length > 0 ? (
                <View style={styles.userImageGrid}>
                  {imageAttachments.map((att, imgIdx) => (
                    <Pressable
                      key={att.id ?? `uimg-${imgIdx}`}
                      onPress={() => {
                        triggerLightImpactHaptic(hapticsEnabled);
                        onPreviewImage(att);
                      }}
                      accessibilityRole="imagebutton"
                      accessibilityLabel={att.fileName ?? 'Image attachment'}
                    >
                      <Image
                        source={{ uri: `data:${att.mimeType};base64,${att.dataBase64}` }}
                        style={styles.userThumbnail}
                        resizeMode="cover"
                      />
                    </Pressable>
                  ))}
                </View>
              ) : null}

              {docAttachments.length > 0 ? (
                <View style={styles.userDocRow}>
                  {docAttachments.map((doc) => (
                    <View
                      key={doc.id}
                      style={[styles.userDocChip, { backgroundColor: palette.field }]}
                    >
                      <FileDocIcon size={13} color={palette.inkSecondary} />
                      <Text
                        numberOfLines={1}
                        style={[styles.userDocName, { color: palette.inkPrimary }]}
                      >
                        {doc.fileName}
                      </Text>
                    </View>
                  ))}
                </View>
              ) : null}

              {item.text ? (
                <Text
                  selectable
                  style={{
                    color: palette.inkPrimary,
                    fontSize: typography.bodySize,
                    lineHeight: typography.userBodyLineHeight
                  }}
                >
                  {item.text}
                </Text>
              ) : null}
            </View>
          </View>
        </View>
      );
    }

    const turnDiffs = resolveTurnDiffs(item);
    const msgArtifacts = artifactsByMessage.get(item.id) ?? [];
    const showSwarmCard =
      swarmOwnerMessageId === item.id &&
      activeSwarm !== null &&
      activeSwarm !== undefined &&
      activeSwarm.workers.length > 0;

    return (
      <View style={[styles.readingColumn, { marginTop: topGap }]}>
        <MessagePartView
          item={item}
          modelShortLabel={resolveTurnModelShortLabel(item)}
          liveNowMs={liveNowMs}
          frozenThinkingMs={frozenThinkingMsMap[item.id]}
          turnDiffs={turnDiffs}
          artifacts={msgArtifacts}
          activeSwarm={activeSwarm}
          showSwarmCard={showSwarmCard}
          isLatestAssistant={item.id === latestAssistantId}
          isRunning={isRunning}
          canRegenerate={hasPrecedingUserPrompt(index)}
          palette={palette}
          typography={typography}
          t={t}
          locale={locale}
          hapticsEnabled={hapticsEnabled}
          onSelectToolStep={onSelectToolStep}
          onOpenDiffs={onOpenDiffs}
          onOpenArtifact={onOpenArtifact}
          onOpenSwarm={onOpenSwarm}
          onOpenShareSheet={onOpenShareSheet}
          onRegenerate={() => onRegenerateAtIndex(index)}
        />
      </View>
    );
  };

  return (
    <View style={styles.streamContainer}>
      <FlatList
        ref={listRef}
        data={messages}
        keyExtractor={(item) => item.id}
        renderItem={renderMessage}
        contentContainerStyle={styles.listContentContainer}
        keyboardDismissMode="interactive"
        keyboardShouldPersistTaps="handled"
        onScroll={onScroll}
        scrollEventThrottle={16}
        onContentSizeChange={() => {
          if (isRunning && nearBottomRef.current) {
            listRef.current?.scrollToEnd({ animated: true });
          }
        }}
        ListFooterComponent={
          isOtherDeviceGenerating || errorNode ? (
            <View style={[styles.readingColumn, styles.footerAuxCol]}>
              {isOtherDeviceGenerating ? (
                <View style={styles.remoteGenRow}>
                  <View
                    style={[
                      styles.thinkingAccentDot,
                      { backgroundColor: palette.accentTint }
                    ]}
                  />
                  <Text style={[styles.remoteGenText, { color: palette.inkSecondary }]}>
                    {t.remoteDeviceGenerating}
                  </Text>
                </View>
              ) : null}
              {errorNode}
            </View>
          ) : null
        }
      />

      {showScrollToBottomPill ? (
        <Pressable
          onPress={() => {
            triggerSelectionHaptic(hapticsEnabled);
            listRef.current?.scrollToEnd({ animated: true });
          }}
          hitSlop={6}
          accessibilityRole="button"
          style={({ pressed }) => [
            styles.scrollToBottomPill,
            {
              backgroundColor: pressed ? palette.field : palette.elevated,
              borderColor: palette.hairlineStrong
            }
          ]}
        >
          <ChevronDownIcon size={16} color={palette.inkPrimary} />
        </Pressable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  streamContainer: { flex: 1 },
  listContentContainer: { paddingTop: STUDIO_SPACING.lg, paddingBottom: STUDIO_SPACING.section },
  readingColumn: {
    width: '100%',
    maxWidth: STUDIO_METRICS.maxReadingWidth,
    alignSelf: 'center',
    paddingHorizontal: STUDIO_SPACING.xl
  },
  systemRow: { alignItems: 'center', paddingVertical: STUDIO_SPACING.xs },
  systemText: { fontSize: 12, textAlign: 'center' },
  userTurnRow: { alignItems: 'flex-end' },
  userBubble: {
    maxWidth: '82%',
    borderRadius: 18,
    paddingHorizontal: STUDIO_SPACING.xl,
    paddingVertical: STUDIO_SPACING.lg,
    gap: STUDIO_SPACING.md
  },
  userImageGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: STUDIO_SPACING.md },
  userThumbnail: { width: 96, height: 96, borderRadius: 12 },
  userDocRow: { flexDirection: 'row', flexWrap: 'wrap', gap: STUDIO_SPACING.sm },
  userDocChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: STUDIO_SPACING.xs,
    borderRadius: STUDIO_METRICS.radiusXs,
    paddingHorizontal: STUDIO_SPACING.md,
    paddingVertical: STUDIO_SPACING.xs,
    maxWidth: 210
  },
  userDocName: { fontSize: 12.5, fontWeight: '500', flexShrink: 1 },
  footerAuxCol: { marginTop: STUDIO_SPACING.xl, gap: STUDIO_SPACING.lg },
  remoteGenRow: { flexDirection: 'row', alignItems: 'center', gap: STUDIO_SPACING.md },
  thinkingAccentDot: { width: 6, height: 6, borderRadius: 3 },
  remoteGenText: { fontSize: 13 },
  scrollToBottomPill: {
    position: 'absolute',
    right: STUDIO_SPACING.xl,
    bottom: STUDIO_SPACING.lg,
    width: STUDIO_METRICS.minTouchTarget,
    height: STUDIO_METRICS.minTouchTarget,
    borderRadius: STUDIO_METRICS.minTouchTarget / 2,
    borderWidth: STUDIO_METRICS.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center'
  }
});
