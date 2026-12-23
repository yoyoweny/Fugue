import React, { useMemo } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import type {
  AgentPlanSnapshot,
  MobileArtifactItem,
  MobileDiffEntry,
  PersistedToolStep,
  SwarmSessionSnapshot
} from '../../core';
import type { WorkbenchTabId } from '../../hooks/useAdaptiveWorkbenchState';
import type { MobileStrings, ResolvedMobileLocale } from '../../i18n/mobile-i18n';
import {
  STUDIO_METRICS,
  STUDIO_SPACING,
  type StudioPalette,
  type StudioTypographyScale
} from '../../theme/monochrome-studio';
import { triggerSelectionHaptic } from '../../utils/native-bridge';
import { HoverablePressable } from '../HoverablePressable';
import { CloseIcon } from '../MobileIcons';
import { ArtifactPreviewContent } from '../artifact-modal/ArtifactPreviewContent';
import { DiffViewerContent } from '../diff-viewer/DiffViewerContent';
import { RightWorkbenchActivityTab } from './RightWorkbenchActivityTab';

export interface RightWorkbenchPanelProps {
  visible: boolean;
  mode: 'inline' | 'overlay';
  width: number;
  topInset: number;
  activeTab: WorkbenchTabId;
  onSelectTab: (tab: WorkbenchTabId) => void;
  onClose: () => void;
  diffs: readonly MobileDiffEntry[];
  selectedDiffId: string | null;
  onSelectDiffId: (diffId: string | null) => void;
  artifacts: readonly MobileArtifactItem[];
  selectedArtifactId: string | null;
  onSelectArtifactId: (artifactId: string | null) => void;
  plan?: AgentPlanSnapshot | null;
  activeSwarm?: SwarmSessionSnapshot | null;
  toolSteps: readonly PersistedToolStep[];
  selectedToolCallId?: string | null;
  isRunning: boolean;
  readOnlyOffline?: boolean;
  palette: StudioPalette;
  typography?: StudioTypographyScale;
  t: MobileStrings;
  locale: ResolvedMobileLocale;
  hapticsEnabled: boolean;
  onConfirmExecutePlan?: () => void;
  onAdjustPlanInComposer?: () => void;
  onStopAllSwarm?: () => void;
}

/**
 * Collapsible Right Workbench (`palette.settingsBg`, hairline-aligned to `TopBar`):
 * - Tier 3 (`>= 1024pt`): docked inline 3rd column.
 * - Tier 2 (`768-1023pt`): slide-over inspector drawer with scrim backdrop.
 * Hosts real Changes (Diff), Canvas (WebView), and Activity (Plan/Swarm/Tools) views.
 */
export function RightWorkbenchPanel({
  visible,
  mode,
  width,
  topInset,
  activeTab,
  onSelectTab,
  onClose,
  diffs,
  selectedDiffId,
  onSelectDiffId,
  artifacts,
  selectedArtifactId,
  onSelectArtifactId,
  plan,
  activeSwarm,
  toolSteps,
  selectedToolCallId,
  isRunning,
  readOnlyOffline = false,
  palette,
  typography,
  t,
  locale,
  hapticsEnabled,
  onConfirmExecutePlan,
  onAdjustPlanInComposer,
  onStopAllSwarm
}: RightWorkbenchPanelProps) {
  const activeArtifact = useMemo(() => {
    if (artifacts.length === 0) return null;
    if (selectedArtifactId) {
      const matched = artifacts.find((a) => a.id === selectedArtifactId);
      if (matched) return matched;
    }
    return artifacts[artifacts.length - 1] ?? null;
  }, [artifacts, selectedArtifactId]);

  if (!visible) return null;

  const maxMult = STUDIO_METRICS.maxChromeFontMultiplier;
  const activityCount = toolSteps.length + (plan ? 1 : 0) + (activeSwarm ? 1 : 0);

  const tabs: Array<{ id: WorkbenchTabId; label: string; count: number; showDot?: boolean }> = [
    { id: 'changes', label: t.workbenchChangesTab, count: diffs.length },
    { id: 'canvas', label: t.workbenchCanvasTab, count: artifacts.length },
    { id: 'activity', label: t.workbenchActivityTab, count: activityCount, showDot: isRunning }
  ];

  const panelSurface = (
    <View
      style={[
        styles.panel,
        mode === 'overlay'
          ? {
              shadowColor: palette.isDark ? '#000000' : '#171614',
              shadowOffset: { width: -8, height: 0 },
              shadowOpacity: palette.isDark ? 0.42 : 0.14,
              shadowRadius: 24,
              elevation: 12
            }
          : null,
        {
          width,
          backgroundColor: palette.settingsBg,
          borderLeftColor: palette.hairline
        }
      ]}
    >
      <View
        style={[
          styles.headerOuter,
          {
            paddingTop: topInset,
            borderBottomColor: palette.hairline
          }
        ]}
      >
        <View style={styles.headerInner}>
          <View style={styles.tabGroup}>
            {tabs.map((tab) => {
              const selected = activeTab === tab.id;
              return (
                <HoverablePressable
                  key={tab.id}
                  onPress={() => {
                    triggerSelectionHaptic(hapticsEnabled);
                    onSelectTab(tab.id);
                  }}
                  hitSlop={4}
                  hoverColor={selected ? palette.accentSoft : palette.pressed}
                  pressedColor={selected ? palette.accentSoft : palette.pressed}
                  baseColor={selected ? palette.accentSoft : 'transparent'}
                  accessibilityRole="tab"
                  accessibilityState={{ selected }}
                  style={styles.tabPill}
                >
                  {tab.showDot ? (
                    <View style={[styles.liveDot, { backgroundColor: palette.emerald }]} />
                  ) : null}
                  <Text
                    numberOfLines={1}
                    maxFontSizeMultiplier={maxMult}
                    style={[
                      styles.tabLabel,
                      { color: selected ? palette.accentTint : palette.inkSecondary }
                    ]}
                  >
                    {tab.label}
                  </Text>
                  {tab.count > 0 ? (
                    <Text
                      maxFontSizeMultiplier={maxMult}
                      style={[
                        styles.tabCount,
                        { color: selected ? palette.accentTint : palette.inkMuted }
                      ]}
                    >
                      {String(tab.count)}
                    </Text>
                  ) : null}
                </HoverablePressable>
              );
            })}
          </View>

          <HoverablePressable
            onPress={() => {
              triggerSelectionHaptic(hapticsEnabled);
              onClose();
            }}
            hitSlop={8}
            hoverColor={palette.pressed}
            pressedColor={palette.pressed}
            accessibilityRole="button"
            accessibilityLabel={t.close}
            style={styles.closeBtn}
          >
            <CloseIcon size={17} color={palette.inkSecondary} />
          </HoverablePressable>
        </View>
      </View>

      <View style={styles.body}>
        {activeTab === 'changes' ? (
          <DiffViewerContent
            visible={visible}
            embedded
            diffs={diffs}
            initialDiffId={selectedDiffId}
            palette={palette}
            typography={typography}
            t={t}
            hapticsEnabled={hapticsEnabled}
            readOnlyOffline={readOnlyOffline}
            onSelectDiffId={(id) => onSelectDiffId(id)}
          />
        ) : activeTab === 'canvas' ? (
          <ArtifactPreviewContent
            visible={visible}
            embedded
            artifact={activeArtifact}
            artifacts={artifacts}
            palette={palette}
            t={t}
            hapticsEnabled={hapticsEnabled}
            onSelectArtifact={(item) => onSelectArtifactId(item.id)}
          />
        ) : (
          <RightWorkbenchActivityTab
            plan={plan}
            activeSwarm={activeSwarm}
            toolSteps={toolSteps}
            selectedToolCallId={selectedToolCallId}
            isRunning={isRunning}
            palette={palette}
            typography={typography}
            t={t}
            locale={locale}
            hapticsEnabled={hapticsEnabled}
            onConfirmExecutePlan={onConfirmExecutePlan}
            onAdjustPlanInComposer={onAdjustPlanInComposer}
            onStopAllSwarm={onStopAllSwarm}
          />
        )}
      </View>
    </View>
  );

  if (mode === 'overlay') {
    return (
      <View style={styles.overlayRoot} pointerEvents="box-none">
        <Pressable
          style={[styles.overlayScrim, { backgroundColor: palette.scrim }]}
          onPress={onClose}
        />
        <View style={styles.overlayRightAnchor}>{panelSurface}</View>
      </View>
    );
  }

  return panelSurface;
}

const styles = StyleSheet.create({
  panel: {
    flexShrink: 0,
    height: '100%',
    borderLeftWidth: STUDIO_METRICS.hairlineWidth
  },
  headerOuter: {
    borderBottomWidth: STUDIO_METRICS.hairlineWidth
  },
  headerInner: {
    height: STUDIO_METRICS.topBarHeight,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: STUDIO_SPACING.md,
    gap: STUDIO_SPACING.sm
  },
  tabGroup: {
    flex: 1,
    minWidth: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: STUDIO_SPACING.xs
  },
  tabPill: {
    height: 32,
    paddingHorizontal: STUDIO_SPACING.md + 2,
    borderRadius: 16,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    flexShrink: 1
  },
  liveDot: { width: 6, height: 6, borderRadius: 3 },
  tabLabel: { fontSize: 12.5, fontWeight: '600', flexShrink: 1 },
  tabCount: { fontSize: 11.5, fontWeight: '600', fontVariant: ['tabular-nums'] },
  closeBtn: {
    width: 34,
    height: 34,
    borderRadius: 17,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0
  },
  body: { flex: 1, minHeight: 0 },
  overlayRoot: { ...StyleSheet.absoluteFillObject, zIndex: 45 },
  overlayScrim: { ...StyleSheet.absoluteFillObject },
  overlayRightAnchor: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0
  }
});
