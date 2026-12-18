import React from 'react';
import { Image, Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AndroidSafeModal } from '../../components/AndroidSafeModal';
import {
  CheckIcon,
  CloseIcon,
  CopyIcon,
  FileDocIcon,
  ShareIcon
} from '../../components/MobileIcons';
import type { ChatImageAttachment, MobileChatMessage } from '../../core';
import type { MobileStrings } from '../../i18n/mobile-i18n';
import {
  STUDIO_METRICS,
  STUDIO_SPACING,
  type StudioPalette
} from '../../theme/monochrome-studio';

export interface ChatAuxiliaryModalsProps {
  shareSheetMessage: MobileChatMessage | null;
  shareCopiedKind: 'plain' | 'markdown' | null;
  fullscreenImage: ChatImageAttachment | null;
  palette: StudioPalette;
  t: MobileStrings;
  onCloseShareSheet: () => void;
  onShareSheetAction: (action: 'plain' | 'markdown' | 'system') => void;
  onCloseFullscreenImage: () => void;
}

/**
 * Turn Share Action Sheet + Fullscreen Image Lightbox (`statusBarTranslucent={true}`,
 * strictly single-layer safe area via `useSafeAreaInsets` — never wrapped in `<SafeAreaView>`).
 */
export function ChatAuxiliaryModals({
  shareSheetMessage,
  shareCopiedKind,
  fullscreenImage,
  palette,
  t,
  onCloseShareSheet,
  onShareSheetAction,
  onCloseFullscreenImage
}: ChatAuxiliaryModalsProps) {
  const insets = useSafeAreaInsets();

  return (
    <>
      <AndroidSafeModal
        visible={shareSheetMessage !== null}
        transparent
        statusBarTranslucent={true}
        animationType="slide"
        onRequestClose={onCloseShareSheet}
      >
        <View style={styles.shareSheetModalRoot}>
          <Pressable
            style={[styles.shareSheetBackdrop, { backgroundColor: palette.scrim }]}
            onPress={onCloseShareSheet}
          />
          <View
            style={[
              styles.shareSheetSurface,
              {
                backgroundColor: palette.rail,
                borderTopColor: palette.hairline,
                paddingBottom: Math.max(20, insets.bottom + 12)
              }
            ]}
          >
            <View style={[styles.shareSheetGrabber, { backgroundColor: palette.hairlineStrong }]} />

            <View style={styles.shareSheetHeaderRow}>
              <Text
                maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                style={[styles.shareSheetTitle, { color: palette.inkPrimary }]}
              >
                {t.turnShare}
              </Text>
              <Pressable
                onPress={onCloseShareSheet}
                hitSlop={8}
                accessibilityRole="button"
                accessibilityLabel={t.close}
                style={styles.shareSheetCloseBtn}
              >
                <CloseIcon size={18} color={palette.inkSecondary} />
              </Pressable>
            </View>

            <View
              style={[
                styles.shareActionsGroup,
                { backgroundColor: palette.elevated, borderColor: palette.hairline }
              ]}
            >
              <Pressable
                onPress={() => onShareSheetAction('plain')}
                accessibilityRole="button"
                style={({ pressed }) => [
                  styles.shareActionRow,
                  pressed ? { backgroundColor: palette.pressed } : null
                ]}
              >
                {shareCopiedKind === 'plain' ? (
                  <CheckIcon size={17} color={palette.emerald} />
                ) : (
                  <CopyIcon size={17} color={palette.inkPrimary} />
                )}
                <Text
                  maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                  style={[
                    styles.shareActionLabel,
                    { color: shareCopiedKind === 'plain' ? palette.emerald : palette.inkPrimary }
                  ]}
                >
                  {shareCopiedKind === 'plain' ? t.copied : t.turnSharePlainText}
                </Text>
              </Pressable>

              <View style={[styles.cardHairline, { backgroundColor: palette.hairline }]} />

              <Pressable
                onPress={() => onShareSheetAction('markdown')}
                accessibilityRole="button"
                style={({ pressed }) => [
                  styles.shareActionRow,
                  pressed ? { backgroundColor: palette.pressed } : null
                ]}
              >
                {shareCopiedKind === 'markdown' ? (
                  <CheckIcon size={17} color={palette.emerald} />
                ) : (
                  <FileDocIcon size={17} color={palette.inkPrimary} />
                )}
                <Text
                  maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                  style={[
                    styles.shareActionLabel,
                    { color: shareCopiedKind === 'markdown' ? palette.emerald : palette.inkPrimary }
                  ]}
                >
                  {shareCopiedKind === 'markdown' ? t.copied : t.turnCopyMarkdown}
                </Text>
              </Pressable>

              <View style={[styles.cardHairline, { backgroundColor: palette.hairline }]} />

              <Pressable
                onPress={() => onShareSheetAction('system')}
                accessibilityRole="button"
                style={({ pressed }) => [
                  styles.shareActionRow,
                  pressed ? { backgroundColor: palette.pressed } : null
                ]}
              >
                <ShareIcon size={17} color={palette.inkPrimary} />
                <Text
                  maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                  style={[styles.shareActionLabel, { color: palette.inkPrimary }]}
                >
                  {t.turnExportImageCard}
                </Text>
              </Pressable>
            </View>
          </View>
        </View>
      </AndroidSafeModal>

      <AndroidSafeModal
        visible={fullscreenImage !== null}
        transparent
        statusBarTranslucent={true}
        animationType="fade"
        onRequestClose={onCloseFullscreenImage}
      >
        <View style={styles.lightboxBackdrop}>
          <Pressable
            onPress={onCloseFullscreenImage}
            hitSlop={10}
            accessibilityRole="button"
            accessibilityLabel={t.close}
            style={[
              styles.lightboxCloseBtn,
              { marginTop: Math.max(STUDIO_SPACING.lg, insets.top + STUDIO_SPACING.sm) }
            ]}
          >
            <CloseIcon size={22} color="#FFFFFF" />
          </Pressable>
          {fullscreenImage ? (
            <Pressable
              onPress={onCloseFullscreenImage}
              style={[
                styles.lightboxBody,
                { paddingBottom: Math.max(STUDIO_SPACING.xl, insets.bottom) }
              ]}
            >
              <Image
                source={{ uri: `data:${fullscreenImage.mimeType};base64,${fullscreenImage.dataBase64}` }}
                style={styles.lightboxImage}
                resizeMode="contain"
              />
            </Pressable>
          ) : null}
        </View>
      </AndroidSafeModal>
    </>
  );
}

const styles = StyleSheet.create({
  shareSheetModalRoot: { flex: 1, justifyContent: 'flex-end' },
  shareSheetBackdrop: { ...StyleSheet.absoluteFillObject },
  shareSheetSurface: {
    borderTopLeftRadius: STUDIO_METRICS.radiusLg,
    borderTopRightRadius: STUDIO_METRICS.radiusLg,
    borderTopWidth: STUDIO_METRICS.hairlineWidth,
    paddingHorizontal: STUDIO_SPACING.xl,
    paddingTop: STUDIO_SPACING.md
  },
  shareSheetGrabber: {
    alignSelf: 'center',
    width: 36,
    height: 4,
    borderRadius: 2,
    marginBottom: STUDIO_SPACING.md
  },
  shareSheetHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: STUDIO_SPACING.lg
  },
  shareSheetTitle: { fontSize: 16, fontWeight: '600' },
  shareSheetCloseBtn: {
    width: STUDIO_METRICS.minTouchTarget,
    height: STUDIO_METRICS.minTouchTarget,
    alignItems: 'center',
    justifyContent: 'center'
  },
  shareActionsGroup: {
    borderRadius: STUDIO_METRICS.radiusMd,
    borderWidth: STUDIO_METRICS.hairlineWidth,
    overflow: 'hidden'
  },
  shareActionRow: {
    minHeight: 50,
    paddingHorizontal: STUDIO_SPACING.xl,
    flexDirection: 'row',
    alignItems: 'center',
    gap: STUDIO_SPACING.lg
  },
  shareActionLabel: { fontSize: 15, fontWeight: '500' },
  cardHairline: { height: STUDIO_METRICS.hairlineWidth },
  lightboxBackdrop: { flex: 1, backgroundColor: 'rgba(0, 0, 0, 0.94)' },
  lightboxCloseBtn: {
    alignSelf: 'flex-end',
    marginRight: STUDIO_SPACING.lg,
    width: 44,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center'
  },
  lightboxBody: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: STUDIO_SPACING.xl
  },
  lightboxImage: { width: '100%', height: '100%' }
});
