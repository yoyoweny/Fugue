import React, { useEffect, useMemo, useState } from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AndroidSafeModal } from './AndroidSafeModal';
import type { SwarmSessionSnapshot } from '../core';
import type { MobileStrings } from '../i18n/mobile-i18n';
import { STUDIO_METRICS, type StudioPalette } from '../theme/monochrome-studio';
import { triggerSelectionHaptic, triggerWarningHaptic } from '../utils/native-bridge';
import { CloseIcon, StopSquareIcon, SwarmNodesIcon, TerminalIcon } from './MobileIcons';
import { SwarmBoardMessagesList, SwarmWorkersList } from './swarm-sheet/SwarmLists';
import { swarmSheetStyles as styles } from './swarm-sheet/swarm-styles';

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
  const [tab, setTab] = useState<SwarmSheetTabId>(
    initialTab === 'board' ? 'board' : 'members'
  );

  useEffect(() => {
    if (visible) {
      setTab(initialTab === 'board' ? 'board' : 'members');
    }
  }, [visible, initialTab]);

  const completedWorkersCount = useMemo(
    () => swarm?.workers.filter((w) => w.state === 'done').length ?? 0,
    [swarm]
  );

  return (
    <AndroidSafeModal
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
                    { color: tab === 'members' ? palette.inkPrimary : palette.inkSecondary }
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
                    { color: tab === 'board' ? palette.inkPrimary : palette.inkSecondary }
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
                        {t.swarmCardCompletedCount(completedWorkersCount, swarm.workers.length)}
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
                      style={[styles.stopSwarmBtn, { backgroundColor: palette.roseSoft }]}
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
                  <SwarmWorkersList workers={swarm.workers} palette={palette} t={t} />
                ) : (
                  <SwarmBoardMessagesList
                    boardMessages={swarm.boardMessages}
                    palette={palette}
                    t={t}
                  />
                )}
              </View>
            )}
          </ScrollView>
        </View>
      </View>
    </AndroidSafeModal>
  );
}
