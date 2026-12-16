import React, { useState } from 'react';
import {
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View
} from 'react-native';
import type { MobileDiffEntry, SwarmSessionSnapshot } from '../core';
import type { MobileStrings } from '../i18n/mobile-i18n';
import { STUDIO_METRICS, type StudioPalette } from '../theme/monochrome-studio';
import { triggerSelectionHaptic, triggerWarningHaptic } from '../utils/native-bridge';
import { CloseIcon, GitDiffIcon, SwarmNodesIcon } from './MobileIcons';

export interface MobileSwarmSheetProps {
  visible: boolean;
  initialTab?: 'swarm' | 'diff';
  palette: StudioPalette;
  t: MobileStrings;
  hapticsEnabled: boolean;
  swarm: SwarmSessionSnapshot | null | undefined;
  diffs: MobileDiffEntry[];
  onStopAllSwarm?: () => void;
  onClose: () => void;
}

export function MobileSwarmSheet({
  visible,
  initialTab = 'swarm',
  palette,
  t,
  hapticsEnabled,
  swarm,
  diffs,
  onStopAllSwarm,
  onClose
}: MobileSwarmSheetProps) {
  const [tab, setTab] = useState<'swarm' | 'diff'>(initialTab);
  const [expandedDiffId, setExpandedDiffId] = useState<string | null>(null);

  const totalAdditions = diffs.reduce((acc, d) => acc + d.additions, 0);
  const totalDeletions = diffs.reduce((acc, d) => acc + d.deletions, 0);

  return (
    <Modal
      visible={visible}
      transparent
      animationType="slide"
      onRequestClose={onClose}
    >
      <View style={styles.modalRoot}>
        <Pressable
          style={[styles.backdrop, { backgroundColor: palette.scrim }]}
          onPress={onClose}
        />
        <View
          style={[
            styles.sheet,
            {
              backgroundColor: palette.rail,
              borderTopColor: palette.hairline
            }
          ]}
        >
          <View style={[styles.grabber, { backgroundColor: palette.hairlineStrong }]} />

          {/* Flat 2-Tab Header */}
          <View style={styles.headerRow}>
            <View style={[styles.segmentedBar, { backgroundColor: palette.elevated }]}>
              <Pressable
                onPress={() => {
                  triggerSelectionHaptic(hapticsEnabled);
                  setTab('swarm');
                }}
                style={[
                  styles.segmentBtn,
                  tab === 'swarm' ? { backgroundColor: palette.field } : null
                ]}
              >
                <SwarmNodesIcon
                  size={14}
                  color={tab === 'swarm' ? palette.inkPrimary : palette.inkMuted}
                />
                <Text
                  style={[
                    styles.segmentText,
                    {
                      color: tab === 'swarm' ? palette.inkPrimary : palette.inkSecondary
                    }
                  ]}
                >
                  {t.swarmSheetTabSwarm}
                  {swarm?.workers?.length ? ` (${swarm.workers.length})` : ''}
                </Text>
              </Pressable>

              <Pressable
                onPress={() => {
                  triggerSelectionHaptic(hapticsEnabled);
                  setTab('diff');
                }}
                style={[
                  styles.segmentBtn,
                  tab === 'diff' ? { backgroundColor: palette.field } : null
                ]}
              >
                <GitDiffIcon
                  size={14}
                  color={tab === 'diff' ? palette.inkPrimary : palette.inkMuted}
                />
                <Text
                  style={[
                    styles.segmentText,
                    {
                      color: tab === 'diff' ? palette.inkPrimary : palette.inkSecondary
                    }
                  ]}
                >
                  {t.swarmSheetTabDiff}
                  {diffs.length > 0 ? ` (${diffs.length})` : ''}
                </Text>
              </Pressable>
            </View>

            <Pressable onPress={onClose} hitSlop={10} style={styles.closeBtn}>
              <CloseIcon size={18} color={palette.inkSecondary} />
            </Pressable>
          </View>

          <ScrollView
            style={styles.body}
            contentContainerStyle={styles.bodyContent}
            showsVerticalScrollIndicator={false}
          >
            {tab === 'swarm' ? (
              !swarm ? (
                <Text style={[styles.emptyText, { color: palette.inkSecondary }]}>
                  {t.noActiveSwarm}
                </Text>
              ) : (
                <View style={styles.swarmSection}>
                  <View style={styles.swarmMetaHeader}>
                    <View style={styles.swarmTitleCol}>
                      <Text style={[styles.swarmTitle, { color: palette.inkPrimary }]}>
                        {swarm.title}
                      </Text>
                      <Text style={[styles.swarmGoal, { color: palette.inkSecondary }]}>
                        {swarm.goal}
                      </Text>
                    </View>
                    {swarm.status === 'active' && onStopAllSwarm ? (
                      <Pressable
                        onPress={() => {
                          triggerWarningHaptic(hapticsEnabled);
                          onStopAllSwarm();
                        }}
                        style={[styles.stopSwarmBtn, { backgroundColor: palette.roseSoft }]}
                      >
                        <Text style={[styles.stopSwarmText, { color: palette.rose }]}>
                          {t.stopAllSwarm}
                        </Text>
                      </Pressable>
                    ) : null}
                  </View>

                  <View style={[styles.hairline, { backgroundColor: palette.hairline }]} />

                  {swarm.workers.map((worker, idx) => {
                    const dotColor =
                      worker.state === 'working'
                        ? palette.emerald
                        : worker.state === 'error'
                          ? palette.rose
                          : worker.state === 'done'
                            ? palette.inkPrimary
                            : palette.inkMuted;
                    return (
                      <View key={worker.agentId}>
                        {idx > 0 ? (
                          <View style={[styles.hairline, { backgroundColor: palette.hairline }]} />
                        ) : null}
                        <View style={styles.workerRow}>
                          <View style={styles.workerTop}>
                            <View style={styles.workerNameGroup}>
                              <View style={[styles.workerDot, { backgroundColor: dotColor }]} />
                              <Text style={[styles.workerName, { color: palette.inkPrimary }]}>
                                @{worker.name}
                              </Text>
                              <Text style={[styles.workerState, { color: palette.inkMuted }]}>
                                {worker.state}
                              </Text>
                            </View>
                            <Text style={[styles.workerTelemetry, { color: palette.inkMuted }]}>
                              {worker.turnsCompleted}t · {(worker.tokensUsed / 1000).toFixed(1)}k
                            </Text>
                          </View>
                          <Text style={[styles.workerRole, { color: palette.inkSecondary }]}>
                            {worker.roleDirective}
                          </Text>
                        </View>
                      </View>
                    );
                  })}

                  {swarm.boardMessages.length > 0 ? (
                    <View style={styles.boardMessagesBlock}>
                      <View style={[styles.hairline, { backgroundColor: palette.hairline }]} />
                      {swarm.boardMessages.slice(-4).map((entry) => (
                        <View key={entry.seq} style={styles.boardEntry}>
                          <Text style={[styles.boardAuthor, { color: palette.inkPrimary }]}>
                            @{entry.authorName}
                          </Text>
                          <Text
                            numberOfLines={3}
                            style={[styles.boardContent, { color: palette.inkSecondary }]}
                          >
                            {entry.content}
                          </Text>
                        </View>
                      ))}
                    </View>
                  ) : null}
                </View>
              )
            ) : diffs.length === 0 ? (
              <Text style={[styles.emptyText, { color: palette.inkSecondary }]}>
                {t.noDiffsYet}
              </Text>
            ) : (
              <View style={styles.diffList}>
                <View style={styles.diffSummaryBar}>
                  <Text style={[styles.diffAddText, { color: palette.emerald }]}>
                    +{totalAdditions}
                  </Text>
                  <Text style={[styles.diffDelText, { color: palette.rose }]}>
                    -{totalDeletions}
                  </Text>
                </View>

                {diffs.map((item, idx) => {
                  const isOpen = expandedDiffId === item.id || (expandedDiffId === null && idx === 0);
                  const lines = item.diffPreview.split('\n').slice(0, 80);
                  return (
                    <View key={item.id} style={styles.diffItemBlock}>
                      {idx > 0 ? (
                        <View style={[styles.hairline, { backgroundColor: palette.hairline }]} />
                      ) : null}
                      <Pressable
                        onPress={() => {
                          triggerSelectionHaptic(hapticsEnabled);
                          setExpandedDiffId(isOpen ? '__closed__' : item.id);
                        }}
                        style={styles.diffFileHeader}
                      >
                        <Text
                          numberOfLines={1}
                          style={[
                            styles.diffFilePath,
                            {
                              color: palette.inkPrimary,
                              fontFamily: STUDIO_METRICS.monoFont
                            }
                          ]}
                        >
                          {item.filePath}
                        </Text>
                        <View style={styles.diffCountsGroup}>
                          <Text style={[styles.diffAddText, { color: palette.emerald }]}>
                            +{item.additions}
                          </Text>
                          <Text style={[styles.diffDelText, { color: palette.rose }]}>
                            -{item.deletions}
                          </Text>
                        </View>
                      </Pressable>

                      {isOpen ? (
                        <View style={[styles.diffCodeSurface, { backgroundColor: palette.codeSurface }]}>
                          {lines.map((line, lIdx) => {
                            const isAdd = line.startsWith('+') && !line.startsWith('+++');
                            const isDel = line.startsWith('-') && !line.startsWith('---');
                            return (
                              <Text
                                key={lIdx}
                                style={[
                                  styles.diffCodeLine,
                                  {
                                    fontFamily: STUDIO_METRICS.monoFont,
                                    color: isAdd
                                      ? palette.emerald
                                      : isDel
                                        ? palette.rose
                                        : palette.inkSecondary,
                                    backgroundColor: isAdd
                                      ? palette.emeraldSoft
                                      : isDel
                                        ? palette.roseSoft
                                        : 'transparent'
                                  }
                                ]}
                              >
                                {line}
                              </Text>
                            );
                          })}
                        </View>
                      ) : null}
                    </View>
                  );
                })}
              </View>
            )}
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  modalRoot: {
    flex: 1,
    justifyContent: 'flex-end'
  },
  backdrop: {
    ...StyleSheet.absoluteFillObject
  },
  sheet: {
    maxHeight: '82%',
    borderTopLeftRadius: 22,
    borderTopRightRadius: 22,
    borderTopWidth: STUDIO_METRICS.hairlineWidth,
    paddingBottom: 28
  },
  grabber: {
    alignSelf: 'center',
    width: 36,
    height: 4,
    borderRadius: 2,
    marginTop: 10
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingTop: 14,
    paddingBottom: 10,
    gap: 10
  },
  segmentedBar: {
    flex: 1,
    flexDirection: 'row',
    borderRadius: STUDIO_METRICS.radiusMd,
    padding: 3
  },
  segmentBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    height: 34,
    borderRadius: STUDIO_METRICS.radiusSm,
    gap: 6
  },
  segmentText: {
    fontSize: 13,
    fontWeight: '600'
  },
  closeBtn: {
    width: 36,
    height: 36,
    alignItems: 'center',
    justifyContent: 'center'
  },
  body: {
    paddingHorizontal: 18
  },
  bodyContent: {
    paddingBottom: 16
  },
  emptyText: {
    fontSize: 14,
    lineHeight: 20,
    paddingVertical: 28,
    textAlign: 'center'
  },
  swarmSection: {
    gap: 6
  },
  swarmMetaHeader: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: 12,
    paddingVertical: 6
  },
  swarmTitleCol: {
    flex: 1,
    gap: 3
  },
  swarmTitle: {
    fontSize: 15.5,
    fontWeight: '600'
  },
  swarmGoal: {
    fontSize: 13,
    lineHeight: 18
  },
  stopSwarmBtn: {
    minHeight: 34,
    paddingHorizontal: 11,
    borderRadius: STUDIO_METRICS.radiusSm,
    alignItems: 'center',
    justifyContent: 'center'
  },
  stopSwarmText: {
    fontSize: 12.5,
    fontWeight: '600'
  },
  hairline: {
    height: STUDIO_METRICS.hairlineWidth,
    marginVertical: 8
  },
  workerRow: {
    paddingVertical: 6,
    gap: 4
  },
  workerTop: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between'
  },
  workerNameGroup: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7
  },
  workerDot: {
    width: 7,
    height: 7,
    borderRadius: 3.5
  },
  workerName: {
    fontSize: 14,
    fontWeight: '600'
  },
  workerState: {
    fontSize: 12,
    textTransform: 'uppercase'
  },
  workerTelemetry: {
    fontSize: 12,
    fontVariant: ['tabular-nums']
  },
  workerRole: {
    fontSize: 13,
    lineHeight: 18
  },
  boardMessagesBlock: {
    gap: 6
  },
  boardEntry: {
    paddingVertical: 4,
    gap: 2
  },
  boardAuthor: {
    fontSize: 12.5,
    fontWeight: '600'
  },
  boardContent: {
    fontSize: 12.5,
    lineHeight: 17
  },
  diffList: {
    gap: 4
  },
  diffSummaryBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingVertical: 4
  },
  diffItemBlock: {
    gap: 6
  },
  diffFileHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    minHeight: 40,
    gap: 10
  },
  diffFilePath: {
    fontSize: 13,
    flex: 1
  },
  diffCountsGroup: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8
  },
  diffAddText: {
    fontSize: 12.5,
    fontWeight: '600',
    fontVariant: ['tabular-nums']
  },
  diffDelText: {
    fontSize: 12.5,
    fontWeight: '600',
    fontVariant: ['tabular-nums']
  },
  diffCodeSurface: {
    borderRadius: STUDIO_METRICS.radiusSm,
    paddingVertical: 8,
    overflow: 'hidden'
  },
  diffCodeLine: {
    fontSize: 11.5,
    lineHeight: 17,
    paddingHorizontal: 10
  }
});
