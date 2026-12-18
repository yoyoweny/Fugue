import React from 'react';
import { Pressable, Text, View } from 'react-native';
import {
  CanvasSparkleIcon,
  CheckIcon,
  ChevronRightIcon,
  GitDiffIcon,
  SwarmNodesIcon
} from '../../components/MobileIcons';
import type {
  MobileArtifactItem,
  MobileDiffEntry,
  SwarmSessionSnapshot,
  SwarmWorkerState
} from '../../core';
import type { MobileStrings, ResolvedMobileLocale } from '../../i18n/mobile-i18n';
import { STUDIO_METRICS, type StudioPalette } from '../../theme/monochrome-studio';
import {
  triggerLightImpactHaptic,
  triggerSelectionHaptic
} from '../../utils/native-bridge';
import { extractBasename } from './chat-helpers';
import { deliverableStyles as styles } from './part-view-styles';

export interface DeliverableCardsProps {
  turnDiffs: readonly MobileDiffEntry[];
  artifacts: readonly MobileArtifactItem[];
  activeSwarm: SwarmSessionSnapshot | null | undefined;
  showSwarmCard: boolean;
  palette: StudioPalette;
  t: MobileStrings;
  locale: ResolvedMobileLocale;
  hapticsEnabled: boolean;
  onOpenDiffs: (diffs: MobileDiffEntry[], initialDiffId: string | null) => void;
  onOpenArtifact: (artifact: MobileArtifactItem) => void;
  onOpenSwarm: () => void;
}

function formatLocalizedWorkerStateSuffix(
  state: SwarmWorkerState,
  t: MobileStrings,
  locale: ResolvedMobileLocale
): string {
  const isZh = locale === 'zh-CN';
  switch (state) {
    case 'working':
      return ` ${t.swarmWorkerWorkingLabel}`;
    case 'error':
      return isZh ? ' 异常' : ' failed';
    case 'waiting':
      return isZh ? ' 待命' : ' ready';
    case 'stopped':
      return isZh ? ' 已停止' : ' stopped';
    case 'done':
    default:
      return '';
  }
}

export function DeliverableCards({
  turnDiffs,
  artifacts,
  activeSwarm,
  showSwarmCard,
  palette,
  t,
  locale,
  hapticsEnabled,
  onOpenDiffs,
  onOpenArtifact,
  onOpenSwarm
}: DeliverableCardsProps) {
  const hasSwarm = Boolean(showSwarmCard && activeSwarm && activeSwarm.workers.length > 0);
  if (turnDiffs.length === 0 && artifacts.length === 0 && !hasSwarm) {
    return null;
  }

  const turnAdd = turnDiffs.reduce((sum, d) => sum + d.additions, 0);
  const turnDel = turnDiffs.reduce((sum, d) => sum + d.deletions, 0);
  const mutableDiffs = [...turnDiffs];
  const maxMult = STUDIO_METRICS.maxChromeFontMultiplier;

  return (
    <>
      {turnDiffs.length > 0 ? (
        <View style={[styles.card, { backgroundColor: palette.elevated, borderColor: palette.hairline }]}>
          <Pressable
            onPress={() => {
              triggerLightImpactHaptic(hapticsEnabled);
              onOpenDiffs(mutableDiffs, turnDiffs[0]?.id ?? null);
            }}
            style={({ pressed }) => [styles.headerRow, pressed ? { backgroundColor: palette.pressed } : null]}
          >
            <View style={styles.titleGroup}>
              <GitDiffIcon size={16} color={palette.inkPrimary} />
              <Text numberOfLines={1} maxFontSizeMultiplier={maxMult} style={[styles.cardTitle, { color: palette.inkPrimary }]}>
                {t.diffCardTitle(turnDiffs.length)}
              </Text>
            </View>
            <View style={styles.rightMeta}>
              <Text maxFontSizeMultiplier={maxMult} style={[styles.diffCountHeader, { color: palette.emerald }]}>
                +{turnAdd}
              </Text>
              <Text maxFontSizeMultiplier={maxMult} style={[styles.diffCountHeader, { color: palette.rose }]}>
                -{turnDel}
              </Text>
              <ChevronRightIcon size={14} color={palette.inkMuted} />
            </View>
          </Pressable>

          <View style={[styles.hairline, { backgroundColor: palette.hairline }]} />

          {turnDiffs.slice(0, 3).map((diffEntry, dIdx) => (
            <Pressable
              key={diffEntry.id}
              onPress={() => {
                triggerSelectionHaptic(hapticsEnabled);
                onOpenDiffs(mutableDiffs, diffEntry.id);
              }}
              style={({ pressed }) => [
                styles.itemRow,
                dIdx > 0 ? { borderTopWidth: STUDIO_METRICS.hairlineWidth, borderTopColor: palette.hairline } : null,
                pressed ? { backgroundColor: palette.pressed } : null
              ]}
            >
              <Text
                numberOfLines={1}
                style={[styles.diffFileName, { color: palette.inkSecondary, fontFamily: STUDIO_METRICS.monoFont }]}
              >
                {extractBasename(diffEntry.filePath)}
              </Text>
              <View style={styles.rightMeta}>
                <Text maxFontSizeMultiplier={maxMult} style={[styles.diffCountSmall, { color: palette.emerald }]}>
                  +{diffEntry.additions}
                </Text>
                <Text maxFontSizeMultiplier={maxMult} style={[styles.diffCountSmall, { color: palette.rose }]}>
                  -{diffEntry.deletions}
                </Text>
              </View>
            </Pressable>
          ))}

          {turnDiffs.length > 3 ? (
            <Pressable
              onPress={() => {
                triggerSelectionHaptic(hapticsEnabled);
                onOpenDiffs(mutableDiffs, turnDiffs[3]?.id ?? turnDiffs[0]?.id ?? null);
              }}
              style={[styles.moreRow, { borderTopColor: palette.hairline }]}
            >
              <Text maxFontSizeMultiplier={maxMult} style={[styles.moreFilesText, { color: palette.inkMuted }]}>
                {t.diffCardMoreFiles(turnDiffs.length - 3)}
              </Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}

      {artifacts.length > 0 ? (
        <View style={[styles.card, { backgroundColor: palette.elevated, borderColor: palette.hairline }]}>
          <Pressable
            onPress={() => {
              const first = artifacts[0];
              if (!first) return;
              triggerLightImpactHaptic(hapticsEnabled);
              onOpenArtifact(first);
            }}
            style={({ pressed }) => [styles.headerRow, pressed ? { backgroundColor: palette.pressed } : null]}
          >
            <View style={styles.titleGroup}>
              <CanvasSparkleIcon size={16} color={palette.inkPrimary} />
              <Text numberOfLines={1} maxFontSizeMultiplier={maxMult} style={[styles.cardTitle, { color: palette.inkPrimary }]}>
                {t.artifactCardTitle(artifacts.length)}
              </Text>
            </View>
            <ChevronRightIcon size={14} color={palette.inkMuted} />
          </Pressable>

          <View style={[styles.hairline, { backgroundColor: palette.hairline }]} />

          {artifacts.map((art, aIdx) => {
            const kindLabel = art.language === 'mermaid' ? t.artifactDiagramLabel : art.language.toUpperCase();
            return (
              <Pressable
                key={art.id}
                onPress={() => {
                  triggerLightImpactHaptic(hapticsEnabled);
                  onOpenArtifact(art);
                }}
                style={({ pressed }) => [
                  styles.itemRow,
                  aIdx > 0 ? { borderTopWidth: STUDIO_METRICS.hairlineWidth, borderTopColor: palette.hairline } : null,
                  pressed ? { backgroundColor: palette.pressed } : null
                ]}
              >
                <Text numberOfLines={1} style={[styles.artifactTitle, { color: palette.inkPrimary }]}>
                  {art.title}
                </Text>
                <View style={styles.rightMeta}>
                  <Text maxFontSizeMultiplier={maxMult} style={[styles.artifactMeta, { color: palette.inkSecondary }]}>
                    {kindLabel} · {t.artifactLivePreviewLabel}
                  </Text>
                  <ChevronRightIcon size={13} color={palette.inkMuted} />
                </View>
              </Pressable>
            );
          })}
        </View>
      ) : null}

      {hasSwarm && activeSwarm ? (
        <Pressable
          onPress={() => {
            triggerLightImpactHaptic(hapticsEnabled);
            onOpenSwarm();
          }}
          style={({ pressed }) => [
            styles.card,
            styles.swarmPadding,
            { backgroundColor: pressed ? palette.field : palette.elevated, borderColor: palette.hairline }
          ]}
        >
          <View style={styles.swarmTopRow}>
            <View style={styles.titleGroup}>
              <SwarmNodesIcon
                size={16}
                color={activeSwarm.status === 'active' ? palette.emerald : palette.inkPrimary}
              />
              <Text numberOfLines={1} maxFontSizeMultiplier={maxMult} style={[styles.cardTitle, { color: palette.inkPrimary }]}>
                {t.swarmCardTitle(activeSwarm.workers.length)}
              </Text>
            </View>
            <View style={styles.rightMeta}>
              <Text maxFontSizeMultiplier={maxMult} style={[styles.swarmDoneMeta, { color: palette.inkSecondary }]}>
                {t.swarmCardCompletedCount(
                  activeSwarm.workers.filter((w) => w.state === 'done').length,
                  activeSwarm.workers.length
                )}
              </Text>
              <ChevronRightIcon size={14} color={palette.inkMuted} />
            </View>
          </View>

          <View style={styles.swarmWorkersRow}>
            {activeSwarm.workers.slice(0, 4).map((w) => (
              <View key={w.agentId} style={styles.swarmWorkerItem}>
                {w.state === 'done' ? (
                  <CheckIcon size={12} color={palette.emerald} />
                ) : (
                  <View
                    style={[
                      styles.workerDot,
                      {
                        backgroundColor:
                          w.state === 'working'
                            ? palette.emerald
                            : w.state === 'error'
                              ? palette.rose
                              : palette.inkMuted
                      }
                    ]}
                  />
                )}
                <Text numberOfLines={1} maxFontSizeMultiplier={maxMult} style={[styles.swarmWorkerText, { color: palette.inkSecondary }]}>
                  @{w.name}
                  {formatLocalizedWorkerStateSuffix(w.state, t, locale)}
                </Text>
              </View>
            ))}
          </View>
        </Pressable>
      ) : null}
    </>
  );
}
