import React from 'react';
import {
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View
} from 'react-native';
import type { DirectVendorSlotId } from '../../core';
import type { MobileStrings } from '../../i18n/mobile-i18n';
import {
  STUDIO_METRICS,
  STUDIO_SPACING,
  type StudioPalette
} from '../../theme/monochrome-studio';
import { EyeIcon, EyeOffIcon } from '../MobileIcons';

export interface VendorPillOption {
  slotId: DirectVendorSlotId;
  label: string;
  defaultModelId: string;
}

export interface QuickProviderFormProps {
  vendorOptions: readonly VendorPillOption[];
  selectedSlot: DirectVendorSlotId;
  apiKeyInput: string;
  baseUrlInput: string;
  showApiKey: boolean;
  verifying: boolean;
  verifyError: string | null;
  palette: StudioPalette;
  t: MobileStrings;
  onSelectSlot: (slotId: DirectVendorSlotId) => void;
  onChangeApiKey: (val: string) => void;
  onChangeBaseUrl: (val: string) => void;
  onToggleShowKey: () => void;
  onPasteKey: () => void;
  onSubmit: () => void;
}

export function QuickProviderForm({
  vendorOptions,
  selectedSlot,
  apiKeyInput,
  baseUrlInput,
  showApiKey,
  verifying,
  verifyError,
  palette,
  t,
  onSelectSlot,
  onChangeApiKey,
  onChangeBaseUrl,
  onToggleShowKey,
  onPasteKey,
  onSubmit
}: QuickProviderFormProps) {
  const canSubmit = Boolean(apiKeyInput.trim()) && !verifying;

  return (
    <>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={styles.vendorPillsRow}
      >
        {vendorOptions.map((vendor) => {
          const active = selectedSlot === vendor.slotId;
          return (
            <Pressable
              key={vendor.slotId}
              onPress={() => onSelectSlot(vendor.slotId)}
              hitSlop={4}
              style={[
                styles.vendorPill,
                { backgroundColor: active ? palette.ctaBg : palette.field }
              ]}
            >
              <Text
                maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                style={[
                  styles.vendorPillText,
                  { color: active ? palette.ctaFg : palette.inkSecondary }
                ]}
              >
                {vendor.label}
              </Text>
            </Pressable>
          );
        })}
      </ScrollView>

      {selectedSlot === 'custom' ? (
        <View style={styles.fieldGroup}>
          <Text
            maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
            style={[styles.fieldLabel, { color: palette.inkSecondary }]}
          >
            {t.quickProviderBaseUrlLabel}
          </Text>
          <TextInput
            value={baseUrlInput}
            onChangeText={onChangeBaseUrl}
            placeholder={t.quickProviderBaseUrlPlaceholder}
            placeholderTextColor={palette.inkMuted}
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="url"
            maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
            style={[
              styles.baseUrlInput,
              {
                backgroundColor: palette.field,
                color: palette.inkPrimary,
                fontFamily: STUDIO_METRICS.monoFont
              }
            ]}
          />
        </View>
      ) : null}

      <View style={[styles.keyInputBar, { backgroundColor: palette.field }]}>
        <TextInput
          value={apiKeyInput}
          onChangeText={onChangeApiKey}
          placeholder={t.apiKeyPlaceholder}
          placeholderTextColor={palette.inkMuted}
          secureTextEntry={!showApiKey}
          autoCapitalize="none"
          autoCorrect={false}
          maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
          style={[styles.keyTextInput, { color: palette.inkPrimary }]}
        />

        <Pressable
          onPress={onToggleShowKey}
          hitSlop={6}
          accessibilityRole="button"
          style={styles.inlineIconBtn}
        >
          {showApiKey ? (
            <EyeOffIcon size={17} color={palette.inkSecondary} />
          ) : (
            <EyeIcon size={17} color={palette.inkSecondary} />
          )}
        </Pressable>

        <Pressable
          onPress={onPasteKey}
          hitSlop={6}
          accessibilityRole="button"
          style={[styles.pasteBtn, { backgroundColor: palette.elevated }]}
        >
          <Text
            maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
            style={[styles.pasteBtnText, { color: palette.inkPrimary }]}
          >
            {t.providerPasteKey}
          </Text>
        </Pressable>
      </View>

      {verifyError ? (
        <Text style={[styles.errorText, { color: palette.rose }]}>
          {verifyError}
        </Text>
      ) : null}

      <Pressable
        disabled={!canSubmit}
        onPress={onSubmit}
        accessibilityRole="button"
        style={[
          styles.verifyCtaBtn,
          { backgroundColor: canSubmit ? palette.ctaBg : palette.field }
        ]}
      >
        <Text
          maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
          style={[
            styles.verifyCtaText,
            { color: canSubmit ? palette.ctaFg : palette.inkMuted }
          ]}
        >
          {verifying
            ? t.quickProviderVerifying
            : t.quickProviderVerifyAndStart}
        </Text>
      </Pressable>
    </>
  );
}

const styles = StyleSheet.create({
  vendorPillsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: STUDIO_SPACING.md
  },
  vendorPill: {
    minHeight: 40,
    paddingHorizontal: STUDIO_SPACING.xl,
    borderRadius: STUDIO_METRICS.radiusPill,
    alignItems: 'center',
    justifyContent: 'center'
  },
  vendorPillText: { fontSize: 13.5, fontWeight: '600' },
  fieldGroup: { gap: STUDIO_SPACING.sm },
  fieldLabel: { fontSize: 12.5, fontWeight: '500' },
  baseUrlInput: {
    minHeight: Math.max(46, STUDIO_METRICS.platformTouchTarget),
    borderRadius: STUDIO_METRICS.radiusMd,
    paddingHorizontal: STUDIO_SPACING.lg,
    fontSize: 13.5
  },
  keyInputBar: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 48,
    borderRadius: STUDIO_METRICS.radiusMd,
    paddingLeft: STUDIO_SPACING.lg,
    paddingRight: STUDIO_SPACING.md,
    gap: STUDIO_SPACING.xs
  },
  keyTextInput: { flex: 1, minHeight: 48, fontSize: 14.5 },
  inlineIconBtn: {
    width: STUDIO_METRICS.platformTouchTarget,
    height: STUDIO_METRICS.platformTouchTarget,
    alignItems: 'center',
    justifyContent: 'center'
  },
  pasteBtn: {
    minHeight: 36,
    paddingHorizontal: STUDIO_SPACING.lg,
    borderRadius: STUDIO_METRICS.radiusSm,
    alignItems: 'center',
    justifyContent: 'center'
  },
  pasteBtnText: { fontSize: 12.5, fontWeight: '600' },
  errorText: { fontSize: 12.5, lineHeight: 18 },
  verifyCtaBtn: {
    minHeight: 48,
    borderRadius: STUDIO_METRICS.radiusMd,
    alignItems: 'center',
    justifyContent: 'center'
  },
  verifyCtaText: { fontSize: 15, fontWeight: '600' }
});
