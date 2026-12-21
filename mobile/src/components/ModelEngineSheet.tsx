import React from 'react';
import {
  KeyboardAvoidingView,
  Pressable,
  ScrollView,
  Text,
  View
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AndroidSafeModal } from './AndroidSafeModal';
import type {
  DirectVendorSlotId,
  MobileStore,
  MobileStoreSnapshot,
  ReasoningEffortLevel
} from '../core';
import type { MobileStrings, ResolvedMobileLocale } from '../i18n/mobile-i18n';
import {
  STUDIO_METRICS,
  STUDIO_SPACING,
  type StudioPalette
} from '../theme/monochrome-studio';
import { triggerSelectionHaptic } from '../utils/native-bridge';
import { CloseIcon } from './MobileIcons';
import { ComputersTab } from './model-engine/ComputersTab';
import {
  EFFORT_LEVELS,
  modelEngineStyles as styles
} from './model-engine/model-engine-styles';
import { ModelsEnginesTab } from './model-engine/ModelsEnginesTab';
import { useModelEngineController } from './model-engine/useModelEngineController';

export interface ModelEngineSheetProps {
  visible: boolean;
  store: MobileStore;
  snapshot: MobileStoreSnapshot;
  palette: StudioPalette;
  t: MobileStrings;
  locale?: ResolvedMobileLocale;
  onClose: () => void;
  onOpenConfigureProviders: (slot?: DirectVendorSlotId) => void;
  onOpenQuickProvider?: () => void;
  onOpenConnectHost?: (initialTab?: 'qr' | 'lan') => void;
  onOpenSwitchHost?: () => void;
}

function resolveEffortShortLabel(
  eff: ReasoningEffortLevel,
  t: MobileStrings
): string {
  switch (eff) {
    case 'low':
      return t.effortShortLow;
    case 'medium':
      return t.effortShortMedium;
    case 'high':
      return t.effortShortHigh;
    case 'max':
      return t.effortShortMax;
    default:
      return eff;
  }
}

/**
 * Bottom-sheet unified switcher for direct API models, desktop ACP engines, and paired hosts.
 */
export function ModelEngineSheet({
  visible,
  store,
  snapshot,
  palette,
  t,
  locale,
  onClose,
  onOpenConfigureProviders,
  onOpenQuickProvider,
  onOpenConnectHost,
  onOpenSwitchHost
}: ModelEngineSheetProps) {
  const insets = useSafeAreaInsets();
  const ctrl = useModelEngineController({
    visible,
    store,
    snapshot,
    t,
    locale,
    onClose,
    onOpenConnectHost,
    onOpenSwitchHost
  });

  return (
    <AndroidSafeModal
      visible={visible}
      transparent
      statusBarTranslucent={true}
      animationType="slide"
      onRequestClose={onClose}
    >
      <KeyboardAvoidingView style={styles.modalRoot} behavior="padding">
        <Pressable
          style={[styles.scrim, { backgroundColor: palette.scrim }]}
          onPress={onClose}
        />

        <View
          style={[
            styles.sheet,
            {
              backgroundColor: palette.rail,
              borderTopColor: palette.hairline,
              paddingBottom: ctrl.keyboardVisible
                ? STUDIO_SPACING.lg
                : Math.max(STUDIO_SPACING.xl, insets.bottom + STUDIO_SPACING.md)
            }
          ]}
        >
          <View style={styles.handleRow}>
            <View
              style={[styles.dragHandle, { backgroundColor: palette.hairlineStrong }]}
            />
          </View>

          <View style={styles.headerRow}>
            <Text
              maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
              style={[styles.sheetTitle, { color: palette.inkPrimary }]}
            >
              {ctrl.activeSegment === 'computers'
                ? t.switchHostSheetTitle
                : ctrl.isPocket
                  ? t.modelEngineTitleDirect
                  : t.modelEngineTitleHost}
            </Text>
            <Pressable
              onPress={onClose}
              hitSlop={8}
              accessibilityRole="button"
              accessibilityLabel={t.close}
              style={styles.closeBtn}
            >
              <CloseIcon size={18} color={palette.inkSecondary} />
            </Pressable>
          </View>

          <View style={styles.topSegmentWrap}>
            <View style={[styles.segmentedTrack, { backgroundColor: palette.field }]}>
              {(
                [
                  { id: 'models', label: ctrl.modelsTabLabel },
                  { id: 'computers', label: t.drawerHostsSection }
                ] as const
              ).map((seg) => {
                const selected = ctrl.activeSegment === seg.id;
                return (
                  <Pressable
                    key={seg.id}
                    onPress={() => {
                      triggerSelectionHaptic(snapshot.hapticsEnabled);
                      ctrl.setActiveSegment(seg.id);
                    }}
                    style={[
                      styles.segmentBtn,
                      { backgroundColor: selected ? palette.ctaBg : 'transparent' }
                    ]}
                  >
                    <Text
                      numberOfLines={1}
                      maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                      style={[
                        styles.segmentText,
                        { color: selected ? palette.ctaFg : palette.inkSecondary }
                      ]}
                    >
                      {seg.label}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          </View>

          {ctrl.showReasoningBar ? (
            <View style={styles.effortBlock}>
              <Text
                maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                style={[styles.effortCaption, { color: palette.inkMuted }]}
              >
                {t.effortLabel}
              </Text>
              <View style={[styles.segmentedTrack, { backgroundColor: palette.field }]}>
                {EFFORT_LEVELS.map((eff) => {
                  const selected =
                    ctrl.currentEffort === eff ||
                    (ctrl.currentEffort === 'default' && eff === 'medium');
                  return (
                    <Pressable
                      key={eff}
                      onPress={() => ctrl.handleSelectEffort(eff)}
                      style={[
                        styles.segmentBtn,
                        { backgroundColor: selected ? palette.ctaBg : 'transparent' }
                      ]}
                    >
                      <Text
                        maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                        style={[
                          styles.segmentText,
                          { color: selected ? palette.ctaFg : palette.inkSecondary }
                        ]}
                      >
                        {resolveEffortShortLabel(eff, t)}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            </View>
          ) : null}

          <ScrollView
            style={styles.scroll}
            contentContainerStyle={styles.scrollContent}
            keyboardShouldPersistTaps="handled"
            showsVerticalScrollIndicator={false}
          >
            {ctrl.activeSegment === 'models' ? (
              <ModelsEnginesTab
                isPocket={ctrl.isPocket}
                palette={palette}
                t={t}
                hapticsEnabled={snapshot.hapticsEnabled}
                acpEngineItems={ctrl.acpEngineItems}
                acpTargetHostName={ctrl.acpTargetHostName}
                acpTargetHostOnline={ctrl.acpTargetHostOnline}
                activeRemoteEngineType={ctrl.activeRemoteAgent?.engineType}
                activeRemoteModelId={ctrl.activeRemoteAgent?.modelId}
                currentEffort={ctrl.currentEffort}
                switchingEngine={ctrl.switchingEngine}
                configuredGroups={ctrl.configuredGroups}
                activeDirectModelId={ctrl.activeStandalone?.modelId}
                onSelectAcpAgentModel={(agent, modelId, effort) =>
                  void ctrl.handleSelectAcpAgentModel(agent, modelId, effort)
                }
                onSelectDirectModel={ctrl.handleSelectDirectModel}
                onOpenQuickProvider={onOpenQuickProvider}
                onOpenConfigureProviders={onOpenConfigureProviders}
                onClose={onClose}
              />
            ) : (
              <ComputersTab
                snapshot={snapshot}
                isPocket={ctrl.isPocket}
                palette={palette}
                t={t}
                currentDirectShortModel={ctrl.currentDirectShortModel}
                generalChatSubtitle={ctrl.generalChatSubtitle}
                filterText={ctrl.filterText}
                onlineHosts={ctrl.onlineHosts}
                offlineHosts={ctrl.offlineHosts}
                showOfflineRows={ctrl.showOfflineRows}
                openProjectPickerHostId={ctrl.openProjectPickerHostId}
                onChangeFilterText={ctrl.setFilterText}
                onToggleOfflineExpanded={() => ctrl.setOfflineExpanded((v) => !v)}
                onSelectGeneralChat={ctrl.handleSelectGeneralChat}
                onSelectHost={ctrl.handleSelectHost}
                onToggleProjectPicker={(hostId) =>
                  ctrl.setOpenProjectPickerHostId((curr) =>
                    curr === hostId ? null : hostId
                  )
                }
                onSelectProject={(hostId, projId) =>
                  void ctrl.handleSelectProject(hostId, projId)
                }
                onSelectRemoteAgent={(hostId, projId, agtId) => {
                  void store.selectRemoteAgent(hostId, projId, agtId);
                  onClose();
                }}
                onTriggerConnectComputer={ctrl.handleTriggerConnectComputer}
              />
            )}
          </ScrollView>
        </View>
      </KeyboardAvoidingView>
    </AndroidSafeModal>
  );
}
