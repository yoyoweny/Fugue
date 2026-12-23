import React, { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, Switch, Text, View } from 'react-native';
import {
  buildMobileAcpEngineItems,
  type MobileAcpEngineItem
} from '../../components/model-engine/acp-switcher-model';
import type { AcpRegistryMirrorId, MobileStore, MobileStoreSnapshot } from '../../core';
import type { MobileStrings, ResolvedMobileLocale } from '../../i18n/mobile-i18n';
import { STUDIO_SPACING, type StudioPalette } from '../../theme/monochrome-studio';
import { triggerLightImpactHaptic, triggerSelectionHaptic } from '../../utils/native-bridge';
import {
  BusyLifecycleView,
  HostAgentHeaderCard,
  MirrorSegmentSelector,
  NotInstalledAgentView,
  sheetStyles as styles,
  UninstallConfirmView
} from './HostAgentSheetViews';
import {
  formatApkMegabytes,
  SettingsGroupSurface,
  SettingsHairline
} from './SettingsShared';

export interface HostAgentDetailScreenProps {
  engineType: string | null;
  store: MobileStore;
  snapshot: MobileStoreSnapshot;
  palette: StudioPalette;
  t: MobileStrings;
  locale: ResolvedMobileLocale;
}

/**
 * In-Settings detail view (`host_agent_detail` route inside `SettingsNavigator`, ZERO nested `<Modal>`s!)
 * for installing, updating, toggling, and uninstalling host ACP agents across iPhone & iPad.
 */
export function HostAgentDetailScreen({
  engineType,
  store,
  snapshot,
  palette,
  t,
  locale
}: HostAgentDetailScreenProps) {
  const primaryHost = useMemo(
    () =>
      snapshot.hostDevices.find((h) => h.deviceId === snapshot.selectedNodeId) ??
      snapshot.hostDevices.find((h) => h.online) ??
      snapshot.hostDevices[0],
    [snapshot.hostDevices, snapshot.selectedNodeId]
  );
  const hostOnline = Boolean(primaryHost && store.isHostReachable(primaryHost.deviceId));
  const cachedHost = primaryHost ? snapshot.hostWorkspaces[primaryHost.deviceId] : undefined;
  const registryMirror: AcpRegistryMirrorId = cachedHost?.acpRegistryMirror ?? 'official';
  const hapticsEnabled = snapshot.hapticsEnabled;

  useEffect(() => {
    if (!primaryHost || !hostOnline) return;
    store.ensureHostLifecycleEventStream(primaryHost.deviceId);
    void store.listHostAcpAgents(primaryHost.deviceId).catch(() => undefined);
  }, [hostOnline, primaryHost, store]);

  const agent: MobileAcpEngineItem | null = useMemo(() => {
    if (!engineType) return null;
    const list = buildMobileAcpEngineItems({
      acpAgents: cachedHost?.acpAgents ?? [],
      hostCapabilities: primaryHost?.engines,
      progressByAgentId: cachedHost?.acpProgressByAgentId,
      hostOnline,
      locale
    });
    return list.find((i) => i.engineType === engineType) ?? null;
  }, [cachedHost?.acpAgents, cachedHost?.acpProgressByAgentId, engineType, hostOnline, locale, primaryHost?.engines]);

  const [confirmingUninstall, setConfirmingUninstall] = useState(false);
  const [purgeOfficialConfig, setPurgeOfficialConfig] = useState(true);
  const [selectedMirror, setSelectedMirror] = useState<AcpRegistryMirrorId>(registryMirror);
  const [busyAction, setBusyAction] = useState(false);
  const [checkingUpdates, setCheckingUpdates] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(null);

  useEffect(() => {
    setConfirmingUninstall(false);
    setPurgeOfficialConfig(true);
    setErrorText(null);
  }, [engineType]);

  useEffect(() => {
    setSelectedMirror(agent?.registryMirror ?? registryMirror);
  }, [agent?.registryMirror, registryMirror]);

  if (!agent) return <View style={{ flex: 1 }} />;

  const hostDeviceId = primaryHost?.deviceId ?? null;
  const hostName = primaryHost?.name ?? t.localAgentExistingTag;
  const isBusy =
    agent.installState === 'installing' ||
    agent.installState === 'updating' ||
    agent.installState === 'uninstalling';
  const canMutate = hostOnline && Boolean(hostDeviceId) && !busyAction;
  const sizeLabel = formatApkMegabytes(agent.managedSizeBytes) ?? undefined;
  const versionTag = agent.installedVersion ? `v${agent.installedVersion}` : null;
  const roleTag =
    agent.installState === 'installed_managed'
      ? t.localAgentManagedTag
      : agent.installState === 'installed_external'
        ? t.localAgentExistingTag
        : null;
  const headerMeta = [versionTag, roleTag, hostName].filter(Boolean).join(' · ');

  const runAction = async (fn: () => Promise<unknown>) => {
    if (!canMutate) return;
    setBusyAction(true);
    setErrorText(null);
    try {
      await fn();
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAction(false);
    }
  };

  return (
    <ScrollView
      style={{ flex: 1 }}
      contentContainerStyle={{ paddingHorizontal: STUDIO_SPACING.xl, paddingTop: STUDIO_SPACING.lg, paddingBottom: 40, gap: 16 }}
      showsVerticalScrollIndicator={false}
    >
      <HostAgentHeaderCard agent={agent} headerMeta={headerMeta} palette={palette} />

      {!hostOnline ? (
        <View style={[styles.offlineStrip, { backgroundColor: palette.amberSoft }]}>
          <Text style={[styles.offlineText, { color: palette.amber }]}>{t.localAgentOfflineBanner}</Text>
        </View>
      ) : null}

      <SettingsGroupSurface palette={palette} style={{ padding: 16 }}>
        {confirmingUninstall ? (
          <UninstallConfirmView
            agentName={agent.displayName}
            sizeLabel={sizeLabel}
            removableConfigPaths={agent.removableConfigPaths}
            purgeOfficialConfig={purgeOfficialConfig}
            canMutate={canMutate}
            hapticsEnabled={hapticsEnabled}
            palette={palette}
            t={t}
            onTogglePurge={setPurgeOfficialConfig}
            onConfirm={() => {
              void runAction(async () => {
                await store.uninstallHostAcpAgent(hostDeviceId!, { id: agent.id, purgeOfficialConfig });
                setConfirmingUninstall(false);
              });
            }}
            onBack={() => setConfirmingUninstall(false)}
          />
        ) : isBusy ? (
          <BusyLifecycleView
            progress={agent.installProgress}
            hostOnline={hostOnline}
            palette={palette}
            t={t}
            onCancel={() => {
              if (hostDeviceId) {
                void store.cancelHostAcpTask(hostDeviceId, { id: agent.id }).catch(() => undefined);
              }
            }}
          />
        ) : agent.installState === 'not_installed' ? (
          <NotInstalledAgentView
            installable={agent.installable}
            selectedMirror={selectedMirror}
            hostOnline={hostOnline}
            canMutate={canMutate}
            hapticsEnabled={hapticsEnabled}
            hostName={hostName}
            palette={palette}
            t={t}
            onSelectMirror={setSelectedMirror}
            onInstall={() => {
              void runAction(() =>
                store.installHostAcpAgent(hostDeviceId!, {
                  id: agent.id,
                  registryMirror: selectedMirror,
                  enableOnComplete: true
                })
              );
            }}
          />
        ) : (
          <View style={styles.sectionCol}>
            <View style={styles.switchRow}>
              <Text style={[styles.switchLabel, { color: palette.inkPrimary }]}>{t.localAgentEnableInFugue}</Text>
              <Switch
                disabled={!canMutate}
                value={agent.enabled}
                onValueChange={(next) => {
                  triggerSelectionHaptic(hapticsEnabled);
                  void runAction(() =>
                    store.toggleHostAcpAgentEnabled(hostDeviceId!, {
                      id: agent.id,
                      presetId: agent.presetId,
                      enabled: next,
                      probeNow: next
                    })
                  );
                }}
                trackColor={{ false: palette.field, true: palette.accentTint }}
                thumbColor="#FFFFFF"
              />
            </View>
            {agent.authRequired ? (
              <Text style={[styles.authHintText, { color: palette.amber }]}>{t.agentGoLoginHint(agent.displayName)}</Text>
            ) : null}
            {agent.installState === 'installed_external' ? (
              <Text style={[styles.noteText, { color: palette.inkMuted }]}>{t.localAgentExternalHonestNote}</Text>
            ) : (
              <>
                {agent.updateAvailable && agent.latestVersion ? (
                  <Pressable
                    disabled={!canMutate}
                    onPress={() => {
                      triggerLightImpactHaptic(hapticsEnabled);
                      void runAction(() =>
                        store.updateHostAcpAgent(hostDeviceId!, { id: agent.id, registryMirror: selectedMirror })
                      );
                    }}
                    style={[styles.primaryBtn, { backgroundColor: canMutate ? palette.accentTint : palette.field }]}
                  >
                    <Text style={[styles.primaryBtnText, { color: canMutate ? '#FFFFFF' : palette.inkMuted }]}>
                      {t.localAgentUpdateToCta(agent.latestVersion)}
                    </Text>
                  </Pressable>
                ) : null}
                <MirrorSegmentSelector
                  selectedMirror={selectedMirror}
                  hostOnline={hostOnline}
                  hapticsEnabled={hapticsEnabled}
                  palette={palette}
                  t={t}
                  onSelect={(m) => {
                    setSelectedMirror(m);
                    if (hostDeviceId && hostOnline) {
                      void store.setHostAcpRegistryMirror(hostDeviceId, { mirror: m }).catch(() => undefined);
                    }
                  }}
                />
                <Pressable
                  disabled={!canMutate || checkingUpdates}
                  onPress={() => {
                    if (!hostDeviceId) return;
                    setCheckingUpdates(true);
                    setErrorText(null);
                    void store
                      .checkHostAcpUpdates(hostDeviceId, { ids: [agent.id], forceRefresh: true })
                      .catch((err) => setErrorText(err instanceof Error ? err.message : String(err)))
                      .finally(() => setCheckingUpdates(false));
                  }}
                  style={[styles.secondaryBtn, { backgroundColor: palette.field }]}
                >
                  {checkingUpdates ? (
                    <ActivityIndicator size="small" color={palette.inkSecondary} />
                  ) : (
                    <Text style={[styles.secondaryBtnText, { color: hostOnline ? palette.inkPrimary : palette.inkMuted }]}>
                      {t.localAgentCheckUpdatesCta}
                    </Text>
                  )}
                </Pressable>
                <SettingsHairline palette={palette} insetLeft={0} />
                <Pressable
                  disabled={!hostOnline}
                  onPress={() => {
                    triggerSelectionHaptic(hapticsEnabled);
                    setConfirmingUninstall(true);
                  }}
                  style={styles.uninstallLinkRow}
                >
                  <Text style={[styles.uninstallLinkText, { color: hostOnline ? palette.rose : palette.inkMuted }]}>
                    {t.localAgentUninstallAction(agent.displayName)}
                  </Text>
                </Pressable>
              </>
            )}
          </View>
        )}

        {errorText ? <Text style={[styles.errorText, { color: palette.rose, marginTop: 10 }]}>{errorText}</Text> : null}
      </SettingsGroupSurface>
    </ScrollView>
  );
}
