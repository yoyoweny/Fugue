import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AccessibilityInfo,
  ActivityIndicator,
  Animated,
  Easing,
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
import { Swipeable } from 'react-native-gesture-handler';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  AppleLogoIcon,
  ArrowRightIcon,
  CheckIcon,
  ChevronRightIcon,
  CopyIcon,
  EyeIcon,
  EyeOffIcon,
  FugueMark,
  GitHubLogoIcon,
  GoogleLogoIcon,
  LockShieldIcon,
  PlatformDeviceIcon,
  RefreshIcon,
  SearchIcon,
  TrashIcon
} from '../../components/MobileIcons';
import type { CloudDeviceSummary } from '../../core';
import {
  formatDevicePlatformLabel,
  formatLocalizedErrorMessage,
  formatRelayStateLabel
} from '../../i18n/mobile-i18n';
import { STUDIO_METRICS, STUDIO_SPACING } from '../../theme/monochrome-studio';
import {
  copyTextToClipboard,
  performNativeAppleSignIn,
  triggerSelectionHaptic,
  triggerSuccessHaptic,
  triggerWarningHaptic
} from '../../utils/native-bridge';
import {
  formatRelativeTimestamp,
  SettingsGroupSurface,
  SettingsHairline,
  SettingsSectionHeader,
  type SettingsSubScreenCommonProps
} from './SettingsShared';

const EMAIL_VALIDATION_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const OTP_DIGIT_INDICES = [0, 1, 2, 3, 4, 5] as const;

export interface AccountSyncScreenProps extends SettingsSubScreenCommonProps {
  onOpenLoggedInDevices: () => void;
  onRegisterBackInterceptor?: (handler: (() => boolean) | null) => void;
}

export function AccountSyncScreen({
  store,
  snapshot,
  palette,
  t,
  locale,
  onOpenLoggedInDevices,
  onRegisterBackInterceptor
}: AccountSyncScreenProps) {
  const insets = useSafeAreaInsets();

  const [loginStep, setLoginStep] = useState<'entry' | 'otp'>('entry');
  const [email, setEmail] = useState('');
  const [emailFocused, setEmailFocused] = useState(false);
  const [otpCode, setOtpCode] = useState('');
  const [otpFocused, setOtpFocused] = useState(false);
  const [devCodeHint, setDevCodeHint] = useState<string | null>(null);
  const [resendSeconds, setResendSeconds] = useState(0);

  const otpInputRef = useRef<TextInput | null>(null);
  const otpSubmittingRef = useRef(false);
  const focusTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [passphraseInput, setPassphraseInput] = useState('');
  const [showPassphrase, setShowPassphrase] = useState(false);
  const [passphraseExpanded, setPassphraseExpanded] = useState(false);
  const [fingerprintCopied, setFingerprintCopied] = useState(false);
  const [reduceMotionEnabled, setReduceMotionEnabled] = useState(false);
  const stepTransitionAnim = useRef(new Animated.Value(1)).current;
  const previousLoginStepRef = useRef<'entry' | 'otp'>('entry');
  const passphraseInputRef = useRef<TextInput | null>(null);

  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const [inspectingDevice, setInspectingDevice] =
    useState<CloudDeviceSummary | null>(null);
  const [revokingDeviceId, setRevokingDeviceId] = useState<string | null>(null);
  const swipeableRefs = useRef<Map<string, Swipeable | null>>(new Map());

  const scheduleOtpFocus = (delayMs = 60) => {
    if (focusTimerRef.current) {
      clearTimeout(focusTimerRef.current);
    }
    focusTimerRef.current = setTimeout(() => {
      otpInputRef.current?.focus();
    }, delayMs);
  };

  useEffect(() => {
    let active = true;
    AccessibilityInfo.isReduceMotionEnabled()
      .then((enabled) => {
        if (active) {
          setReduceMotionEnabled(enabled);
        }
      })
      .catch(() => undefined);
    const sub = AccessibilityInfo.addEventListener(
      'reduceMotionChanged',
      (enabled) => {
        setReduceMotionEnabled(enabled);
      }
    );
    return () => {
      active = false;
      sub.remove();
      if (focusTimerRef.current) {
        clearTimeout(focusTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (previousLoginStepRef.current === loginStep) {
      return;
    }
    previousLoginStepRef.current = loginStep;
    if (reduceMotionEnabled) {
      stepTransitionAnim.setValue(1);
      return;
    }
    stepTransitionAnim.setValue(0);
    Animated.timing(stepTransitionAnim, {
      toValue: 1,
      duration: STUDIO_METRICS.stepTransitionMs,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: true
    }).start();
  }, [loginStep, reduceMotionEnabled, stepTransitionAnim]);

  const closeInspectingDevice = () => {
    for (const instance of swipeableRefs.current.values()) {
      instance?.close();
    }
    setInspectingDevice(null);
  };

  useEffect(() => {
    if (snapshot.authSession) {
      setLoginStep('entry');
      setOtpCode('');
      setDevCodeHint(null);
      setResendSeconds(0);
      void store.refreshAccountDevices().catch(() => undefined);
    }
  }, [snapshot.authSession?.user.userId]);

  // Step 2 Back Interceptor: top-left `<` and Android hardware Back pop Step 2 -> Step 1 (keeping email)
  useEffect(() => {
    if (!snapshot.authSession && loginStep === 'otp') {
      onRegisterBackInterceptor?.(() => {
        setLoginStep('entry');
        setOtpCode('');
        setErrorMessage(null);
        return true;
      });
      return () => {
        onRegisterBackInterceptor?.(null);
      };
    }
    onRegisterBackInterceptor?.(null);
    return () => {
      onRegisterBackInterceptor?.(null);
    };
  }, [loginStep, onRegisterBackInterceptor, snapshot.authSession]);

  // 60-second resend countdown while on Step 2
  const isResendTimerActive = loginStep === 'otp' && resendSeconds > 0;
  useEffect(() => {
    if (!isResendTimerActive) {
      return;
    }
    const timer = setInterval(() => {
      setResendSeconds((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => clearInterval(timer);
  }, [isResendTimerActive]);

  const handleAppleSignIn = async () => {
    setErrorMessage(null);
    setStatusMessage(null);
    setBusyAction('apple');
    triggerSelectionHaptic(snapshot.hapticsEnabled);
    try {
      const targetServer = snapshot.serverUrl;
      const nativeCred = await performNativeAppleSignIn();
      if (nativeCred) {
        await store.loginWithOAuth({
          provider: 'apple',
          code: nativeCred.authorizationCode,
          idToken: nativeCred.identityToken,
          ...(nativeCred.fullName ? { displayName: nativeCred.fullName } : {}),
          serverUrl: targetServer
        });
        triggerSuccessHaptic(snapshot.hapticsEnabled);
        return;
      }
      store.getCloudApiClient().setServerUrl(targetServer);
      const started = await store.getCloudApiClient().startOAuth('apple');
      await Linking.openURL(started.authorizeUrl);
    } catch (err) {
      triggerWarningHaptic(snapshot.hapticsEnabled);
      setErrorMessage(formatLocalizedErrorMessage(err, locale));
    } finally {
      setBusyAction(null);
    }
  };

  const handleOAuthProvider = async (provider: 'github' | 'google') => {
    setErrorMessage(null);
    setStatusMessage(null);
    setBusyAction(provider);
    triggerSelectionHaptic(snapshot.hapticsEnabled);
    try {
      const targetServer = snapshot.serverUrl;
      store.getCloudApiClient().setServerUrl(targetServer);
      const started = await store.getCloudApiClient().startOAuth(provider);
      await Linking.openURL(started.authorizeUrl);
    } catch (err) {
      triggerWarningHaptic(snapshot.hapticsEnabled);
      setErrorMessage(formatLocalizedErrorMessage(err, locale));
    } finally {
      setBusyAction(null);
    }
  };

  const handleContinueWithEmail = async () => {
    const normalizedEmail = email.trim();
    if (
      !EMAIL_VALIDATION_REGEX.test(normalizedEmail) ||
      busyAction !== null
    ) {
      return;
    }
    setErrorMessage(null);
    setStatusMessage(null);
    setBusyAction('request_otp');
    triggerSelectionHaptic(snapshot.hapticsEnabled);
    try {
      store.getCloudApiClient().setServerUrl(snapshot.serverUrl);
      const res = await store
        .getCloudApiClient()
        .requestEmailCode(normalizedEmail);
      setDevCodeHint(res.devCodeHint?.trim() || null);
      setOtpCode('');
      setResendSeconds(60);
      setLoginStep('otp');
      triggerSuccessHaptic(snapshot.hapticsEnabled);
      scheduleOtpFocus(60);
    } catch (err) {
      triggerWarningHaptic(snapshot.hapticsEnabled);
      setErrorMessage(formatLocalizedErrorMessage(err, locale));
    } finally {
      setBusyAction(null);
    }
  };

  const submitOtpCode = async (rawCode: string) => {
    const cleanCode = rawCode.replace(/\D+/g, '').slice(0, 6);
    if (cleanCode.length !== 6 || otpSubmittingRef.current) {
      return;
    }
    otpSubmittingRef.current = true;
    setErrorMessage(null);
    setStatusMessage(null);
    setBusyAction('verify_otp');
    triggerSelectionHaptic(snapshot.hapticsEnabled);
    try {
      await store.loginWithEmail({
        email: email.trim(),
        code: cleanCode,
        serverUrl: snapshot.serverUrl
      });
      triggerSuccessHaptic(snapshot.hapticsEnabled);
      void store.refreshAccountDevices().catch(() => undefined);
    } catch (err) {
      triggerWarningHaptic(snapshot.hapticsEnabled);
      setErrorMessage(formatLocalizedErrorMessage(err, locale));
      setOtpCode('');
      scheduleOtpFocus(40);
    } finally {
      otpSubmittingRef.current = false;
      setBusyAction(null);
    }
  };

  const handleResendOtpCode = async () => {
    const normalizedEmail = email.trim();
    if (
      resendSeconds > 0 ||
      !EMAIL_VALIDATION_REGEX.test(normalizedEmail) ||
      busyAction !== null
    ) {
      return;
    }
    setErrorMessage(null);
    setStatusMessage(null);
    setBusyAction('resend_otp');
    triggerSelectionHaptic(snapshot.hapticsEnabled);
    try {
      store.getCloudApiClient().setServerUrl(snapshot.serverUrl);
      const res = await store
        .getCloudApiClient()
        .requestEmailCode(normalizedEmail);
      setDevCodeHint(res.devCodeHint?.trim() || null);
      setOtpCode('');
      setResendSeconds(60);
      triggerSuccessHaptic(snapshot.hapticsEnabled);
      scheduleOtpFocus(40);
    } catch (err) {
      triggerWarningHaptic(snapshot.hapticsEnabled);
      setErrorMessage(formatLocalizedErrorMessage(err, locale));
    } finally {
      setBusyAction(null);
    }
  };

  const handleChangeEmail = () => {
    if (busyAction === 'verify_otp') {
      return;
    }
    triggerSelectionHaptic(snapshot.hapticsEnabled);
    setErrorMessage(null);
    setOtpCode('');
    setLoginStep('entry');
  };

  const handleUnlockSync = async () => {
    setErrorMessage(null);
    setStatusMessage(null);
    setBusyAction('unlock_sync');
    triggerSelectionHaptic(snapshot.hapticsEnabled);
    try {
      await store.unlockE2eeAndSync(passphraseInput.trim());
      setPassphraseInput('');
      triggerSuccessHaptic(snapshot.hapticsEnabled);
      setStatusMessage(t.settingsNavAccountRealtime);
      void store.refreshAccountDevices().catch(() => undefined);
    } catch (err) {
      triggerWarningHaptic(snapshot.hapticsEnabled);
      setErrorMessage(formatLocalizedErrorMessage(err, locale));
    } finally {
      setBusyAction(null);
    }
  };

  const handleRefreshSync = async () => {
    setErrorMessage(null);
    setStatusMessage(null);
    setBusyAction('refresh_sync');
    triggerSelectionHaptic(snapshot.hapticsEnabled);
    try {
      try {
        await store.pullRemoteDeltas();
        await store.pushOutboxDeltas();
      } catch {
        await store.syncAllDomains();
      }
      await store.refreshAccountDevices().catch(() => undefined);
      triggerSuccessHaptic(snapshot.hapticsEnabled);
      setStatusMessage(
        locale === 'zh-CN' ? '已完成同步' : 'Synced across devices'
      );
    } catch (err) {
      triggerWarningHaptic(snapshot.hapticsEnabled);
      setErrorMessage(formatLocalizedErrorMessage(err, locale));
    } finally {
      setBusyAction(null);
    }
  };

  const handleRefreshDevices = async () => {
    setErrorMessage(null);
    setBusyAction('refresh_devices');
    triggerSelectionHaptic(snapshot.hapticsEnabled);
    try {
      await store.refreshAccountDevices();
    } catch (err) {
      setErrorMessage(formatLocalizedErrorMessage(err, locale));
    } finally {
      setBusyAction(null);
    }
  };

  const handleConfirmRevoke = async (dev: CloudDeviceSummary) => {
    setErrorMessage(null);
    setRevokingDeviceId(dev.deviceId);
    triggerWarningHaptic(snapshot.hapticsEnabled);
    try {
      await store.revokeAccountDevice(dev.deviceId);
      triggerSuccessHaptic(snapshot.hapticsEnabled);
      closeInspectingDevice();
    } catch (err) {
      setErrorMessage(formatLocalizedErrorMessage(err, locale));
    } finally {
      setRevokingDeviceId(null);
    }
  };

  const handleCopyFingerprint = async () => {
    if (!snapshot.keyFingerprint) {
      return;
    }
    const ok = await copyTextToClipboard(snapshot.keyFingerprint);
    if (ok) {
      triggerSuccessHaptic(snapshot.hapticsEnabled);
      setFingerprintCopied(true);
      setTimeout(() => setFingerprintCopied(false), 1600);
    }
  };

  const currentDeviceRecord = useMemo(
    () =>
      snapshot.accountDevices.find((d) => d.deviceId === snapshot.deviceId) ??
      null,
    [snapshot.accountDevices, snapshot.deviceId]
  );

  const sortedOtherDevices = useMemo(() => {
    const others = snapshot.accountDevices.filter(
      (d) => d.deviceId !== snapshot.deviceId
    );
    return [...others].sort((a, b) => {
      if (a.online !== b.online) {
        return a.online ? -1 : 1;
      }
      return b.lastSeenAt - a.lastSeenAt;
    });
  }, [snapshot.accountDevices, snapshot.deviceId]);

  const loggedInDeviceCount = 1 + sortedOtherDevices.length;

  const isEmailValid = EMAIL_VALIDATION_REGEX.test(email.trim());
  const canContinueEmail = isEmailValid && busyAction === null;
  const canUnlockSync =
    passphraseInput.trim().length >= 4 && busyAction === null;

  const selfPlatform = currentDeviceRecord?.platform ?? snapshot.platform;
  const selfName = currentDeviceRecord?.name || snapshot.deviceName;
  const selfStatusText = snapshot.e2eeUnlocked
    ? t.settingsNavAccountRealtime
    : formatRelayStateLabel(snapshot.relayState, t);

  return (
    <KeyboardAvoidingView
      style={styles.flexOne}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
      <ScrollView
        style={styles.scroll}
        contentContainerStyle={
          !snapshot.authSession ? styles.authScrollContent : styles.scrollContent
        }
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        {!snapshot.authSession ? (
          /* Signed-Out Claude-Inspired Thumb-Zone 2-Step Login Flow */
          <Animated.View
            style={[
              styles.authFlowContainer,
              styles.authFlowFullHeight,
              {
                opacity: stepTransitionAnim,
                transform: [
                  {
                    translateY: stepTransitionAnim.interpolate({
                      inputRange: [0, 1],
                      outputRange: [8, 0]
                    })
                  }
                ]
              }
            ]}
          >
            {loginStep === 'entry' ? (
              /* Step 1: Upper Brand Sanctuary + Bottom-Anchored Thumb Action Dock */
              <>
                <View style={styles.brandSanctuary}>
                  <View
                    style={[
                      styles.brandEmblemTile,
                      {
                        backgroundColor: palette.elevated,
                        borderColor: palette.hairline
                      },
                      !palette.isDark ? STUDIO_METRICS.cardShadowLight : null
                    ]}
                  >
                    <FugueMark size={38} color={palette.inkPrimary} />
                  </View>
                  <Text
                    style={[styles.loginTitle, { color: palette.inkPrimary }]}
                  >
                    {t.accountTitle}
                  </Text>
                  <Text
                    style={[
                      styles.loginSubtitle,
                      { color: palette.inkSecondary }
                    ]}
                  >
                    {t.accountLoginSubtitle}
                  </Text>
                  <View
                    style={[
                      styles.platformStripPill,
                      { backgroundColor: palette.field }
                    ]}
                  >
                    <Text
                      maxFontSizeMultiplier={
                        STUDIO_METRICS.maxChromeFontMultiplier
                      }
                      style={[
                        styles.platformStripText,
                        { color: palette.inkMuted }
                      ]}
                    >
                      {t.authPlatformStrip}
                    </Text>
                  </View>
                </View>

                <View style={styles.thumbActionDock}>
                  {errorMessage ? (
                    <View
                      style={[
                        styles.alertStrip,
                        { backgroundColor: palette.roseSoft }
                      ]}
                    >
                      <Text style={[styles.alertText, { color: palette.rose }]}>
                        {errorMessage}
                      </Text>
                    </View>
                  ) : null}

                  {/* Full-Width Pill OAuth Stack (Apple strictly iOS only) */}
                  <View style={styles.oauthStack}>
                    {Platform.OS === 'ios' ? (
                      <Pressable
                        disabled={busyAction !== null}
                        onPress={() => void handleAppleSignIn()}
                        style={({ pressed }) => [
                          styles.oauthBtn,
                          {
                            backgroundColor:
                              busyAction !== null
                                ? palette.field
                                : palette.ctaBg,
                            opacity: busyAction === null && pressed ? 0.86 : 1
                          }
                        ]}
                      >
                        {busyAction === 'apple' ? (
                          <ActivityIndicator
                            size="small"
                            color={palette.inkMuted}
                          />
                        ) : (
                          <AppleLogoIcon
                            size={17}
                            color={
                              busyAction !== null
                                ? palette.inkMuted
                                : palette.ctaFg
                            }
                          />
                        )}
                        <Text
                          maxFontSizeMultiplier={
                            STUDIO_METRICS.maxChromeFontMultiplier
                          }
                          style={[
                            styles.oauthBtnText,
                            {
                              color:
                                busyAction !== null
                                  ? palette.inkMuted
                                  : palette.ctaFg
                            }
                          ]}
                        >
                          {t.signInWithApple}
                        </Text>
                      </Pressable>
                    ) : null}

                    <Pressable
                      disabled={busyAction !== null}
                      onPress={() => void handleOAuthProvider('google')}
                      style={({ pressed }) => [
                        styles.oauthBtn,
                        {
                          backgroundColor:
                            busyAction !== null
                              ? palette.field
                              : palette.elevated,
                          borderWidth: STUDIO_METRICS.hairlineWidth,
                          borderColor:
                            busyAction !== null
                              ? palette.hairline
                              : palette.hairlineStrong,
                          opacity: busyAction === null && pressed ? 0.82 : 1
                        },
                        busyAction === null && !palette.isDark
                          ? STUDIO_METRICS.cardShadowLight
                          : null
                      ]}
                    >
                      {busyAction === 'google' ? (
                        <ActivityIndicator
                          size="small"
                          color={palette.inkMuted}
                        />
                      ) : (
                        <GoogleLogoIcon size={17} />
                      )}
                      <Text
                        maxFontSizeMultiplier={
                          STUDIO_METRICS.maxChromeFontMultiplier
                        }
                        style={[
                          styles.oauthBtnText,
                          {
                            color:
                              busyAction !== null
                                ? palette.inkMuted
                                : palette.inkPrimary
                          }
                        ]}
                      >
                        {t.continueWithGoogle}
                      </Text>
                    </Pressable>

                    <Pressable
                      disabled={busyAction !== null}
                      onPress={() => void handleOAuthProvider('github')}
                      style={({ pressed }) => [
                        styles.oauthBtn,
                        {
                          backgroundColor:
                            busyAction !== null
                              ? palette.field
                              : palette.elevated,
                          borderWidth: STUDIO_METRICS.hairlineWidth,
                          borderColor:
                            busyAction !== null
                              ? palette.hairline
                              : palette.hairlineStrong,
                          opacity: busyAction === null && pressed ? 0.82 : 1
                        },
                        busyAction === null && !palette.isDark
                          ? STUDIO_METRICS.cardShadowLight
                          : null
                      ]}
                    >
                      {busyAction === 'github' ? (
                        <ActivityIndicator
                          size="small"
                          color={palette.inkMuted}
                        />
                      ) : (
                        <GitHubLogoIcon
                          size={17}
                          color={
                            busyAction !== null
                              ? palette.inkMuted
                              : palette.inkPrimary
                          }
                        />
                      )}
                      <Text
                        maxFontSizeMultiplier={
                          STUDIO_METRICS.maxChromeFontMultiplier
                        }
                        style={[
                          styles.oauthBtnText,
                          {
                            color:
                              busyAction !== null
                                ? palette.inkMuted
                                : palette.inkPrimary
                          }
                        ]}
                      >
                        {t.continueWithGitHub}
                      </Text>
                    </Pressable>
                  </View>

                  {/* Clean Hairline Divider */}
                  <View style={styles.orDividerRow}>
                    <View
                      style={[
                        styles.orDividerLine,
                        { backgroundColor: palette.hairline }
                      ]}
                    />
                    <Text
                      maxFontSizeMultiplier={
                        STUDIO_METRICS.maxChromeFontMultiplier
                      }
                      style={[styles.orDividerText, { color: palette.inkMuted }]}
                    >
                      {t.authDividerOr}
                    </Text>
                    <View
                      style={[
                        styles.orDividerLine,
                        { backgroundColor: palette.hairline }
                      ]}
                    />
                  </View>

                  {/* Integrated Single-Pill Email Field with Embedded Submit Orb */}
                  <View
                    style={[
                      styles.emailPillContainer,
                      {
                        backgroundColor: palette.elevated,
                        borderWidth: emailFocused
                          ? 1.5
                          : STUDIO_METRICS.hairlineWidth,
                        borderColor: emailFocused
                          ? palette.accentTint
                          : palette.hairlineStrong
                      },
                      !palette.isDark ? STUDIO_METRICS.cardShadowLight : null
                    ]}
                  >
                    <TextInput
                      value={email}
                      onChangeText={(val) => {
                        setEmail(val);
                        if (errorMessage) {
                          setErrorMessage(null);
                        }
                      }}
                      placeholder={t.authEmailInputPlaceholder}
                      placeholderTextColor={palette.inkMuted}
                      keyboardType="email-address"
                      autoCapitalize="none"
                      autoCorrect={false}
                      autoComplete="email"
                      textContentType="emailAddress"
                      returnKeyType="go"
                      editable={busyAction === null}
                      onFocus={() => setEmailFocused(true)}
                      onBlur={() => setEmailFocused(false)}
                      onSubmitEditing={() => {
                        void handleContinueWithEmail();
                      }}
                      style={[
                        styles.emailPillInput,
                        { color: palette.inkPrimary }
                      ]}
                    />

                    <Pressable
                      disabled={!canContinueEmail}
                      onPress={() => void handleContinueWithEmail()}
                      hitSlop={4}
                      accessibilityRole="button"
                      accessibilityLabel={t.authContinueCta}
                      style={({ pressed }) => [
                        styles.emailOrbBtn,
                        {
                          backgroundColor: canContinueEmail
                            ? palette.ctaBg
                            : palette.field,
                          opacity: canContinueEmail && pressed ? 0.84 : 1
                        }
                      ]}
                    >
                      {busyAction === 'request_otp' ? (
                        <ActivityIndicator
                          size="small"
                          color={palette.inkMuted}
                        />
                      ) : (
                        <ArrowRightIcon
                          size={18}
                          color={
                            canContinueEmail ? palette.ctaFg : palette.inkMuted
                          }
                          strokeWidth={2}
                        />
                      )}
                    </Pressable>
                  </View>

                  <Text
                    maxFontSizeMultiplier={
                      STUDIO_METRICS.maxChromeFontMultiplier
                    }
                    style={[
                      styles.authPrivacyFooter,
                      { color: palette.inkMuted }
                    ]}
                  >
                    {t.authPrivacyFooter}
                  </Text>
                </View>
              </>
            ) : (
              /* Step 2: 6-Box Individual Digit OTP Verification */
              <>
                <View style={styles.otpMainStage}>
                  <View style={styles.otpHeader}>
                    <View
                      style={[
                        styles.otpIconBadge,
                        { backgroundColor: palette.accentSoft }
                      ]}
                    >
                      <LockShieldIcon size={24} color={palette.accentTint} />
                    </View>
                    <Text
                      style={[styles.otpTitle, { color: palette.inkPrimary }]}
                    >
                      {t.authOtpTitle}
                    </Text>
                    <Text
                      style={[
                        styles.otpSubtitle,
                        { color: palette.inkSecondary }
                      ]}
                    >
                      {t.authOtpSentSubtitle(email.trim())}
                    </Text>
                    <Pressable
                      disabled={busyAction === 'verify_otp'}
                      onPress={handleChangeEmail}
                      hitSlop={8}
                      style={({ pressed }) => [
                        styles.otpInlineChangeBtn,
                        {
                          opacity:
                            busyAction !== 'verify_otp' && pressed ? 0.7 : 1
                        }
                      ]}
                    >
                      <Text
                        maxFontSizeMultiplier={
                          STUDIO_METRICS.maxChromeFontMultiplier
                        }
                        style={[
                          styles.otpInlineChangeText,
                          {
                            color:
                              busyAction === 'verify_otp'
                                ? palette.inkMuted
                                : palette.accentTint
                          }
                        ]}
                      >
                        {t.authOtpChangeEmailCta}
                      </Text>
                    </Pressable>
                  </View>

                  <View style={styles.otpSection}>
                    {/* 6 Individual Digit Boxes Driven by Single Underlying TextInput */}
                    <Pressable
                      onPress={() => {
                        otpInputRef.current?.focus();
                      }}
                      style={styles.otpBoxesPressable}
                    >
                      {OTP_DIGIT_INDICES.map((index) => {
                        const digit = otpCode[index] ?? '';
                        const isActiveTarget =
                          otpFocused &&
                          (otpCode.length === index ||
                            (otpCode.length === 6 && index === 5));
                        return (
                          <View
                            key={index}
                            style={[
                              styles.otpDigitBox,
                              {
                                backgroundColor: errorMessage
                                  ? palette.roseSoft
                                  : isActiveTarget
                                    ? palette.accentSoft
                                    : palette.elevated,
                                borderWidth: isActiveTarget ? 2 : 1,
                                borderColor: errorMessage
                                  ? palette.rose
                                  : isActiveTarget
                                    ? palette.accentTint
                                    : palette.hairlineStrong
                              },
                              !palette.isDark && !isActiveTarget && !errorMessage
                                ? STUDIO_METRICS.cardShadowLight
                                : null
                            ]}
                          >
                            {digit ? (
                              <Text
                                maxFontSizeMultiplier={
                                  STUDIO_METRICS.maxChromeFontMultiplier
                                }
                                style={[
                                  styles.otpDigitText,
                                  {
                                    color: palette.inkPrimary,
                                    opacity:
                                      busyAction === 'verify_otp' ? 0.5 : 1
                                  }
                                ]}
                              >
                                {digit}
                              </Text>
                            ) : isActiveTarget ? (
                              <View
                                style={[
                                  styles.otpCursorBar,
                                  { backgroundColor: palette.accentTint }
                                ]}
                              />
                            ) : null}
                          </View>
                        );
                      })}

                      <TextInput
                        ref={otpInputRef}
                        value={otpCode}
                        onChangeText={(raw) => {
                          const digits = raw.replace(/\D+/g, '').slice(0, 6);
                          if (errorMessage) {
                            setErrorMessage(null);
                          }
                          setOtpCode(digits);
                          if (digits.length === 6) {
                            void submitOtpCode(digits);
                          }
                        }}
                        keyboardType="number-pad"
                        textContentType="oneTimeCode"
                        autoComplete="sms-otp"
                        maxLength={6}
                        autoFocus={true}
                        caretHidden={true}
                        editable={busyAction !== 'verify_otp'}
                        onFocus={() => setOtpFocused(true)}
                        onBlur={() => setOtpFocused(false)}
                        style={styles.otpHiddenInput}
                        accessibilityLabel={t.authOtpTitle}
                      />
                    </Pressable>

                    {/* devCodeHint One-Tap Fill Capsule (Test / Dev Environments Only) */}
                    {devCodeHint ? (
                      <Pressable
                        disabled={busyAction === 'verify_otp'}
                        onPress={() => {
                          const cleanCode = devCodeHint
                            .replace(/\D+/g, '')
                            .slice(0, 6);
                          if (cleanCode.length === 6) {
                            setErrorMessage(null);
                            setOtpCode(cleanCode);
                            void submitOtpCode(cleanCode);
                          }
                        }}
                        style={({ pressed }) => [
                          styles.devHintPill,
                          {
                            backgroundColor: palette.accentSoft,
                            borderWidth: STUDIO_METRICS.hairlineWidth,
                            borderColor: palette.hairline,
                            opacity:
                              busyAction !== 'verify_otp' && pressed ? 0.8 : 1
                          }
                        ]}
                      >
                        <Text
                          maxFontSizeMultiplier={
                            STUDIO_METRICS.maxChromeFontMultiplier
                          }
                          style={[
                            styles.devHintPillText,
                            { color: palette.accentTint }
                          ]}
                        >
                          {t.authOtpDevHintPill(devCodeHint)}
                        </Text>
                      </Pressable>
                    ) : null}
                  </View>

                  {busyAction === 'verify_otp' ? (
                    <View style={styles.verifyingRow}>
                      <ActivityIndicator
                        size="small"
                        color={palette.accentTint}
                      />
                      <Text
                        style={[
                          styles.verifyingText,
                          { color: palette.inkSecondary }
                        ]}
                      >
                        {t.authOtpVerifying}
                      </Text>
                    </View>
                  ) : null}

                  {errorMessage ? (
                    <View
                      style={[
                        styles.alertStrip,
                        { backgroundColor: palette.roseSoft }
                      ]}
                    >
                      <Text style={[styles.alertText, { color: palette.rose }]}>
                        {errorMessage}
                      </Text>
                    </View>
                  ) : null}

                  {/* Thumb-Reachable Resend Footer Directly Beneath OTP Block (Stays Above Soft Keyboard) */}
                  <View style={styles.otpFooterRow}>
                    {resendSeconds > 0 ? (
                      <Text
                        maxFontSizeMultiplier={
                          STUDIO_METRICS.maxChromeFontMultiplier
                        }
                        style={[
                          styles.otpCountdownText,
                          { color: palette.inkMuted }
                        ]}
                      >
                        {t.authOtpResendCountdown(resendSeconds)}
                      </Text>
                    ) : (
                      <Pressable
                        disabled={busyAction !== null}
                        onPress={() => void handleResendOtpCode()}
                        hitSlop={8}
                        style={({ pressed }) => [
                          styles.otpFooterActionBtn,
                          { opacity: busyAction === null && pressed ? 0.72 : 1 }
                        ]}
                      >
                        <Text
                          maxFontSizeMultiplier={
                            STUDIO_METRICS.maxChromeFontMultiplier
                          }
                          style={[
                            styles.otpResendText,
                            {
                              color:
                                busyAction !== null
                                  ? palette.inkMuted
                                  : palette.accentTint
                            }
                          ]}
                        >
                          {t.authOtpResendCta}
                        </Text>
                      </Pressable>
                    )}
                  </View>
                </View>
              </>
            )}
          </Animated.View>
        ) : (
          /* Signed-In Account & Devices View: Profile + Sync Password + Inline 7-Platform Logged-In Devices + Sign Out */
          <>
            {errorMessage ? (
              <View
                style={[
                  styles.alertStrip,
                  { backgroundColor: palette.roseSoft }
                ]}
              >
                <Text style={[styles.alertText, { color: palette.rose }]}>
                  {errorMessage}
                </Text>
              </View>
            ) : null}

            {statusMessage ? (
              <View
                style={[
                  styles.alertStrip,
                  { backgroundColor: palette.emeraldSoft }
                ]}
              >
                <CheckIcon size={15} color={palette.emerald} />
                <Text style={[styles.alertText, { color: palette.emerald }]}>
                  {statusMessage}
                </Text>
              </View>
            ) : null}

            {/* 1. User Profile Card */}
            <SettingsGroupSurface palette={palette}>
              <View style={styles.profileRow}>
                <View
                  style={[
                    styles.avatarCircle,
                    { backgroundColor: palette.accentSoft }
                  ]}
                >
                  <Text
                    maxFontSizeMultiplier={
                      STUDIO_METRICS.maxChromeFontMultiplier
                    }
                    style={[
                      styles.avatarInitialText,
                      { color: palette.accentTint }
                    ]}
                  >
                    {(
                      snapshot.authSession.user.displayName ||
                      snapshot.authSession.user.email ||
                      'F'
                    )
                      .trim()
                      .charAt(0)
                      .toUpperCase()}
                  </Text>
                </View>
                <View style={styles.profileTextCol}>
                  <Text
                    numberOfLines={1}
                    style={[styles.profileName, { color: palette.inkPrimary }]}
                  >
                    {snapshot.authSession.user.displayName ||
                      snapshot.authSession.user.email}
                  </Text>
                  <Text
                    numberOfLines={1}
                    style={[
                      styles.profileEmail,
                      { color: palette.inkSecondary }
                    ]}
                  >
                    {snapshot.authSession.user.email}
                  </Text>
                  {(() => {
                    const isSyncLocked = !snapshot.e2eeUnlocked;
                    const isSyncHealthy =
                      !isSyncLocked && snapshot.relayState === 'connected';
                    return (
                      <View
                        style={[
                          styles.serverStatusBadge,
                          {
                            backgroundColor: isSyncHealthy
                              ? palette.emeraldSoft
                              : palette.amberSoft
                          }
                        ]}
                      >
                        <View
                          style={[
                            styles.relayDot,
                            {
                              backgroundColor: isSyncHealthy
                                ? palette.emerald
                                : palette.amber
                            }
                          ]}
                        />
                        <Text
                          numberOfLines={1}
                          style={[
                            styles.serverStatusText,
                            {
                              color: isSyncHealthy
                                ? palette.emerald
                                : palette.amber
                            }
                          ]}
                        >
                          {isSyncLocked
                            ? t.authSyncLockedBadge
                            : `${t.authSignedInBadge} · ${formatRelayStateLabel(snapshot.relayState, t)}`}
                        </Text>
                      </View>
                    );
                  })()}
                </View>
              </View>
            </SettingsGroupSurface>

            {/* 2. Sync Password Section (Progressive Disclosure — Zero Dead Gray Wall) */}
            <View style={styles.syncSection}>
              <SettingsSectionHeader
                title={t.syncPasswordTitle}
                palette={palette}
              />

              {!snapshot.e2eeUnlocked ? (
                !passphraseExpanded ? (
                  <SettingsGroupSurface palette={palette}>
                    <View style={styles.unlockedSyncRow}>
                      <View
                        style={[
                          styles.syncIconPill,
                          { backgroundColor: palette.accentSoft }
                        ]}
                      >
                        <LockShieldIcon size={17} color={palette.accentTint} />
                      </View>
                      <View style={styles.unlockedSyncTextCol}>
                        <Text
                          style={[
                            styles.unlockedSyncTitle,
                            { color: palette.inkPrimary }
                          ]}
                        >
                          {t.authUnlockSectionAction}
                        </Text>
                        <Text
                          numberOfLines={2}
                          style={[
                            styles.unlockedSyncSub,
                            { color: palette.inkSecondary }
                          ]}
                        >
                          {t.syncPasswordNote}
                        </Text>
                      </View>
                      <Pressable
                        hitSlop={8}
                        onPress={() => {
                          triggerSelectionHaptic(snapshot.hapticsEnabled);
                          setPassphraseExpanded(true);
                          setTimeout(() => {
                            passphraseInputRef.current?.focus();
                          }, 80);
                        }}
                        style={({ pressed }) => [
                          styles.unlockTogglePill,
                          {
                            backgroundColor: palette.ctaBg,
                            opacity: pressed ? 0.84 : 1
                          }
                        ]}
                      >
                        <Text
                          maxFontSizeMultiplier={
                            STUDIO_METRICS.maxChromeFontMultiplier
                          }
                          style={[
                            styles.unlockTogglePillText,
                            { color: palette.ctaFg }
                          ]}
                        >
                          {t.authUnlockSetupCta}
                        </Text>
                      </Pressable>
                    </View>
                  </SettingsGroupSurface>
                ) : (
                  <>
                    <SettingsGroupSurface palette={palette}>
                      <View style={styles.passphraseFieldWrap}>
                        <TextInput
                          ref={passphraseInputRef}
                          value={passphraseInput}
                          onChangeText={setPassphraseInput}
                          placeholder={t.e2eePassphrasePlaceholder}
                          placeholderTextColor={palette.inkMuted}
                          secureTextEntry={!showPassphrase}
                          autoCapitalize="none"
                          autoCorrect={false}
                          returnKeyType="done"
                          onSubmitEditing={() => {
                            if (canUnlockSync) {
                              void handleUnlockSync();
                            }
                          }}
                          style={[
                            styles.passphraseInput,
                            { color: palette.inkPrimary }
                          ]}
                        />
                        <Pressable
                          onPress={() => {
                            triggerSelectionHaptic(snapshot.hapticsEnabled);
                            setShowPassphrase((prev) => !prev);
                          }}
                          hitSlop={6}
                          style={styles.passphraseEyeBtn}
                        >
                          {showPassphrase ? (
                            <EyeOffIcon
                              size={18}
                              color={palette.inkSecondary}
                            />
                          ) : (
                            <EyeIcon size={18} color={palette.inkSecondary} />
                          )}
                        </Pressable>
                      </View>
                    </SettingsGroupSurface>

                    <Text
                      style={[styles.syncPlainNote, { color: palette.inkMuted }]}
                    >
                      {t.syncPasswordNote}
                    </Text>

                    <Pressable
                      disabled={!canUnlockSync}
                      onPress={() => void handleUnlockSync()}
                      style={({ pressed }) => [
                        styles.primarySubmitBtn,
                        {
                          backgroundColor: canUnlockSync
                            ? palette.ctaBg
                            : palette.field,
                          opacity: canUnlockSync && pressed ? 0.86 : 1
                        }
                      ]}
                    >
                      {busyAction === 'unlock_sync' ? (
                        <ActivityIndicator
                          size="small"
                          color={palette.inkMuted}
                        />
                      ) : (
                        <LockShieldIcon
                          size={16}
                          color={
                            canUnlockSync ? palette.ctaFg : palette.inkMuted
                          }
                        />
                      )}
                      <Text
                        maxFontSizeMultiplier={
                          STUDIO_METRICS.maxChromeFontMultiplier
                        }
                        style={[
                          styles.primarySubmitText,
                          {
                            color: canUnlockSync
                              ? palette.ctaFg
                              : palette.inkMuted
                          }
                        ]}
                      >
                        {t.unlockAndSync}
                      </Text>
                    </Pressable>
                  </>
                )
              ) : (
                <SettingsGroupSurface palette={palette}>
                  <View style={styles.unlockedSyncRow}>
                    <View style={styles.iconSlot}>
                      <LockShieldIcon size={18} color={palette.emerald} />
                    </View>
                    <View style={styles.unlockedSyncTextCol}>
                      <Text
                        style={[
                          styles.unlockedSyncTitle,
                          { color: palette.inkPrimary }
                        ]}
                      >
                        {t.settingsNavAccountRealtime}
                      </Text>
                      <Text
                        style={[
                          styles.unlockedSyncSub,
                          { color: palette.inkSecondary }
                        ]}
                      >
                        {t.syncPasswordNote}
                      </Text>
                    </View>

                    <Pressable
                      disabled={snapshot.syncInFlight || busyAction !== null}
                      onPress={() => void handleRefreshSync()}
                      hitSlop={6}
                      style={({ pressed }) => [
                        styles.inlineIconAction,
                        {
                          backgroundColor: pressed
                            ? palette.pressed
                            : 'transparent'
                        }
                      ]}
                      accessibilityLabel={t.syncNow}
                    >
                      {snapshot.syncInFlight ||
                      busyAction === 'refresh_sync' ? (
                        <ActivityIndicator
                          size="small"
                          color={palette.inkSecondary}
                        />
                      ) : (
                        <RefreshIcon size={17} color={palette.inkSecondary} />
                      )}
                    </Pressable>
                  </View>

                  {snapshot.keyFingerprint ? (
                    <>
                      <SettingsHairline palette={palette} insetLeft={52} />
                      <Pressable
                        onPress={() => void handleCopyFingerprint()}
                        style={({ pressed }) => [
                          styles.fingerprintRow,
                          {
                            backgroundColor: pressed
                              ? palette.pressed
                              : 'transparent'
                          }
                        ]}
                      >
                        <Text
                          style={[
                            styles.fingerprintLabel,
                            { color: palette.inkSecondary }
                          ]}
                        >
                          {t.keyFingerprintLabel}
                        </Text>
                        <View style={styles.fingerprintRight}>
                          <Text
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
                          {fingerprintCopied ? (
                            <CheckIcon size={15} color={palette.emerald} />
                          ) : (
                            <CopyIcon size={15} color={palette.inkMuted} />
                          )}
                        </View>
                      </Pressable>
                    </>
                  ) : null}
                </SettingsGroupSurface>
              )}
            </View>

            {/* 3. Inline 7-Platform Logged-In Devices Manager */}
            <View>
              <SettingsSectionHeader
                title={`${t.settingsNavDevices} (${loggedInDeviceCount})`}
                palette={palette}
                rightAccessory={
                  <View style={styles.devicesHeaderActions}>
                    {loggedInDeviceCount >= 4 ? (
                      <Pressable
                        onPress={() => {
                          triggerSelectionHaptic(snapshot.hapticsEnabled);
                          onOpenLoggedInDevices();
                        }}
                        hitSlop={8}
                        style={styles.headerMiniAction}
                        accessibilityLabel={t.devicesSearchPlaceholder}
                      >
                        <SearchIcon size={15} color={palette.inkMuted} />
                      </Pressable>
                    ) : null}
                    <Pressable
                      disabled={busyAction === 'refresh_devices'}
                      onPress={() => void handleRefreshDevices()}
                      hitSlop={8}
                      style={styles.headerMiniAction}
                      accessibilityLabel={t.retry}
                    >
                      {busyAction === 'refresh_devices' ? (
                        <ActivityIndicator
                          size="small"
                          color={palette.inkMuted}
                        />
                      ) : (
                        <RefreshIcon size={15} color={palette.inkMuted} />
                      )}
                    </Pressable>
                  </View>
                }
              />

              <SettingsGroupSurface palette={palette}>
                {/* Current Device Row (Protected — cannot kick self) */}
                <View style={styles.deviceRow}>
                  <View style={styles.iconSlot}>
                    <PlatformDeviceIcon
                      platform={selfPlatform}
                      size={19}
                      color={palette.inkPrimary}
                    />
                    <View
                      style={[
                        styles.onlineCornerDot,
                        {
                          backgroundColor: palette.emerald,
                          borderColor: palette.settingsCardBg
                        }
                      ]}
                    />
                  </View>

                  <View style={styles.deviceTextCol}>
                    <View style={styles.deviceTitleRow}>
                      <Text
                        numberOfLines={1}
                        style={[
                          styles.deviceName,
                          { color: palette.inkPrimary }
                        ]}
                      >
                        {selfName}
                      </Text>
                      <View
                        style={[
                          styles.microTag,
                          { backgroundColor: palette.accentSoft }
                        ]}
                      >
                        <Text
                          maxFontSizeMultiplier={
                            STUDIO_METRICS.maxChromeFontMultiplier
                          }
                          style={[
                            styles.microTagText,
                            { color: palette.accentTint }
                          ]}
                        >
                          {t.devicesCurrentBadge}
                        </Text>
                      </View>
                    </View>
                    <Text
                      numberOfLines={1}
                      style={[
                        styles.deviceSubText,
                        { color: palette.inkSecondary }
                      ]}
                    >
                      {(() => {
                        const platformLabel = formatDevicePlatformLabel(
                          selfPlatform,
                          t
                        );
                        return selfName
                          .toLowerCase()
                          .includes(platformLabel.toLowerCase())
                          ? selfStatusText
                          : `${platformLabel} · ${selfStatusText}`;
                      })()}
                    </Text>
                  </View>
                </View>

                {/* Other Logged-In Devices (Sorted Online-First, Swipe or Tap to Revoke) */}
                {sortedOtherDevices.map((dev) => {
                  const statusSummary = dev.online
                    ? t.devicesOnlineActiveNow
                    : t.devicesLastActiveAt(
                        formatRelativeTimestamp(dev.lastSeenAt, locale)
                      );

                  return (
                    <React.Fragment key={dev.deviceId}>
                      <SettingsHairline palette={palette} insetLeft={52} />
                      <Swipeable
                        ref={(inst) => {
                          if (inst) {
                            swipeableRefs.current.set(dev.deviceId, inst);
                          } else {
                            swipeableRefs.current.delete(dev.deviceId);
                          }
                        }}
                        onSwipeableWillOpen={() => {
                          for (const [
                            id,
                            inst
                          ] of swipeableRefs.current.entries()) {
                            if (id !== dev.deviceId) {
                              inst?.close();
                            }
                          }
                        }}
                        overshootRight={false}
                        renderRightActions={() => (
                          <Pressable
                            onPress={() => {
                              triggerWarningHaptic(snapshot.hapticsEnabled);
                              setInspectingDevice(dev);
                            }}
                            style={styles.swipeRevokeAction}
                          >
                            <TrashIcon size={17} color="#FFFFFF" />
                            <Text
                              maxFontSizeMultiplier={
                                STUDIO_METRICS.maxChromeFontMultiplier
                              }
                              style={styles.swipeRevokeText}
                            >
                              {t.devicesSwipeRevoke}
                            </Text>
                          </Pressable>
                        )}
                      >
                        <Pressable
                          onPress={() => {
                            triggerSelectionHaptic(snapshot.hapticsEnabled);
                            setInspectingDevice(dev);
                          }}
                          style={({ pressed }) => [
                            styles.deviceRow,
                            {
                              backgroundColor: pressed
                                ? palette.pressed
                                : palette.settingsCardBg
                            }
                          ]}
                        >
                          <View style={styles.iconSlot}>
                            <PlatformDeviceIcon
                              platform={dev.platform}
                              size={19}
                              color={
                                dev.online
                                  ? palette.inkPrimary
                                  : palette.inkSecondary
                              }
                            />
                            {dev.online ? (
                              <View
                                style={[
                                  styles.onlineCornerDot,
                                  {
                                    backgroundColor: palette.emerald,
                                    borderColor: palette.settingsCardBg
                                  }
                                ]}
                              />
                            ) : null}
                          </View>

                          <View style={styles.deviceTextCol}>
                            <View style={styles.deviceTitleRow}>
                              <Text
                                numberOfLines={1}
                                style={[
                                  styles.deviceName,
                                  {
                                    color: dev.online
                                      ? palette.inkPrimary
                                      : palette.inkSecondary
                                  }
                                ]}
                              >
                                {dev.name}
                              </Text>

                              {dev.isHostNode ? (
                                <View
                                  style={[
                                    styles.microTag,
                                    { backgroundColor: palette.field }
                                  ]}
                                >
                                  <Text
                                    maxFontSizeMultiplier={
                                      STUDIO_METRICS.maxChromeFontMultiplier
                                    }
                                    style={[
                                      styles.microTagText,
                                      { color: palette.inkSecondary }
                                    ]}
                                  >
                                    {t.devicesHostNodeBadge}
                                  </Text>
                                </View>
                              ) : null}
                            </View>

                            <Text
                              numberOfLines={1}
                              style={[
                                styles.deviceSubText,
                                {
                                  color: dev.online
                                    ? palette.inkSecondary
                                    : palette.inkMuted
                                }
                              ]}
                            >
                              {formatDevicePlatformLabel(dev.platform, t)} ·{' '}
                              {statusSummary}
                            </Text>
                          </View>

                          <ChevronRightIcon
                            size={14}
                            color={palette.inkMuted}
                          />
                        </Pressable>
                      </Swipeable>
                    </React.Fragment>
                  );
                })}
              </SettingsGroupSurface>
            </View>

            {/* 4. Sign Out Danger Card */}
            <SettingsGroupSurface palette={palette}>
              <Pressable
                onPress={() => {
                  triggerWarningHaptic(snapshot.hapticsEnabled);
                  void store.logout();
                }}
                style={({ pressed }) => [
                  styles.signOutBtn,
                  {
                    backgroundColor: pressed ? palette.pressed : 'transparent'
                  }
                ]}
              >
                <Text
                  maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                  style={[styles.signOutText, { color: palette.rose }]}
                >
                  {t.signOut}
                </Text>
              </Pressable>
            </SettingsGroupSurface>
          </>
        )}
      </ScrollView>

      {/* Device Detail & 2-Step Revoke Confirmation Bottom Sheet */}
      <Modal
        visible={inspectingDevice !== null}
        transparent
        statusBarTranslucent={true}
        animationType="fade"
        onRequestClose={closeInspectingDevice}
      >
        <View style={[styles.sheetScrim, { backgroundColor: palette.scrim }]}>
          <Pressable
            style={styles.flexOne}
            onPress={closeInspectingDevice}
          />
          {inspectingDevice ? (
            <View
              style={[
                styles.sheetContainer,
                {
                  backgroundColor: palette.settingsCardBg,
                  paddingBottom: Math.max(
                    STUDIO_SPACING.section,
                    insets.bottom + STUDIO_SPACING.lg
                  )
                }
              ]}
            >
              <View
                style={[
                  styles.sheetHandle,
                  { backgroundColor: palette.hairlineStrong }
                ]}
              />

              <View style={styles.sheetDeviceHeader}>
                <PlatformDeviceIcon
                  platform={inspectingDevice.platform}
                  size={22}
                  color={palette.inkPrimary}
                />
                <View style={styles.sheetHeaderTextCol}>
                  <Text
                    style={[
                      styles.sheetDeviceTitle,
                      { color: palette.inkPrimary }
                    ]}
                  >
                    {inspectingDevice.name}
                  </Text>
                  <Text
                    style={[
                      styles.sheetDeviceMeta,
                      {
                        color: palette.inkMuted,
                        fontFamily: STUDIO_METRICS.monoFont
                      }
                    ]}
                  >
                    {formatDevicePlatformLabel(inspectingDevice.platform, t)} ·{' '}
                    {inspectingDevice.deviceId}
                  </Text>
                  <View style={styles.sheetPresenceRow}>
                    <View
                      style={[
                        styles.sheetPresenceDot,
                        {
                          backgroundColor: inspectingDevice.online
                            ? palette.emerald
                            : palette.inkMuted
                        }
                      ]}
                    />
                    <Text
                      style={[
                        styles.sheetPresenceText,
                        { color: palette.inkSecondary }
                      ]}
                    >
                      {inspectingDevice.online ? t.hostOnline : t.hostOffline}
                      {' · '}
                      {t.devicesLastActiveAt(
                        formatRelativeTimestamp(
                          inspectingDevice.lastSeenAt,
                          locale
                        )
                      )}
                      {inspectingDevice.isHostNode
                        ? ` · ${t.devicesHostNodeBadge}`
                        : ''}
                    </Text>
                  </View>
                </View>
              </View>

              <View
                style={[
                  styles.sheetDivider,
                  { backgroundColor: palette.hairline }
                ]}
              />

              <Text
                style={[
                  styles.revokeConfirmTitle,
                  { color: palette.inkPrimary }
                ]}
              >
                {t.devicesRevokeConfirmTitle}
              </Text>
              <Text
                style={[
                  styles.revokeConfirmDesc,
                  { color: palette.inkSecondary }
                ]}
              >
                {t.devicesRevokeConfirmMessage(inspectingDevice.name)}
              </Text>

              <View style={styles.sheetActionsRow}>
                <Pressable
                  disabled={revokingDeviceId !== null}
                  onPress={closeInspectingDevice}
                  style={({ pressed }) => [
                    styles.sheetCancelBtn,
                    {
                      backgroundColor: palette.field,
                      opacity: pressed ? 0.82 : 1
                    }
                  ]}
                >
                  <Text
                    maxFontSizeMultiplier={
                      STUDIO_METRICS.maxChromeFontMultiplier
                    }
                    style={[
                      styles.sheetCancelText,
                      { color: palette.inkPrimary }
                    ]}
                  >
                    {t.cancel}
                  </Text>
                </Pressable>

                <Pressable
                  disabled={revokingDeviceId !== null}
                  onPress={() => void handleConfirmRevoke(inspectingDevice)}
                  style={({ pressed }) => [
                    styles.sheetRevokeBtn,
                    {
                      backgroundColor: '#BE123C',
                      opacity: pressed ? 0.85 : 1
                    }
                  ]}
                >
                  {revokingDeviceId === inspectingDevice.deviceId ? (
                    <ActivityIndicator size="small" color="#FFFFFF" />
                  ) : (
                    <TrashIcon size={17} color="#FFFFFF" />
                  )}
                  <Text
                    maxFontSizeMultiplier={
                      STUDIO_METRICS.maxChromeFontMultiplier
                    }
                    style={styles.sheetRevokeText}
                  >
                    {t.devicesRevokeButton}
                  </Text>
                </Pressable>
              </View>
            </View>
          ) : null}
        </View>
      </Modal>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  flexOne: {
    flex: 1
  },
  scroll: {
    flex: 1
  },
  scrollContent: {
    paddingHorizontal: STUDIO_SPACING.xl,
    paddingTop: STUDIO_SPACING.lg,
    paddingBottom: STUDIO_SPACING.section,
    gap: STUDIO_SPACING.xxl
  },
  authScrollContent: {
    flexGrow: 1,
    paddingHorizontal: STUDIO_SPACING.xl,
    paddingTop: STUDIO_SPACING.lg,
    paddingBottom: STUDIO_SPACING.xl
  },
  authFlowContainer: {
    width: '100%',
    maxWidth: 420,
    alignSelf: 'center',
    gap: STUDIO_SPACING.xl
  },
  authFlowFullHeight: {
    flexGrow: 1,
    justifyContent: 'space-between'
  },
  brandSanctuary: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: STUDIO_SPACING.xxl
  },
  brandEmblemTile: {
    width: 72,
    height: 72,
    borderRadius: 22,
    borderWidth: STUDIO_METRICS.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center'
  },
  loginTitle: {
    fontSize: 28,
    fontWeight: '700',
    letterSpacing: -0.5,
    marginTop: 18,
    textAlign: 'center'
  },
  loginSubtitle: {
    fontSize: 15,
    lineHeight: 22,
    marginTop: 8,
    maxWidth: 290,
    textAlign: 'center'
  },
  platformStripPill: {
    marginTop: 14,
    paddingHorizontal: 12,
    paddingVertical: 5,
    borderRadius: 999
  },
  platformStripText: {
    fontSize: 12,
    fontWeight: '500',
    letterSpacing: 0.2
  },
  thumbActionDock: {
    width: '100%',
    gap: 12,
    paddingTop: STUDIO_SPACING.md
  },
  alertStrip: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: STUDIO_SPACING.lg,
    paddingVertical: STUDIO_SPACING.md,
    borderRadius: STUDIO_METRICS.radiusSm,
    gap: STUDIO_SPACING.md
  },
  alertText: {
    flex: 1,
    fontSize: 13,
    fontWeight: '500',
    lineHeight: 18
  },
  oauthStack: {
    gap: 10
  },
  oauthBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    height: 52,
    minHeight: Math.max(52, STUDIO_METRICS.platformTouchTarget),
    borderRadius: STUDIO_METRICS.ctaPillRadius,
    paddingHorizontal: STUDIO_SPACING.xl,
    gap: 10
  },
  oauthBtnText: {
    fontSize: 15.5,
    fontWeight: '600'
  },
  orDividerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: STUDIO_SPACING.md,
    paddingVertical: 4
  },
  orDividerLine: {
    flex: 1,
    height: STUDIO_METRICS.hairlineWidth
  },
  orDividerText: {
    fontSize: 12.5,
    fontWeight: '500'
  },
  emailPillContainer: {
    flexDirection: 'row',
    alignItems: 'center',
    height: 54,
    borderRadius: 27,
    paddingLeft: 20,
    paddingRight: 7,
    gap: STUDIO_SPACING.sm
  },
  emailPillInput: {
    flex: 1,
    minWidth: 0,
    height: '100%',
    fontSize: 15.5,
    paddingVertical: 10
  },
  emailOrbBtn: {
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: 'center',
    justifyContent: 'center'
  },
  authPrivacyFooter: {
    fontSize: 12,
    lineHeight: 16,
    textAlign: 'center',
    marginTop: 4
  },
  otpMainStage: {
    flex: 1,
    justifyContent: 'center',
    gap: STUDIO_SPACING.xl,
    paddingBottom: STUDIO_SPACING.xl
  },
  otpHeader: {
    alignItems: 'center'
  },
  otpIconBadge: {
    width: 52,
    height: 52,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 14
  },
  otpTitle: {
    fontSize: 24,
    fontWeight: '700',
    letterSpacing: -0.4,
    textAlign: 'center'
  },
  otpSubtitle: {
    fontSize: 15,
    lineHeight: 21,
    marginTop: 8,
    textAlign: 'center'
  },
  otpInlineChangeBtn: {
    marginTop: 6,
    minHeight: 44,
    paddingHorizontal: 14,
    alignItems: 'center',
    justifyContent: 'center'
  },
  otpInlineChangeText: {
    fontSize: 14,
    fontWeight: '600'
  },
  otpSection: {
    width: '100%',
    alignItems: 'center'
  },
  otpBoxesPressable: {
    position: 'relative',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8
  },
  otpDigitBox: {
    width: 46,
    height: 56,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center'
  },
  otpCursorBar: {
    width: 2,
    height: 22,
    borderRadius: 1
  },
  otpDigitText: {
    fontSize: 22,
    fontWeight: '600',
    fontVariant: ['tabular-nums']
  },
  otpHiddenInput: {
    ...StyleSheet.absoluteFillObject,
    opacity: 0.01,
    color: 'transparent',
    fontSize: 16
  },
  devHintPill: {
    marginTop: 18,
    minHeight: 38,
    paddingHorizontal: 14,
    borderRadius: 999,
    alignSelf: 'center',
    alignItems: 'center',
    justifyContent: 'center'
  },
  devHintPillText: {
    fontSize: 13,
    fontWeight: '600',
    fontVariant: ['tabular-nums']
  },
  verifyingRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: STUDIO_SPACING.sm
  },
  verifyingText: {
    fontSize: 13.5,
    fontWeight: '500'
  },
  otpFooterRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 12,
    minHeight: 44,
    paddingBottom: 4
  },
  otpCountdownText: {
    fontSize: 13.5,
    fontWeight: '500',
    fontVariant: ['tabular-nums']
  },
  otpFooterActionBtn: {
    minHeight: 44,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 8
  },
  otpResendText: {
    fontSize: 14,
    fontWeight: '600'
  },
  primarySubmitBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    height: 50,
    minHeight: Math.max(48, STUDIO_METRICS.platformTouchTarget),
    borderRadius: STUDIO_METRICS.ctaPillRadius,
    gap: STUDIO_SPACING.md
  },
  primarySubmitText: {
    fontSize: 15,
    fontWeight: '600'
  },
  profileRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingVertical: 16,
    gap: 12
  },
  avatarCircle: {
    width: 48,
    height: 48,
    borderRadius: 24,
    alignItems: 'center',
    justifyContent: 'center'
  },
  avatarInitialText: {
    fontSize: 18,
    fontWeight: '700'
  },
  profileTextCol: {
    flex: 1,
    minWidth: 0,
    gap: 2
  },
  profileName: {
    fontSize: 16,
    fontWeight: '600'
  },
  profileEmail: {
    fontSize: 13.5
  },
  serverStatusBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    marginTop: 4,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 999,
    gap: 6
  },
  relayDot: {
    width: 6,
    height: 6,
    borderRadius: 3
  },
  serverStatusText: {
    fontSize: 11.5,
    fontWeight: '600'
  },
  syncIconPill: {
    width: 34,
    height: 34,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center'
  },
  unlockTogglePill: {
    minHeight: 38,
    paddingHorizontal: 14,
    borderRadius: 999,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0
  },
  unlockTogglePillText: {
    fontSize: 13,
    fontWeight: '600'
  },
  syncSection: {
    gap: STUDIO_SPACING.md
  },
  syncPlainNote: {
    fontSize: 12.5,
    lineHeight: 18,
    paddingHorizontal: STUDIO_SPACING.xs
  },
  passphraseFieldWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 50,
    paddingLeft: 16,
    paddingRight: STUDIO_SPACING.xs
  },
  passphraseInput: {
    flex: 1,
    fontSize: 15,
    paddingVertical: 12
  },
  passphraseEyeBtn: {
    width: STUDIO_METRICS.platformTouchTarget,
    height: STUDIO_METRICS.platformTouchTarget,
    alignItems: 'center',
    justifyContent: 'center'
  },
  unlockedSyncRow: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 54,
    paddingLeft: 16,
    paddingRight: STUDIO_SPACING.md,
    paddingVertical: 12,
    gap: STUDIO_SPACING.md
  },
  iconSlot: {
    width: 24,
    height: 24,
    alignItems: 'center',
    justifyContent: 'center'
  },
  unlockedSyncTextCol: {
    flex: 1,
    minWidth: 0,
    gap: 2
  },
  unlockedSyncTitle: {
    fontSize: 15.5,
    fontWeight: '600'
  },
  unlockedSyncSub: {
    fontSize: 12.5,
    lineHeight: 17
  },
  inlineIconAction: {
    width: STUDIO_METRICS.platformTouchTarget,
    height: STUDIO_METRICS.platformTouchTarget,
    borderRadius: STUDIO_METRICS.radiusSm,
    alignItems: 'center',
    justifyContent: 'center'
  },
  fingerprintRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    minHeight: 46,
    paddingLeft: 52,
    paddingRight: 16,
    paddingVertical: 10,
    gap: STUDIO_SPACING.md
  },
  fingerprintLabel: {
    fontSize: 13,
    flexShrink: 1
  },
  fingerprintRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: STUDIO_SPACING.sm
  },
  fingerprintHex: {
    fontSize: 13,
    fontWeight: '600',
    letterSpacing: 0.6
  },
  devicesHeaderActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: STUDIO_SPACING.md
  },
  headerMiniAction: {
    width: 28,
    height: 28,
    alignItems: 'center',
    justifyContent: 'center'
  },
  deviceRow: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 56,
    paddingHorizontal: 16,
    paddingVertical: 12,
    gap: STUDIO_SPACING.md
  },
  onlineCornerDot: {
    position: 'absolute',
    right: -2,
    bottom: -2,
    width: 8,
    height: 8,
    borderRadius: 4,
    borderWidth: 1.5
  },
  deviceTextCol: {
    flex: 1,
    minWidth: 0,
    gap: 2
  },
  deviceTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: STUDIO_SPACING.sm
  },
  deviceName: {
    fontSize: 15,
    fontWeight: '600',
    flexShrink: 1
  },
  microTag: {
    paddingHorizontal: STUDIO_SPACING.md,
    paddingVertical: 2,
    borderRadius: STUDIO_METRICS.radiusPill
  },
  microTagText: {
    fontSize: 11,
    fontWeight: '600'
  },
  deviceSubText: {
    fontSize: 12.5,
    flexShrink: 1
  },
  swipeRevokeAction: {
    backgroundColor: '#BE123C',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: STUDIO_SPACING.xl,
    gap: STUDIO_SPACING.xs
  },
  swipeRevokeText: {
    color: '#FFFFFF',
    fontSize: 13.5,
    fontWeight: '600'
  },
  signOutBtn: {
    minHeight: 50,
    alignItems: 'center',
    justifyContent: 'center'
  },
  signOutText: {
    fontSize: 15.5,
    fontWeight: '600'
  },
  sheetScrim: {
    flex: 1,
    justifyContent: 'flex-end'
  },
  sheetContainer: {
    borderTopLeftRadius: STUDIO_METRICS.radiusLg,
    borderTopRightRadius: STUDIO_METRICS.radiusLg,
    paddingHorizontal: STUDIO_SPACING.xl,
    paddingTop: STUDIO_SPACING.lg,
    gap: STUDIO_SPACING.lg
  },
  sheetHandle: {
    alignSelf: 'center',
    width: 36,
    height: 4,
    borderRadius: 2,
    marginBottom: STUDIO_SPACING.xs
  },
  sheetDeviceHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: STUDIO_SPACING.lg
  },
  sheetHeaderTextCol: {
    flex: 1,
    minWidth: 0,
    gap: STUDIO_SPACING.xs
  },
  sheetDeviceTitle: {
    fontSize: 16.5,
    fontWeight: '600'
  },
  sheetDeviceMeta: {
    fontSize: 12
  },
  sheetPresenceRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: STUDIO_SPACING.sm,
    marginTop: 2
  },
  sheetPresenceDot: {
    width: 6,
    height: 6,
    borderRadius: 3
  },
  sheetPresenceText: {
    flex: 1,
    fontSize: 12.5,
    lineHeight: 18
  },
  sheetDivider: {
    height: STUDIO_METRICS.hairlineWidth
  },
  revokeConfirmTitle: {
    fontSize: 15,
    fontWeight: '600'
  },
  revokeConfirmDesc: {
    fontSize: 13.5,
    lineHeight: 20
  },
  sheetActionsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: STUDIO_SPACING.md,
    marginTop: STUDIO_SPACING.xs
  },
  sheetCancelBtn: {
    flex: 1,
    minHeight: Math.max(48, STUDIO_METRICS.platformTouchTarget),
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center'
  },
  sheetCancelText: {
    fontSize: 14.5,
    fontWeight: '600'
  },
  sheetRevokeBtn: {
    flex: 1.3,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: Math.max(48, STUDIO_METRICS.platformTouchTarget),
    borderRadius: 14,
    gap: STUDIO_SPACING.md
  },
  sheetRevokeText: {
    color: '#FFFFFF',
    fontSize: 14.5,
    fontWeight: '600'
  }
});
