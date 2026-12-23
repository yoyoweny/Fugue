import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { MobileStrings, ResolvedMobileLocale } from '../i18n/mobile-i18n';
import {
  STUDIO_METRICS,
  STUDIO_SPACING,
  type StudioPalette
} from '../theme/monochrome-studio';
import { triggerSelectionHaptic } from '../utils/native-bridge';
import { AdaptiveSheetModal, useIsCenteredDialog } from './AdaptiveSheetModal';
import { HoverablePressable } from './HoverablePressable';
import {
  ChevronRightIcon,
  CloseIcon,
  LaptopHostIcon,
  SparkleEngineIcon,
  UserCircleIcon
} from './MobileIcons';

export interface AdaptiveStartSetupSheetProps {
  visible: boolean;
  palette: StudioPalette;
  t: MobileStrings;
  locale: ResolvedMobileLocale;
  hapticsEnabled: boolean;
  onClose: () => void;
  onConnectComputer: () => void;
  onAddModel: () => void;
  onSignInSync: () => void;
}

function SetupInnerContent({
  palette,
  t,
  locale,
  hapticsEnabled,
  onClose,
  onConnectComputer,
  onAddModel,
  onSignInSync
}: Omit<AdaptiveStartSetupSheetProps, 'visible'>) {
  const insets = useSafeAreaInsets();
  const isCentered = useIsCenteredDialog();

  return (
    <View
      style={[
        styles.sheetBody,
        {
          paddingBottom: isCentered
            ? STUDIO_SPACING.xl
            : Math.max(STUDIO_SPACING.xl, insets.bottom + STUDIO_SPACING.md)
        }
      ]}
    >
      <View style={styles.headerRow}>
        <Text
          maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
          style={[styles.title, { color: palette.inkPrimary }]}
        >
          {locale === 'zh-CN' ? '开始前先配置' : 'Start chatting'}
        </Text>
        <HoverablePressable
          onPress={onClose}
          hitSlop={8}
          hoverColor={palette.pressed}
          pressedColor={palette.pressed}
          accessibilityRole="button"
          accessibilityLabel={t.close}
          style={styles.closeBtn}
        >
          <CloseIcon size={18} color={palette.inkSecondary} />
        </HoverablePressable>
      </View>

      <View style={styles.actionsList}>
        <HoverablePressable
          onPress={() => {
            triggerSelectionHaptic(hapticsEnabled);
            onClose();
            onConnectComputer();
          }}
          hoverColor={palette.field}
          pressedColor={palette.field}
          accessibilityRole="button"
          style={[styles.actionRow, { backgroundColor: palette.elevated }]}
        >
          <LaptopHostIcon size={18} color={palette.inkPrimary} />
          <Text
            maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
            style={[styles.actionLabel, { color: palette.inkPrimary }]}
          >
            {t.emptyQuickConnectComputer}
          </Text>
          <ChevronRightIcon size={15} color={palette.inkMuted} />
        </HoverablePressable>

        <HoverablePressable
          onPress={() => {
            triggerSelectionHaptic(hapticsEnabled);
            onClose();
            onAddModel();
          }}
          hoverColor={palette.field}
          pressedColor={palette.field}
          accessibilityRole="button"
          style={[styles.actionRow, { backgroundColor: palette.elevated }]}
        >
          <SparkleEngineIcon size={18} color={palette.inkPrimary} />
          <Text
            maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
            style={[styles.actionLabel, { color: palette.inkPrimary }]}
          >
            {t.emptyQuickAddModel}
          </Text>
          <ChevronRightIcon size={15} color={palette.inkMuted} />
        </HoverablePressable>

        <HoverablePressable
          onPress={() => {
            triggerSelectionHaptic(hapticsEnabled);
            onClose();
            onSignInSync();
          }}
          hoverColor={palette.field}
          pressedColor={palette.field}
          accessibilityRole="button"
          style={[styles.actionRow, { backgroundColor: palette.elevated }]}
        >
          <UserCircleIcon size={18} color={palette.inkPrimary} />
          <Text
            maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
            style={[styles.actionLabel, { color: palette.inkPrimary }]}
          >
            {t.emptyQuickSignInSync}
          </Text>
          <ChevronRightIcon size={15} color={palette.inkMuted} />
        </HoverablePressable>
      </View>
    </View>
  );
}

export function AdaptiveStartSetupSheet({
  visible,
  palette,
  ...rest
}: AdaptiveStartSetupSheetProps) {
  return (
    <AdaptiveSheetModal
      visible={visible}
      onClose={rest.onClose}
      palette={palette}
      dialogKind="setup"
      keyboardAvoiding={false}
    >
      <SetupInnerContent palette={palette} {...rest} />
    </AdaptiveSheetModal>
  );
}

const styles = StyleSheet.create({
  sheetBody: {
    paddingHorizontal: STUDIO_SPACING.xl,
    paddingTop: STUDIO_SPACING.md,
    gap: STUDIO_SPACING.md
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingBottom: STUDIO_SPACING.xs
  },
  title: { fontSize: 17, fontWeight: '600' },
  closeBtn: {
    width: STUDIO_METRICS.minTouchTarget,
    height: STUDIO_METRICS.minTouchTarget,
    borderRadius: STUDIO_METRICS.minTouchTarget / 2,
    alignItems: 'center',
    justifyContent: 'center'
  },
  actionsList: { gap: STUDIO_SPACING.sm },
  actionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 50,
    paddingHorizontal: STUDIO_SPACING.lg,
    borderRadius: STUDIO_METRICS.radiusMd,
    gap: STUDIO_SPACING.lg
  },
  actionLabel: { flex: 1, fontSize: 15, fontWeight: '600' }
});
