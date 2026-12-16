import React, { useState } from 'react';
import {
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View
} from 'react-native';
import {
  formatEngineBadgeLabel,
  POCKET_DIRECT_NODE_ID,
  type AgentEngineType,
  type CloudDeviceSummary,
  type HostNodeWorkspaceCache
} from '../core';
import type { MobileStrings } from '../i18n/mobile-i18n';
import { STUDIO_METRICS, type StudioPalette } from '../theme/monochrome-studio';
import { triggerLightImpactHaptic, triggerSelectionHaptic } from '../utils/native-bridge';
import {
  BoltIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CloseIcon,
  LaptopHostIcon,
  PlusIcon
} from './MobileIcons';

export interface NodePillSwitcherProps {
  palette: StudioPalette;
  t: MobileStrings;
  hapticsEnabled: boolean;
  selectedNodeId: string;
  activeDirectModelName: string;
  hostDevices: CloudDeviceSummary[];
  hostWorkspaces: Record<string, HostNodeWorkspaceCache>;
  loggedIn: boolean;
  onSelectPocketDirect: () => void;
  onSelectHostNode: (deviceId: string) => void;
  onSelectHostAgent: (deviceId: string, projectId: string, agentId: string) => void;
  onSpawnHostEngineAgent: (deviceId: string, projectId: string, engineType: AgentEngineType) => void;
  onOpenAccount: () => void;
}

export function NodePillSwitcher({
  palette,
  t,
  hapticsEnabled,
  selectedNodeId,
  activeDirectModelName,
  hostDevices,
  hostWorkspaces,
  loggedIn,
  onSelectPocketDirect,
  onSelectHostNode,
  onSelectHostAgent,
  onSpawnHostEngineAgent,
  onOpenAccount
}: NodePillSwitcherProps) {
  const [sheetVisible, setSheetVisible] = useState(false);

  const isPocket = selectedNodeId === POCKET_DIRECT_NODE_ID;
  const activeHost = !isPocket
    ? hostDevices.find((d) => d.deviceId === selectedNodeId)
    : undefined;
  const activeHostCache = !isPocket ? hostWorkspaces[selectedNodeId] : undefined;
  const activeProjectId = activeHostCache?.selectedProjectId;
  const activeAgent =
    activeProjectId && activeHostCache?.selectedAgentId
      ? (activeHostCache.agentsByProject[activeProjectId] ?? []).find(
          (a) => a.agentId === activeHostCache.selectedAgentId
        )
      : undefined;

  const statusDotColor = isPocket
    ? palette.inkPrimary
    : activeHost?.online
      ? activeAgent?.lifecycleState === 'AWAITING_APPROVAL'
        ? palette.amber
        : palette.emerald
      : palette.inkMuted;

  const pillPrimaryLabel = isPocket
    ? t.pocketDirect
    : activeHost?.name ?? 'Host Node';
  const pillSecondaryLabel = isPocket
    ? activeDirectModelName
    : activeAgent
      ? formatEngineBadgeLabel(activeAgent.engineType)
      : activeHost?.online
        ? t.hostOnline
        : t.hostOffline;

  const openSheet = () => {
    triggerSelectionHaptic(hapticsEnabled);
    setSheetVisible(true);
  };

  return (
    <>
      <Pressable
        onPress={openSheet}
        accessibilityRole="button"
        accessibilityLabel={`${pillPrimaryLabel} · ${pillSecondaryLabel}`}
        hitSlop={6}
        style={({ pressed }) => [
          styles.pill,
          {
            backgroundColor: pressed ? palette.field : palette.elevated
          }
        ]}
      >
        {isPocket ? (
          <BoltIcon size={14} color={palette.inkPrimary} />
        ) : (
          <View style={[styles.statusDot, { backgroundColor: statusDotColor }]} />
        )}
        <Text
          numberOfLines={1}
          style={[styles.pillPrimary, { color: palette.inkPrimary }]}
        >
          {pillPrimaryLabel}
        </Text>
        <Text
          numberOfLines={1}
          style={[styles.pillDivider, { color: palette.inkMuted }]}
        >
          ·
        </Text>
        <Text
          numberOfLines={1}
          style={[styles.pillSecondary, { color: palette.inkSecondary }]}
        >
          {pillSecondaryLabel}
        </Text>
        <ChevronDownIcon size={13} color={palette.inkMuted} />
      </Pressable>

      <Modal
        visible={sheetVisible}
        transparent
        animationType="slide"
        onRequestClose={() => setSheetVisible(false)}
      >
        <View style={styles.modalRoot}>
          <Pressable
            style={[styles.backdrop, { backgroundColor: palette.scrim }]}
            onPress={() => setSheetVisible(false)}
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

            <View style={styles.sheetHeader}>
              <Text style={[styles.sheetTitle, { color: palette.inkPrimary }]}>
                {t.nodeSheetTitle}
              </Text>
              <Pressable
                onPress={() => setSheetVisible(false)}
                hitSlop={10}
                style={styles.closeBtn}
              >
                <CloseIcon size={18} color={palette.inkSecondary} />
              </Pressable>
            </View>

            <ScrollView
              style={styles.sheetScroll}
              contentContainerStyle={styles.sheetScrollContent}
              showsVerticalScrollIndicator={false}
            >
              {/* Mode B: Pocket Direct Row (Flat, zero nested border) */}
              <Pressable
                onPress={() => {
                  triggerLightImpactHaptic(hapticsEnabled);
                  onSelectPocketDirect();
                  setSheetVisible(false);
                }}
                style={({ pressed }) => [
                  styles.nodeRow,
                  {
                    backgroundColor: isPocket
                      ? palette.elevated
                      : pressed
                        ? palette.pressed
                        : 'transparent'
                  }
                ]}
              >
                <View style={styles.nodeRowTop}>
                  <View style={styles.nodeRowTitleGroup}>
                    <BoltIcon size={16} color={palette.inkPrimary} />
                    <Text style={[styles.nodeName, { color: palette.inkPrimary }]}>
                      {t.pocketDirect}
                    </Text>
                    <Text style={[styles.nodeMetaTag, { color: palette.inkSecondary }]}>
                      {activeDirectModelName}
                    </Text>
                  </View>
                  {isPocket ? <CheckIcon size={16} color={palette.inkPrimary} /> : null}
                </View>
                <Text style={[styles.nodeDesc, { color: palette.inkSecondary }]}>
                  {t.nodeSheetPocketDesc}
                </Text>
              </Pressable>

              <View style={[styles.hairline, { backgroundColor: palette.hairline }]} />

              {/* Mode A: Discovered Desktop Host Nodes */}
              <Text style={[styles.sectionHeading, { color: palette.inkMuted }]}>
                {t.nodeSheetHostsSection}
              </Text>

              {hostDevices.length === 0 ? (
                <View style={styles.emptyHostBlock}>
                  <Text style={[styles.emptyHostText, { color: palette.inkSecondary }]}>
                    {t.nodeSheetNoHosts}
                  </Text>
                  {!loggedIn ? (
                    <Pressable
                      onPress={() => {
                        setSheetVisible(false);
                        onOpenAccount();
                      }}
                      style={styles.connectLinkBtn}
                    >
                      <Text style={[styles.connectLinkText, { color: palette.inkPrimary }]}>
                        {t.nodeSheetConnectHint}
                      </Text>
                    </Pressable>
                  ) : null}
                </View>
              ) : (
                hostDevices.map((host, idx) => {
                  const selected = selectedNodeId === host.deviceId;
                  const cache = hostWorkspaces[host.deviceId];
                  const firstProj = cache?.selectedProjectId ?? cache?.projects[0]?.projectId;
                  const readyEngines = host.engines.filter((e) => e.available);

                  return (
                    <View key={host.deviceId}>
                      {idx > 0 ? (
                        <View style={[styles.hairline, { backgroundColor: palette.hairline }]} />
                      ) : null}
                      <Pressable
                        onPress={() => {
                          triggerLightImpactHaptic(hapticsEnabled);
                          onSelectHostNode(host.deviceId);
                          setSheetVisible(false);
                        }}
                        style={({ pressed }) => [
                          styles.nodeRow,
                          {
                            backgroundColor: selected
                              ? palette.elevated
                              : pressed
                                ? palette.pressed
                                : 'transparent'
                          }
                        ]}
                      >
                        <View style={styles.nodeRowTop}>
                          <View style={styles.nodeRowTitleGroup}>
                            <View
                              style={[
                                styles.statusDot,
                                {
                                  backgroundColor: host.online
                                    ? palette.emerald
                                    : palette.inkMuted
                                }
                              ]}
                            />
                            <LaptopHostIcon size={16} color={palette.inkPrimary} />
                            <Text style={[styles.nodeName, { color: palette.inkPrimary }]}>
                              {host.name}
                            </Text>
                          </View>
                          <View style={styles.nodeRightStats}>
                            {host.activeRunCount > 0 ? (
                              <Text style={[styles.runningCount, { color: palette.emerald }]}>
                                {t.runningTasks(host.activeRunCount)}
                              </Text>
                            ) : (
                              <Text style={[styles.nodeMetaTag, { color: palette.inkMuted }]}>
                                {host.online ? t.hostOnline : t.hostOffline}
                              </Text>
                            )}
                            {selected ? (
                              <CheckIcon size={16} color={palette.inkPrimary} />
                            ) : (
                              <ChevronRightIcon size={14} color={palette.inkMuted} />
                            )}
                          </View>
                        </View>

                        {/* Discovered ACP & Native Engines on this Computer */}
                        {readyEngines.length > 0 ? (
                          <View style={styles.engineChipsRow}>
                            {readyEngines.map((eng) => (
                              <Pressable
                                key={`${host.deviceId}-${eng.engineType}`}
                                disabled={!host.online || !firstProj}
                                onPress={() => {
                                  if (!firstProj) return;
                                  triggerSelectionHaptic(hapticsEnabled);
                                  onSpawnHostEngineAgent(host.deviceId, firstProj, eng.engineType);
                                  setSheetVisible(false);
                                }}
                                style={[
                                  styles.engineChip,
                                  { backgroundColor: palette.field }
                                ]}
                              >
                                <Text
                                  style={[
                                    styles.engineChipText,
                                    { color: palette.inkSecondary }
                                  ]}
                                >
                                  {eng.displayName || formatEngineBadgeLabel(eng.engineType)}
                                </Text>
                                {host.online && firstProj ? (
                                  <PlusIcon size={11} color={palette.inkMuted} />
                                ) : null}
                              </Pressable>
                            ))}
                          </View>
                        ) : null}

                        {/* Quick jump to active remote sessions on this host */}
                        {firstProj && (cache?.agentsByProject[firstProj]?.length ?? 0) > 0 ? (
                          <View style={styles.agentQuickList}>
                            {(cache?.agentsByProject[firstProj] ?? [])
                              .slice(0, 3)
                              .map((agt) => {
                                const isCurrentAgt =
                                  selected && cache?.selectedAgentId === agt.agentId;
                                return (
                                  <Pressable
                                    key={agt.agentId}
                                    onPress={() => {
                                      triggerSelectionHaptic(hapticsEnabled);
                                      onSelectHostAgent(host.deviceId, firstProj, agt.agentId);
                                      setSheetVisible(false);
                                    }}
                                    style={styles.agentQuickItem}
                                  >
                                    <View
                                      style={[
                                        styles.miniDot,
                                        {
                                          backgroundColor:
                                            agt.lifecycleState === 'WORKING'
                                              ? palette.emerald
                                              : agt.lifecycleState === 'AWAITING_APPROVAL'
                                                ? palette.amber
                                                : palette.inkMuted
                                        }
                                      ]}
                                    />
                                    <Text
                                      numberOfLines={1}
                                      style={[
                                        styles.agentQuickName,
                                        {
                                          color: isCurrentAgt
                                            ? palette.inkPrimary
                                            : palette.inkSecondary,
                                          fontWeight: isCurrentAgt ? '600' : '400'
                                        }
                                      ]}
                                    >
                                      {agt.displayName}
                                    </Text>
                                    <Text
                                      style={[
                                        styles.agentQuickEngine,
                                        { color: palette.inkMuted }
                                      ]}
                                    >
                                      {formatEngineBadgeLabel(agt.engineType)}
                                    </Text>
                                  </Pressable>
                                );
                              })}
                          </View>
                        ) : null}
                      </Pressable>
                    </View>
                  );
                })
              )}
            </ScrollView>
          </View>
        </View>
      </Modal>
    </>
  );
}

const styles = StyleSheet.create({
  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    height: 36,
    maxWidth: 236,
    paddingHorizontal: 13,
    borderRadius: STUDIO_METRICS.radiusPill,
    gap: 6
  },
  statusDot: {
    width: 7,
    height: 7,
    borderRadius: 3.5
  },
  pillPrimary: {
    fontSize: 13.5,
    fontWeight: '600',
    flexShrink: 1
  },
  pillDivider: {
    fontSize: 13
  },
  pillSecondary: {
    fontSize: 12.5,
    flexShrink: 1
  },
  modalRoot: {
    flex: 1,
    justifyContent: 'flex-end'
  },
  backdrop: {
    ...StyleSheet.absoluteFillObject
  },
  sheet: {
    maxHeight: '76%',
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
  sheetHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 20,
    paddingTop: 14,
    paddingBottom: 10
  },
  sheetTitle: {
    fontSize: 16,
    fontWeight: '600'
  },
  closeBtn: {
    width: 34,
    height: 34,
    alignItems: 'center',
    justifyContent: 'center'
  },
  sheetScroll: {
    paddingHorizontal: 14
  },
  sheetScrollContent: {
    paddingBottom: 12
  },
  nodeRow: {
    paddingHorizontal: 12,
    paddingVertical: 13,
    borderRadius: STUDIO_METRICS.radiusMd,
    gap: 6
  },
  nodeRowTop: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between'
  },
  nodeRowTitleGroup: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    flexShrink: 1
  },
  nodeRightStats: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8
  },
  nodeName: {
    fontSize: 15,
    fontWeight: '600'
  },
  nodeMetaTag: {
    fontSize: 12.5
  },
  runningCount: {
    fontSize: 12.5,
    fontWeight: '600',
    fontVariant: ['tabular-nums']
  },
  nodeDesc: {
    fontSize: 13,
    lineHeight: 18
  },
  hairline: {
    height: STUDIO_METRICS.hairlineWidth,
    marginVertical: 10,
    marginHorizontal: 8
  },
  sectionHeading: {
    fontSize: 12,
    fontWeight: '600',
    paddingHorizontal: 12,
    paddingBottom: 6
  },
  engineChipsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
    marginTop: 4
  },
  engineChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: STUDIO_METRICS.radiusPill
  },
  engineChipText: {
    fontSize: 11.5,
    fontWeight: '500'
  },
  agentQuickList: {
    marginTop: 6,
    gap: 4
  },
  agentQuickItem: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 32,
    gap: 7
  },
  miniDot: {
    width: 5.5,
    height: 5.5,
    borderRadius: 3
  },
  agentQuickName: {
    fontSize: 13,
    flex: 1
  },
  agentQuickEngine: {
    fontSize: 11.5
  },
  emptyHostBlock: {
    paddingHorizontal: 12,
    paddingVertical: 10,
    gap: 10
  },
  emptyHostText: {
    fontSize: 13.5,
    lineHeight: 19
  },
  connectLinkBtn: {
    minHeight: 40,
    justifyContent: 'center'
  },
  connectLinkText: {
    fontSize: 14,
    fontWeight: '600'
  }
});
