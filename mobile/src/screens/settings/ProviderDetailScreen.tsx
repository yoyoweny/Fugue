import React, { useEffect, useMemo, useRef, useState } from 'react';
import { KeyboardAvoidingView, ScrollView, StyleSheet } from 'react-native';
import {
  DEFAULT_VENDOR_BASE_URLS,
  type DirectVendorSlotId
} from '../../core';
import { formatLocalizedErrorMessage } from '../../i18n/mobile-i18n';
import { STUDIO_SPACING } from '../../theme/monochrome-studio';
import {
  readTextFromClipboard,
  triggerSelectionHaptic,
  triggerSuccessHaptic,
  triggerWarningHaptic
} from '../../utils/native-bridge';
import { ProviderCredentialForm } from './provider-detail/ProviderCredentialForm';
import {
  ProviderModelsSection,
  type ShortEffortChoice
} from './provider-detail/ProviderModelsSection';
import {
  DIRECT_VENDOR_CATALOG,
  type SettingsSubScreenCommonProps
} from './SettingsShared';

export interface ProviderDetailScreenProps
  extends SettingsSubScreenCommonProps {
  slotId: DirectVendorSlotId;
}

export function ProviderDetailScreen({
  slotId,
  store,
  snapshot,
  palette,
  t,
  locale
}: ProviderDetailScreenProps) {
  const vendorMeta = useMemo(
    () =>
      DIRECT_VENDOR_CATALOG.find((item) => item.slotId === slotId) ??
      DIRECT_VENDOR_CATALOG[0]!,
    [slotId]
  );

  const savedCred = snapshot.directCredentials[slotId];
  const defaultBaseUrl = DEFAULT_VENDOR_BASE_URLS[slotId];

  const [apiKeyDraft, setApiKeyDraft] = useState(savedCred?.apiKey ?? '');
  const [baseUrlDraft, setBaseUrlDraft] = useState(
    savedCred?.baseUrl ?? defaultBaseUrl
  );
  const [showKey, setShowKey] = useState(false);
  const [showBaseUrlOverride, setShowBaseUrlOverride] = useState(
    () =>
      Boolean(vendorMeta.alwaysShowBaseUrl) ||
      Boolean(savedCred?.baseUrl && savedCred.baseUrl !== defaultBaseUrl)
  );
  const [customModelIdDraft, setCustomModelIdDraft] = useState('');

  const [fetchingModels, setFetchingModels] = useState(false);
  const [testingConn, setTestingConn] = useState(false);
  const [savedFlash, setSavedFlash] = useState(false);
  const [verifiedMessage, setVerifiedMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const flashTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (flashTimerRef.current) clearTimeout(flashTimerRef.current);
    };
  }, []);

  useEffect(() => {
    const cred = snapshot.directCredentials[slotId];
    const fallbackUrl = DEFAULT_VENDOR_BASE_URLS[slotId];
    setApiKeyDraft(cred?.apiKey ?? '');
    setBaseUrlDraft(cred?.baseUrl ?? fallbackUrl);
    setShowKey(false);
    setShowBaseUrlOverride(
      Boolean(vendorMeta.alwaysShowBaseUrl) ||
        Boolean(cred?.baseUrl && cred.baseUrl !== fallbackUrl)
    );
    setCustomModelIdDraft('');
    setVerifiedMessage(null);
    setErrorMessage(null);
    setSavedFlash(false);
  }, [slotId, vendorMeta.alwaysShowBaseUrl]);

  const slotModels = useMemo(
    () => snapshot.directModels.filter((m) => m.slotId === slotId),
    [slotId, snapshot.directModels]
  );

  const hasThinkingModels = useMemo(
    () => slotModels.some((m) => m.supportsThinking),
    [slotModels]
  );

  const activeSession = store.getActiveStandaloneSession();
  const currentEffort: ShortEffortChoice = useMemo(() => {
    const raw = activeSession?.reasoningEffort;
    if (raw === 'low' || raw === 'minimal') return 'low';
    if (raw === 'high') return 'high';
    if (raw === 'max' || raw === 'xhigh') return 'max';
    return 'medium';
  }, [activeSession?.reasoningEffort]);

  const resolvedBaseUrl = baseUrlDraft.trim() || defaultBaseUrl;

  const persistCredentialIfPresent = (): boolean => {
    const trimmedKey = apiKeyDraft.trim();
    if (!trimmedKey) return false;
    store.setDirectCredential(slotId, trimmedKey, resolvedBaseUrl);
    return true;
  };

  const handleSaveKey = () => {
    setErrorMessage(null);
    const trimmedKey = apiKeyDraft.trim();
    if (!trimmedKey) return;
    store.setDirectCredential(slotId, trimmedKey, resolvedBaseUrl);
    if (slotId === 'custom' && customModelIdDraft.trim()) {
      const added = store.upsertDirectModel({
        modelId: customModelIdDraft.trim(),
        slotId: 'custom',
        baseUrl: resolvedBaseUrl
      });
      store.setActiveDirectModel(added.modelId);
      setCustomModelIdDraft('');
    }
    triggerSuccessHaptic(snapshot.hapticsEnabled);
    setSavedFlash(true);
    if (flashTimerRef.current) clearTimeout(flashTimerRef.current);
    flashTimerRef.current = setTimeout(() => setSavedFlash(false), 1600);
  };

  const handlePasteKey = async () => {
    triggerSelectionHaptic(snapshot.hapticsEnabled);
    const clip = await readTextFromClipboard();
    if (clip.trim()) {
      setApiKeyDraft(clip.trim());
      setVerifiedMessage(null);
      setErrorMessage(null);
    }
  };

  const handleFetchModels = async () => {
    setErrorMessage(null);
    setVerifiedMessage(null);
    if (!persistCredentialIfPresent()) {
      triggerWarningHaptic(snapshot.hapticsEnabled);
      setErrorMessage(
        t.errorMissingApiKeyTitle(
          locale === 'zh-CN' ? vendorMeta.nameZh : vendorMeta.nameEn
        )
      );
      return;
    }
    setFetchingModels(true);
    triggerSelectionHaptic(snapshot.hapticsEnabled);
    try {
      const models = await store.fetchModelsForProvider(slotId);
      triggerSuccessHaptic(snapshot.hapticsEnabled);
      setVerifiedMessage(t.providerConnectionVerified(models.length));
    } catch (err) {
      triggerWarningHaptic(snapshot.hapticsEnabled);
      setErrorMessage(formatLocalizedErrorMessage(err, locale));
    } finally {
      setFetchingModels(false);
    }
  };

  const handleTestConnectivity = async () => {
    setErrorMessage(null);
    setVerifiedMessage(null);
    if (!persistCredentialIfPresent()) {
      triggerWarningHaptic(snapshot.hapticsEnabled);
      setErrorMessage(
        t.errorMissingApiKeyTitle(
          locale === 'zh-CN' ? vendorMeta.nameZh : vendorMeta.nameEn
        )
      );
      return;
    }
    setTestingConn(true);
    triggerSelectionHaptic(snapshot.hapticsEnabled);
    try {
      const res = await store.testProviderConnection(slotId);
      triggerSuccessHaptic(snapshot.hapticsEnabled);
      setVerifiedMessage(
        `${t.providerConnectionVerified(res.modelCount)} · ${res.latencyMs}ms`
      );
    } catch (err) {
      triggerWarningHaptic(snapshot.hapticsEnabled);
      setErrorMessage(formatLocalizedErrorMessage(err, locale));
    } finally {
      setTestingConn(false);
    }
  };

  const handleAddCustomModel = () => {
    const modelId = customModelIdDraft.trim();
    if (!modelId) return;
    persistCredentialIfPresent();
    const spec = store.upsertDirectModel({
      modelId,
      slotId,
      baseUrl: resolvedBaseUrl,
      enabled: true
    });
    store.setActiveDirectModel(spec.modelId);
    setCustomModelIdDraft('');
    triggerSuccessHaptic(snapshot.hapticsEnabled);
  };

  return (
    <KeyboardAvoidingView style={styles.flexOne} behavior="padding">
      <ScrollView
        style={styles.scroll}
        contentContainerStyle={styles.scrollContent}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        <ProviderCredentialForm
          vendorMeta={vendorMeta}
          defaultBaseUrl={defaultBaseUrl}
          apiKeyDraft={apiKeyDraft}
          baseUrlDraft={baseUrlDraft}
          showKey={showKey}
          showBaseUrlOverride={showBaseUrlOverride}
          savedFlash={savedFlash}
          fetchingModels={fetchingModels}
          testingConn={testingConn}
          verifiedMessage={verifiedMessage}
          errorMessage={errorMessage}
          palette={palette}
          t={t}
          onChangeApiKey={(txt) => {
            setApiKeyDraft(txt);
            setSavedFlash(false);
          }}
          onChangeBaseUrl={(txt) => {
            setBaseUrlDraft(txt);
            setSavedFlash(false);
          }}
          onToggleShowKey={() => {
            triggerSelectionHaptic(snapshot.hapticsEnabled);
            setShowKey((prev) => !prev);
          }}
          onToggleBaseUrlOverride={() => {
            triggerSelectionHaptic(snapshot.hapticsEnabled);
            setShowBaseUrlOverride((prev) => !prev);
          }}
          onPasteKey={() => void handlePasteKey()}
          onSaveKey={handleSaveKey}
          onFetchModels={() => void handleFetchModels()}
          onTestConnectivity={() => void handleTestConnectivity()}
        />

        <ProviderModelsSection
          slotId={slotId}
          slotModels={slotModels}
          hasThinkingModels={hasThinkingModels}
          currentEffort={currentEffort}
          customModelIdDraft={customModelIdDraft}
          hasSavedCredential={Boolean(savedCred)}
          palette={palette}
          t={t}
          locale={locale}
          onChangeCustomModelId={setCustomModelIdDraft}
          onAddCustomModel={handleAddCustomModel}
          onChangeEffort={(effort) => {
            triggerSelectionHaptic(snapshot.hapticsEnabled);
            store.setActiveReasoningEffort(effort);
          }}
          onToggleModel={(modelId, nextEnabled) => {
            triggerSelectionHaptic(snapshot.hapticsEnabled);
            store.toggleDirectModelEnabled(modelId, nextEnabled);
          }}
          onClearCredential={() => {
            triggerWarningHaptic(snapshot.hapticsEnabled);
            store.clearDirectCredential(slotId);
            setApiKeyDraft('');
            setVerifiedMessage(null);
            setErrorMessage(null);
          }}
        />
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  flexOne: { flex: 1 },
  scroll: { flex: 1 },
  scrollContent: {
    paddingHorizontal: STUDIO_SPACING.xl,
    paddingTop: STUDIO_SPACING.xl,
    paddingBottom: STUDIO_SPACING.section,
    gap: STUDIO_SPACING.xxl
  }
});
