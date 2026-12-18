import React from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { CameraView } from 'expo-camera';
import type { MobileStrings, ResolvedMobileLocale } from '../../i18n/mobile-i18n';
import {
  STUDIO_METRICS,
  STUDIO_SPACING,
  type StudioPalette
} from '../../theme/monochrome-studio';
import {
  openSystemAppSettings,
  readTextFromClipboard,
  triggerSelectionHaptic
} from '../../utils/native-bridge';
import {
  ChevronDownIcon,
  ChevronRightIcon,
  FlashlightIcon,
  QrCodeIcon
} from '../MobileIcons';

export interface QrPairingSectionProps {
  cameraGranted: boolean;
  cameraPermanentlyDenied: boolean;
  compactViewfinder: boolean;
  placeholderHeight: number;
  torchOn: boolean;
  showPasteBox: boolean;
  pasteLinkInput: string;
  busyQr: boolean;
  hapticsEnabled: boolean;
  palette: StudioPalette;
  t: MobileStrings;
  locale: ResolvedMobileLocale;
  onRequestCameraPermission: () => void;
  onToggleTorch: () => void;
  onTogglePasteBox: () => void;
  onChangePasteLink: (val: string) => void;
  onPairPayload: (rawQr: string) => void;
}

export function QrPairingSection({
  cameraGranted,
  cameraPermanentlyDenied,
  compactViewfinder,
  placeholderHeight,
  torchOn,
  showPasteBox,
  pasteLinkInput,
  busyQr,
  hapticsEnabled,
  palette,
  t,
  locale,
  onRequestCameraPermission,
  onToggleTorch,
  onTogglePasteBox,
  onChangePasteLink,
  onPairPayload
}: QrPairingSectionProps) {
  const canSubmitPaste = Boolean(pasteLinkInput.trim()) && !busyQr;

  return (
    <View style={styles.qrSectionBlock}>
      {cameraGranted ? (
        <View
          style={[
            styles.qrActiveViewfinder,
            compactViewfinder ? styles.qrActiveViewfinderCompact : null,
            {
              backgroundColor: palette.codeSurface,
              borderColor: palette.hairline
            }
          ]}
        >
          <CameraView
            style={StyleSheet.absoluteFill}
            facing="back"
            enableTorch={torchOn}
            barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
            onBarcodeScanned={(res) => {
              if (res.data) onPairPayload(res.data);
            }}
          />
          <View pointerEvents="none" style={[styles.cornerTL, { borderColor: '#FFFFFF' }]} />
          <View pointerEvents="none" style={[styles.cornerTR, { borderColor: '#FFFFFF' }]} />
          <View pointerEvents="none" style={[styles.cornerBL, { borderColor: '#FFFFFF' }]} />
          <View pointerEvents="none" style={[styles.cornerBR, { borderColor: '#FFFFFF' }]} />

          <Pressable
            onPress={() => {
              triggerSelectionHaptic(hapticsEnabled);
              onToggleTorch();
            }}
            accessibilityRole="button"
            accessibilityLabel={t.connectQrFlashlight}
            style={[
              styles.torchBtn,
              {
                backgroundColor: torchOn
                  ? 'rgba(255,255,255,0.92)'
                  : 'rgba(17,18,20,0.62)'
              }
            ]}
          >
            <FlashlightIcon size={18} color={torchOn ? '#111214' : '#FFFFFF'} />
          </Pressable>
        </View>
      ) : (
        <View
          style={[
            styles.qrPermissionPlaceholder,
            { height: placeholderHeight, backgroundColor: palette.field }
          ]}
        >
          <QrCodeIcon size={28} color={palette.inkMuted} />
          {cameraPermanentlyDenied ? (
            <>
              <Text
                maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                style={[styles.permissionStatusTitle, { color: palette.inkSecondary }]}
              >
                {locale === 'zh-CN' ? '相机权限未开启' : 'Camera access is turned off'}
              </Text>
              <Pressable
                onPress={() => {
                  triggerSelectionHaptic(hapticsEnabled);
                  void openSystemAppSettings();
                }}
                accessibilityRole="button"
                style={[
                  styles.permissionSingleBtn,
                  { backgroundColor: palette.elevated }
                ]}
              >
                <Text
                  maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                  style={[styles.permissionSingleBtnText, { color: palette.inkPrimary }]}
                >
                  {t.connectQrOpenCameraSettings}
                </Text>
              </Pressable>
            </>
          ) : (
            <Pressable
              onPress={() => {
                triggerSelectionHaptic(hapticsEnabled);
                onRequestCameraPermission();
              }}
              accessibilityRole="button"
              style={({ pressed }) => [
                styles.permissionSingleBtn,
                { backgroundColor: palette.ctaBg, opacity: pressed ? 0.85 : 1 }
              ]}
            >
              <Text
                maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                style={[styles.permissionSingleBtnText, { color: palette.ctaFg }]}
              >
                {t.connectQrEnableCameraCta}
              </Text>
            </Pressable>
          )}
        </View>
      )}

      <View style={styles.qrFooterMeta}>
        <Text
          numberOfLines={1}
          style={[styles.qrGuideText, { color: palette.inkSecondary }]}
        >
          {t.connectQrGuide}
        </Text>

        <Pressable
          onPress={() => {
            triggerSelectionHaptic(hapticsEnabled);
            onTogglePasteBox();
          }}
          hitSlop={6}
          accessibilityRole="button"
          style={({ pressed }) => [
            styles.pasteToggleRow,
            { opacity: pressed ? 0.72 : 1 }
          ]}
        >
          <Text
            maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
            style={[styles.pasteToggleLabel, { color: palette.inkSecondary }]}
          >
            {t.connectQrPasteToggle}
          </Text>
          {showPasteBox ? (
            <ChevronDownIcon size={13} color={palette.inkMuted} />
          ) : (
            <ChevronRightIcon size={13} color={palette.inkMuted} />
          )}
        </Pressable>
      </View>

      {showPasteBox ? (
        <View style={styles.inlineRow}>
          <View
            style={[
              styles.inputBar,
              styles.flexOne,
              { backgroundColor: palette.field }
            ]}
          >
            <TextInput
              value={pasteLinkInput}
              onChangeText={onChangePasteLink}
              placeholder={t.connectQrPastePlaceholder}
              placeholderTextColor={palette.inkMuted}
              autoCapitalize="none"
              autoCorrect={false}
              style={[styles.textInput, { color: palette.inkPrimary }]}
            />
            <Pressable
              onPress={async () => {
                triggerSelectionHaptic(hapticsEnabled);
                const clip = await readTextFromClipboard();
                if (clip.trim()) onChangePasteLink(clip.trim());
              }}
              hitSlop={6}
              style={[styles.smallChipBtn, { backgroundColor: palette.elevated }]}
            >
              <Text
                maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                style={[styles.smallChipText, { color: palette.inkPrimary }]}
              >
                {t.providerPasteKey}
              </Text>
            </Pressable>
          </View>

          <Pressable
            disabled={!canSubmitPaste}
            onPress={() => onPairPayload(pasteLinkInput)}
            style={[
              styles.inlineSubmitBtn,
              { backgroundColor: canSubmitPaste ? palette.ctaBg : palette.field }
            ]}
          >
            <Text
              maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
              style={[
                styles.inlineSubmitText,
                { color: canSubmitPaste ? palette.ctaFg : palette.inkMuted }
              ]}
            >
              {t.connectQrButton}
            </Text>
          </Pressable>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  qrSectionBlock: { gap: STUDIO_SPACING.md },
  qrActiveViewfinder: {
    width: '100%', maxWidth: 280, maxHeight: 280, aspectRatio: 1,
    alignSelf: 'center', borderRadius: 20, borderWidth: STUDIO_METRICS.hairlineWidth,
    overflow: 'hidden', alignItems: 'center', justifyContent: 'center'
  },
  qrActiveViewfinderCompact: { maxWidth: 256, maxHeight: 256 },
  qrPermissionPlaceholder: {
    width: '100%', borderRadius: 20, paddingHorizontal: STUDIO_SPACING.xl,
    alignItems: 'center', justifyContent: 'center', gap: STUDIO_SPACING.md
  },
  permissionStatusTitle: { fontSize: 14, fontWeight: '500', textAlign: 'center' },
  permissionSingleBtn: {
    minHeight: STUDIO_METRICS.platformTouchTarget,
    paddingHorizontal: STUDIO_SPACING.xl,
    borderRadius: STUDIO_METRICS.radiusMd,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: STUDIO_SPACING.xs
  },
  permissionSingleBtnText: { fontSize: 14, fontWeight: '600' },
  cornerTL: {
    position: 'absolute', top: STUDIO_SPACING.xl, left: STUDIO_SPACING.xl,
    width: 24, height: 24, borderTopWidth: 2.5, borderLeftWidth: 2.5, borderTopLeftRadius: 6
  },
  cornerTR: {
    position: 'absolute', top: STUDIO_SPACING.xl, right: STUDIO_SPACING.xl,
    width: 24, height: 24, borderTopWidth: 2.5, borderRightWidth: 2.5, borderTopRightRadius: 6
  },
  cornerBL: {
    position: 'absolute', bottom: STUDIO_SPACING.xl, left: STUDIO_SPACING.xl,
    width: 24, height: 24, borderBottomWidth: 2.5, borderLeftWidth: 2.5, borderBottomLeftRadius: 6
  },
  cornerBR: {
    position: 'absolute', bottom: STUDIO_SPACING.xl, right: STUDIO_SPACING.xl,
    width: 24, height: 24, borderBottomWidth: 2.5, borderRightWidth: 2.5, borderBottomRightRadius: 6
  },
  torchBtn: {
    position: 'absolute', right: STUDIO_SPACING.lg, bottom: STUDIO_SPACING.lg,
    width: STUDIO_METRICS.platformTouchTarget, height: STUDIO_METRICS.platformTouchTarget,
    borderRadius: 24, alignItems: 'center', justifyContent: 'center'
  },
  qrFooterMeta: { alignItems: 'center', gap: STUDIO_SPACING.xs },
  qrGuideText: { fontSize: 13, lineHeight: 19, textAlign: 'center' },
  pasteToggleRow: {
    flexDirection: 'row', alignItems: 'center',
    minHeight: STUDIO_METRICS.platformTouchTarget,
    paddingHorizontal: STUDIO_SPACING.md, gap: STUDIO_SPACING.xs
  },
  pasteToggleLabel: { fontSize: 13, fontWeight: '500' },
  inlineRow: { flexDirection: 'row', alignItems: 'center', gap: STUDIO_SPACING.md },
  flexOne: { flex: 1 },
  inputBar: {
    flexDirection: 'row', alignItems: 'center', minHeight: 48,
    borderRadius: STUDIO_METRICS.radiusMd, paddingLeft: STUDIO_SPACING.lg,
    paddingRight: STUDIO_SPACING.md, gap: STUDIO_SPACING.xs
  },
  textInput: { flex: 1, minHeight: 48, fontSize: 14 },
  smallChipBtn: {
    minHeight: 36, paddingHorizontal: STUDIO_SPACING.lg,
    borderRadius: STUDIO_METRICS.radiusSm, alignItems: 'center', justifyContent: 'center'
  },
  smallChipText: { fontSize: 12.5, fontWeight: '600' },
  inlineSubmitBtn: {
    minHeight: 48, paddingHorizontal: STUDIO_SPACING.xl,
    borderRadius: STUDIO_METRICS.radiusMd, alignItems: 'center', justifyContent: 'center'
  },
  inlineSubmitText: { fontSize: 14, fontWeight: '600' }
});
