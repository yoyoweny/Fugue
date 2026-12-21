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
import { CheckIcon, ChevronRightIcon, PlusIcon, SparkleEngineIcon } from '../MobileIcons';
import type { MobileAcpEngineItem } from './acp-switcher-model';
import { LocalAgentAccordionList } from './LocalAgentAccordionList';
import { modelEngineStyles as styles } from './model-engine-styles';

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
  onOpenQuickProvider?: () => void;
  onOpenConfigureProviders: (slot?: DirectVendorSlotId) => void;
  onClose: () => void;
}

/**
 * Unified 360dp Model & Engine view (`mobile-v1-spec` §5):
 * Local ACP Agents on top (`DSH -> Claude Code -> Codex -> Gemini CLI -> OpenCode`) with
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
              <Pressable
                key={model.modelId}
                onPress={() => {
                  triggerSelectionHaptic(hapticsEnabled);
                  onSelectDirectModel(model.modelId);
                  onClose();
                }}
                style={({ pressed }) => [
                  styles.modelRow,
                  { backgroundColor: isActive || pressed ? palette.elevated : 'transparent' }
                ]}
              >
                <SparkleEngineIcon
                  size={15}
                  color={isActive ? palette.inkPrimary : palette.inkMuted}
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

                {isActive ? <CheckIcon size={17} color={palette.emerald} /> : null}
              </Pressable>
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
      ) : null}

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
    </View>
  );
}
