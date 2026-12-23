import React, { useMemo } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import type { AgentEngineType } from '@fugue/protocol';
import { AdaptiveSheetModal } from '../../components/AdaptiveSheetModal';
import { CloseIcon, EngineBrandIcon } from '../../components/MobileIcons';
import { formatEngineBadgeLabel, type MobileStoreSnapshot } from '../../core';
import type { MobileStrings } from '../../i18n/mobile-i18n';
import { STUDIO_METRICS, STUDIO_SPACING, type StudioPalette } from '../../theme/monochrome-studio';
import { triggerLightImpactHaptic, triggerSelectionHaptic } from '../../utils/native-bridge';

export interface RetryEngineChoice {
  targetType: 'direct' | 'host_engine';
  modelId?: string;
  deviceId?: string;
  engineType?: AgentEngineType;
  engineLabel: string;
}

export interface RetryEngineSheetProps {
  visible: boolean;
  snapshot: MobileStoreSnapshot;
  palette: StudioPalette;
  t: MobileStrings;
  onClose: () => void;
  onSelectChoice: (choice: RetryEngineChoice) => void;
}

export function RetryEngineSheet({
  visible,
  snapshot,
  palette,
  t,
  onClose,
  onSelectChoice
}: RetryEngineSheetProps) {
  const maxMult = STUDIO_METRICS.maxChromeFontMultiplier;
  const activeHost = snapshot.hostDevices.find(
    (h) => h.online && h.deviceId === snapshot.selectedNodeId
  ) ?? snapshot.hostDevices.find((h) => h.online);

  const localEngines = useMemo(() => {
    if (!activeHost) return [] as Array<{ engineType: AgentEngineType; label: string }>;
    const raw: AgentEngineType[] =
      activeHost.engines && activeHost.engines.length > 0
        ? activeHost.engines.filter((e) => e.available).map((e) => e.engineType)
        : ['acp:claude-code', 'acp:codex', 'acp:gemini', 'native'];
    return raw.map((id) => ({ engineType: id, label: formatEngineBadgeLabel(id) }));
  }, [activeHost]);

  const directModels = useMemo(
    () =>
      snapshot.directModels.filter(
        (m) => m.enabled && Boolean(snapshot.directCredentials[m.slotId]?.apiKey?.trim())
      ),
    [snapshot.directCredentials, snapshot.directModels]
  );

  return (
    <AdaptiveSheetModal
      visible={visible}
      onClose={onClose}
      palette={palette}
      dialogKind="plus"
      showGrabberOnPhone={true}
    >
      <View style={styles.container}>
        <View style={[styles.header, { borderBottomColor: palette.hairline }]}>
          <Text maxFontSizeMultiplier={maxMult} style={[styles.title, { color: palette.inkPrimary }]}>
            {t.retryWithEngineTitle}
          </Text>
          <Pressable
            onPress={() => {
              triggerSelectionHaptic(snapshot.hapticsEnabled);
              onClose();
            }}
            hitSlop={8}
            accessibilityRole="button"
          >
            <CloseIcon size={18} color={palette.inkSecondary} />
          </Pressable>
        </View>

        <ScrollView style={styles.scroll} contentContainerStyle={styles.scrollContent}>
          {localEngines.length > 0 && activeHost ? (
            <View style={styles.group}>
              <Text maxFontSizeMultiplier={maxMult} style={[styles.groupTitle, { color: palette.inkMuted }]}>
                {t.modelEngineLocalAgentsSection}
              </Text>
              {localEngines.map((eng) => (
                <Pressable
                  key={`host-${eng.engineType}`}
                  onPress={() => {
                    triggerLightImpactHaptic(snapshot.hapticsEnabled);
                    onClose();
                    onSelectChoice({
                      targetType: 'host_engine',
                      deviceId: activeHost.deviceId,
                      engineType: eng.engineType,
                      engineLabel: eng.label
                    });
                  }}
                  style={({ pressed }) => [
                    styles.row,
                    { backgroundColor: pressed ? palette.field : 'transparent' }
                  ]}
                >
                  <EngineBrandIcon engineType={eng.engineType} size={17} color={palette.inkSecondary} />
                  <Text maxFontSizeMultiplier={maxMult} style={[styles.rowTitle, { color: palette.inkPrimary }]}>
                    {eng.label}
                  </Text>
                  <Text maxFontSizeMultiplier={maxMult} style={[styles.rowSub, { color: palette.inkMuted }]}>
                    {activeHost.name}
                  </Text>
                </Pressable>
              ))}
            </View>
          ) : null}

          {directModels.length > 0 ? (
            <View
              style={[
                styles.group,
                localEngines.length > 0 ? { borderTopWidth: STUDIO_METRICS.hairlineWidth, borderTopColor: palette.hairline } : null
              ]}
            >
              <Text maxFontSizeMultiplier={maxMult} style={[styles.groupTitle, { color: palette.inkMuted }]}>
                {t.modelEngineDirectModelsSection}
              </Text>
              {directModels.map((model) => (
                <Pressable
                  key={`direct-${model.modelId}`}
                  onPress={() => {
                    triggerLightImpactHaptic(snapshot.hapticsEnabled);
                    onClose();
                    onSelectChoice({
                      targetType: 'direct',
                      modelId: model.modelId,
                      engineLabel: model.displayName
                    });
                  }}
                  style={({ pressed }) => [
                    styles.row,
                    { backgroundColor: pressed ? palette.field : 'transparent' }
                  ]}
                >
                  <EngineBrandIcon engineType="direct" size={17} color={palette.inkSecondary} />
                  <Text maxFontSizeMultiplier={maxMult} style={[styles.rowTitle, { color: palette.inkPrimary }]}>
                    {model.displayName}
                  </Text>
                  <Text maxFontSizeMultiplier={maxMult} style={[styles.rowSub, { color: palette.inkMuted }]}>
                    {model.slotId}
                  </Text>
                </Pressable>
              ))}
            </View>
          ) : null}
        </ScrollView>
      </View>
    </AdaptiveSheetModal>
  );
}

const styles = StyleSheet.create({
  container: { maxHeight: 420 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: STUDIO_SPACING.xl,
    paddingVertical: STUDIO_SPACING.lg,
    borderBottomWidth: STUDIO_METRICS.hairlineWidth
  },
  title: { fontSize: 16, fontWeight: '600' },
  scroll: { maxHeight: 350 },
  scrollContent: { paddingVertical: STUDIO_SPACING.xs },
  group: { paddingVertical: STUDIO_SPACING.sm },
  groupTitle: {
    fontSize: 11.5,
    fontWeight: '600',
    paddingHorizontal: STUDIO_SPACING.xl,
    paddingBottom: 4
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    height: 44,
    paddingHorizontal: STUDIO_SPACING.xl,
    gap: STUDIO_SPACING.md
  },
  rowTitle: { flex: 1, fontSize: 14.5, fontWeight: '500' },
  rowSub: { fontSize: 12 }
});
