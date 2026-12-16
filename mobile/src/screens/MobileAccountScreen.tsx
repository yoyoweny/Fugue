import React, { useState } from 'react';
import {
  KeyboardAvoidingView,
  Linking,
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
import { SafeAreaView } from 'react-native-safe-area-context';
import {
  AppleLogoIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CloseIcon,
  LockShieldIcon,
  QrCodeIcon
} from '../components/MobileIcons';
import type { MobileStore, MobileStoreSnapshot } from '../core';
import type { MobileStrings } from '../i18n/mobile-i18n';
import { STUDIO_METRICS, type StudioPalette } from '../theme/monochrome-studio';
import {
  performNativeAppleSignIn,
  triggerSelectionHaptic,
  triggerSuccessHaptic,
  triggerWarningHaptic
} from '../utils/native-bridge';

export interface MobileAccountScreenProps {
  store: MobileStore;
  snapshot: MobileStoreSnapshot;
  palette: StudioPalette;
  t: MobileStrings;
  onClose: () => void;
}

export function MobileAccountScreen({
  store,
  snapshot,
  palette,
  t,
  onClose
}: MobileAccountScreenProps) {
  const [email, setEmail] = useState('');
  const [codeOrPass, setCodeOrPass] = useState('');
  const [codeSentHint, setCodeSentHint] = useState<string | null>(null);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [serverInput, setServerInput] = useState(snapshot.serverUrl);
  const [qrLinkInput, setQrLinkInput] = useState('');
  const [passphraseInput, setPassphraseInput] = useState('');
  const [busyMessage, setBusyMessage] = useState<string | null>(null);
  const [statusNote, setStatusNote] = useState<string | null>(null);
  const [errorNote, setErrorNote] = useState<string | null>(null);
  const [scannerOpen, setScannerOpen] = useState(false);
  const [cameraPermission, requestCameraPermission] = useCameraPermissions();

  const applyServerUrl = (): string => {
    const trimmed = serverInput.trim();
    if (trimmed && trimmed !== snapshot.serverUrl) {
      store.setServerUrl(trimmed);
      return trimmed;
    }
    return snapshot.serverUrl;
  };

  const handleRequestEmailCode = async () => {
    setErrorNote(null);
    setStatusNote(null);
    try {
      const targetServer = applyServerUrl();
      store.getCloudApiClient().setServerUrl(targetServer);
      setBusyMessage('Sending...');
      const res = await store.getCloudApiClient().requestEmailCode(email);
      triggerSuccessHaptic(snapshot.hapticsEnabled);
      setCodeSentHint(res.devCodeHint ? `Code sent (${res.devCodeHint})` : 'Verification code sent');
    } catch (err) {
      triggerWarningHaptic(snapshot.hapticsEnabled);
      setErrorNote(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyMessage(null);
    }
  };

  const handleEmailSignIn = async () => {
    setErrorNote(null);
    setStatusNote(null);
    try {
      const targetServer = applyServerUrl();
      setBusyMessage('Signing in...');
      const trimmedCredential = codeOrPass.trim();
      const isSixDigitOtp = /^\d{4,8}$/.test(trimmedCredential);
      await store.loginWithEmail({
        email,
        ...(isSixDigitOtp ? { code: trimmedCredential } : { password: trimmedCredential }),
        serverUrl: targetServer
      });
      triggerSuccessHaptic(snapshot.hapticsEnabled);
      setCodeOrPass('');
    } catch (err) {
      triggerWarningHaptic(snapshot.hapticsEnabled);
      setErrorNote(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyMessage(null);
    }
  };

  const handleAppleSignIn = async () => {
    setErrorNote(null);
    try {
      const targetServer = applyServerUrl();
      setBusyMessage('Apple...');
      const nativeCred = await performNativeAppleSignIn();
      if (nativeCred) {
        await store.loginWithOAuth({
          provider: 'apple',
          code: nativeCred.authorizationCode,
          idToken: nativeCred.identityToken,
          displayName: nativeCred.fullName,
          serverUrl: targetServer
        });
        triggerSuccessHaptic(snapshot.hapticsEnabled);
        return;
      }
      // Fallback to web OAuth flow on Android or web preview
      const started = await store.getCloudApiClient().startOAuth('apple');
      await Linking.openURL(started.authorizeUrl);
    } catch (err) {
      triggerWarningHaptic(snapshot.hapticsEnabled);
      setErrorNote(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyMessage(null);
    }
  };

  const handleExternalOAuth = async (provider: 'github' | 'google') => {
    setErrorNote(null);
    try {
      const targetServer = applyServerUrl();
      store.getCloudApiClient().setServerUrl(targetServer);
      setBusyMessage(provider);
      const started = await store.getCloudApiClient().startOAuth(provider);
      await Linking.openURL(started.authorizeUrl);
    } catch (err) {
      triggerWarningHaptic(snapshot.hapticsEnabled);
      setErrorNote(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyMessage(null);
    }
  };

  const handleQrPair = async (payload: string) => {
    setErrorNote(null);
    try {
      setBusyMessage('Pairing...');
      await store.pairWithDesktopQr(payload);
      triggerSuccessHaptic(snapshot.hapticsEnabled);
      setQrLinkInput('');
      setScannerOpen(false);
    } catch (err) {
      triggerWarningHaptic(snapshot.hapticsEnabled);
      setErrorNote(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyMessage(null);
    }
  };

  const handleUnlockE2ee = async () => {
    setErrorNote(null);
    setStatusNote(null);
    try {
      setBusyMessage('Deriving 256-bit key...');
      const res = await store.unlockE2eeAndSync(passphraseInput);
      triggerSuccessHaptic(snapshot.hapticsEnabled);
      setPassphraseInput('');
      setStatusNote(`Synced (${res.syncedDomains.length}/4 domains)`);
    } catch (err) {
      triggerWarningHaptic(snapshot.hapticsEnabled);
      setErrorNote(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyMessage(null);
    }
  };

  return (
    <SafeAreaView style={[styles.root, { backgroundColor: palette.canvas }]}>
      <KeyboardAvoidingView
        style={styles.flexOne}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        {/* Top Bar */}
        <View
          style={[
            styles.topBar,
            { borderBottomColor: palette.hairline }
          ]}
        >
          <Text style={[styles.title, { color: palette.inkPrimary }]}>
            {t.accountTitle}
          </Text>
          <Pressable onPress={onClose} hitSlop={10} style={styles.closeBtn}>
            <CloseIcon size={19} color={palette.inkPrimary} />
          </Pressable>
        </View>

        <ScrollView
          style={styles.scroll}
          contentContainerStyle={styles.scrollContent}
          keyboardShouldPersistTaps="handled"
        >
          <Text style={[styles.leadNote, { color: palette.inkSecondary }]}>
            {t.accountZeroWallNote}
          </Text>

          {errorNote ? (
            <View style={[styles.banner, { backgroundColor: palette.roseSoft }]}>
              <Text style={[styles.bannerText, { color: palette.rose }]}>
                {errorNote}
              </Text>
            </View>
          ) : null}

          {statusNote ? (
            <View style={[styles.banner, { backgroundColor: palette.emeraldSoft }]}>
              <Text style={[styles.bannerText, { color: palette.emerald }]}>
                {statusNote}
              </Text>
            </View>
          ) : null}

          {!snapshot.authSession ? (
            <View style={styles.sectionGroup}>
              {/* Native Sign in with Apple (Guideline 4.8 prominent monochrome CTA) */}
              <Pressable
                disabled={busyMessage !== null}
                onPress={() => void handleAppleSignIn()}
                style={[styles.primaryOAuthBtn, { backgroundColor: palette.ctaBg }]}
              >
                <AppleLogoIcon size={17} color={palette.ctaFg} />
                <Text style={[styles.primaryOAuthText, { color: palette.ctaFg }]}>
                  {t.signInWithApple}
                </Text>
              </Pressable>

              <View style={styles.oauthRow}>
                <Pressable
                  disabled={busyMessage !== null}
                  onPress={() => void handleExternalOAuth('github')}
                  style={[styles.secondaryOAuthBtn, { backgroundColor: palette.elevated }]}
                >
                  <Text style={[styles.secondaryOAuthText, { color: palette.inkPrimary }]}>
                    {t.continueWithGitHub}
                  </Text>
                </Pressable>

                <Pressable
                  disabled={busyMessage !== null}
                  onPress={() => void handleExternalOAuth('google')}
                  style={[styles.secondaryOAuthBtn, { backgroundColor: palette.elevated }]}
                >
                  <Text style={[styles.secondaryOAuthText, { color: palette.inkPrimary }]}>
                    {t.continueWithGoogle}
                  </Text>
                </Pressable>
              </View>

              <View style={[styles.hairline, { backgroundColor: palette.hairline }]} />

              {/* Email Code / Password Flow */}
              <Text style={[styles.sectionLabel, { color: palette.inkPrimary }]}>
                {t.emailLoginTitle}
              </Text>

              <View style={styles.inlineInputRow}>
                <TextInput
                  value={email}
                  onChangeText={setEmail}
                  placeholder={t.emailPlaceholder}
                  placeholderTextColor={palette.inkMuted}
                  keyboardType="email-address"
                  autoCapitalize="none"
                  autoCorrect={false}
                  style={[
                    styles.fieldInput,
                    styles.flexOne,
                    { backgroundColor: palette.field, color: palette.inkPrimary }
                  ]}
                />
                <Pressable
                  disabled={!email.includes('@') || busyMessage !== null}
                  onPress={() => void handleRequestEmailCode()}
                  style={[
                    styles.inlineActionBtn,
                    {
                      backgroundColor: palette.elevated,
                      opacity: email.includes('@') ? 1 : 0.5
                    }
                  ]}
                >
                  <Text style={[styles.inlineActionText, { color: palette.inkPrimary }]}>
                    {t.sendCode}
                  </Text>
                </Pressable>
              </View>

              {codeSentHint ? (
                <Text style={[styles.helperHint, { color: palette.emerald }]}>
                  {codeSentHint}
                </Text>
              ) : null}

              <TextInput
                value={codeOrPass}
                onChangeText={setCodeOrPass}
                placeholder={t.codeOrPasswordPlaceholder}
                placeholderTextColor={palette.inkMuted}
                secureTextEntry={codeOrPass.length > 0 && !/^\d+$/.test(codeOrPass)}
                autoCapitalize="none"
                style={[
                  styles.fieldInput,
                  { backgroundColor: palette.field, color: palette.inkPrimary }
                ]}
              />

              <Pressable
                disabled={!email.includes('@') || !codeOrPass.trim() || busyMessage !== null}
                onPress={() => void handleEmailSignIn()}
                style={[
                  styles.submitBtn,
                  {
                    backgroundColor: palette.ctaBg,
                    opacity: email.includes('@') && codeOrPass.trim() ? 1 : 0.45
                  }
                ]}
              >
                <Text style={[styles.submitBtnText, { color: palette.ctaFg }]}>
                  {busyMessage ?? t.signInButton}
                </Text>
              </Pressable>

              <View style={[styles.hairline, { backgroundColor: palette.hairline }]} />

              {/* Collapsible Advanced Self-Hosted Server & Desktop QR Pairing */}
              <Pressable
                onPress={() => {
                  triggerSelectionHaptic(snapshot.hapticsEnabled);
                  setShowAdvanced((v) => !v);
                }}
                style={styles.advancedToggle}
              >
                {showAdvanced ? (
                  <ChevronDownIcon size={14} color={palette.inkSecondary} />
                ) : (
                  <ChevronRightIcon size={14} color={palette.inkSecondary} />
                )}
                <Text style={[styles.advancedToggleText, { color: palette.inkSecondary }]}>
                  {t.advancedServerToggle}
                </Text>
              </Pressable>

              {showAdvanced ? (
                <View style={styles.advancedBlock}>
                  <Text style={[styles.fieldCaption, { color: palette.inkMuted }]}>
                    {t.serverUrlLabel}
                  </Text>
                  <TextInput
                    value={serverInput}
                    onChangeText={setServerInput}
                    onBlur={applyServerUrl}
                    placeholder="https://sync.example.com"
                    placeholderTextColor={palette.inkMuted}
                    autoCapitalize="none"
                    autoCorrect={false}
                    style={[
                      styles.fieldInput,
                      {
                        backgroundColor: palette.field,
                        color: palette.inkPrimary,
                        fontFamily: STUDIO_METRICS.monoFont
                      }
                    ]}
                  />

                  <Pressable
                    onPress={async () => {
                      triggerSelectionHaptic(snapshot.hapticsEnabled);
                      if (!cameraPermission?.granted) {
                        const res = await requestCameraPermission();
                        if (!res.granted) return;
                      }
                      setScannerOpen(true);
                    }}
                    style={[styles.qrScanBtn, { backgroundColor: palette.elevated }]}
                  >
                    <QrCodeIcon size={16} color={palette.inkPrimary} />
                    <Text style={[styles.qrScanBtnText, { color: palette.inkPrimary }]}>
                      {t.scanDesktopQr}
                    </Text>
                  </Pressable>

                  <View style={styles.inlineInputRow}>
                    <TextInput
                      value={qrLinkInput}
                      onChangeText={setQrLinkInput}
                      placeholder={t.pasteQrLinkPlaceholder}
                      placeholderTextColor={palette.inkMuted}
                      autoCapitalize="none"
                      autoCorrect={false}
                      style={[
                        styles.fieldInput,
                        styles.flexOne,
                        { backgroundColor: palette.field, color: palette.inkPrimary }
                      ]}
                    />
                    <Pressable
                      disabled={!qrLinkInput.trim()}
                      onPress={() => void handleQrPair(qrLinkInput)}
                      style={[
                        styles.inlineActionBtn,
                        {
                          backgroundColor: palette.elevated,
                          opacity: qrLinkInput.trim() ? 1 : 0.5
                        }
                      ]}
                    >
                      <Text style={[styles.inlineActionText, { color: palette.inkPrimary }]}>
                        {t.connectQrButton}
                      </Text>
                    </Pressable>
                  </View>
                </View>
              ) : null}
            </View>
          ) : (
            /* Signed-in Profile & Zero-Knowledge E2EE Master Passphrase */
            <View style={styles.sectionGroup}>
              <View style={[styles.profileFlatStrip, { backgroundColor: palette.elevated }]}>
                <View style={styles.profileTextCol}>
                  <Text style={[styles.profileName, { color: palette.inkPrimary }]}>
                    {snapshot.authSession.user.displayName}
                  </Text>
                  <Text style={[styles.profileEmail, { color: palette.inkSecondary }]}>
                    {snapshot.authSession.user.email}
                  </Text>
                  <Text
                    style={[
                      styles.profileServer,
                      {
                        color: palette.inkMuted,
                        fontFamily: STUDIO_METRICS.monoFont
                      }
                    ]}
                  >
                    {snapshot.serverUrl} · Relay {snapshot.relayState}
                  </Text>
                </View>
              </View>

              <View style={[styles.hairline, { backgroundColor: palette.hairline }]} />

              <View style={styles.e2eeHeaderRow}>
                <LockShieldIcon
                  size={17}
                  color={snapshot.e2eeUnlocked ? palette.emerald : palette.amber}
                />
                <Text style={[styles.sectionLabel, { color: palette.inkPrimary }]}>
                  {t.e2eeSectionTitle}
                </Text>
              </View>

              <Text style={[styles.leadNote, { color: palette.inkSecondary }]}>
                {t.e2eeZeroKnowledgeDesc}
              </Text>

              {snapshot.keyFingerprint ? (
                <View style={[styles.fingerprintStrip, { backgroundColor: palette.codeSurface }]}>
                  <Text style={[styles.fieldCaption, { color: palette.inkMuted }]}>
                    {t.keyFingerprintLabel}
                  </Text>
                  <View style={styles.fingerprintValueRow}>
                    <CheckIcon
                      size={15}
                      color={snapshot.e2eeUnlocked ? palette.emerald : palette.inkMuted}
                    />
                    <Text
                      selectable
                      style={[
                        styles.fingerprintHex,
                        {
                          color: palette.inkPrimary,
                          fontFamily: STUDIO_METRICS.monoFont
                        }
                      ]}
                    >
                      {snapshot.keyFingerprint}
                    </Text>
                  </View>
                </View>
              ) : null}

              {!snapshot.e2eeUnlocked ? (
                <>
                  <TextInput
                    value={passphraseInput}
                    onChangeText={setPassphraseInput}
                    placeholder={t.e2eePassphrasePlaceholder}
                    placeholderTextColor={palette.inkMuted}
                    secureTextEntry
                    autoCapitalize="none"
                    style={[
                      styles.fieldInput,
                      { backgroundColor: palette.field, color: palette.inkPrimary }
                    ]}
                  />
                  <Pressable
                    disabled={passphraseInput.trim().length < 4 || busyMessage !== null}
                    onPress={() => void handleUnlockE2ee()}
                    style={[
                      styles.submitBtn,
                      {
                        backgroundColor: palette.ctaBg,
                        opacity: passphraseInput.trim().length >= 4 ? 1 : 0.45
                      }
                    ]}
                  >
                    <Text style={[styles.submitBtnText, { color: palette.ctaFg }]}>
                      {busyMessage ?? t.unlockAndSync}
                    </Text>
                  </Pressable>
                </>
              ) : (
                <Pressable
                  disabled={snapshot.syncInFlight}
                  onPress={async () => {
                    setErrorNote(null);
                    try {
                      await store.syncAllDomains();
                      triggerSuccessHaptic(snapshot.hapticsEnabled);
                      setStatusNote('All 4 E2EE domains up to date');
                    } catch (err) {
                      setErrorNote(err instanceof Error ? err.message : String(err));
                    }
                  }}
                  style={[styles.submitBtn, { backgroundColor: palette.ctaBg }]}
                >
                  <Text style={[styles.submitBtnText, { color: palette.ctaFg }]}>
                    {snapshot.syncInFlight ? 'Syncing...' : t.syncNow}
                  </Text>
                </Pressable>
              )}

              <View style={[styles.hairline, { backgroundColor: palette.hairline }]} />

              <Pressable
                onPress={() => {
                  triggerWarningHaptic(snapshot.hapticsEnabled);
                  void store.logout();
                }}
                style={[styles.signOutBtn, { backgroundColor: palette.roseSoft }]}
              >
                <Text style={[styles.signOutText, { color: palette.rose }]}>
                  {t.signOut}
                </Text>
              </Pressable>
            </View>
          )}
        </ScrollView>
      </KeyboardAvoidingView>

      {/* Native Camera QR Pairing Modal */}
      <Modal
        visible={scannerOpen}
        animationType="slide"
        onRequestClose={() => setScannerOpen(false)}
      >
        <SafeAreaView style={[styles.scannerRoot, { backgroundColor: '#000000' }]}>
          <View style={styles.scannerHeader}>
            <Text style={styles.scannerTitle}>{t.scanDesktopQr}</Text>
            <Pressable
              onPress={() => setScannerOpen(false)}
              hitSlop={10}
              style={styles.closeBtn}
            >
              <CloseIcon size={20} color="#ffffff" />
            </Pressable>
          </View>
          <CameraView
            style={styles.flexOne}
            barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
            onBarcodeScanned={(res) => {
              if (res.data) {
                setScannerOpen(false);
                void handleQrPair(res.data);
              }
            }}
          />
        </SafeAreaView>
      </Modal>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1
  },
  flexOne: {
    flex: 1
  },
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 18,
    paddingVertical: 12,
    borderBottomWidth: STUDIO_METRICS.hairlineWidth
  },
  title: {
    fontSize: 17,
    fontWeight: '600'
  },
  closeBtn: {
    width: 38,
    height: 38,
    alignItems: 'center',
    justifyContent: 'center'
  },
  scroll: {
    flex: 1
  },
  scrollContent: {
    paddingHorizontal: 20,
    paddingVertical: 18,
    gap: 16
  },
  leadNote: {
    fontSize: 13.5,
    lineHeight: 20
  },
  banner: {
    paddingHorizontal: 13,
    paddingVertical: 10,
    borderRadius: STUDIO_METRICS.radiusSm
  },
  bannerText: {
    fontSize: 13,
    lineHeight: 18,
    fontWeight: '500'
  },
  sectionGroup: {
    gap: 12
  },
  primaryOAuthBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: 48,
    borderRadius: STUDIO_METRICS.radiusMd,
    gap: 9
  },
  primaryOAuthText: {
    fontSize: 15,
    fontWeight: '600'
  },
  oauthRow: {
    flexDirection: 'row',
    gap: 10
  },
  secondaryOAuthBtn: {
    flex: 1,
    minHeight: 46,
    borderRadius: STUDIO_METRICS.radiusMd,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 10
  },
  secondaryOAuthText: {
    fontSize: 13.5,
    fontWeight: '600'
  },
  hairline: {
    height: STUDIO_METRICS.hairlineWidth,
    marginVertical: 6
  },
  sectionLabel: {
    fontSize: 15,
    fontWeight: '600'
  },
  inlineInputRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8
  },
  fieldInput: {
    minHeight: 46,
    borderRadius: STUDIO_METRICS.radiusMd,
    paddingHorizontal: 14,
    fontSize: 14.5
  },
  inlineActionBtn: {
    minHeight: 46,
    paddingHorizontal: 14,
    borderRadius: STUDIO_METRICS.radiusMd,
    alignItems: 'center',
    justifyContent: 'center'
  },
  inlineActionText: {
    fontSize: 13.5,
    fontWeight: '600'
  },
  helperHint: {
    fontSize: 12.5,
    fontWeight: '500'
  },
  submitBtn: {
    minHeight: 48,
    borderRadius: STUDIO_METRICS.radiusMd,
    alignItems: 'center',
    justifyContent: 'center'
  },
  submitBtnText: {
    fontSize: 15,
    fontWeight: '600'
  },
  advancedToggle: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 38,
    gap: 6
  },
  advancedToggleText: {
    fontSize: 13,
    fontWeight: '500'
  },
  advancedBlock: {
    gap: 10
  },
  fieldCaption: {
    fontSize: 12,
    fontWeight: '500'
  },
  qrScanBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: 46,
    borderRadius: STUDIO_METRICS.radiusMd,
    gap: 8
  },
  qrScanBtnText: {
    fontSize: 14,
    fontWeight: '600'
  },
  profileFlatStrip: {
    paddingHorizontal: 15,
    paddingVertical: 14,
    borderRadius: STUDIO_METRICS.radiusMd
  },
  profileTextCol: {
    gap: 4
  },
  profileName: {
    fontSize: 16,
    fontWeight: '600'
  },
  profileEmail: {
    fontSize: 13.5
  },
  profileServer: {
    fontSize: 12,
    marginTop: 2
  },
  e2eeHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8
  },
  fingerprintStrip: {
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderRadius: STUDIO_METRICS.radiusMd,
    gap: 6
  },
  fingerprintValueRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8
  },
  fingerprintHex: {
    fontSize: 15,
    fontWeight: '600',
    letterSpacing: 1
  },
  signOutBtn: {
    minHeight: 46,
    borderRadius: STUDIO_METRICS.radiusMd,
    alignItems: 'center',
    justifyContent: 'center'
  },
  signOutText: {
    fontSize: 14.5,
    fontWeight: '600'
  },
  scannerRoot: {
    flex: 1
  },
  scannerHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 18,
    paddingVertical: 12
  },
  scannerTitle: {
    color: '#ffffff',
    fontSize: 16,
    fontWeight: '600'
  }
});
