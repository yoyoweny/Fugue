import React, { useEffect, useRef, useState } from 'react';
import {
  AccessibilityInfo,
  Animated,
  Easing,
  KeyboardAvoidingView,
  Linking,
  Platform,
  ScrollView,
  StyleSheet,
  TextInput
} from 'react-native';
import { formatLocalizedErrorMessage } from '../../i18n/mobile-i18n';
import { STUDIO_METRICS, STUDIO_SPACING } from '../../theme/monochrome-studio';
import {
  performNativeAppleSignIn,
  triggerSelectionHaptic,
  triggerSuccessHaptic,
  triggerWarningHaptic
} from '../../utils/native-bridge';
import {
  AccountEntryStep,
  EMAIL_VALIDATION_REGEX
} from './account/AccountEntryStep';
import { AccountOtpStep } from './account/AccountOtpStep';
import { AccountSignedInView } from './account/AccountSignedInView';
import type { SettingsSubScreenCommonProps } from './SettingsShared';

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
  const [loginStep, setLoginStep] = useState<'entry' | 'otp'>('entry');
  const [email, setEmail] = useState('');
  const [otpCode, setOtpCode] = useState('');
  const [devCodeHint, setDevCodeHint] = useState<string | null>(null);
  const [resendSeconds, setResendSeconds] = useState(0);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [reduceMotionEnabled, setReduceMotionEnabled] = useState(false);

  const otpInputRef = useRef<TextInput | null>(null);
  const otpSubmittingRef = useRef(false);
  const focusTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const stepTransitionAnim = useRef(new Animated.Value(1)).current;
  const previousLoginStepRef = useRef<'entry' | 'otp'>('entry');

  const scheduleOtpFocus = (delayMs = 60) => {
    if (focusTimerRef.current) clearTimeout(focusTimerRef.current);
    focusTimerRef.current = setTimeout(() => {
      otpInputRef.current?.focus();
    }, delayMs);
  };

  useEffect(() => {
    let active = true;
    AccessibilityInfo.isReduceMotionEnabled()
      .then((enabled) => {
        if (active) setReduceMotionEnabled(enabled);
      })
      .catch(() => undefined);
    const sub = AccessibilityInfo.addEventListener(
      'reduceMotionChanged',
      (enabled) => setReduceMotionEnabled(enabled)
    );
    return () => {
      active = false;
      sub.remove();
      if (focusTimerRef.current) clearTimeout(focusTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (previousLoginStepRef.current === loginStep) return;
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

  useEffect(() => {
    if (snapshot.authSession) {
      setLoginStep('entry');
      setOtpCode('');
      setDevCodeHint(null);
      setResendSeconds(0);
      void store.refreshAccountDevices().catch(() => undefined);
    }
  }, [snapshot.authSession?.user.userId]);

  useEffect(() => {
    if (!snapshot.authSession && loginStep === 'otp') {
      onRegisterBackInterceptor?.(() => {
        setLoginStep('entry');
        setOtpCode('');
        setErrorMessage(null);
        return true;
      });
      return () => onRegisterBackInterceptor?.(null);
    }
    onRegisterBackInterceptor?.(null);
    return () => onRegisterBackInterceptor?.(null);
  }, [loginStep, onRegisterBackInterceptor, snapshot.authSession]);

  const isResendTimerActive = loginStep === 'otp' && resendSeconds > 0;
  useEffect(() => {
    if (!isResendTimerActive) return;
    const timer = setInterval(() => {
      setResendSeconds((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => clearInterval(timer);
  }, [isResendTimerActive]);

  const handleAppleSignIn = async () => {
    setErrorMessage(null);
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
    if (!EMAIL_VALIDATION_REGEX.test(normalizedEmail) || busyAction !== null) {
      return;
    }
    setErrorMessage(null);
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
    if (cleanCode.length !== 6 || otpSubmittingRef.current) return;
    otpSubmittingRef.current = true;
    setErrorMessage(null);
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
              <AccountEntryStep
                email={email}
                busyAction={busyAction}
                errorMessage={errorMessage}
                palette={palette}
                t={t}
                onChangeEmail={(val) => {
                  setEmail(val);
                  if (errorMessage) setErrorMessage(null);
                }}
                onAppleSignIn={() => void handleAppleSignIn()}
                onOAuthProvider={(p) => void handleOAuthProvider(p)}
                onContinueWithEmail={() => void handleContinueWithEmail()}
              />
            ) : (
              <AccountOtpStep
                email={email}
                otpCode={otpCode}
                devCodeHint={devCodeHint}
                resendSeconds={resendSeconds}
                busyAction={busyAction}
                errorMessage={errorMessage}
                otpInputRef={otpInputRef}
                palette={palette}
                t={t}
                onChangeOtp={(digits) => {
                  if (errorMessage) setErrorMessage(null);
                  setOtpCode(digits);
                }}
                onSubmitOtp={(digits) => void submitOtpCode(digits)}
                onResendOtp={() => void handleResendOtpCode()}
                onChangeEmail={() => {
                  if (busyAction === 'verify_otp') return;
                  triggerSelectionHaptic(snapshot.hapticsEnabled);
                  setErrorMessage(null);
                  setOtpCode('');
                  setLoginStep('entry');
                }}
              />
            )}
          </Animated.View>
        ) : (
          <AccountSignedInView
            store={store}
            snapshot={snapshot}
            palette={palette}
            t={t}
            locale={locale}
            onOpenLoggedInDevices={onOpenLoggedInDevices}
          />
        )}
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  flexOne: { flex: 1 },
  scroll: { flex: 1 },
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
  }
});
