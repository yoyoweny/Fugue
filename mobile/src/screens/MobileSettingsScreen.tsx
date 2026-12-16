import React, { useState } from 'react';
import {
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
import { SafeAreaView } from 'react-native-safe-area-context';
import { CheckIcon, CloseIcon } from '../components/MobileIcons';
import {
  DEFAULT_VENDOR_BASE_URLS,
  type DirectVendorSlotId,
  type MobileStore,
  type MobileStoreSnapshot
} from '../core';
import type { MobileStrings } from '../i18n/mobile-i18n';
import { STUDIO_METRICS, type StudioPalette } from '../theme/monochrome-studio';
import {
  triggerSelectionHaptic,
  triggerSuccessHaptic
} from '../utils/native-bridge';

export interface MobileSettingsScreenProps {
  store: MobileStore;
  snapshot: MobileStoreSnapshot;
  palette: StudioPalette;
  t: MobileStrings;
  onClose: () => void;
}

const VENDOR_SLOTS: ReadonlyArray<{
  slotId: DirectVendorSlotId;
  title: string;
  showBaseUrl?: boolean;
}> = [
  { slotId: 'deepseek', title: 'DeepSeek (R1 / V3)' },
  { slotId: 'anthropic', title: 'Anthropic (Claude)' },
  { slotId: 'openai', title: 'OpenAI (GPT-4.1 / o4-mini)' },
  { slotId: 'gemini', title: 'Google Gemini' },
  { slotId: 'custom', title: 'Custom OpenAI-Compatible', showBaseUrl: true }
];

export function MobileSettingsScreen({
  store,
  snapshot,
  palette,
  t,
  onClose
}: MobileSettingsScreenProps) {
  const [keyDrafts, setKeyDrafts] = useState<Partial<Record<DirectVendorSlotId, string>>>({});
  const [customBaseUrl, setCustomBaseUrl] = useState(
    snapshot.directCredentials.custom?.baseUrl ?? DEFAULT_VENDOR_BASE_URLS.custom
  );
  const [customModelId, setCustomModelId] = useState('');
  const [memoryDraft, setMemoryDraft] = useState(snapshot.globalMemory);
  const [memorySavedFlash, setMemorySavedFlash] = useState(false);

  const syncIfUnlocked = () => {
    if (snapshot.authSession && snapshot.e2eeUnlocked) {
      void store.syncAllDomains().catch(() => undefined);
    }
  };

  return (
    <SafeAreaView style={[styles.root, { backgroundColor: palette.canvas }]}>
      <KeyboardAvoidingView
        style={styles.flexOne}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        <View style={[styles.topBar, { borderBottomColor: palette.hairline }]}>
          <Text style={[styles.title, { color: palette.inkPrimary }]}>
            {t.settingsTitle}
          </Text>
          <Pressable onPress={onClose} hitSlop={10} style={styles.closeBtn}>
            <CloseIcon size={19} color={palette.inkPrimary} />
          </Pressable>
        </View>

        <ScrollView
          style={styles.scroll}
          contentContainerStyle={styles.scrollContent}
          keyboardShouldPersistTaps="handled"
        >
          {/* 1. Appearance, Language & Tactile/Push Experience */}
          <Text style={[styles.sectionHeading, { color: palette.inkMuted }]}>
            {t.appearanceSection}
          </Text>

          <View style={[styles.segmentedBar, { backgroundColor: palette.elevated }]}>
            {(
              [
                { id: 'system', label: t.themeSystem },
                { id: 'dark', label: t.themeDark },
                { id: 'light', label: t.themeLight }
              ] as const
            ).map((opt) => {
              const active = snapshot.themePreference === opt.id;
              return (
                <Pressable
                  key={opt.id}
                  onPress={() => {
                    triggerSelectionHaptic(snapshot.hapticsEnabled);
                    store.setPreferences({ themePreference: opt.id });
                  }}
                  style={[
                    styles.segmentItem,
                    active ? { backgroundColor: palette.field } : null
                  ]}
                >
                  <Text
                    style={[
                      styles.segmentLabel,
                      { color: active ? palette.inkPrimary : palette.inkSecondary }
                    ]}
                  >
                    {opt.label}
                  </Text>
                </Pressable>
              );
            })}
          </View>

          <View style={[styles.segmentedBar, { backgroundColor: palette.elevated }]}>
            {(
              [
                { id: 'system', label: t.langSystem },
                { id: 'zh-CN', label: t.langZh },
                { id: 'en', label: t.langEn }
              ] as const
            ).map((opt) => {
              const active = snapshot.localePreference === opt.id;
              return (
                <Pressable
                  key={opt.id}
                  onPress={() => {
                    triggerSelectionHaptic(snapshot.hapticsEnabled);
                    store.setPreferences({ localePreference: opt.id });
                  }}
                  style={[
                    styles.segmentItem,
                    active ? { backgroundColor: palette.field } : null
                  ]}
                >
                  <Text
                    style={[
                      styles.segmentLabel,
                      { color: active ? palette.inkPrimary : palette.inkSecondary }
                    ]}
                  >
                    {opt.label}
                  </Text>
                </Pressable>
              );
            })}
          </View>

          <View style={styles.switchRow}>
            <Text style={[styles.switchLabel, { color: palette.inkPrimary }]}>
              {t.hapticsLabel}
            </Text>
            <Switch
              value={snapshot.hapticsEnabled}
              onValueChange={(val) => store.setPreferences({ hapticsEnabled: val })}
            />
          </View>

          <View style={styles.switchRow}>
            <Text style={[styles.switchLabel, { color: palette.inkPrimary }]}>
              {t.pushApprovalsLabel}
            </Text>
            <Switch
              value={snapshot.pushNotifications.approvals}
              onValueChange={(val) =>
                store.setPreferences({ pushNotifications: { approvals: val } })
              }
            />
          </View>

          <View style={styles.switchRow}>
            <Text style={[styles.switchLabel, { color: palette.inkPrimary }]}>
              {t.pushCompletedLabel}
            </Text>
            <Switch
              value={snapshot.pushNotifications.runCompleted}
              onValueChange={(val) =>
                store.setPreferences({ pushNotifications: { runCompleted: val } })
              }
            />
          </View>

          <View style={[styles.hairline, { backgroundColor: palette.hairline }]} />

          {/* 2. Pocket Direct API Keys */}
          <Text style={[styles.sectionHeading, { color: palette.inkMuted }]}>
            {t.directKeysSection}
          </Text>

          {VENDOR_SLOTS.map((vendor) => {
            const saved = snapshot.directCredentials[vendor.slotId];
            const draft = keyDrafts[vendor.slotId] ?? '';
            const maskedHint = saved?.apiKey
              ? `•••• ${saved.apiKey.slice(-4)}`
              : t.apiKeyPlaceholder;

            return (
              <View key={vendor.slotId} style={styles.vendorBlock}>
                <View style={styles.vendorHeaderRow}>
                  <Text style={[styles.vendorTitle, { color: palette.inkPrimary }]}>
                    {vendor.title}
                  </Text>
                  {saved ? <CheckIcon size={15} color={palette.emerald} /> : null}
                </View>

                {vendor.showBaseUrl ? (
                  <View style={styles.customEndpointGroup}>
                    <TextInput
                      value={customBaseUrl}
                      onChangeText={setCustomBaseUrl}
                      placeholder="https://api.example.com/v1"
                      placeholderTextColor={palette.inkMuted}
                      autoCapitalize="none"
                      autoCorrect={false}
                      style={[
                        styles.input,
                        {
                          backgroundColor: palette.field,
                          color: palette.inkPrimary,
                          fontFamily: STUDIO_METRICS.monoFont
                        }
                      ]}
                    />
                    <TextInput
                      value={customModelId}
                      onChangeText={setCustomModelId}
                      placeholder="Custom model ID (optional, e.g. qwen-max)"
                      placeholderTextColor={palette.inkMuted}
                      autoCapitalize="none"
                      autoCorrect={false}
                      style={[
                        styles.input,
                        { backgroundColor: palette.field, color: palette.inkPrimary }
                      ]}
                    />
                  </View>
                ) : null}

                <View style={styles.inlineRow}>
                  <TextInput
                    value={draft}
                    onChangeText={(txt) =>
                      setKeyDrafts((prev) => ({ ...prev, [vendor.slotId]: txt }))
                    }
                    placeholder={maskedHint}
                    placeholderTextColor={saved ? palette.emerald : palette.inkMuted}
                    secureTextEntry
                    autoCapitalize="none"
                    autoCorrect={false}
                    style={[
                      styles.input,
                      styles.flexOne,
                      { backgroundColor: palette.field, color: palette.inkPrimary }
                    ]}
                  />

                  {draft.trim().length > 0 ? (
                    <Pressable
                      onPress={() => {
                        triggerSuccessHaptic(snapshot.hapticsEnabled);
                        store.setDirectCredential(
                          vendor.slotId,
                          draft,
                          vendor.showBaseUrl ? customBaseUrl : undefined
                        );
                        if (vendor.showBaseUrl && customModelId.trim()) {
                          const spec = store.upsertDirectModel({
                            modelId: customModelId.trim(),
                            slotId: 'custom',
                            baseUrl: customBaseUrl
                          });
                          store.setActiveDirectModel(spec.modelId);
                        }
                        setKeyDrafts((prev) => ({ ...prev, [vendor.slotId]: '' }));
                        syncIfUnlocked();
                      }}
                      style={[styles.smallBtn, { backgroundColor: palette.ctaBg }]}
                    >
                      <Text style={[styles.smallBtnText, { color: palette.ctaFg }]}>
                        {t.saveKey}
                      </Text>
                    </Pressable>
                  ) : saved ? (
                    <Pressable
                      onPress={() => {
                        triggerSelectionHaptic(snapshot.hapticsEnabled);
                        store.clearDirectCredential(vendor.slotId);
                        syncIfUnlocked();
                      }}
                      style={[styles.smallBtn, { backgroundColor: palette.elevated }]}
                    >
                      <Text style={[styles.smallBtnText, { color: palette.inkSecondary }]}>
                        {t.clearKey}
                      </Text>
                    </Pressable>
                  ) : null}
                </View>
              </View>
            );
          })}

          <View style={[styles.hairline, { backgroundColor: palette.hairline }]} />

          {/* 3. Global Skills & Persistent Memory (`SKILL.md` & `MEMORY.md`) */}
          <Text style={[styles.sectionHeading, { color: palette.inkMuted }]}>
            {t.skillsAndMemorySection}
          </Text>

          {snapshot.globalSkills.map((sk) => (
            <View key={sk.id} style={styles.switchRow}>
              <View style={styles.skillTextCol}>
                <Text style={[styles.switchLabel, { color: palette.inkPrimary }]}>
                  {sk.name}
                </Text>
                {sk.description ? (
                  <Text
                    numberOfLines={1}
                    style={[styles.skillDesc, { color: palette.inkMuted }]}
                  >
                    {sk.description}
                  </Text>
                ) : null}
              </View>
              <Switch
                value={sk.enabled}
                onValueChange={(val) => {
                  store.toggleGlobalSkill(sk.id, val);
                  syncIfUnlocked();
                }}
              />
            </View>
          ))}

          <Text style={[styles.vendorTitle, { color: palette.inkPrimary }]}>
            {t.globalMemoryLabel}
          </Text>
          <TextInput
            value={memoryDraft}
            onChangeText={(txt) => {
              setMemoryDraft(txt);
              setMemorySavedFlash(false);
            }}
            placeholder={t.globalMemoryPlaceholder}
            placeholderTextColor={palette.inkMuted}
            multiline
            style={[
              styles.memoryInput,
              { backgroundColor: palette.field, color: palette.inkPrimary }
            ]}
          />
          <Pressable
            onPress={() => {
              triggerSuccessHaptic(snapshot.hapticsEnabled);
              store.updateGlobalMemory(memoryDraft);
              setMemorySavedFlash(true);
              syncIfUnlocked();
            }}
            style={[styles.saveMemoryBtn, { backgroundColor: palette.elevated }]}
          >
            <Text style={[styles.saveMemoryText, { color: palette.inkPrimary }]}>
              {memorySavedFlash ? '✓ ' : ''}
              {t.saveMemory}
            </Text>
          </Pressable>
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1
  },
  flexOne: {
    flex: 1
  },
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 18,
    paddingVertical: 12,
    borderBottomWidth: STUDIO_METRICS.hairlineWidth
  },
  title: {
    fontSize: 17,
    fontWeight: '600'
  },
  closeBtn: {
    width: 38,
    height: 38,
    alignItems: 'center',
    justifyContent: 'center'
  },
  scroll: {
    flex: 1
  },
  scrollContent: {
    paddingHorizontal: 20,
    paddingVertical: 18,
    gap: 14
  },
  sectionHeading: {
    fontSize: 12,
    fontWeight: '600',
    textTransform: 'uppercase',
    letterSpacing: 0.4
  },
  segmentedBar: {
    flexDirection: 'row',
    borderRadius: STUDIO_METRICS.radiusMd,
    padding: 3
  },
  segmentItem: {
    flex: 1,
    height: 36,
    borderRadius: STUDIO_METRICS.radiusSm,
    alignItems: 'center',
    justifyContent: 'center'
  },
  segmentLabel: {
    fontSize: 13,
    fontWeight: '600'
  },
  switchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    minHeight: 44,
    gap: 12
  },
  switchLabel: {
    fontSize: 14.5,
    fontWeight: '500',
    flexShrink: 1
  },
  skillTextCol: {
    flex: 1,
    gap: 2
  },
  skillDesc: {
    fontSize: 12
  },
  hairline: {
    height: STUDIO_METRICS.hairlineWidth,
    marginVertical: 6
  },
  vendorBlock: {
    gap: 7
  },
  vendorHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between'
  },
  vendorTitle: {
    fontSize: 14,
    fontWeight: '600'
  },
  customEndpointGroup: {
    gap: 7
  },
  inlineRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8
  },
  input: {
    minHeight: 44,
    borderRadius: STUDIO_METRICS.radiusMd,
    paddingHorizontal: 13,
    fontSize: 14
  },
  smallBtn: {
    minHeight: 44,
    paddingHorizontal: 14,
    borderRadius: STUDIO_METRICS.radiusMd,
    alignItems: 'center',
    justifyContent: 'center'
  },
  smallBtnText: {
    fontSize: 13.5,
    fontWeight: '600'
  },
  memoryInput: {
    minHeight: 110,
    borderRadius: STUDIO_METRICS.radiusMd,
    paddingHorizontal: 14,
    paddingVertical: 12,
    fontSize: 14,
    lineHeight: 20,
    textAlignVertical: 'top'
  },
  saveMemoryBtn: {
    minHeight: 44,
    borderRadius: STUDIO_METRICS.radiusMd,
    alignItems: 'center',
    justifyContent: 'center'
  },
  saveMemoryText: {
    fontSize: 14,
    fontWeight: '600'
  }
});
