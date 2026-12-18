import React from 'react';
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View
} from 'react-native';
import {
  BoltIcon, CheckIcon, ChevronDownIcon, ChevronRightIcon, EyeIcon, EyeOffIcon, RefreshIcon
} from '../../../components/MobileIcons';
import type { MobileStrings } from '../../../i18n/mobile-i18n';
import { STUDIO_METRICS, STUDIO_SPACING, type StudioPalette } from '../../../theme/monochrome-studio';
import { SettingsSectionHeader, type VendorCatalogEntry } from '../SettingsShared';

export interface ProviderCredentialFormProps {
  vendorMeta: VendorCatalogEntry; defaultBaseUrl: string;
  apiKeyDraft: string; baseUrlDraft: string;
  showKey: boolean; showBaseUrlOverride: boolean; savedFlash: boolean;
  fetchingModels: boolean; testingConn: boolean;
  verifiedMessage: string | null; errorMessage: string | null;
  palette: StudioPalette; t: MobileStrings;
  onChangeApiKey: (txt: string) => void; onChangeBaseUrl: (txt: string) => void;
  onToggleShowKey: () => void; onToggleBaseUrlOverride: () => void;
  onPasteKey: () => void; onSaveKey: () => void;
  onFetchModels: () => void; onTestConnectivity: () => void;
}

export function ProviderCredentialForm({
  vendorMeta, defaultBaseUrl, apiKeyDraft, baseUrlDraft, showKey, showBaseUrlOverride,
  savedFlash, fetchingModels, testingConn, verifiedMessage, errorMessage, palette, t,
  onChangeApiKey, onChangeBaseUrl, onToggleShowKey, onToggleBaseUrlOverride,
  onPasteKey, onSaveKey, onFetchModels, onTestConnectivity
}: ProviderCredentialFormProps) {
  const hasKeyInput = apiKeyDraft.trim().length > 0;
  const probeBusy = fetchingModels || testingConn;

  return (
    <>
      <View style={styles.fieldSection}>
        <SettingsSectionHeader title={t.providerApiKeyLabel} palette={palette} />

        <View style={styles.inputRow}>
          <View
            style={[
              styles.keyFieldContainer,
              { backgroundColor: palette.settingsCardBg }
            ]}
          >
            <TextInput
              value={apiKeyDraft}
              onChangeText={onChangeApiKey}
              placeholder={t.apiKeyPlaceholder}
              placeholderTextColor={palette.inkMuted}
              secureTextEntry={!showKey}
              autoCapitalize="none"
              autoCorrect={false}
              style={[
                styles.keyInput,
                {
                  color: palette.inkPrimary,
                  fontFamily: showKey ? STUDIO_METRICS.monoFont : undefined
                }
              ]}
            />

            <Pressable
              onPress={onToggleShowKey}
              hitSlop={6}
              style={styles.eyeBtn}
              accessibilityLabel={showKey ? 'Hide API key' : 'Show API key'}
            >
              {showKey ? (
                <EyeOffIcon size={18} color={palette.inkSecondary} />
              ) : (
                <EyeIcon size={18} color={palette.inkSecondary} />
              )}
            </Pressable>
          </View>

          <Pressable
            onPress={onPasteKey}
            style={({ pressed }) => [
              styles.pasteBtn,
              {
                backgroundColor: palette.settingsCardBg,
                opacity: pressed ? 0.8 : 1
              }
            ]}
          >
            <Text
              maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
              style={[styles.pasteBtnText, { color: palette.inkPrimary }]}
            >
              {t.providerPasteKey}
            </Text>
          </Pressable>
        </View>

        {vendorMeta.alwaysShowBaseUrl ? (
          <View style={styles.baseUrlBlock}>
            <Text style={[styles.subFieldLabel, { color: palette.inkMuted }]}>
              {t.providerBaseUrlLabel}
            </Text>
            <TextInput
              value={baseUrlDraft}
              onChangeText={onChangeBaseUrl}
              placeholder={t.quickProviderBaseUrlPlaceholder}
              placeholderTextColor={palette.inkMuted}
              autoCapitalize="none"
              autoCorrect={false}
              style={[
                styles.monoFieldInput,
                {
                  backgroundColor: palette.settingsCardBg,
                  color: palette.inkPrimary,
                  fontFamily: STUDIO_METRICS.monoFont
                }
              ]}
            />
          </View>
        ) : (
          <View style={styles.baseUrlOverrideWrap}>
            <Pressable
              onPress={onToggleBaseUrlOverride}
              hitSlop={6}
              style={styles.overrideToggle}
            >
              {showBaseUrlOverride ? (
                <ChevronDownIcon size={14} color={palette.inkSecondary} />
              ) : (
                <ChevronRightIcon size={14} color={palette.inkSecondary} />
              )}
              <Text
                style={[
                  styles.overrideToggleText,
                  { color: palette.inkSecondary }
                ]}
              >
                {t.providerBaseUrlLabel}
              </Text>
            </Pressable>

            {showBaseUrlOverride ? (
              <TextInput
                value={baseUrlDraft}
                onChangeText={onChangeBaseUrl}
                placeholder={defaultBaseUrl}
                placeholderTextColor={palette.inkMuted}
                autoCapitalize="none"
                autoCorrect={false}
                style={[
                  styles.monoFieldInput,
                  {
                    backgroundColor: palette.settingsCardBg,
                    color: palette.inkPrimary,
                    fontFamily: STUDIO_METRICS.monoFont
                  }
                ]}
              />
            ) : null}
          </View>
        )}

        <Pressable
          disabled={!hasKeyInput}
          onPress={onSaveKey}
          style={({ pressed }) => [
            styles.saveCtaBtn,
            {
              backgroundColor: hasKeyInput ? palette.ctaBg : palette.field,
              opacity: hasKeyInput && pressed ? 0.86 : 1
            }
          ]}
        >
          {savedFlash && hasKeyInput ? (
            <CheckIcon size={16} color={palette.ctaFg} />
          ) : null}
          <Text
            maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
            style={[
              styles.saveCtaText,
              { color: hasKeyInput ? palette.ctaFg : palette.inkMuted }
            ]}
          >
            {t.saveKey}
          </Text>
        </Pressable>
      </View>

      <View style={styles.probeActionsRow}>
        <Pressable
          disabled={!hasKeyInput || probeBusy}
          onPress={onFetchModels}
          style={({ pressed }) => [
            styles.probeBtn,
            {
              backgroundColor:
                !hasKeyInput || probeBusy ? palette.field : palette.settingsCardBg,
              opacity: hasKeyInput && !probeBusy && pressed ? 0.82 : 1
            }
          ]}
        >
          {fetchingModels ? (
            <ActivityIndicator size="small" color={palette.inkSecondary} />
          ) : (
            <RefreshIcon
              size={16}
              color={
                !hasKeyInput || probeBusy ? palette.inkMuted : palette.inkPrimary
              }
            />
          )}
          <Text
            numberOfLines={1}
            maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
            style={[
              styles.probeBtnText,
              {
                color:
                  !hasKeyInput || probeBusy
                    ? palette.inkMuted
                    : palette.inkPrimary
              }
            ]}
          >
            {fetchingModels ? t.providerFetchingModels : t.providerFetchModelsCta}
          </Text>
        </Pressable>

        <Pressable
          disabled={!hasKeyInput || probeBusy}
          onPress={onTestConnectivity}
          style={({ pressed }) => [
            styles.probeBtn,
            {
              backgroundColor:
                !hasKeyInput || probeBusy ? palette.field : palette.settingsCardBg,
              opacity: hasKeyInput && !probeBusy && pressed ? 0.82 : 1
            }
          ]}
        >
          {testingConn ? (
            <ActivityIndicator size="small" color={palette.inkSecondary} />
          ) : (
            <BoltIcon
              size={16}
              color={
                !hasKeyInput || probeBusy ? palette.inkMuted : palette.inkPrimary
              }
            />
          )}
          <Text
            numberOfLines={1}
            maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
            style={[
              styles.probeBtnText,
              {
                color:
                  !hasKeyInput || probeBusy
                    ? palette.inkMuted
                    : palette.inkPrimary
              }
            ]}
          >
            {testingConn
              ? t.providerTestingConnection
              : t.providerTestConnectionCta}
          </Text>
        </Pressable>
      </View>

      {verifiedMessage ? (
        <View style={[styles.statusStrip, { backgroundColor: palette.emeraldSoft }]}>
          <CheckIcon size={16} color={palette.emerald} />
          <Text
            style={[
              styles.statusText,
              { color: palette.emerald, fontFamily: STUDIO_METRICS.monoFont }
            ]}
          >
            {verifiedMessage}
          </Text>
        </View>
      ) : null}

      {errorMessage ? (
        <View style={[styles.statusStrip, { backgroundColor: palette.roseSoft }]}>
          <Text style={[styles.statusText, { color: palette.rose }]}>
            {errorMessage}
          </Text>
        </View>
      ) : null}
    </>
  );
}

const styles = StyleSheet.create({
  fieldSection: { gap: STUDIO_SPACING.md },
  inputRow: { flexDirection: 'row', alignItems: 'center', gap: STUDIO_SPACING.md },
  keyFieldContainer: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: Math.max(48, STUDIO_METRICS.platformTouchTarget),
    borderRadius: 14,
    paddingLeft: STUDIO_SPACING.lg,
    paddingRight: STUDIO_SPACING.xs
  },
  keyInput: { flex: 1, fontSize: 14.5, paddingVertical: STUDIO_SPACING.md },
  eyeBtn: {
    width: STUDIO_METRICS.platformTouchTarget,
    height: STUDIO_METRICS.platformTouchTarget,
    alignItems: 'center',
    justifyContent: 'center'
  },
  pasteBtn: {
    minHeight: Math.max(48, STUDIO_METRICS.platformTouchTarget),
    paddingHorizontal: STUDIO_SPACING.lg,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center'
  },
  pasteBtnText: { fontSize: 13.5, fontWeight: '600' },
  baseUrlBlock: { gap: STUDIO_SPACING.xs, marginTop: STUDIO_SPACING.xs },
  baseUrlOverrideWrap: { gap: STUDIO_SPACING.md },
  overrideToggle: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: STUDIO_METRICS.platformTouchTarget,
    gap: STUDIO_SPACING.sm
  },
  overrideToggleText: { fontSize: 13, fontWeight: '500' },
  subFieldLabel: {
    fontSize: 12,
    fontWeight: '500',
    paddingHorizontal: STUDIO_SPACING.xs
  },
  monoFieldInput: {
    minHeight: Math.max(48, STUDIO_METRICS.platformTouchTarget),
    borderRadius: 14,
    paddingHorizontal: STUDIO_SPACING.lg,
    fontSize: 13.5
  },
  saveCtaBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: Math.max(48, STUDIO_METRICS.platformTouchTarget),
    borderRadius: 14,
    marginTop: STUDIO_SPACING.xs,
    gap: STUDIO_SPACING.md
  },
  saveCtaText: { fontSize: 15, fontWeight: '600' },
  probeActionsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: STUDIO_SPACING.md
  },
  probeBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: Math.max(46, STUDIO_METRICS.platformTouchTarget),
    borderRadius: 14,
    paddingHorizontal: STUDIO_SPACING.lg,
    gap: STUDIO_SPACING.sm
  },
  probeBtnText: { fontSize: 13.5, fontWeight: '600', flexShrink: 1 },
  statusStrip: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: STUDIO_SPACING.lg,
    paddingVertical: STUDIO_SPACING.md,
    borderRadius: STUDIO_METRICS.radiusSm,
    gap: STUDIO_SPACING.md
  },
  statusText: { flex: 1, fontSize: 13, fontWeight: '500', lineHeight: 18 }
});
