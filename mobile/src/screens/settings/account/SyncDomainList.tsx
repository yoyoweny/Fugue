import React, { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator, Pressable, StyleSheet, Text, TextInput, View
} from 'react-native';
import {
  CheckIcon, CopyIcon, EyeIcon, EyeOffIcon, LockShieldIcon, RefreshIcon,
  SlidersIcon, SparkleEngineIcon
} from '../../../components/MobileIcons';
import type { MobileStoreSnapshot } from '../../../core';
import type { MobileStrings, ResolvedMobileLocale } from '../../../i18n/mobile-i18n';
import { STUDIO_METRICS, STUDIO_SPACING, type StudioPalette } from '../../../theme/monochrome-studio';
import {
  copyTextToClipboard, triggerSelectionHaptic, triggerSuccessHaptic
} from '../../../utils/native-bridge';
import {
  DIRECT_VENDOR_CATALOG, SettingsGroupSurface, SettingsHairline, SettingsSectionHeader
} from '../SettingsShared';

export interface SyncDomainListProps {
  snapshot: MobileStoreSnapshot;
  busyAction: string | null;
  palette: StudioPalette;
  t: MobileStrings;
  locale: ResolvedMobileLocale;
  onUnlockSync: (passphrase: string) => Promise<boolean>;
  onRefreshSync: () => void;
}

export function SyncDomainList({
  snapshot,
  busyAction,
  palette,
  t,
  locale,
  onUnlockSync,
  onRefreshSync
}: SyncDomainListProps) {
  const [passphraseInput, setPassphraseInput] = useState('');
  const [showPassphrase, setShowPassphrase] = useState(false);
  const [passphraseExpanded, setPassphraseExpanded] = useState(false);
  const [fingerprintCopied, setFingerprintCopied] = useState(false);

  const passphraseInputRef = useRef<TextInput | null>(null);
  const focusTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (focusTimerRef.current) clearTimeout(focusTimerRef.current);
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    };
  }, []);

  const canUnlockSync = passphraseInput.trim().length >= 4 && busyAction === null;

  const configuredProvidersCount = DIRECT_VENDOR_CATALOG.filter((vendor) =>
    Boolean(snapshot.directCredentials[vendor.slotId]?.apiKey?.trim())
  ).length;
  const enabledSkillsCount = snapshot.globalSkills.filter((s) => s.enabled).length;

  const handleSubmitUnlock = async () => {
    if (!canUnlockSync) return;
    const ok = await onUnlockSync(passphraseInput.trim());
    if (ok) {
      setPassphraseInput('');
      setPassphraseExpanded(false);
    }
  };

  const handleCopyFingerprint = async () => {
    if (!snapshot.keyFingerprint) return;
    const ok = await copyTextToClipboard(snapshot.keyFingerprint);
    if (ok) {
      triggerSuccessHaptic(snapshot.hapticsEnabled);
      setFingerprintCopied(true);
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => setFingerprintCopied(false), 1600);
    }
  };

  return (
    <View style={styles.syncSection}>
      <SettingsSectionHeader title={t.syncPasswordTitle} palette={palette} />

      {!snapshot.e2eeUnlocked ? (
        !passphraseExpanded ? (
          <SettingsGroupSurface palette={palette}>
            <View style={styles.unlockedSyncRow}>
              <View style={[styles.syncIconPill, { backgroundColor: palette.accentSoft }]}>
                <LockShieldIcon size={17} color={palette.accentTint} />
              </View>
              <View style={styles.unlockedSyncTextCol}>
                <Text style={[styles.unlockedSyncTitle, { color: palette.inkPrimary }]}>
                  {t.authUnlockSectionAction}
                </Text>
                <Text
                  numberOfLines={2}
                  style={[styles.unlockedSyncSub, { color: palette.inkSecondary }]}
                >
                  {t.syncPasswordNote}
                </Text>
              </View>
              <Pressable
                hitSlop={8}
                onPress={() => {
                  triggerSelectionHaptic(snapshot.hapticsEnabled);
                  setPassphraseExpanded(true);
                  if (focusTimerRef.current) clearTimeout(focusTimerRef.current);
                  focusTimerRef.current = setTimeout(() => {
                    passphraseInputRef.current?.focus();
                  }, 80);
                }}
                style={({ pressed }) => [
                  styles.unlockTogglePill,
                  { backgroundColor: palette.ctaBg, opacity: pressed ? 0.84 : 1 }
                ]}
              >
                <Text
                  maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                  style={[styles.unlockTogglePillText, { color: palette.ctaFg }]}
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
                  onSubmitEditing={() => void handleSubmitUnlock()}
                  style={[styles.passphraseInput, { color: palette.inkPrimary }]}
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
                    <EyeOffIcon size={18} color={palette.inkSecondary} />
                  ) : (
                    <EyeIcon size={18} color={palette.inkSecondary} />
                  )}
                </Pressable>
              </View>
            </SettingsGroupSurface>

            <Text style={[styles.syncPlainNote, { color: palette.inkMuted }]}>
              {t.syncPasswordNote}
            </Text>

            <Pressable
              disabled={!canUnlockSync}
              onPress={() => void handleSubmitUnlock()}
              style={({ pressed }) => [
                styles.primarySubmitBtn,
                {
                  backgroundColor: canUnlockSync ? palette.ctaBg : palette.field,
                  opacity: canUnlockSync && pressed ? 0.86 : 1
                }
              ]}
            >
              {busyAction === 'unlock_sync' ? (
                <ActivityIndicator size="small" color={palette.inkMuted} />
              ) : (
                <LockShieldIcon
                  size={16}
                  color={canUnlockSync ? palette.ctaFg : palette.inkMuted}
                />
              )}
              <Text
                maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                style={[
                  styles.primarySubmitText,
                  { color: canUnlockSync ? palette.ctaFg : palette.inkMuted }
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
              <Text style={[styles.unlockedSyncTitle, { color: palette.inkPrimary }]}>
                {locale === 'zh-CN' ? '端到端加密同步' : 'End-to-End Encrypted Sync'}
              </Text>
              <Text style={[styles.unlockedSyncSub, { color: palette.inkSecondary }]}>
                {t.syncPasswordNote}
              </Text>
            </View>

            <Pressable
              disabled={snapshot.syncInFlight || busyAction !== null}
              onPress={onRefreshSync}
              hitSlop={6}
              style={({ pressed }) => [
                styles.inlineIconAction,
                { backgroundColor: pressed ? palette.pressed : 'transparent' }
              ]}
              accessibilityLabel={t.syncNow}
            >
              {snapshot.syncInFlight || busyAction === 'refresh_sync' ? (
                <ActivityIndicator size="small" color={palette.inkSecondary} />
              ) : (
                <RefreshIcon size={17} color={palette.inkSecondary} />
              )}
            </Pressable>
          </View>

          <SettingsHairline palette={palette} insetLeft={52} />

          <View style={styles.domainRow}>
            <View style={styles.iconSlot}>
              <SparkleEngineIcon size={16} color={palette.inkSecondary} />
            </View>
            <Text style={[styles.domainLabel, { color: palette.inkPrimary }]}>
              {locale === 'zh-CN' ? '模型与技能记忆' : 'Models, Skills & Memory'}
            </Text>
            <Text style={[styles.domainSummary, { color: palette.inkMuted }]}>
              {locale === 'zh-CN'
                ? `${configuredProvidersCount} 个模型 · ${enabledSkillsCount} 个技能`
                : `${configuredProvidersCount} models · ${enabledSkillsCount} skills`}
            </Text>
          </View>

          <SettingsHairline palette={palette} insetLeft={52} />

          <View style={styles.domainRow}>
            <View style={styles.iconSlot}>
              <SlidersIcon size={16} color={palette.inkSecondary} />
            </View>
            <Text style={[styles.domainLabel, { color: palette.inkPrimary }]}>
              {locale === 'zh-CN' ? '对话与偏好设置' : 'Chats & Preferences'}
            </Text>
            <Text style={[styles.domainSummary, { color: palette.emerald }]}>
              {locale === 'zh-CN' ? '实时同步' : 'Live'}
            </Text>
          </View>

          {snapshot.keyFingerprint ? (
            <>
              <SettingsHairline palette={palette} insetLeft={52} />
              <Pressable
                onPress={() => void handleCopyFingerprint()}
                style={({ pressed }) => [
                  styles.fingerprintRow,
                  { backgroundColor: pressed ? palette.pressed : 'transparent' }
                ]}
              >
                <Text style={[styles.fingerprintLabel, { color: palette.inkSecondary }]}>
                  {t.keyFingerprintLabel}
                </Text>
                <View style={styles.fingerprintRight}>
                  <Text
                    style={[
                      styles.fingerprintHex,
                      { color: palette.inkPrimary, fontFamily: STUDIO_METRICS.monoFont }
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
  );
}

const styles = StyleSheet.create({
  syncSection: { gap: STUDIO_SPACING.md },
  syncPlainNote: { fontSize: 12.5, lineHeight: 18, paddingHorizontal: STUDIO_SPACING.xs },
  syncIconPill: {
    width: 34, height: 34, borderRadius: 10, alignItems: 'center', justifyContent: 'center'
  },
  unlockTogglePill: {
    minHeight: STUDIO_METRICS.platformTouchTarget, paddingHorizontal: 14, borderRadius: 999,
    alignItems: 'center', justifyContent: 'center', flexShrink: 0
  },
  unlockTogglePillText: { fontSize: 13, fontWeight: '600' },
  passphraseFieldWrap: {
    flexDirection: 'row', alignItems: 'center', minHeight: 50,
    paddingLeft: 16, paddingRight: STUDIO_SPACING.xs
  },
  passphraseInput: { flex: 1, fontSize: 15, paddingVertical: 12 },
  passphraseEyeBtn: {
    width: STUDIO_METRICS.platformTouchTarget, height: STUDIO_METRICS.platformTouchTarget,
    alignItems: 'center', justifyContent: 'center'
  },
  primarySubmitBtn: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', height: 50,
    minHeight: Math.max(48, STUDIO_METRICS.platformTouchTarget),
    borderRadius: STUDIO_METRICS.ctaPillRadius, gap: STUDIO_SPACING.md
  },
  primarySubmitText: { fontSize: 15, fontWeight: '600' },
  unlockedSyncRow: {
    flexDirection: 'row', alignItems: 'center', minHeight: 54,
    paddingLeft: 16, paddingRight: STUDIO_SPACING.md, paddingVertical: 12, gap: STUDIO_SPACING.md
  },
  iconSlot: { width: 24, height: 24, alignItems: 'center', justifyContent: 'center' },
  unlockedSyncTextCol: { flex: 1, minWidth: 0, gap: 2 },
  unlockedSyncTitle: { fontSize: 15.5, fontWeight: '600' },
  unlockedSyncSub: { fontSize: 12.5, lineHeight: 17 },
  inlineIconAction: {
    width: STUDIO_METRICS.platformTouchTarget, height: STUDIO_METRICS.platformTouchTarget,
    borderRadius: STUDIO_METRICS.radiusSm, alignItems: 'center', justifyContent: 'center'
  },
  domainRow: {
    flexDirection: 'row', alignItems: 'center', minHeight: 46,
    paddingHorizontal: 16, paddingVertical: 10, gap: 12
  },
  domainLabel: { flex: 1, fontSize: 14.5, fontWeight: '500' },
  domainSummary: { fontSize: 13 },
  fingerprintRow: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    minHeight: 46, paddingLeft: 52, paddingRight: 16, paddingVertical: 10, gap: STUDIO_SPACING.md
  },
  fingerprintLabel: { fontSize: 13, flexShrink: 1 },
  fingerprintRight: { flexDirection: 'row', alignItems: 'center', gap: STUDIO_SPACING.sm },
  fingerprintHex: { fontSize: 13, fontWeight: '600', letterSpacing: 0.6 }
});
