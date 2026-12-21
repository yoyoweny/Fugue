import React from 'react';
import { Pressable, Text, View } from 'react-native';
import type {
  AgentEngineType,
  DirectVendorSlotId,
  MobileDirectModelSpec,
  ReasoningEffortLevel
} from '../../core';
import type { MobileStrings } from '../../i18n/mobile-i18n';
import { STUDIO_METRICS, type StudioPalette } from '../../theme/monochrome-studio';
import { triggerSelectionHaptic } from '../../utils/native-bridge';
import { CheckIcon, ChevronRightIcon, EngineBrandIcon, PlusIcon } from '../MobileIcons';

const DIRECT_SLOT_ENGINE_ICON: Record<DirectVendorSlotId, string> = {
  deepseek: 'direct',
  anthropic: 'acp:claude-code',
  openai: 'acp:codex',
  gemini: 'acp:gemini',
  custom: 'direct'
};
import type { MobileAcpEngineItem } from './acp-switcher-model';
import { LocalAgentAccordionList } from './LocalAgentAccordionList';
import { EFFORT_LEVELS, modelEngineStyles as styles } from './model-engine-styles';

function effortChipLabel(effort: ReasoningEffortLevel, t: MobileStrings): string {
  switch (effort) {
    case 'low': return t.effortShortLow;
    case 'high': return t.effortShortHigh;
    case 'max': return t.effortShortMax;
    default: return t.effortShortMedium;
  }
}

export interface ConfiguredVendorGroup {
  slotId: DirectVendorSlotId;
  title: string;
  models: MobileDirectModelSpec[];
}

export interface ModelsEnginesTabProps {
  isPocket: boolean;
  palette: StudioPalette;
  t: MobileStrings;
  hapticsEnabled: boolean;
  acpEngineItems: readonly MobileAcpEngineItem[];
  acpTargetHostName?: string;
  acpTargetHostOnline: boolean;
  activeRemoteEngineType?: AgentEngineType;
  activeRemoteModelId?: string;
  currentEffort: ReasoningEffortLevel;
  switchingEngine: string | null;
  configuredGroups: ConfiguredVendorGroup[];
  activeDirectModelId?: string;
  onSelectAcpAgentModel: (agent: MobileAcpEngineItem, modelId?: string, effort?: ReasoningEffortLevel) => void;
  onSelectDirectModel: (modelId: string) => void;
  onSelectDirectEffort?: (effort: ReasoningEffortLevel) => void;
  onOpenQuickProvider?: () => void;
  onOpenConfigureProviders: (slot?: DirectVendorSlotId) => void;
  onClose: () => void;
}

/**
 * Unified 360dp Model & Engine view (`mobile-v1-spec` §5):
 * Local ACP Agents on top (`DSH -> Claude Code -> Codex -> Gemini -> OpenCode`) with
 * in-place accordion + Direct API Models underneath in a single scroll view.
 */
export function ModelsEnginesTab({
  isPocket,
  palette,
  t,
  hapticsEnabled,
  acpEngineItems,
  acpTargetHostName,
  acpTargetHostOnline,
  activeRemoteEngineType,
  activeRemoteModelId,
  currentEffort,
  switchingEngine,
  configuredGroups,
  activeDirectModelId,
  onSelectAcpAgentModel,
  onSelectDirectModel,
  onSelectDirectEffort,
  onOpenQuickProvider,
  onOpenConfigureProviders,
  onClose
}: ModelsEnginesTabProps) {
  return (
    <View style={styles.acpContainer}>
      {acpEngineItems.length > 0 ? (
        <>
          <LocalAgentAccordionList
            agents={acpEngineItems}
            activeEngineType={activeRemoteEngineType}
            activeModelId={activeRemoteModelId}
            currentEffort={currentEffort}
            hostName={acpTargetHostName}
            hostOnline={acpTargetHostOnline}
            isBusy={Boolean(switchingEngine)}
            palette={palette}
            t={t}
            hapticsEnabled={hapticsEnabled}
            onSelectAgentAndModel={onSelectAcpAgentModel}
          />
          <View style={[styles.hairline, { backgroundColor: palette.hairline }]} />
        </>
      ) : null}

      <Text
        maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
        style={[styles.vendorHeading, { color: palette.inkMuted }]}
      >
        {t.modelEngineDirectModelsSection}
      </Text>

      {configuredGroups.map((group) => (
        <View key={group.slotId} style={styles.vendorGroup}>
          <Text
            maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
            style={[styles.vendorHeading, { color: palette.inkMuted }]}
          >
            {group.title}
          </Text>
          {group.models.map((model) => {
            const isActive = isPocket && model.modelId === activeDirectModelId;
            return (
              <View
                key={model.modelId}
                style={{
                  borderRadius: 10,
                  backgroundColor: isActive ? palette.elevated : 'transparent',
                  overflow: 'hidden'
                }}
              >
                <Pressable
                  onPress={() => {
                    triggerSelectionHaptic(hapticsEnabled);
                    onSelectDirectModel(model.modelId);
                    onClose();
                  }}
                  style={({ pressed }) => [
                    styles.modelRow,
                    { backgroundColor: pressed ? palette.field : 'transparent' }
                  ]}
                >
                  <EngineBrandIcon
                    engineType={DIRECT_SLOT_ENGINE_ICON[group.slotId]}
                    size={16}
                    color={isActive ? palette.accentTint : palette.inkMuted}
                  />
                  <Text
                    numberOfLines={1}
                    style={[
                      styles.modelName,
                      { color: palette.inkPrimary, fontWeight: isActive ? '600' : '500' }
                    ]}
                  >
                    {model.displayName}
                  </Text>

                  {model.supportsVision ? (
                    <View style={[styles.capabilityTag, { backgroundColor: palette.field }]}>
                      <Text
                        maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                        style={[styles.capabilityTagText, { color: palette.inkSecondary }]}
                      >
                        {t.modelCapabilityVision}
                      </Text>
                    </View>
                  ) : null}

                  {model.supportsThinking ? (
                    <View style={[styles.capabilityTag, { backgroundColor: palette.field }]}>
                      <Text
                        maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                        style={[styles.capabilityTagText, { color: palette.inkSecondary }]}
                      >
                        {t.modelCapabilityReasoning}
                      </Text>
                    </View>
                  ) : null}

                  {isActive ? <CheckIcon size={17} color={palette.accentTint} /> : null}
                </Pressable>
                {isActive && model.supportsThinking && onSelectDirectEffort ? (
                  <View
                    style={{
                      flexDirection: 'row',
                      flexWrap: 'wrap',
                      gap: 6,
                      paddingHorizontal: 12,
                      paddingTop: 6,
                      paddingBottom: 10,
                      borderTopWidth: 0.5,
                      borderTopColor: palette.hairline
                    }}
                  >
                    {EFFORT_LEVELS.map((eff) => {
                      const effSelected = currentEffort === eff || (currentEffort === 'default' && eff === 'medium');
                      return (
                        <Pressable
                          key={eff}
                          hitSlop={4}
                          onPress={() => onSelectDirectEffort(eff)}
                          style={{
                            minHeight: 30,
                            paddingHorizontal: 10,
                            borderRadius: 999,
                            alignItems: 'center',
                            justifyContent: 'center',
                            backgroundColor: effSelected ? palette.accentSoft : palette.field,
                            borderWidth: 1,
                            borderColor: effSelected
                              ? (palette.isDark ? 'rgba(223, 142, 98, 0.42)' : 'rgba(178, 82, 43, 0.30)')
                              : 'transparent'
                          }}
                        >
                          <Text
                            maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                            style={{ fontSize: 11.5, fontWeight: '600', color: effSelected ? palette.accentTint : palette.inkSecondary }}
                          >
                            {effortChipLabel(eff, t)}
                          </Text>
                        </Pressable>
                      );
                    })}
                  </View>
                ) : null}
              </View>
            );
          })}
        </View>
      ))}

      {configuredGroups.length === 0 && onOpenQuickProvider ? (
        <Pressable
          onPress={() => {
            triggerSelectionHaptic(hapticsEnabled);
            onClose();
            onOpenQuickProvider();
          }}
          style={({ pressed }) => [
            styles.configureMoreRow,
            { backgroundColor: pressed ? palette.field : palette.elevated }
          ]}
        >
          <View style={styles.actionRowLeft}>
            <PlusIcon size={15} color={palette.inkPrimary} />
            <Text
              maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
              style={[styles.configureMoreText, { color: palette.inkPrimary }]}
            >
              {t.emptyQuickAddModel}
            </Text>
          </View>
          <ChevronRightIcon size={15} color={palette.inkMuted} />
        </Pressable>
      ) : (
        <Pressable
          onPress={() => {
            triggerSelectionHaptic(hapticsEnabled);
            onClose();
            onOpenConfigureProviders();
          }}
          style={({ pressed }) => [
            styles.configureMoreRow,
            { backgroundColor: pressed ? palette.field : palette.elevated }
          ]}
        >
          <Text
            maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
            style={[styles.configureMoreText, { color: palette.inkPrimary }]}
          >
            {t.modelEngineConfigureMoreProviders}
          </Text>
          <ChevronRightIcon size={15} color={palette.inkMuted} />
        </Pressable>
      )}
    </View>
  );
}
