import React, { useEffect, useState } from 'react';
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
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type {
  DirectVendorSlotId,
  MobileStore,
  MobileStoreSnapshot
} from '../core';
import {
  formatLocalizedErrorMessage,
  type MobileStrings,
  type ResolvedMobileLocale
} from '../i18n/mobile-i18n';
import {
  STUDIO_METRICS,
  STUDIO_SPACING,
  type StudioPalette
} from '../theme/monochrome-studio';
import {
  readTextFromClipboard,
  triggerSelectionHaptic,
  triggerSuccessHaptic,
  triggerWarningHaptic
} from '../utils/native-bridge';
import { CloseIcon, EyeIcon, EyeOffIcon } from './MobileIcons';

export interface QuickProviderSheetProps {
  visible: boolean;
  store: MobileStore;
  snapshot: MobileStoreSnapshot;
  palette: StudioPalette;
  t: MobileStrings;
  locale: ResolvedMobileLocale;
  onClose: () => void;
  onConfigured?: () => void;
}

interface VendorPillOption {
  slotId: DirectVendorSlotId;
  label: string;
  defaultModelId: string;
}

export function QuickProviderSheet({
  visible,
  store,
  snapshot,
  palette,
  t,
  locale,
  onClose,
  onConfigured
}: QuickProviderSheetProps) {
  const insets = useSafeAreaInsets();
  const [selectedSlot, setSelectedSlot] = useState<DirectVendorSlotId>('deepseek');
  const [apiKeyInput, setApiKeyInput] = useState('');
  const [baseUrlInput, setBaseUrlInput] = useState('');
  const [showApiKey, setShowApiKey] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [verifyError, setVerifyError] = useState<string | null>(null);
  const [keyboardVisible, setKeyboardVisible] = useState(false);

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

  const vendorOptions: readonly VendorPillOption[] = [
    { slotId: 'deepseek', label: 'DeepSeek', defaultModelId: 'deepseek-reasoner' },
    { slotId: 'anthropic', label: 'Anthropic', defaultModelId: 'claude-sonnet-4-5' },
    { slotId: 'openai', label: 'OpenAI', defaultModelId: 'gpt-4.1' },
    { slotId: 'gemini', label: 'Gemini', defaultModelId: 'gemini-2.5-pro' },
    {
      slotId: 'custom',
      label: t.quickProviderCustomVendor,
      defaultModelId: 'gpt-4.1'
    }
  ];

  const handleClose = () => {
    if (verifying) return;
    setVerifyError(null);
    onClose();
  };

  const handlePasteKey = async () => {
    triggerSelectionHaptic(snapshot.hapticsEnabled);
    const clip = await readTextFromClipboard();
    if (clip.trim()) {
      setApiKeyInput(clip.trim());
      setVerifyError(null);
    }
  };

  const handleVerifyAndStart = async () => {
    const trimmedKey = apiKeyInput.trim();
    if (!trimmedKey || verifying) {
      return;
    }
    const trimmedBaseUrl =
      selectedSlot === 'custom' && baseUrlInput.trim()
        ? baseUrlInput.trim()
        : undefined;

    setVerifying(true);
    setVerifyError(null);

    try {
      store.setDirectCredential(selectedSlot, trimmedKey, trimmedBaseUrl);

      let activatedModelId: string | undefined;
      try {
        const fetched = await Promise.race([
          store.fetchModelsForProvider(selectedSlot),
          new Promise<never>((_, reject) => {
            setTimeout(() => reject(new Error('timeout')), 4_500);
          })
        ]);
        if (Array.isArray(fetched) && fetched.length > 0) {
          activatedModelId = fetched[0]?.modelId;
        }
      } catch {
        // Keep saved key and fall back to built-in model when gateway omits /models.
        store.clearUiError();
      }

      if (!activatedModelId) {
        const latestModels = store.getSnapshot().directModels;
        const slotMatch = latestModels.find(
          (m) => m.slotId === selectedSlot && m.enabled
        );
        const fallbackOption = vendorOptions.find((v) => v.slotId === selectedSlot);
        if (slotMatch) {
          activatedModelId = slotMatch.modelId;
        } else if (selectedSlot === 'custom') {
          const customSpec = store.upsertDirectModel({
            modelId: 'gpt-4.1',
            slotId: 'custom',
            displayName: 'Custom Model',
            ...(trimmedBaseUrl ? { baseUrl: trimmedBaseUrl } : {}),
            enabled: true
          });
          activatedModelId = customSpec.modelId;
        } else {
          activatedModelId = fallbackOption?.defaultModelId;
        }
      }

      if (activatedModelId) {
        store.setActiveDirectModel(activatedModelId);
      }

      triggerSuccessHaptic(snapshot.hapticsEnabled);
      setApiKeyInput('');
      setVerifyError(null);
      onConfigured?.();
      onClose();
    } catch (err) {
      triggerWarningHaptic(snapshot.hapticsEnabled);
      setVerifyError(formatLocalizedErrorMessage(err, locale));
    } finally {
      setVerifying(false);
    }
  };

  const canSubmit = Boolean(apiKeyInput.trim()) && !verifying;

  return (
    <Modal
      visible={visible}
      transparent
      statusBarTranslucent={true}
      animationType="slide"
      onRequestClose={handleClose}
    >
      <KeyboardAvoidingView
        style={styles.sheetModalRoot}
        behavior="padding"
      >
        <Pressable
          style={[styles.sheetScrim, { backgroundColor: palette.scrim }]}
          onPress={handleClose}
        />
        <View
          style={[
            styles.quickSheet,
            {
              backgroundColor: palette.rail,
              borderTopColor: palette.hairline,
              paddingBottom: keyboardVisible
                ? STUDIO_SPACING.lg
                : Math.max(STUDIO_SPACING.xxl, insets.bottom + STUDIO_SPACING.lg)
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

          <View style={styles.sheetHeaderRow}>
            <Text
              maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
              style={[styles.sheetTitle, { color: palette.inkPrimary }]}
            >
              {t.quickProviderSheetTitle}
            </Text>
            <Pressable
              onPress={handleClose}
              hitSlop={6}
              accessibilityRole="button"
              accessibilityLabel={t.close}
              style={styles.sheetCloseBtn}
            >
              <CloseIcon size={18} color={palette.inkSecondary} />
            </Pressable>
          </View>

          {/* Horizontal Vendor Pills */}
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
                  onPress={() => {
                    triggerSelectionHaptic(snapshot.hapticsEnabled);
                    setSelectedSlot(vendor.slotId);
                    setVerifyError(null);
                  }}
                  style={[
                    styles.vendorPill,
                    {
                      backgroundColor: active ? palette.ctaBg : palette.field
                    }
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

          {/* Custom Base URL Row (only when Custom is selected) */}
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
                onChangeText={setBaseUrlInput}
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

          {/* Single API Key Input + Show/Hide + Paste */}
          <View style={[styles.keyInputBar, { backgroundColor: palette.field }]}>
            <TextInput
              value={apiKeyInput}
              onChangeText={(val) => {
                setApiKeyInput(val);
                if (verifyError) setVerifyError(null);
              }}
              placeholder={t.apiKeyPlaceholder}
              placeholderTextColor={palette.inkMuted}
              secureTextEntry={!showApiKey}
              autoCapitalize="none"
              autoCorrect={false}
              maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
              style={[styles.keyTextInput, { color: palette.inkPrimary }]}
            />

            <Pressable
              onPress={() => {
                triggerSelectionHaptic(snapshot.hapticsEnabled);
                setShowApiKey((v) => !v);
              }}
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
              onPress={() => void handlePasteKey()}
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

          {/* Primary Save & Start CTA (disabled uses palette.field + palette.inkMuted, opacity 1) */}
          <Pressable
            disabled={!canSubmit}
            onPress={() => void handleVerifyAndStart()}
            accessibilityRole="button"
            style={[
              styles.verifyCtaBtn,
              {
                backgroundColor: canSubmit ? palette.ctaBg : palette.field
              }
            ]}
          >
            <Text
              maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
              style={[
                styles.verifyCtaText,
                { color: canSubmit ? palette.ctaFg : palette.inkMuted }
              ]}
            >
              {verifying ? t.quickProviderVerifying : t.quickProviderVerifyAndStart}
            </Text>
          </Pressable>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  sheetModalRoot: {
    flex: 1,
    justifyContent: 'flex-end'
  },
  sheetScrim: {
    ...StyleSheet.absoluteFillObject
  },
  quickSheet: {
    borderTopLeftRadius: STUDIO_METRICS.radiusLg,
    borderTopRightRadius: STUDIO_METRICS.radiusLg,
    borderTopWidth: STUDIO_METRICS.hairlineWidth,
    paddingHorizontal: STUDIO_SPACING.xxl,
    paddingTop: STUDIO_SPACING.md,
    gap: STUDIO_SPACING.xl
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
  sheetHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between'
  },
  sheetTitle: {
    fontSize: 17,
    fontWeight: '600'
  },
  sheetCloseBtn: {
    width: 36,
    height: 36,
    alignItems: 'center',
    justifyContent: 'center'
  },
  vendorPillsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: STUDIO_SPACING.md
  },
  vendorPill: {
    minHeight: 38,
    paddingHorizontal: STUDIO_SPACING.xl,
    borderRadius: STUDIO_METRICS.radiusPill,
    alignItems: 'center',
    justifyContent: 'center'
  },
  vendorPillText: {
    fontSize: 13.5,
    fontWeight: '600'
  },
  fieldGroup: {
    gap: STUDIO_SPACING.sm
  },
  fieldLabel: {
    fontSize: 12.5,
    fontWeight: '500'
  },
  baseUrlInput: {
    minHeight: 46,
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
  keyTextInput: {
    flex: 1,
    minHeight: 48,
    fontSize: 14.5
  },
  inlineIconBtn: {
    width: 40,
    height: STUDIO_METRICS.minTouchTarget,
    alignItems: 'center',
    justifyContent: 'center'
  },
  pasteBtn: {
    minHeight: 32,
    paddingHorizontal: STUDIO_SPACING.lg,
    borderRadius: STUDIO_METRICS.radiusSm,
    alignItems: 'center',
    justifyContent: 'center'
  },
  pasteBtnText: {
    fontSize: 12.5,
    fontWeight: '600'
  },
  errorText: {
    fontSize: 12.5,
    lineHeight: 18
  },
  verifyCtaBtn: {
    minHeight: 48,
    borderRadius: STUDIO_METRICS.radiusMd,
    alignItems: 'center',
    justifyContent: 'center'
  },
  verifyCtaText: {
    fontSize: 15,
    fontWeight: '600'
  }
});
