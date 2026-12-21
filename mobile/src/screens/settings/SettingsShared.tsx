import React from 'react';
import {
  Pressable,
  StyleSheet,
  Text,
  View,
  type StyleProp,
  type ViewStyle
} from 'react-native';
import { ChevronRightIcon } from '../../components/MobileIcons';
import {
  STUDIO_METRICS,
  STUDIO_SPACING,
  type StudioPalette
} from '../../theme/monochrome-studio';

export {
  DIRECT_VENDOR_CATALOG,
  formatApkMegabytes,
  formatClockTimestamp,
  formatRelativeTimestamp,
  getVendorDisplayTitle
} from './provider-catalog';
export type {
  SettingsSubScreenCommonProps,
  VendorCatalogEntry
} from './provider-catalog';

export function SettingsSectionHeader({
  title,
  palette,
  rightAccessory
}: {
  title: string;
  palette: StudioPalette;
  rightAccessory?: React.ReactNode;
}) {
  return (
    <View style={styles.sectionHeaderRow}>
      <Text
        maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
        style={[styles.sectionHeaderText, { color: palette.inkMuted }]}
      >
        {title}
      </Text>
      {rightAccessory ?? null}
    </View>
  );
}

/**
 * Single-layer Inset Grouped Card (`palette.settingsCardBg`, `borderRadius: 14`, `borderWidth: 0`).
 * Pure luminance contrast against `palette.settingsBg` lifts the group without muddy borders.
 * STRICT RULE: Never nest another card or bordered box inside `SettingsGroupSurface`.
 */
export function SettingsGroupSurface({
  palette,
  style,
  children
}: {
  palette: StudioPalette;
  style?: StyleProp<ViewStyle>;
  children: React.ReactNode;
}) {
  return (
    <View
      style={[
        styles.groupOuter,
        !palette.isDark ? STUDIO_METRICS.cardShadowLight : null,
        style
      ]}
    >
      <View
        style={[
          styles.groupSurface,
          {
            backgroundColor: palette.settingsCardBg
          }
        ]}
      >
        {children}
      </View>
    </View>
  );
}

/**
 * Inset hairline divider defaulting to `52pt` (`16pt` padding + `24pt` icon slot + `12pt` gap)
 * so dividers align cleanly with row labels without slicing under icons.
 */
export function SettingsHairline({
  palette,
  insetLeft = 52
}: {
  palette: StudioPalette;
  insetLeft?: number;
}) {
  return (
    <View
      style={{
        height: STUDIO_METRICS.hairlineWidth,
        backgroundColor: palette.hairline,
        marginLeft: insetLeft
      }}
    />
  );
}

export interface SettingsNavRowProps {
  icon?: React.ReactNode;
  title: string;
  subtitle?: string;
  subtitleLines?: number;
  summary?: string;
  summaryColor?: string;
  statusDotColor?: string;
  badgeText?: string;
  badgeBgColor?: string;
  badgeFgColor?: string;
  showChevron?: boolean;
  danger?: boolean;
  disabled?: boolean;
  palette: StudioPalette;
  onPress: () => void;
}

export function SettingsNavRow({
  icon,
  title,
  subtitle,
  subtitleLines = 2,
  summary,
  summaryColor,
  statusDotColor,
  badgeText,
  badgeBgColor,
  badgeFgColor,
  showChevron = true,
  danger = false,
  disabled = false,
  palette,
  onPress
}: SettingsNavRowProps) {
  return (
    <Pressable
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.navRow,
        {
          backgroundColor:
            pressed && !disabled ? palette.pressed : 'transparent'
        }
      ]}
    >
      {icon ? <View style={styles.navIconWrap}>{icon}</View> : null}

      <View style={styles.navMainCol}>
        <Text
          numberOfLines={1}
          maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
          style={[
            styles.navTitle,
            {
              color: disabled
                ? palette.inkMuted
                : danger
                  ? palette.rose
                  : palette.inkPrimary
            }
          ]}
        >
          {title}
        </Text>
        {subtitle ? (
          <Text
            numberOfLines={subtitleLines}
            style={[styles.navSubtitle, { color: palette.inkMuted }]}
          >
            {subtitle}
          </Text>
        ) : null}
      </View>

      <View style={styles.navRightRow}>
        {statusDotColor ? (
          <View
            style={[
              styles.statusDot,
              { backgroundColor: statusDotColor }
            ]}
          />
        ) : null}

        {badgeText ? (
          <View
            style={[
              styles.microPill,
              { backgroundColor: badgeBgColor ?? palette.emeraldSoft }
            ]}
          >
            <Text
              numberOfLines={1}
              maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
              style={[
                styles.microPillText,
                { color: badgeFgColor ?? palette.emerald }
              ]}
            >
              {badgeText}
            </Text>
          </View>
        ) : null}

        {summary ? (
          <Text
            numberOfLines={1}
            maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
            style={[
              styles.navSummary,
              { color: summaryColor ?? palette.inkMuted }
            ]}
          >
            {summary}
          </Text>
        ) : null}

        {showChevron ? (
          <ChevronRightIcon size={14} color={palette.inkMuted} />
        ) : null}
      </View>
    </Pressable>
  );
}

export interface SegmentedOption<T extends string> {
  id: T;
  label: string;
}

export function SettingsSegmentedControl<T extends string>({
  options,
  value,
  palette,
  onChange
}: {
  options: readonly SegmentedOption<T>[];
  value: T;
  palette: StudioPalette;
  onChange: (next: T) => void;
}) {
  return (
    <View
      style={[
        styles.segmentedTrack,
        {
          backgroundColor: palette.field,
          borderWidth: STUDIO_METRICS.hairlineWidth,
          borderColor: palette.hairline
        }
      ]}
    >
      {options.map((opt) => {
        const active = opt.id === value;
        return (
          <Pressable
            key={opt.id}
            onPress={() => onChange(opt.id)}
            style={({ pressed }) => [
              styles.segmentBtn,
              active && !palette.isDark ? STUDIO_METRICS.cardShadowLight : null,
              {
                backgroundColor: active
                  ? palette.elevated
                  : pressed
                    ? palette.pressed
                    : 'transparent',
                ...(active
                  ? {
                      borderWidth: STUDIO_METRICS.hairlineWidth,
                      borderColor: palette.hairline,
                      borderTopColor: palette.specularTopEdge
                    }
                  : {})
              }
            ]}
          >
            <Text
              numberOfLines={1}
              maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
              style={[
                styles.segmentLabel,
                {
                  color: active ? palette.inkPrimary : palette.inkSecondary,
                  fontWeight: active ? '600' : '500'
                }
              ]}
            >
              {opt.label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  sectionHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: STUDIO_SPACING.xs,
    marginBottom: STUDIO_SPACING.md
  },
  sectionHeaderText: {
    fontSize: 12.5,
    fontWeight: '600',
    letterSpacing: 0.2
  },
  groupOuter: {
    borderRadius: 16
  },
  groupSurface: {
    borderRadius: 16,
    borderWidth: 0,
    overflow: 'hidden'
  },
  navRow: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 50,
    paddingHorizontal: 16,
    paddingVertical: 12
  },
  navIconWrap: {
    minWidth: 28,
    height: 32,
    marginRight: 12,
    alignItems: 'center',
    justifyContent: 'center'
  },
  navMainCol: {
    flex: 1,
    minWidth: 0,
    gap: 2
  },
  navTitle: {
    fontSize: 15.5,
    fontWeight: '500'
  },
  navSubtitle: {
    fontSize: 12.5,
    lineHeight: 17
  },
  navRightRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginLeft: 12,
    gap: STUDIO_SPACING.sm,
    maxWidth: '52%'
  },
  navSummary: {
    fontSize: 14,
    flexShrink: 1
  },
  statusDot: {
    width: 6,
    height: 6,
    borderRadius: 3
  },
  microPill: {
    paddingHorizontal: STUDIO_SPACING.md,
    paddingVertical: 2,
    borderRadius: STUDIO_METRICS.radiusPill
  },
  microPillText: {
    fontSize: 11.5,
    fontWeight: '600'
  },
  segmentedTrack: {
    flexDirection: 'row',
    borderRadius: STUDIO_METRICS.radiusMd,
    padding: 3,
    gap: STUDIO_SPACING.xs
  },
  segmentBtn: {
    flex: 1,
    minHeight: STUDIO_METRICS.platformTouchTarget - STUDIO_SPACING.md,
    borderRadius: STUDIO_METRICS.radiusSm,
    paddingHorizontal: STUDIO_SPACING.md,
    alignItems: 'center',
    justifyContent: 'center'
  },
  segmentLabel: {
    fontSize: 13.5
  }
});
