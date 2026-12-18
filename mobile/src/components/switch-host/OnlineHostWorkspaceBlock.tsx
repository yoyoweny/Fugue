import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import {
  formatEngineBadgeLabel,
  type AgentEngineType,
  type HostNodeSummary,
  type MobileStoreSnapshot
} from '../../core';
import type { MobileStrings } from '../../i18n/mobile-i18n';
import {
  STUDIO_METRICS,
  STUDIO_SPACING,
  type StudioPalette
} from '../../theme/monochrome-studio';
import {
  CheckIcon,
  ChevronDownIcon,
  FolderIcon,
  PlatformDeviceIcon
} from '../MobileIcons';

function formatCompactAcpLabel(engineType: AgentEngineType): string {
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

export interface OnlineHostWorkspaceBlockProps {
  host: HostNodeSummary;
  index: number;
  isSelectedHost: boolean;
  pickerOpen: boolean;
  cache: MobileStoreSnapshot['hostWorkspaces'][string] | undefined;
  palette: StudioPalette;
  t: MobileStrings;
  onSelectHost: (host: HostNodeSummary) => void;
  onToggleProjectPicker: (hostId: string) => void;
  onSelectProject: (hostId: string, projectId: string) => void;
  onSelectSession: (hostId: string, projectId: string, agentId: string) => void;
}

export function OnlineHostWorkspaceBlock({
  host,
  index,
  isSelectedHost,
  pickerOpen,
  cache,
  palette,
  t,
  onSelectHost,
  onToggleProjectPicker,
  onSelectProject,
  onSelectSession
}: OnlineHostWorkspaceBlockProps) {
  const projects = cache?.projects ?? [];
  const activeProject =
    projects.find((p) => p.projectId === cache?.selectedProjectId) ?? projects[0];
  const recentAgents = activeProject
    ? (cache?.agentsByProject[activeProject.projectId] ?? [])
        .filter((a) => !a.archivedAt)
        .slice(0, 3)
    : [];

  return (
    <View style={styles.hostSectionBlock}>
      {index > 0 ? (
        <View style={[styles.hostDivider, { backgroundColor: palette.hairline }]} />
      ) : null}

      <Pressable
        onPress={() => onSelectHost(host)}
        style={({ pressed }) => [
          styles.hostHeaderRow,
          {
            backgroundColor:
              (isSelectedHost && !cache?.selectedAgentId) || pressed
                ? palette.elevated
                : 'transparent'
          }
        ]}
      >
        <View style={[styles.onlineDot, { backgroundColor: palette.emerald }]} />
        <PlatformDeviceIcon
          platform={host.platform}
          size={18}
          color={palette.inkPrimary}
        />
        <Text
          numberOfLines={1}
          maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
          style={[styles.hostNameText, { color: palette.inkPrimary }]}
        >
          {host.name}
        </Text>

        <View style={[styles.transportBadge, { backgroundColor: palette.field }]}>
          <Text
            maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
            style={[styles.transportBadgeText, { color: palette.inkSecondary }]}
          >
            {t.switchHostTransportCloud}
          </Text>
        </View>

        {host.activeRunCount > 0 ? (
          <Text
            maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
            style={[styles.activeRunLabel, { color: palette.emerald }]}
          >
            {t.runningTasks(host.activeRunCount)}
          </Text>
        ) : null}

        {isSelectedHost ? <CheckIcon size={17} color={palette.emerald} /> : null}
      </Pressable>

      {activeProject ? (
        <View style={styles.projectGroup}>
          <Pressable
            onPress={() => {
              if (projects.length > 1) {
                onToggleProjectPicker(host.deviceId);
              } else {
                onSelectProject(host.deviceId, activeProject.projectId);
              }
            }}
            style={({ pressed }) => [
              styles.projectSwitchRow,
              { backgroundColor: pressed ? palette.elevated : 'transparent' }
            ]}
          >
            <FolderIcon size={14} color={palette.inkSecondary} />
            <Text
              numberOfLines={1}
              maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
              style={[styles.projectRowLabel, { color: palette.inkSecondary }]}
            >
              {t.switchHostProjectRow(activeProject.name)}
            </Text>
            {projects.length > 1 ? (
              <ChevronDownIcon size={12} color={palette.inkMuted} />
            ) : null}
          </Pressable>

          {pickerOpen && projects.length > 1 ? (
            <View style={styles.projectOptionsList}>
              {projects.map((proj) => {
                const isActiveProj = proj.projectId === activeProject.projectId;
                return (
                  <Pressable
                    key={proj.projectId}
                    onPress={() => onSelectProject(host.deviceId, proj.projectId)}
                    style={({ pressed }) => [
                      styles.projectOptionItem,
                      {
                        backgroundColor:
                          isActiveProj || pressed
                            ? palette.elevated
                            : 'transparent'
                      }
                    ]}
                  >
                    <Text
                      numberOfLines={1}
                      style={[
                        styles.projectOptionName,
                        {
                          color: isActiveProj
                            ? palette.inkPrimary
                            : palette.inkSecondary
                        }
                      ]}
                    >
                      {proj.name}
                    </Text>
                    {isActiveProj ? (
                      <CheckIcon size={14} color={palette.emerald} />
                    ) : null}
                  </Pressable>
                );
              })}
            </View>
          ) : null}
        </View>
      ) : null}

      {activeProject && recentAgents.length > 0 ? (
        <View style={styles.recentSessionsList}>
          {recentAgents.map((agt) => {
            const isCurrentSession =
              isSelectedHost && cache?.selectedAgentId === agt.agentId;
            const hasPendingApproval =
              (cache?.pendingApprovalsByAgent[agt.agentId]?.length ?? 0) > 0 ||
              agt.lifecycleState === 'AWAITING_APPROVAL';

            return (
              <Pressable
                key={agt.agentId}
                onPress={() =>
                  onSelectSession(
                    host.deviceId,
                    activeProject.projectId,
                    agt.agentId
                  )
                }
                style={({ pressed }) => [
                  styles.recentSessionRow,
                  {
                    backgroundColor:
                      isCurrentSession || pressed
                        ? palette.elevated
                        : 'transparent'
                  }
                ]}
              >
                {hasPendingApproval ? (
                  <View
                    style={[
                      styles.sessionAlertDot,
                      { backgroundColor: palette.amber }
                    ]}
                  />
                ) : agt.lifecycleState === 'WORKING' ? (
                  <View
                    style={[
                      styles.sessionAlertDot,
                      { backgroundColor: palette.emerald }
                    ]}
                  />
                ) : null}
                <Text
                  numberOfLines={1}
                  style={[
                    styles.recentSessionTitle,
                    {
                      color: isCurrentSession
                        ? palette.inkPrimary
                        : palette.inkSecondary,
                      fontWeight: isCurrentSession ? '600' : '400'
                    }
                  ]}
                >
                  {agt.displayName}
                </Text>
                <Text
                  maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                  style={[styles.acpShortBadge, { color: palette.inkMuted }]}
                >
                  {formatCompactAcpLabel(agt.engineType)}
                </Text>
              </Pressable>
            );
          })}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  hostSectionBlock: { gap: 2 },
  hostDivider: {
    height: STUDIO_METRICS.hairlineWidth,
    marginVertical: STUDIO_SPACING.sm,
    marginHorizontal: STUDIO_SPACING.md
  },
  hostHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 48,
    paddingHorizontal: STUDIO_SPACING.lg,
    borderRadius: STUDIO_METRICS.radiusSm,
    gap: STUDIO_SPACING.md
  },
  onlineDot: { width: 6, height: 6, borderRadius: 3 },
  hostNameText: { flex: 1, fontSize: 14.5, fontWeight: '600' },
  transportBadge: {
    paddingHorizontal: STUDIO_SPACING.md,
    paddingVertical: 2,
    borderRadius: STUDIO_METRICS.radiusPill
  },
  transportBadgeText: {
    fontSize: 11,
    fontWeight: '500',
    fontVariant: ['tabular-nums']
  },
  activeRunLabel: {
    fontSize: 11.5,
    fontWeight: '600',
    fontVariant: ['tabular-nums']
  },
  projectGroup: { paddingLeft: STUDIO_SPACING.xxl },
  projectSwitchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: STUDIO_METRICS.platformTouchTarget,
    paddingHorizontal: STUDIO_SPACING.lg,
    borderRadius: STUDIO_METRICS.radiusSm,
    gap: STUDIO_SPACING.sm
  },
  projectRowLabel: { fontSize: 12.5, fontWeight: '500', flex: 1 },
  projectOptionsList: { paddingLeft: STUDIO_SPACING.lg, gap: 2 },
  projectOptionItem: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    minHeight: STUDIO_METRICS.platformTouchTarget,
    paddingHorizontal: STUDIO_SPACING.lg,
    borderRadius: STUDIO_METRICS.radiusSm
  },
  projectOptionName: { fontSize: 13, flex: 1 },
  recentSessionsList: { paddingLeft: STUDIO_SPACING.xxxl, gap: 2 },
  recentSessionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: STUDIO_METRICS.platformTouchTarget,
    paddingHorizontal: STUDIO_SPACING.lg,
    borderRadius: STUDIO_METRICS.radiusSm,
    gap: STUDIO_SPACING.md
  },
  sessionAlertDot: { width: 6, height: 6, borderRadius: 3 },
  recentSessionTitle: { flex: 1, fontSize: 13.5 },
  acpShortBadge: { fontSize: 11, fontWeight: '500' }
});
