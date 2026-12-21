import React from 'react';
import {
  Pressable,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View
} from 'react-native';
import { PlusIcon, TrashIcon } from '../../../components/MobileIcons';
import type { DirectModelSpec, DirectVendorSlotId } from '../../../core';
import type {
  MobileStrings,
  ResolvedMobileLocale
} from '../../../i18n/mobile-i18n';
import {
  STUDIO_METRICS,
  STUDIO_SPACING,
  type StudioPalette
} from '../../../theme/monochrome-studio';
import {
  SettingsGroupSurface,
  SettingsHairline,
  SettingsSectionHeader,
  SettingsSegmentedControl
} from '../SettingsShared';

export type ShortEffortChoice = 'low' | 'medium' | 'high' | 'max';

export interface ProviderModelsSectionProps {
  slotId: DirectVendorSlotId;
  slotModels: readonly DirectModelSpec[];
  hasThinkingModels: boolean;
  currentEffort: ShortEffortChoice;
  customModelIdDraft: string;
  hasSavedCredential: boolean;
  palette: StudioPalette;
  t: MobileStrings;
  locale: ResolvedMobileLocale;
  onChangeCustomModelId: (txt: string) => void;
  onAddCustomModel: () => void;
  onChangeEffort: (effort: ShortEffortChoice) => void;
  onToggleModel: (modelId: string, enabled: boolean) => void;
  onClearCredential: () => void;
}

export function ProviderModelsSection({
  slotId,
  slotModels,
  hasThinkingModels,
  currentEffort,
  customModelIdDraft,
  hasSavedCredential,
  palette,
  t,
  locale,
  onChangeCustomModelId,
  onAddCustomModel,
  onChangeEffort,
  onToggleModel,
  onClearCredential
}: ProviderModelsSectionProps) {
  const hasCustomModelInput = customModelIdDraft.trim().length > 0;

  return (
    <>
      {slotId === 'custom' ? (
        <View style={styles.customModelRow}>
          <TextInput
            value={customModelIdDraft}
            onChangeText={onChangeCustomModelId}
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
            onPress={onAddCustomModel}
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
            onChange={onChangeEffort}
          />
        </View>
      ) : null}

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
                      onValueChange={(nextEnabled) =>
                        onToggleModel(model.modelId, nextEnabled)
                      }
                      trackColor={{
                        false: palette.settingsCard,
                        true: palette.ctaBg
                      }}
                      thumbColor="#FFFFFF"
                    />
                  </View>
                </React.Fragment>
              );
            })}
          </SettingsGroupSurface>
        </View>
      ) : null}

      {hasSavedCredential ? (
        <SettingsGroupSurface palette={palette}>
          <Pressable
            onPress={onClearCredential}
            style={({ pressed }) => [
              styles.dangerClearBtn,
              { backgroundColor: pressed ? palette.pressed : 'transparent' }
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
    </>
  );
}

const styles = StyleSheet.create({
  flexOne: { flex: 1 },
  monoFieldInput: {
    minHeight: Math.max(48, STUDIO_METRICS.platformTouchTarget),
    borderRadius: 14,
    paddingHorizontal: STUDIO_SPACING.lg,
    fontSize: 13.5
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
  modelTextCol: { flex: 1, minWidth: 0, gap: 2 },
  modelDisplayName: { fontSize: 15, fontWeight: '500' },
  modelIdCaption: { fontSize: 12 },
  dangerClearBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: 50,
    paddingHorizontal: 16,
    gap: STUDIO_SPACING.md
  },
  dangerClearText: { fontSize: 15, fontWeight: '600' }
});
