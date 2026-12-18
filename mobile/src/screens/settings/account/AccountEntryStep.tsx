import React, { useState } from 'react';
import {
  ActivityIndicator, Platform, Pressable, StyleSheet, Text, TextInput, View
} from 'react-native';
import {
  AppleLogoIcon, ArrowRightIcon, FugueMark, GitHubLogoIcon, GoogleLogoIcon
} from '../../../components/MobileIcons';
import type { MobileStrings } from '../../../i18n/mobile-i18n';
import { STUDIO_METRICS, STUDIO_SPACING, type StudioPalette } from '../../../theme/monochrome-studio';

export const EMAIL_VALIDATION_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export interface AccountEntryStepProps {
  email: string;
  busyAction: string | null;
  errorMessage: string | null;
  palette: StudioPalette;
  t: MobileStrings;
  onChangeEmail: (val: string) => void;
  onAppleSignIn: () => void;
  onOAuthProvider: (provider: 'google' | 'github') => void;
  onContinueWithEmail: () => void;
}

export function AccountEntryStep({
  email,
  busyAction,
  errorMessage,
  palette,
  t,
  onChangeEmail,
  onAppleSignIn,
  onOAuthProvider,
  onContinueWithEmail
}: AccountEntryStepProps) {
  const [emailFocused, setEmailFocused] = useState(false);
  const canContinueEmail = EMAIL_VALIDATION_REGEX.test(email.trim()) && busyAction === null;

  return (
    <>
      <View style={styles.brandSanctuary}>
        <View
          style={[
            styles.brandEmblemTile,
            { backgroundColor: palette.elevated, borderColor: palette.hairline },
            !palette.isDark ? STUDIO_METRICS.cardShadowLight : null
          ]}
        >
          <FugueMark size={38} color={palette.inkPrimary} />
        </View>
        <Text style={[styles.loginTitle, { color: palette.inkPrimary }]}>
          {t.accountTitle}
        </Text>
        <Text style={[styles.loginSubtitle, { color: palette.inkSecondary }]}>
          {t.accountLoginSubtitle}
        </Text>
        <View style={[styles.platformStripPill, { backgroundColor: palette.field }]}>
          <Text
            maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
            style={[styles.platformStripText, { color: palette.inkMuted }]}
          >
            {t.authPlatformStrip}
          </Text>
        </View>
      </View>

      <View style={styles.thumbActionDock}>
        {errorMessage ? (
          <View style={[styles.alertStrip, { backgroundColor: palette.roseSoft }]}>
            <Text style={[styles.alertText, { color: palette.rose }]}>
              {errorMessage}
            </Text>
          </View>
        ) : null}

        <View style={styles.oauthStack}>
          {Platform.OS === 'ios' ? (
            <Pressable
              disabled={busyAction !== null}
              onPress={onAppleSignIn}
              style={({ pressed }) => [
                styles.oauthBtn,
                {
                  backgroundColor: busyAction !== null ? palette.field : palette.ctaBg,
                  opacity: busyAction === null && pressed ? 0.86 : 1
                }
              ]}
            >
              {busyAction === 'apple' ? (
                <ActivityIndicator size="small" color={palette.inkMuted} />
              ) : (
                <AppleLogoIcon
                  size={17}
                  color={busyAction !== null ? palette.inkMuted : palette.ctaFg}
                />
              )}
              <Text
                maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                style={[
                  styles.oauthBtnText,
                  { color: busyAction !== null ? palette.inkMuted : palette.ctaFg }
                ]}
              >
                {t.signInWithApple}
              </Text>
            </Pressable>
          ) : null}

          <Pressable
            disabled={busyAction !== null}
            onPress={() => onOAuthProvider('google')}
            style={({ pressed }) => [
              styles.oauthBtn,
              {
                backgroundColor: busyAction !== null ? palette.field : palette.elevated,
                borderWidth: STUDIO_METRICS.hairlineWidth,
                borderColor:
                  busyAction !== null ? palette.hairline : palette.hairlineStrong,
                opacity: busyAction === null && pressed ? 0.82 : 1
              },
              busyAction === null && !palette.isDark
                ? STUDIO_METRICS.cardShadowLight
                : null
            ]}
          >
            {busyAction === 'google' ? (
              <ActivityIndicator size="small" color={palette.inkMuted} />
            ) : (
              <GoogleLogoIcon size={17} />
            )}
            <Text
              maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
              style={[
                styles.oauthBtnText,
                {
                  color: busyAction !== null ? palette.inkMuted : palette.inkPrimary
                }
              ]}
            >
              {t.continueWithGoogle}
            </Text>
          </Pressable>

          <Pressable
            disabled={busyAction !== null}
            onPress={() => onOAuthProvider('github')}
            style={({ pressed }) => [
              styles.oauthBtn,
              {
                backgroundColor: busyAction !== null ? palette.field : palette.elevated,
                borderWidth: STUDIO_METRICS.hairlineWidth,
                borderColor:
                  busyAction !== null ? palette.hairline : palette.hairlineStrong,
                opacity: busyAction === null && pressed ? 0.82 : 1
              },
              busyAction === null && !palette.isDark
                ? STUDIO_METRICS.cardShadowLight
                : null
            ]}
          >
            {busyAction === 'github' ? (
              <ActivityIndicator size="small" color={palette.inkMuted} />
            ) : (
              <GitHubLogoIcon
                size={17}
                color={busyAction !== null ? palette.inkMuted : palette.inkPrimary}
              />
            )}
            <Text
              maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
              style={[
                styles.oauthBtnText,
                {
                  color: busyAction !== null ? palette.inkMuted : palette.inkPrimary
                }
              ]}
            >
              {t.continueWithGitHub}
            </Text>
          </Pressable>
        </View>

        <View style={styles.orDividerRow}>
          <View style={[styles.orDividerLine, { backgroundColor: palette.hairline }]} />
          <Text
            maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
            style={[styles.orDividerText, { color: palette.inkMuted }]}
          >
            {t.authDividerOr}
          </Text>
          <View style={[styles.orDividerLine, { backgroundColor: palette.hairline }]} />
        </View>

        <View
          style={[
            styles.emailPillContainer,
            {
              backgroundColor: palette.elevated,
              borderWidth: emailFocused ? 1.5 : STUDIO_METRICS.hairlineWidth,
              borderColor: emailFocused ? palette.accentTint : palette.hairlineStrong
            },
            !palette.isDark ? STUDIO_METRICS.cardShadowLight : null
          ]}
        >
          <TextInput
            value={email}
            onChangeText={onChangeEmail}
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
            onSubmitEditing={onContinueWithEmail}
            style={[styles.emailPillInput, { color: palette.inkPrimary }]}
          />

          <Pressable
            disabled={!canContinueEmail}
            onPress={onContinueWithEmail}
            hitSlop={4}
            accessibilityRole="button"
            accessibilityLabel={t.authContinueCta}
            style={({ pressed }) => [
              styles.emailOrbBtn,
              {
                backgroundColor: canContinueEmail ? palette.ctaBg : palette.field,
                opacity: canContinueEmail && pressed ? 0.84 : 1
              }
            ]}
          >
            {busyAction === 'request_otp' ? (
              <ActivityIndicator size="small" color={palette.inkMuted} />
            ) : (
              <ArrowRightIcon
                size={18}
                color={canContinueEmail ? palette.ctaFg : palette.inkMuted}
                strokeWidth={2}
              />
            )}
          </Pressable>
        </View>

        <Text
          maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
          style={[styles.authPrivacyFooter, { color: palette.inkMuted }]}
        >
          {t.authPrivacyFooter}
        </Text>
      </View>
    </>
  );
}

const styles = StyleSheet.create({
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
  platformStripText: { fontSize: 12, fontWeight: '500', letterSpacing: 0.2 },
  thumbActionDock: { width: '100%', gap: 12, paddingTop: STUDIO_SPACING.md },
  alertStrip: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: STUDIO_SPACING.lg,
    paddingVertical: STUDIO_SPACING.md,
    borderRadius: STUDIO_METRICS.radiusSm,
    gap: STUDIO_SPACING.md
  },
  alertText: { flex: 1, fontSize: 13, fontWeight: '500', lineHeight: 18 },
  oauthStack: { gap: 10 },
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
  oauthBtnText: { fontSize: 15.5, fontWeight: '600' },
  orDividerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: STUDIO_SPACING.md,
    paddingVertical: 4
  },
  orDividerLine: { flex: 1, height: STUDIO_METRICS.hairlineWidth },
  orDividerText: { fontSize: 12.5, fontWeight: '500' },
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
  }
});
