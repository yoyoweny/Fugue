import React from 'react';
import { Pressable, Text, View } from 'react-native';
import type {
  AgentEngineType,
  DirectVendorSlotId,
  MobileDirectModelSpec
} from '../../core';
import type { MobileStrings } from '../../i18n/mobile-i18n';
import { STUDIO_METRICS, type StudioPalette } from '../../theme/monochrome-studio';
import { triggerSelectionHaptic } from '../../utils/native-bridge';
import {
  CheckIcon,
  ChevronRightIcon,
  PlusIcon,
  SparkleEngineIcon,
  TerminalIcon
} from '../MobileIcons';
import {
  modelEngineStyles as styles,
  type HostEngineOption
} from './model-engine-styles';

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
  configuredGroups: ConfiguredVendorGroup[];
  activeDirectModelId: string | undefined;
  activeAgentId: string | undefined;
  activeRemoteEngineType: AgentEngineType | undefined;
  acpSwitchMode: 'continue' | 'new';
  switchingEngine: string | null;
  hostEngineOptions: HostEngineOption[];
  onSelectDirectModel: (modelId: string) => void;
  onChangeAcpSwitchMode: (mode: 'continue' | 'new') => void;
  onSelectHostEngine: (option: HostEngineOption) => void;
  onOpenQuickProvider?: () => void;
  onOpenConfigureProviders: (slot?: DirectVendorSlotId) => void;
  onClose: () => void;
}

/**
 * Renders the Direct API models list in Pocket mode or Universal ACP engines in Host mode.
 */
export function ModelsEnginesTab({
  isPocket,
  palette,
  t,
  hapticsEnabled,
  configuredGroups,
  activeDirectModelId,
  activeAgentId,
  activeRemoteEngineType,
  acpSwitchMode,
  switchingEngine,
  hostEngineOptions,
  onSelectDirectModel,
  onChangeAcpSwitchMode,
  onSelectHostEngine,
  onOpenQuickProvider,
  onOpenConfigureProviders,
  onClose
}: ModelsEnginesTabProps) {
  if (isPocket) {
    return (
      <>
        {configuredGroups.map((group) => (
          <View key={group.slotId} style={styles.vendorGroup}>
            <Text
              maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
              style={[styles.vendorHeading, { color: palette.inkMuted }]}
            >
              {group.title}
            </Text>
            {group.models.map((model) => {
              const isActive = model.modelId === activeDirectModelId;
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
                    {
                      backgroundColor:
                        isActive || pressed ? palette.elevated : 'transparent'
                    }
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
                      {
                        color: palette.inkPrimary,
                        fontWeight: isActive ? '600' : '500'
                      }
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

        {configuredGroups.length > 0 ? (
          <View style={[styles.hairline, { backgroundColor: palette.hairline }]} />
        ) : null}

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
      </>
    );
  }

  const switchModes = [
    { id: 'continue' as const, label: t.acpContinueCurrentChat },
    { id: 'new' as const, label: t.acpStartNewChat }
  ];

  return (
    <View style={styles.acpContainer}>
      {activeAgentId ? (
        <View style={styles.switchModeStack}>
          {switchModes.map((item) => {
            const selected = acpSwitchMode === item.id;
            return (
              <Pressable
                key={item.id}
                onPress={() => {
                  triggerSelectionHaptic(hapticsEnabled);
                  onChangeAcpSwitchMode(item.id);
                }}
                style={[
                  styles.switchModeRow,
                  { backgroundColor: selected ? palette.elevated : 'transparent' }
                ]}
              >
                <View
                  style={[
                    styles.radioOuter,
                    { borderColor: selected ? palette.inkPrimary : palette.inkMuted }
                  ]}
                >
                  {selected ? (
                    <View
                      style={[styles.radioInner, { backgroundColor: palette.inkPrimary }]}
                    />
                  ) : null}
                </View>
                <Text
                  style={[
                    styles.switchModeText,
                    { color: selected ? palette.inkPrimary : palette.inkSecondary }
                  ]}
                >
                  {item.label}
                </Text>
              </Pressable>
            );
          })}
        </View>
      ) : null}

      <View style={[styles.hairline, { backgroundColor: palette.hairline }]} />

      {hostEngineOptions.map((engine) => {
        const isCurrent = (activeRemoteEngineType ?? 'native') === engine.engineType;
        const isBusy = switchingEngine === engine.engineType;

        return (
          <Pressable
            key={engine.engineType}
            disabled={Boolean(switchingEngine)}
            onPress={() => onSelectHostEngine(engine)}
            style={({ pressed }) => [
              styles.engineRow,
              {
                backgroundColor: isCurrent || pressed ? palette.elevated : 'transparent',
                opacity: switchingEngine && !isBusy ? 0.5 : 1
              }
            ]}
          >
            {engine.isAcp ? (
              <TerminalIcon size={17} color={palette.inkPrimary} />
            ) : (
              <SparkleEngineIcon size={17} color={palette.inkPrimary} />
            )}
            <View style={styles.engineTextCol}>
              <View style={styles.engineTitleRow}>
                <Text
                  style={[
                    styles.engineName,
                    {
                      color: palette.inkPrimary,
                      fontWeight: isCurrent ? '600' : '500'
                    }
                  ]}
                >
                  {engine.displayName}
                </Text>
                {engine.isAcp ? (
                  <View style={[styles.capabilityTag, { backgroundColor: palette.field }]}>
                    <Text
                      maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                      style={[styles.capabilityTagText, { color: palette.inkSecondary }]}
                    >
                      ACP
                    </Text>
                  </View>
                ) : null}
              </View>
              {engine.modelSubtitle ? (
                <Text
                  numberOfLines={1}
                  style={[styles.engineModelSub, { color: palette.inkSecondary }]}
                >
                  {engine.modelSubtitle}
                </Text>
              ) : null}
            </View>
            {isCurrent && acpSwitchMode === 'continue' ? (
              <CheckIcon size={17} color={palette.emerald} />
            ) : null}
          </Pressable>
        );
      })}
    </View>
  );
}
