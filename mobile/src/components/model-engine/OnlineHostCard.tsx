import React from 'react';
import { Pressable, Text, View } from 'react-native';
import type { HostNodeSummary, MobileStoreSnapshot } from '../../core';
import type { MobileStrings } from '../../i18n/mobile-i18n';
import { STUDIO_METRICS, type StudioPalette } from '../../theme/monochrome-studio';
import { triggerSelectionHaptic } from '../../utils/native-bridge';
import {
  CheckIcon,
  ChevronDownIcon,
  FolderIcon,
  PlatformDeviceIcon
} from '../MobileIcons';
import {
  formatCompactAcpLabel,
  modelEngineStyles as styles
} from './model-engine-styles';

export interface OnlineHostCardProps {
  host: HostNodeSummary;
  showDivider: boolean;
  cache: MobileStoreSnapshot['hostWorkspaces'][string] | undefined;
  isSelectedHost: boolean;
  pickerOpen: boolean;
  palette: StudioPalette;
  t: MobileStrings;
  hapticsEnabled: boolean;
  onSelectHost: (host: HostNodeSummary) => void;
  onToggleProjectPicker: (hostId: string) => void;
  onSelectProject: (hostId: string, projectId: string) => void;
  onSelectRemoteAgent: (hostId: string, projectId: string, agentId: string) => void;
}

/**
 * Renders an online desktop host section with inline project picker and up to 3 recent agents.
 */
export function OnlineHostCard({
  host,
  showDivider,
  cache,
  isSelectedHost,
  pickerOpen,
  palette,
  t,
  hapticsEnabled,
  onSelectHost,
  onToggleProjectPicker,
  onSelectProject,
  onSelectRemoteAgent
}: OnlineHostCardProps) {
  const projects = cache?.projects ?? [];
  const activeProject =
    projects.find((p) => p.projectId === cache?.selectedProjectId) ?? projects[0];
  const recentAgents = activeProject
    ? (cache?.agentsByProject[activeProject.projectId] ?? [])
        .filter((a) => !a.archivedAt)
        .slice(0, 3)
    : [];
  const transportText =
    host.transport === 'lan'
      ? t.switchHostTransportLan(host.latencyMs)
      : t.switchHostTransportCloud;

  return (
    <View style={styles.hostSectionBlock}>
      {showDivider ? (
        <View style={[styles.hairline, { backgroundColor: palette.hairline }]} />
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
          size={17}
          color={palette.inkPrimary}
        />
        <Text
          numberOfLines={1}
          maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
          style={[styles.hostNameText, { color: palette.inkPrimary }]}
        >
          {host.name}
        </Text>
        <View style={[styles.capabilityTag, { backgroundColor: palette.field }]}>
          <Text
            maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
            style={[styles.capabilityTagText, { color: palette.inkSecondary }]}
          >
            {transportText}
          </Text>
        </View>
        {isSelectedHost ? <CheckIcon size={17} color={palette.emerald} /> : null}
      </Pressable>

      {activeProject ? (
        <View style={styles.projectGroup}>
          <Pressable
            onPress={() => {
              triggerSelectionHaptic(hapticsEnabled);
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
                          isActiveProj || pressed ? palette.elevated : 'transparent'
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
                onPress={() => {
                  triggerSelectionHaptic(hapticsEnabled);
                  onSelectRemoteAgent(host.deviceId, activeProject.projectId, agt.agentId);
                }}
                style={({ pressed }) => [
                  styles.recentSessionRow,
                  {
                    backgroundColor:
                      isCurrentSession || pressed ? palette.elevated : 'transparent'
                  }
                ]}
              >
                {hasPendingApproval ? (
                  <View style={[styles.onlineDot, { backgroundColor: palette.amber }]} />
                ) : agt.lifecycleState === 'WORKING' ? (
                  <View style={[styles.onlineDot, { backgroundColor: palette.emerald }]} />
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
