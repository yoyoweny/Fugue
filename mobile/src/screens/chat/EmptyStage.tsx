import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import {
  FugueMark,
  LaptopHostIcon,
  PlatformDeviceIcon,
  SparkleEngineIcon
} from '../../components/MobileIcons';
import type { MobileStrings } from '../../i18n/mobile-i18n';
import {
  STUDIO_METRICS,
  STUDIO_SPACING,
  type StudioPalette
} from '../../theme/monochrome-studio';
import { triggerSelectionHaptic } from '../../utils/native-bridge';
import type { OnlineHostQuickSummary } from './chat-helpers';

export interface EmptyStageProps {
  palette: StudioPalette;
  t: MobileStrings;
  hapticsEnabled: boolean;
  isPocket: boolean;
  isUnconfiguredEmpty: boolean;
  hostDisplayName: string;
  activeProjectName?: string;
  onlineHosts: readonly OnlineHostQuickSummary[];
  onConnectComputer: () => void;
  onAddModel: () => void;
  onSelectOnlineHost: (deviceId: string) => void;
  errorNode?: React.ReactNode;
}

/**
 * Calm zero-wall Empty Stage (`mobile-v1-spec.zh-CN.md` §1 & §2):
 * - Centered `32pt FugueMark` + `有什么可以帮你？` / connected computer status;
 * - When unconfigured (`isUnconfiguredEmpty`), renders at most 2 horizontal `40pt` action
 *   capsules (`连接电脑` / `添加模型`), with hitSlop fulfilling >= 48dp touch area;
 * - Zero welcome wall, zero bare sign-in banner, zero custom-server / LAN jargon.
 */
export function EmptyStage({
  palette,
  t,
  hapticsEnabled,
  isPocket,
  isUnconfiguredEmpty,
  hostDisplayName,
  activeProjectName,
  onlineHosts,
  onConnectComputer,
  onAddModel,
  onSelectOnlineHost,
  errorNode
}: EmptyStageProps) {
  const firstOnlineHost = onlineHosts[0];

  const headline = isPocket ? t.emptyChatGreeting : t.emptyHostTitle(hostDisplayName);

  const subtitle = !isPocket
    ? activeProjectName
      ? `${activeProjectName} · ${t.emptyHostSub}`
      : t.emptyHostSub
    : firstOnlineHost
      ? t.stageOnlinePcSubtitle(firstOnlineHost.name)
      : isUnconfiguredEmpty
        ? t.quickKeyBannerTitle
        : t.emptyPocketSub;

  return (
    <View style={styles.outer}>
      <View style={styles.identityCenter}>
        <View style={styles.markWrap}>
          <FugueMark size={32} color={palette.inkPrimary} />
        </View>

        <Text
          numberOfLines={1}
          maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
          style={[styles.greetingText, { color: palette.inkPrimary }]}
        >
          {headline}
        </Text>

        { isPocket && firstOnlineHost ? (
          <Pressable
            onPress={() => {
              triggerSelectionHaptic(hapticsEnabled);
              onSelectOnlineHost(firstOnlineHost.deviceId);
            }}
            hitSlop={8}
            accessibilityRole="button"
            style={styles.onlineHostStatusRow}
          >
            <View
              style={[
                styles.onlineStatusDot,
                {
                  backgroundColor:
                    firstOnlineHost.pendingApprovals > 0 ? palette.amber : palette.emerald
                }
              ]}
            />
            <PlatformDeviceIcon
              platform={firstOnlineHost.platform}
              size={14}
              color={palette.inkSecondary}
            />
            <Text
              numberOfLines={1}
              maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
              style={[styles.onlineHostText, { color: palette.inkSecondary }]}
            >
              {subtitle}
            </Text>
          </Pressable>
        ) : (
          <Text
            numberOfLines={2}
            maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
            style={[styles.subtitleText, { color: palette.inkSecondary }]}
          >
            {subtitle}
          </Text>
        )}

        {isUnconfiguredEmpty ? (
          <View style={styles.unconfiguredPillsRow}>
            <Pressable
              onPress={() => {
                triggerSelectionHaptic(hapticsEnabled);
                onConnectComputer();
              }}
              hitSlop={6}
              accessibilityRole="button"
              style={({ pressed }) => [
                styles.actionCapsule,
                {
                  backgroundColor: pressed ? palette.field : palette.elevated,
                  borderColor: palette.hairline
                }
              ]}
            >
              <LaptopHostIcon size={15} color={palette.inkPrimary} />
              <Text
                numberOfLines={1}
                maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                style={[styles.actionCapsuleText, { color: palette.inkPrimary }]}
              >
                {t.emptyQuickConnectComputer}
              </Text>
            </Pressable>

            <Pressable
              onPress={() => {
                triggerSelectionHaptic(hapticsEnabled);
                onAddModel();
              }}
              hitSlop={6}
              accessibilityRole="button"
              style={({ pressed }) => [
                styles.actionCapsule,
                {
                  backgroundColor: pressed ? palette.field : palette.elevated,
                  borderColor: palette.hairline
                }
              ]}
            >
              <SparkleEngineIcon size={15} color={palette.inkPrimary} />
              <Text
                numberOfLines={1}
                maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                style={[styles.actionCapsuleText, { color: palette.inkPrimary }]}
              >
                {t.emptyQuickAddModel}
              </Text>
            </Pressable>
          </View>
        ) : null}

        {errorNode ? <View style={styles.errorWrap}>{errorNode}</View> : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  outer: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: STUDIO_SPACING.xl,
    paddingVertical: STUDIO_SPACING.xl
  },
  identityCenter: {
    width: '100%',
    maxWidth: 440,
    alignItems: 'center',
    justifyContent: 'center'
  },
  markWrap: {
    width: 48,
    height: 48,
    alignItems: 'center',
    justifyContent: 'center'
  },
  greetingText: {
    marginTop: STUDIO_SPACING.md,
    fontSize: 22,
    fontWeight: '600',
    letterSpacing: -0.4,
    textAlign: 'center'
  },
  subtitleText: {
    marginTop: STUDIO_SPACING.sm,
    fontSize: 13.5,
    lineHeight: 20,
    maxWidth: 300,
    textAlign: 'center'
  },
  onlineHostStatusRow: {
    marginTop: STUDIO_SPACING.sm,
    minHeight: 32,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: STUDIO_SPACING.sm,
    paddingHorizontal: STUDIO_SPACING.md
  },
  onlineStatusDot: {
    width: 7,
    height: 7,
    borderRadius: 3.5
  },
  onlineHostText: {
    fontSize: 13.5,
    lineHeight: 19,
    flexShrink: 1
  },
  unconfiguredPillsRow: {
    marginTop: STUDIO_SPACING.xxl,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: STUDIO_SPACING.lg
  },
  actionCapsule: {
    height: 40,
    paddingHorizontal: STUDIO_SPACING.xl,
    borderRadius: STUDIO_METRICS.radiusPill,
    borderWidth: STUDIO_METRICS.hairlineWidth,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: STUDIO_SPACING.sm
  },
  actionCapsuleText: {
    fontSize: 13.5,
    fontWeight: '500'
  },
  errorWrap: {
    marginTop: STUDIO_SPACING.xxl,
    width: '100%'
  }
});
