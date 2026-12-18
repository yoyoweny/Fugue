import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { ChevronLeftIcon, CloseIcon } from '../../components/MobileIcons';
import {
  STUDIO_METRICS,
  STUDIO_SPACING,
  type StudioPalette
} from '../../theme/monochrome-studio';

export interface SettingsHeaderBarProps {
  isHome: boolean;
  title: string;
  backgroundColor: string;
  hideBorder: boolean;
  palette: StudioPalette;
  backAccessibilityLabel: string;
  closeAccessibilityLabel: string;
  onBack: () => void;
  onClose: () => void;
}

export function SettingsHeaderBar({
  isHome,
  title,
  backgroundColor,
  hideBorder,
  palette,
  backAccessibilityLabel,
  closeAccessibilityLabel,
  onBack,
  onClose
}: SettingsHeaderBarProps) {
  return (
    <View
      style={[
        styles.topBar,
        {
          backgroundColor,
          borderBottomColor: hideBorder ? 'transparent' : palette.hairline
        }
      ]}
    >
      {!isHome ? (
        <Pressable
          onPress={onBack}
          hitSlop={6}
          style={({ pressed }) => [
            styles.headerNavBtn,
            { opacity: pressed ? 0.65 : 1 }
          ]}
          accessibilityLabel={backAccessibilityLabel}
        >
          <ChevronLeftIcon size={21} color={palette.inkPrimary} />
        </Pressable>
      ) : (
        <View style={styles.headerNavSpacer} />
      )}

      <Text
        numberOfLines={1}
        maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
        style={[styles.headerTitle, { color: palette.inkPrimary }]}
      >
        {title}
      </Text>

      {isHome ? (
        <Pressable
          onPress={onClose}
          hitSlop={6}
          style={({ pressed }) => [
            styles.headerNavBtn,
            { opacity: pressed ? 0.65 : 1 }
          ]}
          accessibilityLabel={closeAccessibilityLabel}
        >
          <CloseIcon size={19} color={palette.inkPrimary} />
        </Pressable>
      ) : (
        <View style={styles.headerNavSpacer} />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    height: STUDIO_METRICS.topBarHeight,
    paddingHorizontal: STUDIO_SPACING.md,
    borderBottomWidth: STUDIO_METRICS.hairlineWidth
  },
  headerNavBtn: {
    width: STUDIO_METRICS.platformTouchTarget,
    height: STUDIO_METRICS.platformTouchTarget,
    alignItems: 'center',
    justifyContent: 'center'
  },
  headerNavSpacer: {
    width: STUDIO_METRICS.platformTouchTarget,
    height: STUDIO_METRICS.platformTouchTarget
  },
  headerTitle: {
    flex: 1,
    fontSize: 16.5,
    fontWeight: '600',
    textAlign: 'center',
    paddingHorizontal: STUDIO_SPACING.md
  }
});
