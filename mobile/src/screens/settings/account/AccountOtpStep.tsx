import React, { useState } from 'react';
import {
  ActivityIndicator, Pressable, StyleSheet, Text, TextInput, View
} from 'react-native';
import { LockShieldIcon } from '../../../components/MobileIcons';
import type { MobileStrings } from '../../../i18n/mobile-i18n';
import { STUDIO_METRICS, STUDIO_SPACING, type StudioPalette } from '../../../theme/monochrome-studio';

const OTP_DIGIT_INDICES = [0, 1, 2, 3, 4, 5] as const;

export interface AccountOtpStepProps {
  email: string;
  otpCode: string;
  devCodeHint: string | null;
  resendSeconds: number;
  busyAction: string | null;
  errorMessage: string | null;
  otpInputRef: React.MutableRefObject<TextInput | null>;
  palette: StudioPalette;
  t: MobileStrings;
  onChangeOtp: (digits: string) => void;
  onSubmitOtp: (digits: string) => void;
  onResendOtp: () => void;
  onChangeEmail: () => void;
}

export function AccountOtpStep({
  email,
  otpCode,
  devCodeHint,
  resendSeconds,
  busyAction,
  errorMessage,
  otpInputRef,
  palette,
  t,
  onChangeOtp,
  onSubmitOtp,
  onResendOtp,
  onChangeEmail
}: AccountOtpStepProps) {
  const [otpFocused, setOtpFocused] = useState(false);

  return (
    <View style={styles.otpMainStage}>
      <View style={styles.otpHeader}>
        <View style={[styles.otpIconBadge, { backgroundColor: palette.accentSoft }]}>
          <LockShieldIcon size={24} color={palette.accentTint} />
        </View>
        <Text style={[styles.otpTitle, { color: palette.inkPrimary }]}>
          {t.authOtpTitle}
        </Text>
        <Text style={[styles.otpSubtitle, { color: palette.inkSecondary }]}>
          {t.authOtpSentSubtitle(email.trim())}
        </Text>
        <Pressable
          disabled={busyAction === 'verify_otp'}
          onPress={onChangeEmail}
          hitSlop={8}
          style={({ pressed }) => [
            styles.otpInlineChangeBtn,
            { opacity: busyAction !== 'verify_otp' && pressed ? 0.7 : 1 }
          ]}
        >
          <Text
            maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
            style={[
              styles.otpInlineChangeText,
              {
                color:
                  busyAction === 'verify_otp' ? palette.inkMuted : palette.accentTint
              }
            ]}
          >
            {t.authOtpChangeEmailCta}
          </Text>
        </Pressable>
      </View>

      <View style={styles.otpSection}>
        <Pressable
          onPress={() => otpInputRef.current?.focus()}
          style={styles.otpBoxesPressable}
        >
          {OTP_DIGIT_INDICES.map((index) => {
            const digit = otpCode[index] ?? '';
            const isActiveTarget =
              otpFocused &&
              (otpCode.length === index || (otpCode.length === 6 && index === 5));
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
                    maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                    style={[
                      styles.otpDigitText,
                      {
                        color: palette.inkPrimary,
                        opacity: busyAction === 'verify_otp' ? 0.5 : 1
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
              onChangeOtp(digits);
              if (digits.length === 6) {
                onSubmitOtp(digits);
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

        {devCodeHint ? (
          <Pressable
            disabled={busyAction === 'verify_otp'}
            onPress={() => {
              const cleanCode = devCodeHint.replace(/\D+/g, '').slice(0, 6);
              if (cleanCode.length === 6) {
                onChangeOtp(cleanCode);
                onSubmitOtp(cleanCode);
              }
            }}
            style={({ pressed }) => [
              styles.devHintPill,
              {
                backgroundColor: palette.accentSoft,
                borderWidth: STUDIO_METRICS.hairlineWidth,
                borderColor: palette.hairline,
                opacity: busyAction !== 'verify_otp' && pressed ? 0.8 : 1
              }
            ]}
          >
            <Text
              maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
              style={[styles.devHintPillText, { color: palette.accentTint }]}
            >
              {t.authOtpDevHintPill(devCodeHint)}
            </Text>
          </Pressable>
        ) : null}
      </View>

      {busyAction === 'verify_otp' ? (
        <View style={styles.verifyingRow}>
          <ActivityIndicator size="small" color={palette.accentTint} />
          <Text style={[styles.verifyingText, { color: palette.inkSecondary }]}>
            {t.authOtpVerifying}
          </Text>
        </View>
      ) : null}

      {errorMessage ? (
        <View style={[styles.alertStrip, { backgroundColor: palette.roseSoft }]}>
          <Text style={[styles.alertText, { color: palette.rose }]}>
            {errorMessage}
          </Text>
        </View>
      ) : null}

      <View style={styles.otpFooterRow}>
        {resendSeconds > 0 ? (
          <Text
            maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
            style={[styles.otpCountdownText, { color: palette.inkMuted }]}
          >
            {t.authOtpResendCountdown(resendSeconds)}
          </Text>
        ) : (
          <Pressable
            disabled={busyAction !== null}
            onPress={onResendOtp}
            hitSlop={8}
            style={({ pressed }) => [
              styles.otpFooterActionBtn,
              { opacity: busyAction === null && pressed ? 0.72 : 1 }
            ]}
          >
            <Text
              maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
              style={[
                styles.otpResendText,
                {
                  color: busyAction !== null ? palette.inkMuted : palette.accentTint
                }
              ]}
            >
              {t.authOtpResendCta}
            </Text>
          </Pressable>
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  otpMainStage: {
    flex: 1,
    justifyContent: 'center',
    gap: STUDIO_SPACING.xl,
    paddingBottom: STUDIO_SPACING.xl
  },
  otpHeader: { alignItems: 'center' },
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
    minHeight: STUDIO_METRICS.platformTouchTarget,
    paddingHorizontal: 14,
    alignItems: 'center',
    justifyContent: 'center'
  },
  otpInlineChangeText: { fontSize: 14, fontWeight: '600' },
  otpSection: { width: '100%', alignItems: 'center' },
  otpBoxesPressable: {
    position: 'relative',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8
  },
  otpDigitBox: {
    width: 46,
    height: 54,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center'
  },
  otpCursorBar: { width: 2, height: 22, borderRadius: 1 },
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
    minHeight: 40,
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
  verifyingText: { fontSize: 13.5, fontWeight: '500' },
  alertStrip: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: STUDIO_SPACING.lg,
    paddingVertical: STUDIO_SPACING.md,
    borderRadius: STUDIO_METRICS.radiusSm,
    gap: STUDIO_SPACING.md
  },
  alertText: { flex: 1, fontSize: 13, fontWeight: '500', lineHeight: 18 },
  otpFooterRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 12,
    minHeight: STUDIO_METRICS.platformTouchTarget,
    paddingBottom: 4
  },
  otpCountdownText: {
    fontSize: 13.5,
    fontWeight: '500',
    fontVariant: ['tabular-nums']
  },
  otpFooterActionBtn: {
    minHeight: STUDIO_METRICS.platformTouchTarget,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 8
  },
  otpResendText: { fontSize: 14, fontWeight: '600' }
});
