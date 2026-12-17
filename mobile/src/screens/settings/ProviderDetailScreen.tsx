import React, { useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View
} from 'react-native';
import {
  BoltIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  EyeIcon,
  EyeOffIcon,
  PlusIcon,
  RefreshIcon,
  TrashIcon
} from '../../components/MobileIcons';
import {
  DEFAULT_VENDOR_BASE_URLS,
  type DirectVendorSlotId
} from '../../core';
import { formatLocalizedErrorMessage } from '../../i18n/mobile-i18n';
import { STUDIO_METRICS, STUDIO_SPACING } from '../../theme/monochrome-studio';
import {
  readTextFromClipboard,
  triggerSelectionHaptic,
  triggerSuccessHaptic,
  triggerWarningHaptic
} from '../../utils/native-bridge';
import {
  DIRECT_VENDOR_CATALOG,
  SettingsGroupSurface,
  SettingsHairline,
  SettingsSectionHeader,
  SettingsSegmentedControl,
  type SettingsSubScreenCommonProps
} from './SettingsShared';

export interface ProviderDetailScreenProps
  extends SettingsSubScreenCommonProps {
  slotId: DirectVendorSlotId;
}

type ShortEffortChoice = 'low' | 'medium' | 'high' | 'max';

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
  const hasKeyInput = apiKeyDraft.trim().length > 0;
  const hasCustomModelInput = customModelIdDraft.trim().length > 0;
  const probeBusy = fetchingModels || testingConn;

  const persistCredentialIfPresent = (): boolean => {
    const trimmedKey = apiKeyDraft.trim();
    if (!trimmedKey) {
      return false;
    }
    store.setDirectCredential(slotId, trimmedKey, resolvedBaseUrl);
    return true;
  };

  const handleSaveKey = () => {
    setErrorMessage(null);
    const trimmedKey = apiKeyDraft.trim();
    if (!trimmedKey) {
      return;
    }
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
    setTimeout(() => setSavedFlash(false), 1600);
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
    if (!modelId) {
      return;
    }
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
    <KeyboardAvoidingView
      style={styles.flexOne}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
      <ScrollView
        style={styles.scroll}
        contentContainerStyle={styles.scrollContent}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        {/* 1. API Key Input + Show/Hide + Paste + Save */}
        <View style={styles.fieldSection}>
          <SettingsSectionHeader
            title={t.providerApiKeyLabel}
            palette={palette}
          />

          <View style={styles.inputRow}>
            <View
              style={[
                styles.keyFieldContainer,
                { backgroundColor: palette.settingsCardBg }
              ]}
            >
              <TextInput
                value={apiKeyDraft}
                onChangeText={(txt) => {
                  setApiKeyDraft(txt);
                  setSavedFlash(false);
                }}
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
                onPress={() => {
                  triggerSelectionHaptic(snapshot.hapticsEnabled);
                  setShowKey((prev) => !prev);
                }}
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
              onPress={() => void handlePasteKey()}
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

          {/* Base URL (Always visible for Custom, collapsible override for Presets) */}
          {vendorMeta.alwaysShowBaseUrl ? (
            <View style={styles.baseUrlBlock}>
              <Text style={[styles.subFieldLabel, { color: palette.inkMuted }]}>
                {t.providerBaseUrlLabel}
              </Text>
              <TextInput
                value={baseUrlDraft}
                onChangeText={(txt) => {
                  setBaseUrlDraft(txt);
                  setSavedFlash(false);
                }}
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
                onPress={() => {
                  triggerSelectionHaptic(snapshot.hapticsEnabled);
                  setShowBaseUrlOverride((prev) => !prev);
                }}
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
                  onChangeText={(txt) => {
                    setBaseUrlDraft(txt);
                    setSavedFlash(false);
                  }}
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

          {/* Save Button — disabled state uses solid palette.field + palette.inkMuted */}
          <Pressable
            disabled={!hasKeyInput}
            onPress={handleSaveKey}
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

        {/* 2. Fetch Models & Test Connectivity Actions */}
        <View style={styles.probeActionsRow}>
          <Pressable
            disabled={!hasKeyInput || probeBusy}
            onPress={() => void handleFetchModels()}
            style={({ pressed }) => [
              styles.probeBtn,
              {
                backgroundColor:
                  !hasKeyInput || probeBusy
                    ? palette.field
                    : palette.settingsCardBg,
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
                  !hasKeyInput || probeBusy
                    ? palette.inkMuted
                    : palette.inkPrimary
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
              {fetchingModels
                ? t.providerFetchingModels
                : t.providerFetchModelsCta}
            </Text>
          </Pressable>

          <Pressable
            disabled={!hasKeyInput || probeBusy}
            onPress={() => void handleTestConnectivity()}
            style={({ pressed }) => [
              styles.probeBtn,
              {
                backgroundColor:
                  !hasKeyInput || probeBusy
                    ? palette.field
                    : palette.settingsCardBg,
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
                  !hasKeyInput || probeBusy
                    ? palette.inkMuted
                    : palette.inkPrimary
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
          <View
            style={[
              styles.statusStrip,
              { backgroundColor: palette.emeraldSoft }
            ]}
          >
            <CheckIcon size={16} color={palette.emerald} />
            <Text
              style={[
                styles.statusText,
                {
                  color: palette.emerald,
                  fontFamily: STUDIO_METRICS.monoFont
                }
              ]}
            >
              {verifiedMessage}
            </Text>
          </View>
        ) : null}

        {errorMessage ? (
          <View
            style={[styles.statusStrip, { backgroundColor: palette.roseSoft }]}
          >
            <Text style={[styles.statusText, { color: palette.rose }]}>
              {errorMessage}
            </Text>
          </View>
        ) : null}

        {/* Optional Custom Model ID entry for OpenAI-compatible gateways */}
        {slotId === 'custom' ? (
          <View style={styles.customModelRow}>
            <TextInput
              value={customModelIdDraft}
              onChangeText={setCustomModelIdDraft}
              placeholder={
                locale === 'zh-CN'
                  ? '添加模型 ID（如 qwen-max）'
                  : 'Add custom model ID (e.g. qwen-max)'
              }
              placeholderTextColor={palette.inkMuted}
              autoCapitalize="none"
              autoCorrect={false}
              style={[
                styles.monoFieldInput,
                styles.flexOne,
                {
                  backgroundColor: palette.settingsCardBg,
                  color: palette.inkPrimary,
                  fontFamily: STUDIO_METRICS.monoFont
                }
              ]}
            />
            <Pressable
              disabled={!hasCustomModelInput}
              onPress={handleAddCustomModel}
              style={({ pressed }) => [
                styles.addModelBtn,
                {
                  backgroundColor: hasCustomModelInput
                    ? palette.settingsCardBg
                    : palette.field,
                  opacity: hasCustomModelInput && pressed ? 0.8 : 1
                }
              ]}
            >
              <PlusIcon
                size={18}
                color={
                  hasCustomModelInput ? palette.inkPrimary : palette.inkMuted
                }
              />
            </Pressable>
          </View>
        ) : null}

        {/* 3. Default Reasoning Effort */}
        {hasThinkingModels ? (
          <View>
            <SettingsSectionHeader
              title={t.providerDefaultEffortLabel}
              palette={palette}
            />
            <SettingsSegmentedControl<ShortEffortChoice>
              options={[
                { id: 'low', label: t.effortShortLow },
                { id: 'medium', label: t.effortShortMedium },
                { id: 'high', label: t.effortShortHigh },
                { id: 'max', label: t.effortShortMax }
              ]}
              value={currentEffort}
              palette={palette}
              onChange={(effort) => {
                triggerSelectionHaptic(snapshot.hapticsEnabled);
                store.setActiveReasoningEffort(effort);
              }}
            />
          </View>
        ) : null}

        {/* 4. Available Models & Per-Model Enable/Disable Switch List */}
        {slotModels.length > 0 ? (
          <View>
            <SettingsSectionHeader
              title={`${t.providerModelsSection} (${slotModels.length})`}
              palette={palette}
            />
            <SettingsGroupSurface palette={palette}>
              {slotModels.map((model, idx) => {
                const capabilities: string[] = [];
                if (model.supportsThinking) {
                  capabilities.push(t.modelCapabilityReasoning);
                }
                if (model.supportsVision) {
                  capabilities.push(t.modelCapabilityVision);
                }

                return (
                  <React.Fragment key={model.modelId}>
                    {idx > 0 ? (
                      <SettingsHairline palette={palette} insetLeft={16} />
                    ) : null}
                    <View style={styles.modelRow}>
                      <View style={styles.modelTextCol}>
                        <Text
                          numberOfLines={1}
                          style={[
                            styles.modelDisplayName,
                            { color: palette.inkPrimary }
                          ]}
                        >
                          {model.displayName}
                        </Text>
                        <Text
                          numberOfLines={1}
                          style={[
                            styles.modelIdCaption,
                            {
                              color: palette.inkMuted,
                              fontFamily: STUDIO_METRICS.monoFont
                            }
                          ]}
                        >
                          {model.modelId}
                          {capabilities.length > 0
                            ? ` · ${capabilities.join(' / ')}`
                            : ''}
                        </Text>
                      </View>

                      <Switch
                        value={model.enabled}
                        onValueChange={(nextEnabled) => {
                          triggerSelectionHaptic(snapshot.hapticsEnabled);
                          store.toggleDirectModelEnabled(
                            model.modelId,
                            nextEnabled
                          );
                        }}
                        trackColor={{
                          false: palette.field,
                          true: palette.accentTint
                        }}
                      />
                    </View>
                  </React.Fragment>
                );
              })}
            </SettingsGroupSurface>
          </View>
        ) : null}

        {/* 5. Bottom Danger Zone: Remove Provider Key */}
        {savedCred ? (
          <SettingsGroupSurface palette={palette}>
            <Pressable
              onPress={() => {
                triggerWarningHaptic(snapshot.hapticsEnabled);
                store.clearDirectCredential(slotId);
                setApiKeyDraft('');
                setVerifiedMessage(null);
                setErrorMessage(null);
              }}
              style={({ pressed }) => [
                styles.dangerClearBtn,
                {
                  backgroundColor: pressed ? palette.pressed : 'transparent'
                }
              ]}
            >
              <TrashIcon size={17} color={palette.rose} />
              <Text
                maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                style={[styles.dangerClearText, { color: palette.rose }]}
              >
                {t.providerDangerClearKey}
              </Text>
            </Pressable>
          </SettingsGroupSurface>
        ) : null}
      </ScrollView>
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
    paddingTop: STUDIO_SPACING.xl,
    paddingBottom: STUDIO_SPACING.section,
    gap: STUDIO_SPACING.xxl
  },
  fieldSection: {
    gap: STUDIO_SPACING.md
  },
  inputRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: STUDIO_SPACING.md
  },
  keyFieldContainer: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: Math.max(48, STUDIO_METRICS.platformTouchTarget),
    borderRadius: 14,
    paddingLeft: STUDIO_SPACING.lg,
    paddingRight: STUDIO_SPACING.xs
  },
  keyInput: {
    flex: 1,
    fontSize: 14.5,
    paddingVertical: STUDIO_SPACING.md
  },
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
  pasteBtnText: {
    fontSize: 13.5,
    fontWeight: '600'
  },
  baseUrlBlock: {
    gap: STUDIO_SPACING.xs,
    marginTop: STUDIO_SPACING.xs
  },
  baseUrlOverrideWrap: {
    gap: STUDIO_SPACING.md
  },
  overrideToggle: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 36,
    gap: STUDIO_SPACING.sm
  },
  overrideToggleText: {
    fontSize: 13,
    fontWeight: '500'
  },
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
  saveCtaText: {
    fontSize: 15,
    fontWeight: '600'
  },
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
  probeBtnText: {
    fontSize: 13.5,
    fontWeight: '600',
    flexShrink: 1
  },
  statusStrip: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: STUDIO_SPACING.lg,
    paddingVertical: STUDIO_SPACING.md,
    borderRadius: STUDIO_METRICS.radiusSm,
    gap: STUDIO_SPACING.md
  },
  statusText: {
    flex: 1,
    fontSize: 13,
    fontWeight: '500',
    lineHeight: 18
  },
  customModelRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: STUDIO_SPACING.md
  },
  addModelBtn: {
    width: Math.max(48, STUDIO_METRICS.platformTouchTarget),
    height: Math.max(48, STUDIO_METRICS.platformTouchTarget),
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center'
  },
  modelRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    minHeight: Math.max(54, STUDIO_METRICS.platformTouchTarget),
    paddingHorizontal: 16,
    paddingVertical: STUDIO_SPACING.md,
    gap: STUDIO_SPACING.lg
  },
  modelTextCol: {
    flex: 1,
    minWidth: 0,
    gap: 2
  },
  modelDisplayName: {
    fontSize: 15,
    fontWeight: '500'
  },
  modelIdCaption: {
    fontSize: 12
  },
  dangerClearBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: 50,
    paddingHorizontal: 16,
    gap: STUDIO_SPACING.md
  },
  dangerClearText: {
    fontSize: 15,
    fontWeight: '600'
  }
});
