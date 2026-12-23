import React, { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Switch, Text, View } from 'react-native';
import { ChevronRightIcon, EngineBrandIcon } from '../../components/MobileIcons';
import { buildMobileAcpEngineItems } from '../../components/model-engine/acp-switcher-model';
import type { MobileStore, MobileStoreSnapshot } from '../../core';
import type { MobileStrings, ResolvedMobileLocale } from '../../i18n/mobile-i18n';
import { STUDIO_METRICS, type StudioPalette } from '../../theme/monochrome-studio';
import { triggerLightImpactHaptic, triggerSelectionHaptic } from '../../utils/native-bridge';
import { SettingsGroupSurface, SettingsHairline, SettingsSectionHeader } from './SettingsShared';

export interface LocalAgentsSettingsGroupProps {
  store: MobileStore;
  snapshot: MobileStoreSnapshot;
  palette: StudioPalette;
  t: MobileStrings;
  locale: ResolvedMobileLocale;
  onSelectAgent?: (agent: { engineType: string; displayName: string }) => void;
}

/** Settings -> Models top group: flat orthogonal host ACP agent rows navigating into `host_agent_detail`. */
export function LocalAgentsSettingsGroup({
  store,
  snapshot,
  palette,
  t,
  locale,
  onSelectAgent
}: LocalAgentsSettingsGroupProps) {
  const [togglingId, setTogglingId] = useState<string | null>(null);

  const primaryHost = useMemo(
    () =>
      snapshot.hostDevices.find((h) => h.deviceId === snapshot.selectedNodeId) ??
      snapshot.hostDevices.find((h) => h.online) ??
      snapshot.hostDevices[0],
    [snapshot.hostDevices, snapshot.selectedNodeId]
  );
  const hostOnline = Boolean(primaryHost && store.isHostReachable(primaryHost.deviceId));
  const cachedHost = primaryHost ? snapshot.hostWorkspaces[primaryHost.deviceId] : undefined;

  useEffect(() => {
    if (!primaryHost || !hostOnline) return;
    store.ensureHostLifecycleEventStream(primaryHost.deviceId);
    void store.listHostAcpAgents(primaryHost.deviceId).catch(() => undefined);
  }, [hostOnline, primaryHost, store]);

  const items = useMemo(
    () =>
      buildMobileAcpEngineItems({
        acpAgents: cachedHost?.acpAgents ?? [],
        hostCapabilities: primaryHost?.engines,
        progressByAgentId: cachedHost?.acpProgressByAgentId,
        hostOnline,
        locale
      }),
    [cachedHost?.acpAgents, cachedHost?.acpProgressByAgentId, hostOnline, locale, primaryHost?.engines]
  );

  const headerTitle = primaryHost
    ? t.localAgentsHostHeader(primaryHost.name)
    : t.settingsLocalAgentsSection;
  const maxMult = STUDIO_METRICS.maxChromeFontMultiplier;

  return (
    <View>
      <SettingsSectionHeader
        title={headerTitle}
        palette={palette}
        rightAccessory={
          primaryHost ? (
            <View style={[styles.hostDot, { backgroundColor: hostOnline ? palette.emerald : palette.amber }]} />
          ) : null
        }
      />
      <SettingsGroupSurface palette={palette}>
        {items.map((agent, index) => {
          const isBusy =
            agent.installState === 'installing' ||
            agent.installState === 'updating' ||
            agent.installState === 'uninstalling';
          const pct =
            typeof agent.installProgress?.percent === 'number'
              ? Math.round(agent.installProgress.percent)
              : undefined;
          const baseSub = isBusy
            ? t.localAgentPhaseLabel(
                agent.installProgress?.operation ?? 'install',
                agent.installProgress?.phase ?? 'installing',
                pct
              )
            : agent.installState === 'not_installed'
              ? agent.installable
                ? t.localAgentNotInstalledSub
                : t.localAgentNotInstalledExternalSub
              : agent.installState === 'installed_managed'
                ? t.localAgentManagedSub(agent.installedVersion, agent.enabled)
                : t.localAgentExternalSub(agent.installedVersion, agent.enabled);

          return (
            <React.Fragment key={agent.engineType}>
              {index > 0 ? <SettingsHairline palette={palette} insetLeft={52} /> : null}
              <Pressable
                onPress={() => {
                  triggerSelectionHaptic(snapshot.hapticsEnabled);
                  onSelectAgent?.({ engineType: agent.engineType, displayName: agent.displayName });
                }}
                style={({ pressed }) => [
                  styles.row,
                  { backgroundColor: pressed ? palette.pressed : 'transparent' }
                ]}
              >
                <View style={styles.iconSlot}>
                  <EngineBrandIcon
                    engineType={agent.engineType}
                    size={20}
                    color={agent.ready ? palette.accentTint : palette.inkSecondary}
                  />
                </View>

                <View style={styles.mainCol}>
                  <Text
                    numberOfLines={1}
                    maxFontSizeMultiplier={maxMult}
                    style={[styles.title, { color: palette.inkPrimary }]}
                  >
                    {agent.displayName}
                  </Text>
                  <Text numberOfLines={1} style={[styles.subtitle, { color: isBusy ? palette.accentTint : palette.inkMuted }]}>
                    {baseSub}
                    {!isBusy && agent.updateAvailable && agent.latestVersion ? (
                      <Text style={{ color: palette.accentTint }}>{` · ${t.localAgentUpdateTag(agent.latestVersion)}`}</Text>
                    ) : null}
                    {!isBusy && agent.authRequired ? (
                      <Text style={{ color: palette.amber }}>{` · ● ${t.localAgentAuthNeededTag}`}</Text>
                    ) : null}
                  </Text>
                </View>

                <View style={styles.rightControls}>
                  {isBusy ? (
                    <ActivityIndicator size="small" color={palette.accentTint} />
                  ) : agent.installState === 'not_installed' ? (
                    agent.installable ? (
                      <Pressable
                        disabled={!hostOnline || !primaryHost}
                        onPress={(e) => {
                          e.stopPropagation?.();
                          if (!primaryHost || !hostOnline) return;
                          triggerLightImpactHaptic(snapshot.hapticsEnabled);
                          void store
                            .installHostAcpAgent(primaryHost.deviceId, {
                              id: agent.id,
                              ...(cachedHost?.acpRegistryMirror
                                ? { registryMirror: cachedHost.acpRegistryMirror }
                                : {}),
                              enableOnComplete: true
                            })
                            .catch(() =>
                              onSelectAgent?.({
                                engineType: agent.engineType,
                                displayName: agent.displayName
                              })
                            );
                        }}
                        style={[
                          styles.installPill,
                          { backgroundColor: hostOnline ? palette.accentSoft : palette.field }
                        ]}
                      >
                        <Text
                          maxFontSizeMultiplier={maxMult}
                          style={[
                            styles.installPillText,
                            { color: hostOnline ? palette.accentTint : palette.inkMuted }
                          ]}
                        >
                          {t.localAgentInstallPill}
                        </Text>
                      </Pressable>
                    ) : (
                      <Text maxFontSizeMultiplier={maxMult} style={[styles.externalTag, { color: palette.inkMuted }]}>
                        {t.localAgentExternalTag}
                      </Text>
                    )
                  ) : (
                    <Switch
                      disabled={!hostOnline || !primaryHost || togglingId === agent.id}
                      value={agent.enabled}
                      onValueChange={(next) => {
                        if (!primaryHost) return;
                        triggerSelectionHaptic(snapshot.hapticsEnabled);
                        setTogglingId(agent.id);
                        void store
                          .toggleHostAcpAgentEnabled(primaryHost.deviceId, {
                            id: agent.id,
                            presetId: agent.presetId,
                            enabled: next,
                            probeNow: next
                          })
                          .catch(() => undefined)
                          .finally(() => setTogglingId((cur) => (cur === agent.id ? null : cur)));
                      }}
                      trackColor={{ false: palette.field, true: palette.accentTint }}
                      thumbColor="#FFFFFF"
                    />
                  )}
                  <ChevronRightIcon size={15} color={palette.inkMuted} />
                </View>
              </Pressable>
            </React.Fragment>
          );
        })}
      </SettingsGroupSurface>
    </View>
  );
}

const styles = StyleSheet.create({
  hostDot: { width: 6, height: 6, borderRadius: 3 },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 56,
    paddingHorizontal: 16,
    paddingVertical: 10,
    gap: 12
  },
  iconSlot: {
    width: 24,
    height: 28,
    alignItems: 'center',
    justifyContent: 'center'
  },
  mainCol: { flex: 1, minWidth: 0, gap: 2 },
  title: { fontSize: 15, fontWeight: '500' },
  subtitle: { fontSize: 12.5, lineHeight: 17 },
  rightControls: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  installPill: {
    minHeight: 28,
    paddingHorizontal: 11,
    borderRadius: STUDIO_METRICS.radiusPill,
    alignItems: 'center',
    justifyContent: 'center'
  },
  installPillText: { fontSize: 12.5, fontWeight: '600' },
  externalTag: { fontSize: 12.5, fontWeight: '500' }
});
