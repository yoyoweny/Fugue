import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Keyboard,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View
} from 'react-native';
import { CameraView, useCameraPermissions } from 'expo-camera';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { MobileStore, MobileStoreSnapshot } from '../core';
import {
  formatLocalizedErrorMessage,
  resolveMobileStrings,
  type MobileStrings,
  type ResolvedMobileLocale
} from '../i18n/mobile-i18n';
import {
  STUDIO_METRICS,
  STUDIO_SPACING,
  type StudioPalette
} from '../theme/monochrome-studio';
import {
  openSystemAppSettings,
  readTextFromClipboard,
  triggerLightImpactHaptic,
  triggerSelectionHaptic,
  triggerSuccessHaptic,
  triggerWarningHaptic
} from '../utils/native-bridge';
import {
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CloseIcon,
  FlashlightIcon,
  PlatformDeviceIcon,
  QrCodeIcon,
  UserCircleIcon
} from './MobileIcons';

export type ConnectHostTabId = 'qr' | 'lan' | 'cloud';

export interface ConnectHostSheetProps {
  visible: boolean;
  initialTab?: ConnectHostTabId;
  store: MobileStore;
  snapshot: MobileStoreSnapshot;
  palette: StudioPalette;
  t: MobileStrings;
  locale?: ResolvedMobileLocale;
  onClose: () => void;
  onOpenAccountSignIn?: () => void;
}

export function ConnectHostSheet({
  visible,
  store,
  snapshot,
  palette,
  t,
  locale,
  onClose,
  onOpenAccountSignIn
}: ConnectHostSheetProps) {
  const insets = useSafeAreaInsets();
  const effectiveLocale: ResolvedMobileLocale =
    locale ?? resolveMobileStrings(snapshot.localePreference).locale;
  const [cameraPermission, requestCameraPermission] = useCameraPermissions();

  // QR Scanner & Paste Pairing Link state (zero mount-time permission prompts)
  const [torchOn, setTorchOn] = useState(false);
  const [showPasteBox, setShowPasteBox] = useState(false);
  const [pasteLinkInput, setPasteLinkInput] = useState('');
  const [busyQr, setBusyQr] = useState(false);
  const [errorNote, setErrorNote] = useState<string | null>(null);
  const [keyboardVisible, setKeyboardVisible] = useState(false);
  const scanLockRef = useRef(false);

  useEffect(() => {
    if (visible) {
      setErrorNote(null);
      setTorchOn(false);
      scanLockRef.current = false;
    } else {
      setKeyboardVisible(false);
    }
  }, [visible]);

  useEffect(() => {
    if (!visible) {
      setKeyboardVisible(false);
      return;
    }
    const showEvent = Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow';
    const hideEvent = Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide';
    const showSub = Keyboard.addListener(showEvent, () => {
      setKeyboardVisible(true);
    });
    const hideSub = Keyboard.addListener(hideEvent, () => {
      setKeyboardVisible(false);
    });
    return () => {
      showSub.remove();
      hideSub.remove();
    };
  }, [visible]);

  const orderedSyncedHosts = useMemo(
    () =>
      [...snapshot.hostDevices].sort(
        (a, b) => Number(b.online) - Number(a.online)
      ),
    [snapshot.hostDevices]
  );

  const handlePairQrPayload = async (rawQr: string) => {
    const trimmed = rawQr.trim();
    if (!trimmed || scanLockRef.current) return;
    scanLockRef.current = true;
    setErrorNote(null);
    setBusyQr(true);

    try {
      await store.pairWithDesktopQr(trimmed);
      triggerSuccessHaptic(snapshot.hapticsEnabled);
      setPasteLinkInput('');
      onClose();
    } catch (err) {
      triggerWarningHaptic(snapshot.hapticsEnabled);
      setErrorNote(formatLocalizedErrorMessage(err, effectiveLocale));
      setTimeout(() => {
        scanLockRef.current = false;
      }, 1_200);
    } finally {
      setBusyQr(false);
    }
  };

  const isSignedIn = Boolean(snapshot.authSession);
  const cameraGranted = Boolean(cameraPermission?.granted);
  const cameraPermanentlyDenied = Boolean(
    cameraPermission && !cameraPermission.granted && cameraPermission.canAskAgain === false
  );
  const canSubmitPaste = Boolean(pasteLinkInput.trim()) && !busyQr;

  const renderQrScannerAndPasteSection = (placeholderHeight: number) => (
    <View style={styles.qrSectionBlock}>
      {cameraGranted ? (
        <View
          style={[
            styles.qrActiveViewfinder,
            isSignedIn ? styles.qrActiveViewfinderCompact : null,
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
              if (res.data) {
                void handlePairQrPayload(res.data);
              }
            }}
          />
          <View
            pointerEvents="none"
            style={[styles.cornerTL, { borderColor: '#FFFFFF' }]}
          />
          <View
            pointerEvents="none"
            style={[styles.cornerTR, { borderColor: '#FFFFFF' }]}
          />
          <View
            pointerEvents="none"
            style={[styles.cornerBL, { borderColor: '#FFFFFF' }]}
          />
          <View
            pointerEvents="none"
            style={[styles.cornerBR, { borderColor: '#FFFFFF' }]}
          />

          <Pressable
            onPress={() => {
              triggerSelectionHaptic(snapshot.hapticsEnabled);
              setTorchOn((v) => !v);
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
            <FlashlightIcon
              size={18}
              color={torchOn ? '#111214' : '#FFFFFF'}
            />
          </Pressable>
        </View>
      ) : (
        <View
          style={[
            styles.qrPermissionPlaceholder,
            {
              height: placeholderHeight,
              backgroundColor: palette.field
            }
          ]}
        >
          <QrCodeIcon size={28} color={palette.inkMuted} />
          {cameraPermanentlyDenied ? (
            <>
              <Text
                maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                style={[
                  styles.permissionStatusTitle,
                  { color: palette.inkSecondary }
                ]}
              >
                {effectiveLocale === 'zh-CN'
                  ? '相机权限未开启'
                  : 'Camera access is turned off'}
              </Text>
              <Pressable
                onPress={() => {
                  triggerSelectionHaptic(snapshot.hapticsEnabled);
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
                  style={[
                    styles.permissionSingleBtnText,
                    { color: palette.inkPrimary }
                  ]}
                >
                  {t.connectQrOpenCameraSettings}
                </Text>
              </Pressable>
            </>
          ) : (
            <Pressable
              onPress={() => {
                triggerSelectionHaptic(snapshot.hapticsEnabled);
                void requestCameraPermission();
              }}
              accessibilityRole="button"
              style={({ pressed }) => [
                styles.permissionSingleBtn,
                {
                  backgroundColor: palette.ctaBg,
                  opacity: pressed ? 0.85 : 1
                }
              ]}
            >
              <Text
                maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                style={[
                  styles.permissionSingleBtnText,
                  { color: palette.ctaFg }
                ]}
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
            triggerSelectionHaptic(snapshot.hapticsEnabled);
            setShowPasteBox((v) => !v);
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
              onChangeText={setPasteLinkInput}
              placeholder={t.connectQrPastePlaceholder}
              placeholderTextColor={palette.inkMuted}
              autoCapitalize="none"
              autoCorrect={false}
              style={[styles.textInput, { color: palette.inkPrimary }]}
            />
            <Pressable
              onPress={async () => {
                triggerSelectionHaptic(snapshot.hapticsEnabled);
                const clip = await readTextFromClipboard();
                if (clip.trim()) setPasteLinkInput(clip.trim());
              }}
              style={[
                styles.smallChipBtn,
                { backgroundColor: palette.elevated }
              ]}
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
            onPress={() => void handlePairQrPayload(pasteLinkInput)}
            style={[
              styles.inlineSubmitBtn,
              {
                backgroundColor: canSubmitPaste ? palette.ctaBg : palette.field
              }
            ]}
          >
            <Text
              maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
              style={[
                styles.inlineSubmitText,
                {
                  color: canSubmitPaste ? palette.ctaFg : palette.inkMuted
                }
              ]}
            >
              {t.connectQrButton}
            </Text>
          </Pressable>
        </View>
      ) : null}
    </View>
  );

  return (
    <Modal
      visible={visible}
      transparent
      statusBarTranslucent={true}
      animationType="slide"
      onRequestClose={onClose}
    >
      <KeyboardAvoidingView style={styles.modalRoot} behavior="padding">
        <Pressable
          style={[styles.scrim, { backgroundColor: palette.scrim }]}
          onPress={onClose}
        />

        <View
          style={[
            styles.sheet,
            {
              backgroundColor: palette.canvas,
              borderTopColor: palette.hairline,
              paddingBottom: keyboardVisible
                ? STUDIO_SPACING.lg
                : Math.max(STUDIO_SPACING.xl, insets.bottom + STUDIO_SPACING.md)
            }
          ]}
        >
          <View style={styles.handleRow}>
            <View
              style={[styles.dragHandle, { backgroundColor: palette.hairlineStrong }]}
            />
          </View>

          <View style={styles.headerRow}>
            <Text
              maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
              style={[styles.sheetTitle, { color: palette.inkPrimary }]}
            >
              {t.connectHostSheetTitle}
            </Text>
            <Pressable
              onPress={onClose}
              hitSlop={6}
              accessibilityRole="button"
              accessibilityLabel={t.close}
              style={styles.closeBtn}
            >
              <CloseIcon size={18} color={palette.inkSecondary} />
            </Pressable>
          </View>

          <ScrollView
            style={styles.scroll}
            contentContainerStyle={styles.scrollContent}
            keyboardShouldPersistTaps="handled"
            showsVerticalScrollIndicator={false}
          >
            {errorNote ? (
              <View style={[styles.feedbackBanner, { backgroundColor: palette.roseSoft }]}>
                <Text style={[styles.feedbackText, { color: palette.rose }]}>
                  {errorNote}
                </Text>
              </View>
            ) : null}

            {!isSignedIn ? (
              /* Case A — Signed Out: Single-page QR Pairing + Sign in with Account CTA (Spec §4.2) */
              <View style={styles.contentStack}>
                {renderQrScannerAndPasteSection(220)}

                <View
                  style={[styles.hairline, { backgroundColor: palette.hairline }]}
                />

                <Pressable
                  onPress={() => {
                    triggerSelectionHaptic(snapshot.hapticsEnabled);
                    onClose();
                    onOpenAccountSignIn?.();
                  }}
                  accessibilityRole="button"
                  style={({ pressed }) => [
                    styles.accountSignInBtn,
                    {
                      backgroundColor: palette.ctaBg,
                      opacity: pressed ? 0.86 : 1
                    }
                  ]}
                >
                  <UserCircleIcon size={18} color={palette.ctaFg} />
                  <Text
                    maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                    style={[
                      styles.accountSignInBtnText,
                      { color: palette.ctaFg }
                    ]}
                  >
                    {t.connectSignInWithAccountCta}
                  </Text>
                </Pressable>
              </View>
            ) : (
              /* Case B — Signed In: Synced Computers + Reassuring Auto-Sync Hint + Compact QR */
              <View style={styles.contentStack}>
                {orderedSyncedHosts.length > 0 ? (
                  <View style={styles.syncedGroupBlock}>
                    <Text
                      maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                      style={[styles.sectionCaption, { color: palette.inkMuted }]}
                    >
                      {t.connectSyncedComputersSection}
                    </Text>

                    <View
                      style={[
                        styles.syncedListSurface,
                        { backgroundColor: palette.elevated }
                      ]}
                    >
                      {orderedSyncedHosts.map((host, idx) => {
                        const isSelected =
                          snapshot.selectedNodeId === host.deviceId;
                        return (
                          <View key={host.deviceId}>
                            {idx > 0 ? (
                              <View
                                style={[
                                  styles.rowInsetDivider,
                                  { backgroundColor: palette.hairline }
                                ]}
                              />
                            ) : null}
                            <Pressable
                              onPress={() => {
                                triggerLightImpactHaptic(snapshot.hapticsEnabled);
                                void store.selectNode(host.deviceId);
                                onClose();
                              }}
                              accessibilityRole="button"
                              style={({ pressed }) => [
                                styles.syncedHostRow,
                                {
                                  backgroundColor: pressed
                                    ? palette.field
                                    : 'transparent'
                                }
                              ]}
                            >
                              <PlatformDeviceIcon
                                platform={host.platform}
                                size={18}
                                color={
                                  host.online
                                    ? palette.inkPrimary
                                    : palette.inkSecondary
                                }
                              />
                              <Text
                                numberOfLines={1}
                                style={[
                                  styles.syncedHostName,
                                  {
                                    color: host.online
                                      ? palette.inkPrimary
                                      : palette.inkSecondary
                                  }
                                ]}
                              >
                                {host.name}
                              </Text>

                              <View style={styles.syncedStatusWrap}>
                                <View
                                  style={[
                                    styles.statusDot,
                                    {
                                      backgroundColor: host.online
                                        ? palette.emerald
                                        : palette.inkMuted
                                    }
                                  ]}
                                />
                                <Text
                                  maxFontSizeMultiplier={
                                    STUDIO_METRICS.maxChromeFontMultiplier
                                  }
                                  style={[
                                    styles.syncedStatusLabel,
                                    {
                                      color: host.online
                                        ? palette.emerald
                                        : palette.inkMuted
                                    }
                                  ]}
                                >
                                  {host.online ? t.hostOnline : t.hostOffline}
                                </Text>
                              </View>

                              {isSelected ? (
                                <CheckIcon size={16} color={palette.emerald} />
                              ) : null}
                            </Pressable>
                          </View>
                        );
                      })}
                    </View>
                  </View>
                ) : null}

                <Text
                  style={[
                    styles.signedInAutoSyncHint,
                    { color: palette.inkSecondary }
                  ]}
                >
                  {t.connectSignedInAutoSyncHint}
                </Text>

                <View
                  style={[styles.hairline, { backgroundColor: palette.hairline }]}
                />

                {renderQrScannerAndPasteSection(208)}
              </View>
            )}
          </ScrollView>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  modalRoot: {
    flex: 1,
    justifyContent: 'flex-end'
  },
  scrim: {
    ...StyleSheet.absoluteFillObject
  },
  sheet: {
    maxHeight: '86%',
    borderTopLeftRadius: STUDIO_METRICS.sheetRadius,
    borderTopRightRadius: STUDIO_METRICS.sheetRadius,
    borderTopWidth: STUDIO_METRICS.hairlineWidth,
    paddingTop: STUDIO_SPACING.md
  },
  handleRow: {
    alignItems: 'center',
    paddingVertical: STUDIO_SPACING.xs
  },
  dragHandle: {
    width: 36,
    height: 4,
    borderRadius: 2
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: STUDIO_SPACING.xl,
    paddingBottom: STUDIO_SPACING.md
  },
  sheetTitle: {
    fontSize: 17,
    fontWeight: '600'
  },
  closeBtn: {
    width: STUDIO_METRICS.minTouchTarget,
    height: STUDIO_METRICS.minTouchTarget,
    alignItems: 'center',
    justifyContent: 'center'
  },
  scroll: {
    flexShrink: 1
  },
  scrollContent: {
    paddingHorizontal: STUDIO_SPACING.xl,
    paddingBottom: STUDIO_SPACING.lg,
    gap: STUDIO_SPACING.lg
  },
  feedbackBanner: {
    paddingHorizontal: STUDIO_SPACING.lg,
    paddingVertical: STUDIO_SPACING.md,
    borderRadius: STUDIO_METRICS.radiusSm
  },
  feedbackText: {
    fontSize: 13,
    lineHeight: 18,
    fontWeight: '500'
  },
  contentStack: {
    gap: STUDIO_SPACING.lg
  },
  qrSectionBlock: {
    gap: STUDIO_SPACING.md
  },
  qrActiveViewfinder: {
    width: '100%',
    maxWidth: 280,
    maxHeight: 280,
    aspectRatio: 1,
    alignSelf: 'center',
    borderRadius: 20,
    borderWidth: STUDIO_METRICS.hairlineWidth,
    overflow: 'hidden',
    alignItems: 'center',
    justifyContent: 'center'
  },
  qrActiveViewfinderCompact: {
    maxWidth: 256,
    maxHeight: 256
  },
  qrPermissionPlaceholder: {
    width: '100%',
    borderRadius: 20,
    paddingHorizontal: STUDIO_SPACING.xl,
    alignItems: 'center',
    justifyContent: 'center',
    gap: STUDIO_SPACING.md
  },
  permissionStatusTitle: {
    fontSize: 14,
    fontWeight: '500',
    textAlign: 'center'
  },
  permissionSingleBtn: {
    minHeight: 44,
    paddingHorizontal: STUDIO_SPACING.xl,
    borderRadius: STUDIO_METRICS.radiusMd,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: STUDIO_SPACING.xs
  },
  permissionSingleBtnText: {
    fontSize: 14,
    fontWeight: '600'
  },
  cornerTL: {
    position: 'absolute',
    top: STUDIO_SPACING.xl,
    left: STUDIO_SPACING.xl,
    width: 24,
    height: 24,
    borderTopWidth: 2.5,
    borderLeftWidth: 2.5,
    borderTopLeftRadius: 6
  },
  cornerTR: {
    position: 'absolute',
    top: STUDIO_SPACING.xl,
    right: STUDIO_SPACING.xl,
    width: 24,
    height: 24,
    borderTopWidth: 2.5,
    borderRightWidth: 2.5,
    borderTopRightRadius: 6
  },
  cornerBL: {
    position: 'absolute',
    bottom: STUDIO_SPACING.xl,
    left: STUDIO_SPACING.xl,
    width: 24,
    height: 24,
    borderBottomWidth: 2.5,
    borderLeftWidth: 2.5,
    borderBottomLeftRadius: 6
  },
  cornerBR: {
    position: 'absolute',
    bottom: STUDIO_SPACING.xl,
    right: STUDIO_SPACING.xl,
    width: 24,
    height: 24,
    borderBottomWidth: 2.5,
    borderRightWidth: 2.5,
    borderBottomRightRadius: 6
  },
  torchBtn: {
    position: 'absolute',
    right: STUDIO_SPACING.lg,
    bottom: STUDIO_SPACING.lg,
    width: STUDIO_METRICS.minTouchTarget,
    height: STUDIO_METRICS.minTouchTarget,
    borderRadius: 22,
    alignItems: 'center',
    justifyContent: 'center'
  },
  qrFooterMeta: {
    alignItems: 'center',
    gap: STUDIO_SPACING.xs
  },
  qrGuideText: {
    fontSize: 13,
    lineHeight: 19,
    textAlign: 'center'
  },
  pasteToggleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 44,
    paddingHorizontal: STUDIO_SPACING.md,
    gap: STUDIO_SPACING.xs
  },
  pasteToggleLabel: {
    fontSize: 13,
    fontWeight: '500'
  },
  inlineRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: STUDIO_SPACING.md
  },
  flexOne: {
    flex: 1
  },
  inputBar: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 48,
    borderRadius: STUDIO_METRICS.radiusMd,
    paddingLeft: STUDIO_SPACING.lg,
    paddingRight: STUDIO_SPACING.md,
    gap: STUDIO_SPACING.xs
  },
  textInput: {
    flex: 1,
    minHeight: 48,
    fontSize: 14
  },
  smallChipBtn: {
    minHeight: 32,
    paddingHorizontal: STUDIO_SPACING.lg,
    borderRadius: STUDIO_METRICS.radiusSm,
    alignItems: 'center',
    justifyContent: 'center'
  },
  smallChipText: {
    fontSize: 12.5,
    fontWeight: '600'
  },
  inlineSubmitBtn: {
    minHeight: 48,
    paddingHorizontal: STUDIO_SPACING.xl,
    borderRadius: STUDIO_METRICS.radiusMd,
    alignItems: 'center',
    justifyContent: 'center'
  },
  inlineSubmitText: {
    fontSize: 14,
    fontWeight: '600'
  },
  hairline: {
    height: STUDIO_METRICS.hairlineWidth
  },
  accountSignInBtn: {
    minHeight: 50,
    borderRadius: STUDIO_METRICS.ctaPillRadius,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: STUDIO_SPACING.xl,
    gap: STUDIO_SPACING.md
  },
  accountSignInBtnText: {
    fontSize: 15,
    fontWeight: '600'
  },
  syncedGroupBlock: {
    gap: STUDIO_SPACING.sm
  },
  sectionCaption: {
    fontSize: 12,
    fontWeight: '600',
    letterSpacing: 0.3,
    paddingHorizontal: STUDIO_SPACING.xs
  },
  syncedListSurface: {
    borderRadius: 14,
    overflow: 'hidden'
  },
  rowInsetDivider: {
    height: STUDIO_METRICS.hairlineWidth,
    marginLeft: 46
  },
  syncedHostRow: {
    minHeight: 50,
    paddingHorizontal: STUDIO_SPACING.lg,
    flexDirection: 'row',
    alignItems: 'center',
    gap: STUDIO_SPACING.md
  },
  syncedHostName: {
    flex: 1,
    fontSize: 14.5,
    fontWeight: '600'
  },
  syncedStatusWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: STUDIO_SPACING.xs
  },
  statusDot: {
    width: 6,
    height: 6,
    borderRadius: 3
  },
  syncedStatusLabel: {
    fontSize: 12,
    fontWeight: '500'
  },
  signedInAutoSyncHint: {
    fontSize: 13,
    lineHeight: 19,
    textAlign: 'left',
    alignSelf: 'stretch'
  }
});
