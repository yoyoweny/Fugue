import React, { useEffect } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import Animated, {
  cancelAnimation,
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withSequence,
  withTiming
} from 'react-native-reanimated';
import { type MobileStore, type MobileStoreSnapshot } from '../core';
import type { MobileStrings } from '../i18n/mobile-i18n';
import {
  STUDIO_METRICS,
  STUDIO_SPACING,
  type StudioPalette
} from '../theme/monochrome-studio';
import { triggerSelectionHaptic } from '../utils/native-bridge';
import { ChevronDownIcon, EngineBrandIcon } from './MobileIcons';
import { TopBarLeftSlot, TopBarRightSlot } from './TopBarSlots';
import {
  resolveTopBarActionVisibility,
  resolveTopBarCenterViewModel
} from './top-bar-model';

export interface TopBarProps {
  store: MobileStore;
  snapshot: MobileStoreSnapshot;
  palette: StudioPalette;
  t: MobileStrings;
  topInset: number;
  isSplitView: boolean;
  leftSidebarOpen?: boolean;
  rightWorkbenchOpen?: boolean;
  workbenchBadgeCount?: number;
  isRunning?: boolean;
  chatScrolled: boolean;
  onOpenDrawer: () => void;
  onToggleLeftSidebar?: () => void;
  onToggleRightWorkbench?: () => void;
  onOpenModelSheet: () => void;
  onOpenUnconfiguredSetup?: () => void;
  onNewChat: () => void;
}

export function TopBar({
  store,
  snapshot,
  palette,
  t,
  topInset,
  isSplitView,
  leftSidebarOpen = true,
  rightWorkbenchOpen = false,
  workbenchBadgeCount = 0,
  isRunning = false,
  chatScrolled,
  onOpenDrawer,
  onToggleLeftSidebar,
  onToggleRightWorkbench,
  onOpenModelSheet,
  onOpenUnconfiguredSetup,
  onNewChat
}: TopBarProps) {
  const vm = resolveTopBarCenterViewModel(store, snapshot, t);
  const actions = resolveTopBarActionVisibility({ isSplitView, leftSidebarOpen });
  const {
    primaryTitle,
    conversationTitle,
    showChevron,
    statusLineText,
    statusDotColorKey,
    shouldPulseDot,
    isUnconfigured,
    isCurrentChatEmpty,
    hasBackgroundApproval
  } = vm;
  const statusDotColor =
    statusDotColorKey === 'amber'
      ? palette.amber
      : statusDotColorKey === 'muted'
        ? palette.inkMuted
        : statusDotColorKey === 'accent'
          ? palette.accentTint
          : palette.emerald;

  const dotOpacity = useSharedValue(1);

  useEffect(() => {
    if (shouldPulseDot || (isSplitView && isRunning && !rightWorkbenchOpen)) {
      dotOpacity.value = withRepeat(
        withSequence(
          withTiming(0.38, { duration: 680 }),
          withTiming(1, { duration: 680 })
        ),
        -1,
        false
      );
    } else {
      cancelAnimation(dotOpacity);
      dotOpacity.value = 1;
    }
  }, [dotOpacity, isRunning, isSplitView, rightWorkbenchOpen, shouldPulseDot]);

  const pulseDotStyle = useAnimatedStyle(() => ({
    opacity: dotOpacity.value
  }));

  return (
    <View
      style={[
        styles.outer,
        {
          backgroundColor: palette.canvas,
          paddingTop: topInset,
          borderBottomColor: isSplitView || chatScrolled ? palette.hairline : 'transparent'
        }
      ]}
    >
      <View style={styles.bar}>
        <TopBarLeftSlot
          actions={actions}
          palette={palette}
          t={t}
          hapticsEnabled={snapshot.hapticsEnabled}
          leftSidebarOpen={leftSidebarOpen}
          isCurrentChatEmpty={isCurrentChatEmpty}
          hasBackgroundApproval={hasBackgroundApproval}
          onOpenDrawer={onOpenDrawer}
          onToggleLeftSidebar={onToggleLeftSidebar}
          onNewChat={onNewChat}
        />

        <Pressable
          onPress={() => {
            triggerSelectionHaptic(snapshot.hapticsEnabled);
            if (isUnconfigured && onOpenUnconfiguredSetup) {
              onOpenUnconfiguredSetup();
            } else {
              onOpenModelSheet();
            }
          }}
          accessibilityRole="button"
          accessibilityLabel={
            statusLineText ? `${primaryTitle}, ${statusLineText}` : primaryTitle
          }
          style={({ pressed }) => [
            styles.centerTrigger,
            pressed ? { opacity: 0.72 } : null
          ]}
        >
          {isSplitView && conversationTitle ? (
            <>
              <View style={styles.primaryTitleRow}>
                <Text
                  numberOfLines={1}
                  ellipsizeMode="tail"
                  maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                  style={[styles.primaryTitle, { color: palette.inkPrimary }]}
                >
                  {conversationTitle}
                </Text>
              </View>
              <View style={styles.statusSubRow}>
                <Animated.View
                  style={[
                    styles.statusDot,
                    { backgroundColor: statusDotColor },
                    pulseDotStyle
                  ]}
                />
                <Text
                  numberOfLines={1}
                  ellipsizeMode="tail"
                  maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                  style={[styles.statusLabel, { color: palette.inkSecondary }]}
                >
                  {statusLineText ? `${primaryTitle} · ${statusLineText}` : primaryTitle}
                </Text>
              </View>
            </>
          ) : (
            <>
              <View style={styles.primaryTitleRow}>
                {!isUnconfigured ? (
                  <EngineBrandIcon
                    engineType={vm.activeEngineType}
                    size={14}
                    color={palette.inkPrimary}
                  />
                ) : null}
                <Text
                  numberOfLines={1}
                  ellipsizeMode="tail"
                  maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                  style={[styles.primaryTitle, { color: palette.inkPrimary }]}
                >
                  {primaryTitle}
                </Text>
                {showChevron && !isSplitView ? (
                  <ChevronDownIcon size={13} color={palette.inkMuted} />
                ) : null}
              </View>

              {statusLineText ? (
                <View style={styles.statusSubRow}>
                  <Animated.View
                    style={[
                      styles.statusDot,
                      { backgroundColor: statusDotColor },
                      pulseDotStyle
                    ]}
                  />
                  <Text
                    numberOfLines={1}
                    ellipsizeMode="tail"
                    maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                    style={[styles.statusLabel, { color: palette.inkSecondary }]}
                  >
                    {statusLineText}
                  </Text>
                </View>
              ) : null}
            </>
          )}
        </Pressable>

        <TopBarRightSlot
          actions={actions}
          palette={palette}
          t={t}
          hapticsEnabled={snapshot.hapticsEnabled}
          rightWorkbenchOpen={rightWorkbenchOpen}
          workbenchBadgeCount={workbenchBadgeCount}
          isRunning={isRunning}
          isCurrentChatEmpty={isCurrentChatEmpty}
          pulseDotStyle={pulseDotStyle}
          onToggleRightWorkbench={onToggleRightWorkbench}
          onNewChat={onNewChat}
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  outer: { borderBottomWidth: STUDIO_METRICS.hairlineWidth },
  bar: {
    height: STUDIO_METRICS.topBarHeight,
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: STUDIO_SPACING.lg,
    gap: STUDIO_SPACING.md
  },
  centerTrigger: {
    flex: 1,
    minWidth: 0,
    minHeight: STUDIO_METRICS.minTouchTarget,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 2
  },
  primaryTitleRow: {
    maxWidth: '100%',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: STUDIO_SPACING.xs
  },
  primaryTitle: {
    fontSize: 16,
    fontWeight: '600',
    letterSpacing: -0.2,
    flexShrink: 1
  },
  statusSubRow: {
    maxWidth: '100%',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: STUDIO_SPACING.xs
  },
  statusDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    flexShrink: 0
  },
  statusLabel: {
    fontSize: 11.5,
    fontWeight: '500',
    flexShrink: 1
  }
});
