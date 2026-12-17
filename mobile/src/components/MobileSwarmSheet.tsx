import React, { useEffect, useMemo, useState } from 'react';
import {
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { SwarmBoardEntry, SwarmSessionSnapshot, SwarmWorkerStatus } from '../core';
import { formatCompactModelShortName, type MobileStrings } from '../i18n/mobile-i18n';
import {
  STUDIO_METRICS,
  STUDIO_SPACING,
  type StudioPalette
} from '../theme/monochrome-studio';
import { triggerSelectionHaptic, triggerWarningHaptic } from '../utils/native-bridge';
import {
  CheckIcon,
  ClockIcon,
  CloseIcon,
  ShieldAlertIcon,
  StopSquareIcon,
  SwarmNodesIcon,
  TerminalIcon
} from './MobileIcons';

export type SwarmSheetTabId = 'members' | 'board';

export interface MobileSwarmSheetProps {
  visible: boolean;
  initialTab?: SwarmSheetTabId | 'swarm';
  palette: StudioPalette;
  t: MobileStrings;
  hapticsEnabled: boolean;
  swarm: SwarmSessionSnapshot | null | undefined;
  onStopAllSwarm?: () => void;
  onClose: () => void;
}

function formatCompactTokenCount(tokens: number): string {
  if (!Number.isFinite(tokens) || tokens <= 0) {
    return '0';
  }
  if (tokens < 1000) {
    return String(Math.round(tokens));
  }
  return `${(tokens / 1000).toFixed(1)}k`;
}

function formatBoardClockTime(timestamp: number): string {
  if (!Number.isFinite(timestamp) || timestamp <= 0) {
    return '';
  }
  try {
    const d = new Date(timestamp);
    const hh = String(d.getHours()).padStart(2, '0');
    const mm = String(d.getMinutes()).padStart(2, '0');
    const ss = String(d.getSeconds()).padStart(2, '0');
    return `${hh}:${mm}:${ss}`;
  } catch {
    return '';
  }
}

function renderBoardContentWithMentions(
  content: string,
  palette: StudioPalette
): React.ReactNode {
  const parts = content.split(/(@[a-zA-Z0-9_-]+)/g);
  return parts.map((part, idx) => {
    if (part.startsWith('@') && part.length > 1) {
      return (
        <Text
          key={idx}
          style={[styles.mentionToken, { color: palette.accentTint }]}
        >
          {part}
        </Text>
      );
    }
    return part;
  });
}

export function MobileSwarmSheet({
  visible,
  initialTab = 'members',
  palette,
  t,
  hapticsEnabled,
  swarm,
  onStopAllSwarm,
  onClose
}: MobileSwarmSheetProps) {
  const insets = useSafeAreaInsets();
  const safeBottomPadding = Math.max(20, insets.bottom + 12);
  const normalizedInitial: SwarmSheetTabId =
    initialTab === 'board' ? 'board' : 'members';
  const [tab, setTab] = useState<SwarmSheetTabId>(normalizedInitial);

  useEffect(() => {
    if (visible) {
      setTab(initialTab === 'board' ? 'board' : 'members');
    }
  }, [visible, initialTab]);

  const completedWorkersCount = useMemo(
    () => swarm?.workers.filter((w) => w.state === 'done').length ?? 0,
    [swarm]
  );

  const renderWorkerStateIndicator = (worker: SwarmWorkerStatus) => {
    switch (worker.state) {
      case 'working':
        return (
          <View style={styles.workerStatusBadge}>
            <View style={[styles.statusDot, { backgroundColor: palette.emerald }]} />
            <Text
              maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
              style={[styles.workerStateLabel, { color: palette.emerald }]}
            >
              {t.swarmWorkerWorkingLabel}
            </Text>
          </View>
        );
      case 'done':
        return (
          <View style={styles.workerStatusBadge}>
            <CheckIcon size={13} color={palette.emerald} />
          </View>
        );
      case 'error':
        return (
          <View style={styles.workerStatusBadge}>
            <ShieldAlertIcon size={13} color={palette.rose} />
          </View>
        );
      case 'waiting':
      case 'stopped':
      default:
        return (
          <View style={styles.workerStatusBadge}>
            <ClockIcon size={12} color={palette.inkMuted} />
            <Text
              maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
              style={[styles.workerStateLabel, { color: palette.inkMuted }]}
            >
              {worker.state}
            </Text>
          </View>
        );
    }
  };

  return (
    <Modal
      visible={visible}
      transparent
      statusBarTranslucent={true}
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
              borderTopColor: palette.hairline,
              paddingBottom: safeBottomPadding
            }
          ]}
        >
          <View style={[styles.grabber, { backgroundColor: palette.hairlineStrong }]} />

          {/* 2-Tab Segmented Header: Members & Progress | Board @mention */}
          <View style={styles.headerRow}>
            <View style={[styles.segmentedBar, { backgroundColor: palette.elevated }]}>
              <Pressable
                onPress={() => {
                  triggerSelectionHaptic(hapticsEnabled);
                  setTab('members');
                }}
                accessibilityRole="tab"
                accessibilityState={{ selected: tab === 'members' }}
                style={[
                  styles.segmentBtn,
                  tab === 'members' ? { backgroundColor: palette.field } : null
                ]}
              >
                <SwarmNodesIcon
                  size={14}
                  color={tab === 'members' ? palette.inkPrimary : palette.inkMuted}
                />
                <Text
                  numberOfLines={1}
                  maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                  style={[
                    styles.segmentText,
                    {
                      color: tab === 'members' ? palette.inkPrimary : palette.inkSecondary
                    }
                  ]}
                >
                  {t.swarmHiveTabMembers}
                  {swarm?.workers?.length ? ` (${swarm.workers.length})` : ''}
                </Text>
              </Pressable>

              <Pressable
                onPress={() => {
                  triggerSelectionHaptic(hapticsEnabled);
                  setTab('board');
                }}
                accessibilityRole="tab"
                accessibilityState={{ selected: tab === 'board' }}
                style={[
                  styles.segmentBtn,
                  tab === 'board' ? { backgroundColor: palette.field } : null
                ]}
              >
                <TerminalIcon
                  size={14}
                  color={tab === 'board' ? palette.inkPrimary : palette.inkMuted}
                />
                <Text
                  numberOfLines={1}
                  maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                  style={[
                    styles.segmentText,
                    {
                      color: tab === 'board' ? palette.inkPrimary : palette.inkSecondary
                    }
                  ]}
                >
                  {t.swarmHiveTabBoard}
                  {swarm?.boardMessages?.length ? ` (${swarm.boardMessages.length})` : ''}
                </Text>
              </Pressable>
            </View>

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

          <ScrollView
            style={styles.body}
            contentContainerStyle={styles.bodyContent}
            showsVerticalScrollIndicator={false}
          >
            {!swarm ? (
              <Text style={[styles.emptyText, { color: palette.inkSecondary }]}>
                {t.noActiveSwarm}
              </Text>
            ) : (
              <View style={styles.swarmSection}>
                {/* Swarm Title, Progress & Emergency Stop All Button */}
                <View style={styles.swarmMetaHeader}>
                  <View style={styles.swarmTitleCol}>
                    <View style={styles.swarmTitleRow}>
                      <Text
                        numberOfLines={1}
                        style={[styles.swarmTitle, { color: palette.inkPrimary }]}
                      >
                        {swarm.title}
                      </Text>
                      <Text
                        maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                        style={[styles.swarmCompletedCount, { color: palette.inkMuted }]}
                      >
                        {t.swarmCardCompletedCount(
                          completedWorkersCount,
                          swarm.workers.length
                        )}
                      </Text>
                    </View>
                    {swarm.goal ? (
                      <Text
                        numberOfLines={2}
                        style={[styles.swarmGoal, { color: palette.inkSecondary }]}
                      >
                        {swarm.goal}
                      </Text>
                    ) : null}
                  </View>

                  {swarm.status === 'active' && onStopAllSwarm ? (
                    <Pressable
                      onPress={() => {
                        triggerWarningHaptic(hapticsEnabled);
                        onStopAllSwarm();
                      }}
                      hitSlop={6}
                      accessibilityRole="button"
                      accessibilityLabel={t.stopAllSwarm}
                      style={[
                        styles.stopSwarmBtn,
                        { backgroundColor: palette.roseSoft }
                      ]}
                    >
                      <StopSquareIcon size={12} color={palette.rose} />
                      <Text
                        maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                        style={[styles.stopSwarmText, { color: palette.rose }]}
                      >
                        {t.stopAllSwarm}
                      </Text>
                    </Pressable>
                  ) : null}
                </View>

                <View style={[styles.hairline, { backgroundColor: palette.hairline }]} />

                {tab === 'members' ? (
                  <View style={styles.listCol}>
                    {swarm.workers.map((worker, idx) => (
                      <View key={worker.agentId}>
                        {idx > 0 ? (
                          <View
                            style={[styles.hairline, { backgroundColor: palette.hairline }]}
                          />
                        ) : null}
                        <View style={styles.workerRow}>
                          <View style={styles.workerTop}>
                            <View style={styles.workerNameGroup}>
                              {renderWorkerStateIndicator(worker)}
                              <Text
                                numberOfLines={1}
                                style={[styles.workerName, { color: palette.inkPrimary }]}
                              >
                                @{worker.name}
                              </Text>
                              {worker.modelId ? (
                                <Text
                                  numberOfLines={1}
                                  maxFontSizeMultiplier={
                                    STUDIO_METRICS.maxChromeFontMultiplier
                                  }
                                  style={[styles.workerModel, { color: palette.inkMuted }]}
                                >
                                  {formatCompactModelShortName(worker.modelId)}
                                </Text>
                              ) : null}
                            </View>

                            <Text
                              maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                              style={[
                                styles.workerTelemetry,
                                {
                                  color: palette.inkMuted,
                                  fontFamily: STUDIO_METRICS.monoFont
                                }
                              ]}
                            >
                              {worker.turnsCompleted}t ·{' '}
                              {formatCompactTokenCount(worker.tokensUsed)} tok
                            </Text>
                          </View>

                          {worker.roleDirective ? (
                            <Text
                              numberOfLines={2}
                              style={[styles.workerRole, { color: palette.inkSecondary }]}
                            >
                              {worker.roleDirective}
                            </Text>
                          ) : null}
                        </View>
                      </View>
                    ))}
                  </View>
                ) : swarm.boardMessages.length === 0 ? (
                  <Text style={[styles.emptyText, { color: palette.inkSecondary }]}>
                    {t.swarmHiveTabBoard}
                  </Text>
                ) : (
                  <View style={styles.listCol}>
                    {swarm.boardMessages.map((entry: SwarmBoardEntry, idx: number) => (
                      <View key={entry.seq}>
                        {idx > 0 ? (
                          <View
                            style={[styles.hairline, { backgroundColor: palette.hairline }]}
                          />
                        ) : null}
                        <View style={styles.boardEntryRow}>
                          <View style={styles.boardMetaTop}>
                            <View style={styles.boardAuthorGroup}>
                              <Text
                                style={[
                                  styles.boardSeq,
                                  {
                                    color: palette.inkMuted,
                                    fontFamily: STUDIO_METRICS.monoFont
                                  }
                                ]}
                              >
                                #{entry.seq}
                              </Text>
                              <Text
                                style={[styles.boardAuthor, { color: palette.inkPrimary }]}
                              >
                                @{entry.authorName}
                              </Text>
                            </View>
                            <Text
                              style={[
                                styles.boardTimestamp,
                                {
                                  color: palette.inkMuted,
                                  fontFamily: STUDIO_METRICS.monoFont
                                }
                              ]}
                            >
                              {formatBoardClockTime(entry.timestamp)}
                            </Text>
                          </View>

                          <Text
                            selectable
                            style={[styles.boardContent, { color: palette.inkSecondary }]}
                          >
                            {renderBoardContentWithMentions(entry.content, palette)}
                          </Text>
                        </View>
                      </View>
                    ))}
                  </View>
                )}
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
    maxHeight: '84%',
    borderTopLeftRadius: STUDIO_METRICS.radiusLg,
    borderTopRightRadius: STUDIO_METRICS.radiusLg,
    borderTopWidth: STUDIO_METRICS.hairlineWidth,
    paddingBottom: STUDIO_SPACING.section
  },
  grabber: {
    alignSelf: 'center',
    width: 36,
    height: 4,
    borderRadius: 2,
    marginTop: STUDIO_SPACING.md
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: STUDIO_SPACING.xl,
    paddingTop: STUDIO_SPACING.lg,
    paddingBottom: STUDIO_SPACING.md,
    gap: STUDIO_SPACING.md
  },
  segmentedBar: {
    flex: 1,
    flexDirection: 'row',
    borderRadius: STUDIO_METRICS.radiusMd,
    padding: STUDIO_SPACING.xs
  },
  segmentBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    height: 36,
    borderRadius: STUDIO_METRICS.radiusSm,
    paddingHorizontal: STUDIO_SPACING.sm,
    gap: STUDIO_SPACING.sm
  },
  segmentText: {
    fontSize: 12.5,
    fontWeight: '600',
    flexShrink: 1
  },
  closeBtn: {
    width: 40,
    height: 40,
    alignItems: 'center',
    justifyContent: 'center'
  },
  body: {
    paddingHorizontal: STUDIO_SPACING.xl
  },
  bodyContent: {
    paddingBottom: STUDIO_SPACING.xl
  },
  emptyText: {
    fontSize: 14,
    lineHeight: 20,
    paddingVertical: STUDIO_SPACING.section,
    textAlign: 'center'
  },
  swarmSection: {
    gap: STUDIO_SPACING.xs
  },
  swarmMetaHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: STUDIO_SPACING.lg,
    paddingVertical: STUDIO_SPACING.sm
  },
  swarmTitleCol: {
    flex: 1,
    gap: STUDIO_SPACING.xs,
    minWidth: 0
  },
  swarmTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: STUDIO_SPACING.md
  },
  swarmTitle: {
    fontSize: 15.5,
    fontWeight: '600',
    flexShrink: 1
  },
  swarmCompletedCount: {
    fontSize: 12,
    fontVariant: ['tabular-nums']
  },
  swarmGoal: {
    fontSize: 13,
    lineHeight: 18
  },
  stopSwarmBtn: {
    minHeight: 40,
    paddingHorizontal: STUDIO_SPACING.lg,
    borderRadius: STUDIO_METRICS.radiusSm,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: STUDIO_SPACING.sm
  },
  stopSwarmText: {
    fontSize: 12.5,
    fontWeight: '600'
  },
  hairline: {
    height: STUDIO_METRICS.hairlineWidth,
    marginVertical: STUDIO_SPACING.md
  },
  listCol: {
    gap: STUDIO_SPACING.xs
  },
  workerRow: {
    paddingVertical: STUDIO_SPACING.xs,
    gap: STUDIO_SPACING.xs
  },
  workerTop: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: STUDIO_SPACING.md
  },
  workerNameGroup: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: STUDIO_SPACING.sm,
    minWidth: 0
  },
  workerStatusBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: STUDIO_SPACING.xs
  },
  statusDot: {
    width: 6,
    height: 6,
    borderRadius: 3
  },
  workerStateLabel: {
    fontSize: 11.5,
    fontWeight: '600'
  },
  workerName: {
    fontSize: 14,
    fontWeight: '600',
    flexShrink: 1
  },
  workerModel: {
    fontSize: 11.5
  },
  workerTelemetry: {
    fontSize: 11.5,
    fontVariant: ['tabular-nums']
  },
  workerRole: {
    fontSize: 13,
    lineHeight: 18
  },
  boardEntryRow: {
    paddingVertical: STUDIO_SPACING.xs,
    gap: STUDIO_SPACING.xs
  },
  boardMetaTop: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: STUDIO_SPACING.md
  },
  boardAuthorGroup: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: STUDIO_SPACING.sm
  },
  boardSeq: {
    fontSize: 11.5,
    fontVariant: ['tabular-nums']
  },
  boardAuthor: {
    fontSize: 13,
    fontWeight: '600'
  },
  boardTimestamp: {
    fontSize: 11.5,
    fontVariant: ['tabular-nums']
  },
  boardContent: {
    fontSize: 13,
    lineHeight: 19
  },
  mentionToken: {
    fontWeight: '600'
  }
});
