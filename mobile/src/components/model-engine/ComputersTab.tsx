import React from 'react';
import { Pressable, Text, TextInput, View } from 'react-native';
import type { HostNodeSummary, MobileStoreSnapshot } from '../../core';
import type { MobileStrings } from '../../i18n/mobile-i18n';
import { STUDIO_METRICS, type StudioPalette } from '../../theme/monochrome-studio';
import { triggerSelectionHaptic } from '../../utils/native-bridge';
import {
  BoltIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CloseIcon,
  LaptopHostIcon,
  PlatformDeviceIcon,
  PlusIcon,
  SearchIcon
} from '../MobileIcons';
import { modelEngineStyles as styles } from './model-engine-styles';
import { OnlineHostCard } from './OnlineHostCard';

export interface ComputersTabProps {
  snapshot: MobileStoreSnapshot;
  isPocket: boolean;
  palette: StudioPalette;
  t: MobileStrings;
  currentDirectShortModel: string;
  generalChatSubtitle: string;
  filterText: string;
  onlineHosts: HostNodeSummary[];
  offlineHosts: HostNodeSummary[];
  showOfflineRows: boolean;
  openProjectPickerHostId: string | null;
  onChangeFilterText: (text: string) => void;
  onToggleOfflineExpanded: () => void;
  onSelectGeneralChat: () => void;
  onSelectHost: (host: HostNodeSummary) => void;
  onToggleProjectPicker: (hostId: string) => void;
  onSelectProject: (hostId: string, projectId: string) => void;
  onSelectRemoteAgent: (hostId: string, projectId: string, agentId: string) => void;
  onTriggerConnectComputer: () => void;
}

/**
 * Renders the Computers & General Chat unified context switcher tab.
 */
export function ComputersTab({
  snapshot,
  isPocket,
  palette,
  t,
  currentDirectShortModel,
  generalChatSubtitle,
  filterText,
  onlineHosts,
  offlineHosts,
  showOfflineRows,
  openProjectPickerHostId,
  onChangeFilterText,
  onToggleOfflineExpanded,
  onSelectGeneralChat,
  onSelectHost,
  onToggleProjectPicker,
  onSelectProject,
  onSelectRemoteAgent,
  onTriggerConnectComputer
}: ComputersTabProps) {
  return (
    <View style={styles.computersContainer}>
      <Pressable
        onPress={onSelectGeneralChat}
        accessibilityRole="button"
        style={({ pressed }) => [
          styles.generalRow,
          { backgroundColor: isPocket || pressed ? palette.elevated : 'transparent' }
        ]}
      >
        <View style={[styles.leadingIconCircle, { backgroundColor: palette.field }]}>
          <BoltIcon size={16} color={palette.inkPrimary} />
        </View>
        <View style={styles.generalTextCol}>
          <View style={styles.generalTitleRow}>
            <Text
              maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
              style={[styles.generalTitle, { color: palette.inkPrimary }]}
            >
              {t.generalChat}
            </Text>
            <View style={[styles.capabilityTag, { backgroundColor: palette.field }]}>
              <Text
                maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                style={[styles.capabilityTagText, { color: palette.inkSecondary }]}
              >
                {currentDirectShortModel}
              </Text>
            </View>
          </View>
          <Text
            numberOfLines={1}
            style={[styles.generalSubtitle, { color: palette.inkSecondary }]}
          >
            {generalChatSubtitle}
          </Text>
        </View>
        {isPocket ? <CheckIcon size={17} color={palette.emerald} /> : null}
      </Pressable>

      <View style={[styles.hairline, { backgroundColor: palette.hairline }]} />

      <Text
        maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
        style={[styles.vendorHeading, { color: palette.inkMuted }]}
      >
        {t.drawerHostsSection}
      </Text>

      {snapshot.hostDevices.length >= 5 ? (
        <View style={[styles.filterBar, { backgroundColor: palette.field }]}>
          <SearchIcon size={15} color={palette.inkMuted} />
          <TextInput
            value={filterText}
            onChangeText={onChangeFilterText}
            placeholder={t.switchHostFilterPlaceholder}
            placeholderTextColor={palette.inkMuted}
            autoCapitalize="none"
            autoCorrect={false}
            maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
            style={[styles.filterInput, { color: palette.inkPrimary }]}
          />
          {filterText.length > 0 ? (
            <Pressable
              onPress={() => onChangeFilterText('')}
              hitSlop={8}
              accessibilityRole="button"
              style={styles.filterClearBtn}
            >
              <CloseIcon size={14} color={palette.inkMuted} />
            </Pressable>
          ) : null}
        </View>
      ) : null}

      {snapshot.hostDevices.length === 0 ? (
        <Pressable
          onPress={onTriggerConnectComputer}
          accessibilityRole="button"
          style={({ pressed }) => [
            styles.singleConnectRow,
            { backgroundColor: pressed ? palette.field : palette.elevated }
          ]}
        >
          <LaptopHostIcon size={17} color={palette.inkPrimary} />
          <Text
            maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
            style={[styles.singleConnectText, { color: palette.inkPrimary }]}
          >
            {t.emptyQuickConnectComputer}
          </Text>
          <ChevronRightIcon size={15} color={palette.inkMuted} />
        </Pressable>
      ) : (
        <View style={styles.hostsList}>
          {onlineHosts.map((host, idx) => (
            <OnlineHostCard
              key={host.deviceId}
              host={host}
              showDivider={idx > 0}
              cache={snapshot.hostWorkspaces[host.deviceId]}
              isSelectedHost={snapshot.selectedNodeId === host.deviceId}
              pickerOpen={openProjectPickerHostId === host.deviceId}
              palette={palette}
              t={t}
              hapticsEnabled={snapshot.hapticsEnabled}
              onSelectHost={onSelectHost}
              onToggleProjectPicker={onToggleProjectPicker}
              onSelectProject={onSelectProject}
              onSelectRemoteAgent={onSelectRemoteAgent}
            />
          ))}

          {offlineHosts.length > 0 ? (
            <View style={styles.offlineContainer}>
              {onlineHosts.length > 0 ? (
                <View style={[styles.hairline, { backgroundColor: palette.hairline }]} />
              ) : null}

              <Pressable
                onPress={() => {
                  triggerSelectionHaptic(snapshot.hapticsEnabled);
                  onToggleOfflineExpanded();
                }}
                style={styles.offlineToggleRow}
              >
                <Text
                  maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                  style={[styles.offlineToggleText, { color: palette.inkMuted }]}
                >
                  {t.switchHostOfflineCollapsed(offlineHosts.length)}
                </Text>
                {showOfflineRows ? (
                  <ChevronDownIcon size={13} color={palette.inkMuted} />
                ) : (
                  <ChevronRightIcon size={13} color={palette.inkMuted} />
                )}
              </Pressable>

              {showOfflineRows
                ? offlineHosts.map((host) => {
                    const isSelected = snapshot.selectedNodeId === host.deviceId;
                    return (
                      <Pressable
                        key={host.deviceId}
                        onPress={() => onSelectHost(host)}
                        style={({ pressed }) => [
                          styles.hostHeaderRow,
                          {
                            backgroundColor:
                              isSelected || pressed ? palette.elevated : 'transparent',
                            opacity: 0.78
                          }
                        ]}
                      >
                        <View style={[styles.onlineDot, { backgroundColor: palette.inkMuted }]} />
                        <PlatformDeviceIcon
                          platform={host.platform}
                          size={17}
                          color={palette.inkSecondary}
                        />
                        <Text
                          numberOfLines={1}
                          style={[styles.hostNameText, { color: palette.inkSecondary }]}
                        >
                          {host.name}
                        </Text>
                        <Text
                          maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                          style={[styles.offlineStatusLabel, { color: palette.inkMuted }]}
                        >
                          {t.hostOffline}
                        </Text>
                      </Pressable>
                    );
                  })
                : null}
            </View>
          ) : null}

          <View style={[styles.hairline, { backgroundColor: palette.hairline }]} />

          <Pressable
            onPress={onTriggerConnectComputer}
            accessibilityRole="button"
            style={({ pressed }) => [
              styles.configureMoreRow,
              { backgroundColor: pressed ? palette.field : palette.elevated }
            ]}
          >
            <View style={styles.actionRowLeft}>
              <PlusIcon size={15} color={palette.inkPrimary} />
              <Text
                maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                style={[styles.configureMoreText, { color: palette.inkPrimary }]}
              >
                {t.emptyQuickConnectComputer}
              </Text>
            </View>
            <ChevronRightIcon size={15} color={palette.inkMuted} />
          </Pressable>
        </View>
      )}
    </View>
  );
}
