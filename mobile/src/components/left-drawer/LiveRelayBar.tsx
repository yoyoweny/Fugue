import React, { useEffect } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import Animated, {
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withSequence,
  withTiming
} from 'react-native-reanimated';
import type { MobileStrings } from '../../i18n/mobile-i18n';
import { STUDIO_METRICS, STUDIO_SPACING, type StudioPalette } from '../../theme/monochrome-studio';
import { triggerSelectionHaptic } from '../../utils/native-bridge';
import { CloseIcon } from '../MobileIcons';
import type { LiveRelayBarItem } from './live-relay-model';

export interface LiveRelayBarProps {
  item: LiveRelayBarItem | null;
  palette: StudioPalette;
  t: MobileStrings;
  hapticsEnabled: boolean;
  onPressTakeOver: (item: LiveRelayBarItem) => void;
  onDismiss: (key: string) => void;
}

/**
 * Quiet 36pt Cross-Device Live Relay Bar (`§8`) pinned above `Computers` inside LeftDrawer.
 */
export function LiveRelayBar({
  item,
  palette,
  t,
  hapticsEnabled,
  onPressTakeOver,
  onDismiss
}: LiveRelayBarProps) {
  const opacity = useSharedValue(item ? 1 : 0);
  const pulse = useSharedValue(1);
  const maxMult = STUDIO_METRICS.maxChromeFontMultiplier;

  useEffect(() => {
    opacity.value = withTiming(item ? 1 : 0, {
      duration: 180,
      easing: Easing.out(Easing.quad)
    });
  }, [item, opacity]);

  useEffect(() => {
    if (!item) return;
    pulse.value = withRepeat(
      withSequence(
        withTiming(0.35, { duration: 750 }),
        withTiming(1, { duration: 750 })
      ),
      -1,
      false
    );
  }, [item, pulse]);

  const containerAnimStyle = useAnimatedStyle(() => ({
    opacity: opacity.value
  }));

  const dotAnimStyle = useAnimatedStyle(() => ({
    opacity: pulse.value
  }));

  if (!item) return null;

  const isApproval = item.kind === 'approval';
  const dotColor = isApproval ? palette.amber : palette.emerald;
  const label = isApproval
    ? t.liveRelayApprovalText(item.deviceName)
    : t.liveRelayRunningText(item.deviceName, item.taskTitle);

  return (
    <Animated.View style={[styles.wrap, containerAnimStyle]}>
      <View
        style={[
          styles.pill,
          { backgroundColor: palette.field, borderColor: palette.hairline }
        ]}
      >
        <Pressable
          onPress={() => {
            triggerSelectionHaptic(hapticsEnabled);
            onPressTakeOver(item);
          }}
          accessibilityRole="button"
          style={({ pressed }) => [
            styles.mainBtn,
            { opacity: pressed ? 0.72 : 1 }
          ]}
        >
          <Animated.View
            style={[
              styles.dot,
              { backgroundColor: dotColor },
              dotAnimStyle
            ]}
          />
          <Text
            numberOfLines={1}
            maxFontSizeMultiplier={maxMult}
            style={[styles.labelText, { color: palette.inkPrimary }]}
          >
            {label}
          </Text>
        </Pressable>

        <Pressable
          onPress={() => {
            triggerSelectionHaptic(hapticsEnabled);
            onDismiss(item.key);
          }}
          hitSlop={8}
          accessibilityRole="button"
          style={styles.dismissBtn}
        >
          <CloseIcon size={13} color={palette.inkMuted} />
        </Pressable>
      </View>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    paddingHorizontal: STUDIO_SPACING.md,
    paddingBottom: STUDIO_SPACING.sm
  },
  pill: {
    height: 36,
    borderRadius: 10,
    borderWidth: STUDIO_METRICS.hairlineWidth,
    flexDirection: 'row',
    alignItems: 'center',
    paddingLeft: STUDIO_SPACING.md,
    paddingRight: STUDIO_SPACING.xs
  },
  mainBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    height: '100%'
  },
  dot: {
    width: 6,
    height: 6,
    borderRadius: 3
  },
  labelText: {
    flex: 1,
    fontSize: 12.5,
    fontWeight: '500'
  },
  dismissBtn: {
    width: 26,
    height: 26,
    alignItems: 'center',
    justifyContent: 'center'
  }
});
