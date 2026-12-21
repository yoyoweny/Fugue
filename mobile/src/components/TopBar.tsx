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
import {
  triggerLightImpactHaptic,
  triggerSelectionHaptic
} from '../utils/native-bridge';
import {
  ChevronDownIcon,
  DrawerMenuIcon,
  EngineBrandIcon,
  NewChatIcon
} from './MobileIcons';
import { resolveTopBarCenterViewModel } from './top-bar-model';

export interface TopBarProps {
  store: MobileStore;
  snapshot: MobileStoreSnapshot;
  palette: StudioPalette;
  t: MobileStrings;
  topInset: number;
  isSplitView: boolean;
  chatScrolled: boolean;
  onOpenDrawer: () => void;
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
  chatScrolled,
  onOpenDrawer,
  onOpenModelSheet,
  onOpenUnconfiguredSetup,
  onNewChat
}: TopBarProps) {
  const vm = resolveTopBarCenterViewModel(store, snapshot, t);
  const {
    primaryTitle,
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
    if (shouldPulseDot) {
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
  }, [dotOpacity, shouldPulseDot]);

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
          borderBottomColor: chatScrolled ? palette.hairline : 'transparent'
        }
      ]}
    >
      <View style={styles.bar}>
        {/* Left Slot: 36×36pt Menu Button (hitSlop=6 -> 48dp target, balanced spacer in split view) */}
        {!isSplitView ? (
          <Pressable
            onPress={() => {
              triggerSelectionHaptic(snapshot.hapticsEnabled);
              onOpenDrawer();
            }}
            hitSlop={6}
            accessibilityRole="button"
            accessibilityLabel="Open workspace drawer"
            style={({ pressed }) => [
              styles.circleBtn,
              {
                backgroundColor: pressed ? palette.pressed : 'transparent'
              }
            ]}
          >
            <DrawerMenuIcon size={20} color={palette.inkPrimary} />
            {hasBackgroundApproval ? (
              <View
                style={[
                  styles.approvalAlertDot,
                  {
                    backgroundColor: palette.amber,
                    borderColor: palette.canvas
                  }
                ]}
              />
            ) : null}
          </Pressable>
        ) : (
          <View style={styles.splitBalanceSpacer} />
        )}

        {/* Center Slot: Unified Context Trigger (Single-line when idle/unconfigured; 2-line on host/running) */}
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
            {showChevron ? (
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
        </Pressable>

        {/* Right Slot: 36×36pt New Chat Button (legible muted tone when stage already empty) */}
        <Pressable
          disabled={isCurrentChatEmpty}
          onPress={() => {
            triggerLightImpactHaptic(snapshot.hapticsEnabled);
            onNewChat();
          }}
          hitSlop={6}
          accessibilityRole="button"
          accessibilityLabel={t.newSession}
          accessibilityState={{ disabled: isCurrentChatEmpty }}
          style={({ pressed }) => [
            styles.circleBtn,
            {
              backgroundColor:
                !isCurrentChatEmpty && pressed
                  ? palette.pressed
                  : 'transparent',
              opacity: isCurrentChatEmpty ? (palette.isDark ? 0.78 : 0.68) : 1
            }
          ]}
        >
          <NewChatIcon
            size={19}
            color={
              isCurrentChatEmpty
                ? palette.isDark
                  ? palette.inkSecondary
                  : palette.inkMuted
                : palette.inkPrimary
            }
          />
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  outer: {
    borderBottomWidth: STUDIO_METRICS.hairlineWidth
  },
  bar: {
    height: STUDIO_METRICS.topBarHeight,
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: STUDIO_SPACING.lg,
    gap: STUDIO_SPACING.md
  },
  circleBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0
  },
  splitBalanceSpacer: {
    width: 36,
    height: 36,
    flexShrink: 0
  },
  approvalAlertDot: {
    position: 'absolute',
    top: 0,
    right: 0,
    width: 7,
    height: 7,
    borderRadius: 3.5,
    borderWidth: 1.5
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
