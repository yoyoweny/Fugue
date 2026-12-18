import React from 'react';
import { Pressable, Text, View } from 'react-native';
import {
  formatEngineBadgeLabel,
  type AgentEngineType,
  type HostNodeSummary,
  type MobileStore,
  type MobileStoreSnapshot
} from '../../core';
import type { MobileStrings } from '../../i18n/mobile-i18n';
import { STUDIO_METRICS, type StudioPalette } from '../../theme/monochrome-studio';
import {
  triggerLightImpactHaptic,
  triggerSelectionHaptic
} from '../../utils/native-bridge';
import {
  ChevronDownIcon,
  ChevronRightIcon,
  FolderIcon,
  LaptopHostIcon,
  PlatformDeviceIcon,
  PlusIcon
} from '../MobileIcons';
import { drawerStyles as styles } from './drawer-styles';

function formatCompactAcpBadge(engineType: AgentEngineType): string {
  switch (engineType) {
    case 'acp:claude-code':
      return 'Claude';
    case 'acp:codex':
    case 'bridge:codex':
      return 'Codex';
    case 'acp:gemini':
      return 'Gemini';
    case 'acp:dsh':
      return 'DSH';
    case 'acp:opencode':
    case 'bridge:opencode':
      return 'OpenCode';
    case 'native':
      return 'Native';
    default:
      return formatEngineBadgeLabel(engineType);
  }
}

export interface DrawerComputersSectionProps {
  store: MobileStore;
  snapshot: MobileStoreSnapshot;
  palette: StudioPalette;
  t: MobileStrings;
  normalizedQuery: string;
  hasZeroPairedComputers: boolean;
  onlineHosts: readonly HostNodeSummary[];
  offlineHosts: readonly HostNodeSummary[];
  showOfflineList: boolean;
  collapsedOnlineHostIds: Readonly<Record<string, boolean>>;
  onToggleOnlineHostExpanded: (deviceId: string) => void;
  onToggleOfflineList: () => void;
  onSelectHost: (host: HostNodeSummary) => void;
  onOpenConnectHost: (initialTab?: 'qr' | 'lan' | 'cloud') => void;
  onCloseDrawerIfCompact: () => void;
}

export function DrawerComputersSection({
  store,
  snapshot,
  palette,
  t,
  normalizedQuery,
  hasZeroPairedComputers,
  onlineHosts,
  offlineHosts,
  showOfflineList,
  collapsedOnlineHostIds,
  onToggleOnlineHostExpanded,
  onToggleOfflineList,
  onSelectHost,
  onOpenConnectHost,
  onCloseDrawerIfCompact
}: DrawerComputersSectionProps) {
  const maxMult = STUDIO_METRICS.maxChromeFontMultiplier;

  return (
    <View style={styles.hostsGestureBlock}>
      <View style={styles.sectionHeaderRow}>
        <Text maxFontSizeMultiplier={maxMult} style={[styles.sectionTitle, { color: palette.inkMuted }]}>
          {t.drawerHostsSection}
        </Text>
      </View>

      {hasZeroPairedComputers ? (
        <Pressable
          onPress={() => {
            triggerLightImpactHaptic(snapshot.hapticsEnabled);
            onCloseDrawerIfCompact();
            onOpenConnectHost('qr');
          }}
          accessibilityRole="button"
          style={({ pressed }) => [
            styles.zeroHostConnectRow,
            { backgroundColor: pressed ? palette.elevated : 'transparent' }
          ]}
        >
          <LaptopHostIcon size={17} color={palette.inkSecondary} />
          <Text
            numberOfLines={1}
            maxFontSizeMultiplier={maxMult}
            style={[styles.zeroHostConnectLabel, { color: palette.inkPrimary }]}
          >
            {t.emptyQuickConnectComputer}
          </Text>
          <ChevronRightIcon size={14} color={palette.inkMuted} />
        </Pressable>
      ) : (
        <>
          {onlineHosts.map((host) => {
            const cache = snapshot.hostWorkspaces[host.deviceId];
            const isHostSelected = snapshot.selectedNodeId === host.deviceId;
            const isExpanded = normalizedQuery.length > 0 || !collapsedOnlineHostIds[host.deviceId];
            const transportLabel =
              host.transport === 'lan'
                ? t.switchHostTransportLan(host.latencyMs)
                : t.switchHostTransportCloud;

            const projectsToRender = (cache?.projects ?? []).filter((proj) => {
              if (!normalizedQuery) return true;
              if (host.name.toLowerCase().includes(normalizedQuery)) return true;
              if (proj.name.toLowerCase().includes(normalizedQuery)) return true;
              const agts = cache?.agentsByProject[proj.projectId] ?? [];
              return agts.some((a) => a.displayName.toLowerCase().includes(normalizedQuery));
            });

            return (
              <View key={host.deviceId} style={styles.hostTreeBlock}>
                <View
                  style={[
                    styles.hostRow,
                    {
                      backgroundColor:
                        isHostSelected && !cache?.selectedAgentId ? palette.elevated : 'transparent'
                    },
                    isHostSelected && !cache?.selectedAgentId && !palette.isDark
                      ? STUDIO_METRICS.cardShadowLight
                      : null
                  ]}
                >
                  <Pressable onPress={() => onSelectHost(host)} style={styles.hostRowMainPress}>
                    <View style={[styles.statusDot, { backgroundColor: palette.emerald }]} />
                    <PlatformDeviceIcon platform={host.platform} size={16} color={palette.inkPrimary} />
                    <Text
                      numberOfLines={1}
                      maxFontSizeMultiplier={maxMult}
                      style={[styles.hostRowName, { color: palette.inkPrimary }]}
                    >
                      {host.name}
                    </Text>
                    <Text
                      maxFontSizeMultiplier={maxMult}
                      style={[styles.transportMicroText, { color: palette.inkMuted }]}
                    >
                      {transportLabel}
                    </Text>
                  </Pressable>

                  <Pressable
                    onPress={() => onToggleOnlineHostExpanded(host.deviceId)}
                    hitSlop={8}
                    accessibilityRole="button"
                    style={styles.hostChevronBtn}
                  >
                    {isExpanded ? (
                      <ChevronDownIcon size={13} color={palette.inkMuted} />
                    ) : (
                      <ChevronRightIcon size={13} color={palette.inkMuted} />
                    )}
                  </Pressable>
                </View>

                {isExpanded
                  ? projectsToRender.map((proj) => {
                      const agents = (cache?.agentsByProject[proj.projectId] ?? [])
                        .filter((a) => !a.archivedAt)
                        .filter((a) => {
                          if (!normalizedQuery) return true;
                          if (
                            host.name.toLowerCase().includes(normalizedQuery) ||
                            proj.name.toLowerCase().includes(normalizedQuery)
                          ) {
                            return true;
                          }
                          return a.displayName.toLowerCase().includes(normalizedQuery);
                        });

                      return (
                        <View key={proj.projectId} style={styles.projectSubTree}>
                          <View style={styles.projectCaptionRow}>
                            <FolderIcon size={12} color={palette.inkMuted} />
                            <Text
                              numberOfLines={1}
                              maxFontSizeMultiplier={maxMult}
                              style={[styles.projectCaptionText, { color: palette.inkMuted }]}
                            >
                              {proj.name}
                            </Text>
                          </View>

                          {agents.map((agt) => {
                            const targetKey = `host:${host.deviceId}:${proj.projectId}:${agt.agentId}`;
                            const unread = snapshot.unreadCountByTarget[targetKey] ?? 0;
                            const isCurrentAgent =
                              isHostSelected &&
                              cache?.selectedProjectId === proj.projectId &&
                              cache?.selectedAgentId === agt.agentId;
                            const hasApproval =
                              (cache?.pendingApprovalsByAgent[agt.agentId]?.length ?? 0) > 0 ||
                              agt.lifecycleState === 'AWAITING_APPROVAL';

                            return (
                              <Pressable
                                key={agt.agentId}
                                onPress={() => {
                                  triggerSelectionHaptic(snapshot.hapticsEnabled);
                                  void store.selectRemoteAgent(host.deviceId, proj.projectId, agt.agentId);
                                  onCloseDrawerIfCompact();
                                }}
                                style={({ pressed }) => [
                                  styles.agentRow,
                                  {
                                    backgroundColor:
                                      isCurrentAgent || pressed ? palette.elevated : 'transparent'
                                  }
                                ]}
                              >
                                {hasApproval ? (
                                  <View style={[styles.agentStateDot, { backgroundColor: palette.amber }]} />
                                ) : agt.lifecycleState === 'WORKING' ? (
                                  <View style={[styles.agentStateDot, { backgroundColor: palette.emerald }]} />
                                ) : null}
                                <Text
                                  numberOfLines={1}
                                  style={[
                                    styles.agentRowTitle,
                                    {
                                      color: isCurrentAgent ? palette.inkPrimary : palette.inkSecondary,
                                      fontWeight: isCurrentAgent ? '600' : '400'
                                    }
                                  ]}
                                >
                                  {agt.displayName}
                                </Text>
                                <Text
                                  maxFontSizeMultiplier={maxMult}
                                  style={[styles.acpBadgeText, { color: palette.inkMuted }]}
                                >
                                  {formatCompactAcpBadge(agt.engineType)}
                                </Text>
                                {unread > 0 ? (
                                  <View style={[styles.unreadPill, { backgroundColor: '#B45309' }]}>
                                    <Text style={styles.unreadPillText}>{unread}</Text>
                                  </View>
                                ) : null}
                              </Pressable>
                            );
                          })}
                        </View>
                      );
                    })
                  : null}
              </View>
            );
          })}

          {offlineHosts.length > 0 ? (
            <View style={styles.offlineGroup}>
              <Pressable onPress={onToggleOfflineList} style={styles.offlineHeaderRow}>
                <Text
                  maxFontSizeMultiplier={maxMult}
                  style={[styles.offlineHeaderText, { color: palette.inkMuted }]}
                >
                  {t.switchHostOfflineCollapsed(offlineHosts.length)}
                </Text>
                {showOfflineList ? (
                  <ChevronDownIcon size={13} color={palette.inkMuted} />
                ) : (
                  <ChevronRightIcon size={13} color={palette.inkMuted} />
                )}
              </Pressable>

              {showOfflineList
                ? offlineHosts.map((host) => {
                    const isHostSelected = snapshot.selectedNodeId === host.deviceId;
                    return (
                      <Pressable
                        key={host.deviceId}
                        onPress={() => onSelectHost(host)}
                        style={({ pressed }) => [
                          styles.offlineHostRow,
                          {
                            backgroundColor:
                              isHostSelected || pressed ? palette.elevated : 'transparent'
                          }
                        ]}
                      >
                        <View style={[styles.statusDot, { backgroundColor: palette.inkMuted }]} />
                        <PlatformDeviceIcon
                          platform={host.platform}
                          size={15}
                          color={palette.inkMuted}
                        />
                        <Text
                          numberOfLines={1}
                          style={[styles.offlineHostName, { color: palette.inkSecondary }]}
                        >
                          {host.name}
                        </Text>
                      </Pressable>
                    );
                  })
                : null}
            </View>
          ) : null}

          <Pressable
            onPress={() => {
              triggerLightImpactHaptic(snapshot.hapticsEnabled);
              onCloseDrawerIfCompact();
              onOpenConnectHost('qr');
            }}
            accessibilityRole="button"
            style={({ pressed }) => [
              styles.compactAddHostRow,
              { backgroundColor: pressed ? palette.elevated : 'transparent' }
            ]}
          >
            <PlusIcon size={14} color={palette.inkSecondary} />
            <Text
              maxFontSizeMultiplier={maxMult}
              style={[styles.compactAddHostText, { color: palette.inkSecondary }]}
            >
              {t.emptyQuickConnectComputer}
            </Text>
          </Pressable>
        </>
      )}

      <View style={[styles.sectionHairline, { backgroundColor: palette.hairline }]} />
    </View>
  );
}
