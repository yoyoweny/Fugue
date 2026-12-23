import React, { useEffect, useState } from 'react';
import {
  Keyboard,
  Platform,
  StyleSheet,
  Text,
  View
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AdaptiveSheetModal, useIsCenteredDialog } from './AdaptiveSheetModal';
import { HoverablePressable } from './HoverablePressable';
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
import { CloseIcon } from './MobileIcons';
import {
  QuickProviderForm,
  type VendorPillOption
} from './quick-provider/QuickProviderForm';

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

function QuickProviderInner({
  visible,
  store,
  snapshot,
  palette,
  t,
  locale,
  onClose,
  onConfigured,
  verifying,
  setVerifying,
  onDismissSheet
}: QuickProviderSheetProps & {
  verifying: boolean;
  setVerifying: (v: boolean) => void;
  onDismissSheet: () => void;
}) {
  const insets = useSafeAreaInsets();
  const isCentered = useIsCenteredDialog();
  const [selectedSlot, setSelectedSlot] =
    useState<DirectVendorSlotId>('deepseek');
  const [apiKeyInput, setApiKeyInput] = useState('');
  const [baseUrlInput, setBaseUrlInput] = useState('');
  const [showApiKey, setShowApiKey] = useState(false);
  const [verifyError, setVerifyError] = useState<string | null>(null);
  const [keyboardVisible, setKeyboardVisible] = useState(false);

  useEffect(() => {
    if (!visible) {
      setKeyboardVisible(false);
      setVerifyError(null);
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
    if (!trimmedKey || verifying) return;
    const trimmedBaseUrl =
      selectedSlot === 'custom' && baseUrlInput.trim()
        ? baseUrlInput.trim()
        : undefined;

    setVerifying(true);
    setVerifyError(null);

    let timeoutHandle: ReturnType<typeof setTimeout> | null = null;
    try {
      store.setDirectCredential(selectedSlot, trimmedKey, trimmedBaseUrl);

      let activatedModelId: string | undefined;
      try {
        const fetched = await Promise.race([
          store.fetchModelsForProvider(selectedSlot),
          new Promise<never>((_, reject) => {
            timeoutHandle = setTimeout(() => reject(new Error('timeout')), 4_500);
          })
        ]);
        if (Array.isArray(fetched) && fetched.length > 0) {
          activatedModelId = fetched[0]?.modelId;
        }
      } catch {
        store.clearUiError();
      } finally {
        if (timeoutHandle) clearTimeout(timeoutHandle);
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
      if (timeoutHandle) clearTimeout(timeoutHandle);
      setVerifying(false);
    }
  };

  return (
    <View
      style={[
        styles.quickInner,
        {
          paddingTop: isCentered ? STUDIO_SPACING.xl : STUDIO_SPACING.sm,
          paddingBottom: keyboardVisible
            ? STUDIO_SPACING.lg
            : isCentered
              ? STUDIO_SPACING.xxl
              : Math.max(STUDIO_SPACING.xxl, insets.bottom + STUDIO_SPACING.lg)
        }
      ]}
    >
      <View style={styles.sheetHeaderRow}>
        <Text
          maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
          style={[styles.sheetTitle, { color: palette.inkPrimary }]}
        >
          {t.quickProviderSheetTitle}
        </Text>
        <HoverablePressable
          onPress={onDismissSheet}
          hitSlop={6}
          hoverColor={palette.pressed}
          pressedColor={palette.pressed}
          accessibilityRole="button"
          accessibilityLabel={t.close}
          style={styles.sheetCloseBtn}
        >
          <CloseIcon size={18} color={palette.inkSecondary} />
        </HoverablePressable>
      </View>

      <QuickProviderForm
        vendorOptions={vendorOptions}
        selectedSlot={selectedSlot}
        apiKeyInput={apiKeyInput}
        baseUrlInput={baseUrlInput}
        showApiKey={showApiKey}
        verifying={verifying}
        verifyError={verifyError}
        palette={palette}
        t={t}
        onSelectSlot={(slotId) => {
          triggerSelectionHaptic(snapshot.hapticsEnabled);
          setSelectedSlot(slotId);
          setVerifyError(null);
        }}
        onChangeApiKey={(val) => {
          setApiKeyInput(val);
          if (verifyError) setVerifyError(null);
        }}
        onChangeBaseUrl={setBaseUrlInput}
        onToggleShowKey={() => {
          triggerSelectionHaptic(snapshot.hapticsEnabled);
          setShowApiKey((v) => !v);
        }}
        onPasteKey={() => void handlePasteKey()}
        onSubmit={() => void handleVerifyAndStart()}
      />
    </View>
  );
}

export function QuickProviderSheet(props: QuickProviderSheetProps) {
  const [verifying, setVerifying] = useState(false);
  const handleClose = () => {
    if (verifying) return;
    props.onClose();
  };
  return (
    <AdaptiveSheetModal
      visible={props.visible}
      onClose={handleClose}
      palette={props.palette}
      dialogKind="provider"
    >
      <QuickProviderInner
        {...props}
        verifying={verifying}
        setVerifying={setVerifying}
        onDismissSheet={handleClose}
      />
    </AdaptiveSheetModal>
  );
}

const styles = StyleSheet.create({
  quickInner: {
    paddingHorizontal: STUDIO_SPACING.xxl,
    gap: STUDIO_SPACING.xl
  },
  sheetHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between'
  },
  sheetTitle: { fontSize: 17, fontWeight: '600' },
  sheetCloseBtn: {
    width: STUDIO_METRICS.platformTouchTarget,
    height: STUDIO_METRICS.platformTouchTarget,
    alignItems: 'center',
    justifyContent: 'center'
  }
});
