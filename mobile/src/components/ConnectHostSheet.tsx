import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Keyboard,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View
} from 'react-native';
import { useCameraPermissions } from 'expo-camera';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AndroidSafeModal } from './AndroidSafeModal';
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
  triggerLightImpactHaptic,
  triggerSelectionHaptic,
  triggerSuccessHaptic,
  triggerWarningHaptic
} from '../utils/native-bridge';
import { QrPairingSection } from './connect-host/QrPairingSection';
import { SyncedComputersList } from './connect-host/SyncedComputersList';
import { CloseIcon, UserCircleIcon } from './MobileIcons';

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

  const [torchOn, setTorchOn] = useState(false);
  const [showPasteBox, setShowPasteBox] = useState(false);
  const [pasteLinkInput, setPasteLinkInput] = useState('');
  const [busyQr, setBusyQr] = useState(false);
  const [errorNote, setErrorNote] = useState<string | null>(null);
  const [keyboardVisible, setKeyboardVisible] = useState(false);
  const scanLockRef = useRef(false);
  const unlockTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (unlockTimerRef.current) clearTimeout(unlockTimerRef.current);
    };
  }, []);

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
    const showSub = Keyboard.addListener(showEvent, () => setKeyboardVisible(true));
    const hideSub = Keyboard.addListener(hideEvent, () => setKeyboardVisible(false));
    return () => {
      showSub.remove();
      hideSub.remove();
    };
  }, [visible]);

  const orderedSyncedHosts = useMemo(
    () =>
      [...snapshot.hostDevices].sort((a, b) => Number(b.online) - Number(a.online)),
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
      if (unlockTimerRef.current) clearTimeout(unlockTimerRef.current);
      unlockTimerRef.current = setTimeout(() => {
        scanLockRef.current = false;
      }, 1_200);
    } finally {
      setBusyQr(false);
    }
  };

  const isSignedIn = Boolean(snapshot.authSession);
  const cameraGranted = Boolean(cameraPermission?.granted);
  const cameraPermanentlyDenied = Boolean(
    cameraPermission &&
      !cameraPermission.granted &&
      cameraPermission.canAskAgain === false
  );

  return (
    <AndroidSafeModal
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
              style={[
                styles.dragHandle,
                { backgroundColor: palette.hairlineStrong }
              ]}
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
              <View style={styles.contentStack}>
                <QrPairingSection
                  cameraGranted={cameraGranted}
                  cameraPermanentlyDenied={cameraPermanentlyDenied}
                  compactViewfinder={false}
                  placeholderHeight={220}
                  torchOn={torchOn}
                  showPasteBox={showPasteBox}
                  pasteLinkInput={pasteLinkInput}
                  busyQr={busyQr}
                  hapticsEnabled={snapshot.hapticsEnabled}
                  palette={palette}
                  t={t}
                  locale={effectiveLocale}
                  onRequestCameraPermission={() => void requestCameraPermission()}
                  onToggleTorch={() => setTorchOn((v) => !v)}
                  onTogglePasteBox={() => setShowPasteBox((v) => !v)}
                  onChangePasteLink={setPasteLinkInput}
                  onPairPayload={(raw) => void handlePairQrPayload(raw)}
                />

                <View style={[styles.hairline, { backgroundColor: palette.hairline }]} />

                <Pressable
                  onPress={() => {
                    triggerSelectionHaptic(snapshot.hapticsEnabled);
                    onClose();
                    onOpenAccountSignIn?.();
                  }}
                  accessibilityRole="button"
                  style={({ pressed }) => [
                    styles.accountSignInBtn,
                    { backgroundColor: palette.ctaBg, opacity: pressed ? 0.86 : 1 }
                  ]}
                >
                  <UserCircleIcon size={18} color={palette.ctaFg} />
                  <Text
                    maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                    style={[styles.accountSignInBtnText, { color: palette.ctaFg }]}
                  >
                    {t.connectSignInWithAccountCta}
                  </Text>
                </Pressable>
              </View>
            ) : (
              <View style={styles.contentStack}>
                <SyncedComputersList
                  hosts={orderedSyncedHosts}
                  selectedNodeId={snapshot.selectedNodeId}
                  palette={palette}
                  t={t}
                  onSelectHost={(hostId) => {
                    triggerLightImpactHaptic(snapshot.hapticsEnabled);
                    void store.selectNode(hostId);
                    onClose();
                  }}
                />

                <Text style={[styles.signedInAutoSyncHint, { color: palette.inkSecondary }]}>
                  {t.connectSignedInAutoSyncHint}
                </Text>

                <View style={[styles.hairline, { backgroundColor: palette.hairline }]} />

                <QrPairingSection
                  cameraGranted={cameraGranted}
                  cameraPermanentlyDenied={cameraPermanentlyDenied}
                  compactViewfinder={true}
                  placeholderHeight={208}
                  torchOn={torchOn}
                  showPasteBox={showPasteBox}
                  pasteLinkInput={pasteLinkInput}
                  busyQr={busyQr}
                  hapticsEnabled={snapshot.hapticsEnabled}
                  palette={palette}
                  t={t}
                  locale={effectiveLocale}
                  onRequestCameraPermission={() => void requestCameraPermission()}
                  onToggleTorch={() => setTorchOn((v) => !v)}
                  onTogglePasteBox={() => setShowPasteBox((v) => !v)}
                  onChangePasteLink={setPasteLinkInput}
                  onPairPayload={(raw) => void handlePairQrPayload(raw)}
                />
              </View>
            )}
          </ScrollView>
        </View>
      </KeyboardAvoidingView>
    </AndroidSafeModal>
  );
}

const styles = StyleSheet.create({
  modalRoot: { flex: 1, justifyContent: 'flex-end' },
  scrim: { ...StyleSheet.absoluteFillObject },
  sheet: {
    maxHeight: '86%',
    borderTopLeftRadius: STUDIO_METRICS.sheetRadius,
    borderTopRightRadius: STUDIO_METRICS.sheetRadius,
    borderTopWidth: STUDIO_METRICS.hairlineWidth,
    paddingTop: STUDIO_SPACING.md
  },
  handleRow: { alignItems: 'center', paddingVertical: STUDIO_SPACING.xs },
  dragHandle: { width: 36, height: 4, borderRadius: 2 },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: STUDIO_SPACING.xl,
    paddingBottom: STUDIO_SPACING.md
  },
  sheetTitle: { fontSize: 17, fontWeight: '600' },
  closeBtn: {
    width: STUDIO_METRICS.platformTouchTarget,
    height: STUDIO_METRICS.platformTouchTarget,
    alignItems: 'center',
    justifyContent: 'center'
  },
  scroll: { flexShrink: 1 },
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
  feedbackText: { fontSize: 13, lineHeight: 18, fontWeight: '500' },
  contentStack: { gap: STUDIO_SPACING.lg },
  hairline: { height: STUDIO_METRICS.hairlineWidth },
  accountSignInBtn: {
    minHeight: 50,
    borderRadius: STUDIO_METRICS.ctaPillRadius,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: STUDIO_SPACING.xl,
    gap: STUDIO_SPACING.md
  },
  accountSignInBtnText: { fontSize: 15, fontWeight: '600' },
  signedInAutoSyncHint: {
    fontSize: 13,
    lineHeight: 19,
    textAlign: 'left',
    alignSelf: 'stretch'
  }
});
