import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  FlatList,
  Image,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  Pressable,
  Text,
  View
} from 'react-native';
import { ChevronDownIcon, FileDocIcon } from '../../components/MobileIcons';
import type {
  ChatImageAttachment,
  MessageOriginEngineType,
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
import { computeMobileHandoffDisplay } from './handoff-display';
import { messageListStyles as styles } from './message-list-styles';
import {
  INITIAL_VISIBLE_MESSAGE_WINDOW,
  MESSAGE_WINDOW_PAGE_SIZE,
  sliceVisibleMessageWindow
} from './message-windowing';
import { MessagePartView } from './MessagePartView';

export interface MessageListProps {
  listRef: React.RefObject<FlatList<MobileChatMessage>>;
  messages: readonly MobileChatMessage[];
  defaultEngineType?: MessageOriginEngineType;
  artifactsByMessage: Map<string, MobileArtifactItem[]>;
  activeSwarm: SwarmSessionSnapshot | null | undefined;
  swarmOwnerMessageId: string | null;
  latestAssistantId: string | null;
  isRunning: boolean;
  isOtherDeviceGenerating: boolean;
  liveNowMs: number;
  frozenThinkingMsMap: Readonly<Record<string, number>>;
  showScrollToBottomPill: boolean;
  readingMaxWidth?: number;
  stageHorizontalPadding?: number;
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
  onScrollBeginDrag?: () => void;
  onScrollEnd?: () => void;
  onPreviewImage: (att: ChatImageAttachment) => void;
  onSelectToolStep: (step: PersistedToolStep) => void;
  onOpenDiffs: (diffs: MobileDiffEntry[], initialDiffId: string | null) => void;
  onOpenArtifact: (artifact: MobileArtifactItem) => void;
  onOpenSwarm: () => void;
  onOpenShareSheet: (message: MobileChatMessage) => void;
  onRegenerateAtIndex: (index: number) => void;
  onQuoteMessage?: (message: MobileChatMessage) => void;
  onForkFromMessage?: (message: MobileChatMessage) => void;
  onRetryWithEngine?: (message: MobileChatMessage, precedingPromptIndex: number) => void;
  onSelectVersion?: (messageId: string, versionIndex: number) => void;
  errorNode?: React.ReactNode;
}

export function MessageList({
  listRef,
  messages,
  defaultEngineType,
  artifactsByMessage,
  activeSwarm,
  swarmOwnerMessageId,
  latestAssistantId,
  isRunning,
  isOtherDeviceGenerating,
  liveNowMs,
  frozenThinkingMsMap,
  showScrollToBottomPill,
  readingMaxWidth = STUDIO_METRICS.maxReadingWidth,
  stageHorizontalPadding = STUDIO_SPACING.xl,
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
  onScrollBeginDrag,
  onScrollEnd,
  onPreviewImage,
  onSelectToolStep,
  onOpenDiffs,
  onOpenArtifact,
  onOpenSwarm,
  onOpenShareSheet,
  onRegenerateAtIndex,
  onQuoteMessage,
  onForkFromMessage,
  onRetryWithEngine,
  onSelectVersion,
  errorNode
}: MessageListProps) {
  const lastMeasuredHeightRef = useRef(0);
  const threadKey = messages[0]?.agentId ?? messages[0]?.id ?? 'empty';
  const [visibleWindowCount, setVisibleWindowCount] = useState(INITIAL_VISIBLE_MESSAGE_WINDOW);

  useEffect(() => {
    setVisibleWindowCount(INITIAL_VISIBLE_MESSAGE_WINDOW);
  }, [threadKey]);

  const { visibleMessages, hiddenCount, startIndex } = useMemo(
    () => sliceVisibleMessageWindow(messages, visibleWindowCount),
    [messages, visibleWindowCount]
  );

  const handoffDisplay = useMemo(
    () => computeMobileHandoffDisplay(messages, locale, defaultEngineType),
    [defaultEngineType, locale, messages]
  );

  const loadMoreEarlier = () => {
    if (hiddenCount <= 0) return;
    triggerSelectionHaptic(hapticsEnabled);
    setVisibleWindowCount((prev) => prev + MESSAGE_WINDOW_PAGE_SIZE);
  };

  const renderMessage = ({
    item,
    index
  }: {
    item: MobileChatMessage;
    index: number;
  }) => {
    const absoluteIndex = startIndex + index;
    const prevMsg = absoluteIndex > 0 ? messages[absoluteIndex - 1] : undefined;
    const divider = handoffDisplay.dividerBeforeMsgId.get(item.id);
    const topGap =
      index === 0
        ? 0
        : item.role === 'assistant' && prevMsg?.role === 'user'
          ? typography.intraTurnGap
          : item.role === 'system'
            ? typography.intraTurnGap
            : typography.turnGap;

    const renderDivider = divider ? (
      <View style={styles.handoffDividerRow}>
        <View style={[styles.handoffLine, { backgroundColor: palette.hairline }]} />
        <Text
          numberOfLines={1}
          maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
          style={[styles.handoffDividerLabel, { color: palette.inkMuted }]}
        >
          {divider.label}
        </Text>
        <View style={[styles.handoffLine, { backgroundColor: palette.hairline }]} />
      </View>
    ) : null;

    const readingColOverride = {
      maxWidth: readingMaxWidth,
      paddingHorizontal: stageHorizontalPadding
    };

    if (item.role === 'system') {
      return (
        <View style={[styles.readingColumn, readingColOverride, { marginTop: topGap }]}>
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
        <View style={[styles.readingColumn, readingColOverride, { marginTop: topGap }]}>
          {renderDivider}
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
      <View style={[styles.readingColumn, readingColOverride, { marginTop: topGap }]}>
        {renderDivider}
        <MessagePartView
          item={item}
          modelShortLabel={resolveTurnModelShortLabel(item)}
          showOriginAttribution={Boolean(handoffDisplay.showAttributionByMsgId.get(item.id))}
          originAttributionLabel={handoffDisplay.attributionLabelByMsgId.get(item.id)}
          liveNowMs={liveNowMs}
          frozenThinkingMs={frozenThinkingMsMap[item.id]}
          turnDiffs={turnDiffs}
          artifacts={msgArtifacts}
          activeSwarm={activeSwarm}
          showSwarmCard={showSwarmCard}
          isLatestAssistant={item.id === latestAssistantId}
          isRunning={isRunning}
          canRegenerate={hasPrecedingUserPrompt(absoluteIndex)}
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
          onRegenerate={() => onRegenerateAtIndex(absoluteIndex)}
          onQuoteMessage={onQuoteMessage ? () => onQuoteMessage(item) : undefined}
          onForkFromMessage={onForkFromMessage ? () => onForkFromMessage(item) : undefined}
          onRetryWithEngine={
            onRetryWithEngine ? () => onRetryWithEngine(item, absoluteIndex) : undefined
          }
          onSelectVersion={
            onSelectVersion ? (vIdx) => onSelectVersion(item.id, vIdx) : undefined
          }
        />
      </View>
    );
  };

  return (
    <View style={styles.streamContainer}>
      <FlatList
        ref={listRef}
        data={visibleMessages}
        keyExtractor={(item) => item.id}
        renderItem={renderMessage}
        initialNumToRender={20}
        maxToRenderPerBatch={16}
        contentContainerStyle={styles.listContentContainer}
        keyboardDismissMode="interactive"
        keyboardShouldPersistTaps="handled"
        onScroll={(e) => {
          onScroll(e);
          if (hiddenCount > 0 && e.nativeEvent.contentOffset.y <= 36) {
            setVisibleWindowCount((prev) => prev + MESSAGE_WINDOW_PAGE_SIZE);
          }
        }}
        ListHeaderComponent={
          hiddenCount > 0 ? (
            <View style={styles.loadEarlierWrap}>
              <Pressable
                onPress={loadMoreEarlier}
                hitSlop={8}
                accessibilityRole="button"
                style={({ pressed }) => [
                  styles.loadEarlierBtn,
                  {
                    backgroundColor: pressed ? palette.field : palette.rail,
                    borderColor: palette.hairline
                  }
                ]}
              >
                <Text
                  maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                  style={[styles.loadEarlierText, { color: palette.inkSecondary }]}
                >
                  {t.loadEarlierMessages(hiddenCount)}
                </Text>
              </Pressable>
            </View>
          ) : null
        }
        onScrollBeginDrag={onScrollBeginDrag}
        onScrollEndDrag={onScrollEnd}
        onMomentumScrollEnd={onScrollEnd}
        scrollEventThrottle={16}
        onLayout={() => {
          if (nearBottomRef.current && lastMeasuredHeightRef.current > 0) {
            listRef.current?.scrollToOffset({ offset: lastMeasuredHeightRef.current, animated: false });
          }
        }}
        onContentSizeChange={(_w, contentHeight) => {
          lastMeasuredHeightRef.current = contentHeight;
          if (nearBottomRef.current && contentHeight > 0) {
            listRef.current?.scrollToOffset({ offset: contentHeight, animated: isRunning });
          }
        }}
        ListFooterComponent={
          isOtherDeviceGenerating || errorNode ? (
            <View
              style={[
                styles.readingColumn,
                { maxWidth: readingMaxWidth, paddingHorizontal: stageHorizontalPadding },
                styles.footerAuxCol
              ]}
            >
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

      <View pointerEvents="none" style={styles.bottomFadeOverlay}>
        {[0.18, 0.52, 0.85, 1].map((opacity, fadeIdx) => (
          <View key={fadeIdx} style={[styles.bottomFadeStop, { backgroundColor: palette.canvas, opacity }]} />
        ))}
      </View>

      {showScrollToBottomPill ? (
        <Pressable
          onPress={() => {
            triggerSelectionHaptic(hapticsEnabled);
            nearBottomRef.current = true;
            listRef.current?.scrollToOffset({
              offset: Math.max(lastMeasuredHeightRef.current, 999_999),
              animated: true
            });
          }}
          hitSlop={8}
          accessibilityRole="button"
          style={({ pressed }) => [
            styles.scrollToBottomPill,
            !palette.isDark ? STUDIO_METRICS.cardShadowLight : STUDIO_METRICS.composerShadowDark,
            {
              backgroundColor: pressed ? palette.field : palette.elevated,
              borderColor: palette.hairlineStrong,
              borderTopColor: palette.specularTopEdge
            }
          ]}
        >
          <ChevronDownIcon size={16} color={palette.inkPrimary} />
        </Pressable>
      ) : null}
    </View>
  );
}
