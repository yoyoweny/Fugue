import { Suspense, lazy, useCallback, useState } from 'react';
import type { ProjectWorkspace, UpdateChannel } from '@fugue/protocol';
import type { SettingsSection } from '../components/SettingsDialog';
import type { EffectiveLocale } from '../i18n';
import { revealDataDir } from '../services/updater-client';
import { ownRecordGet } from '../state/helpers/preferences-storage';
import {
  useWorkbenchSelector,
  type LocalePreference,
  type WorkbenchState,
  type WorkbenchStore
} from '../state/workbench-store';
import { shallowEqualObject } from './selectors';

const SettingsDialog = lazy(() =>
  import('../components/SettingsDialog').then((mod) => ({ default: mod.SettingsDialog }))
);

export interface SettingsDialogHostProps {
  store: WorkbenchStore;
  open: boolean;
  macOverlay: boolean;
  initialSection: SettingsSection;
  initialProviderId: string | null;
  notice: string | null;
  locale: EffectiveLocale;
  activeProject: ProjectWorkspace | undefined;
  dataDirPath: string | null;
  updateChannel: UpdateChannel;
  developerDiagnosticsEnabled: boolean;
  onToggleDeveloperDiagnostics: (enabled: boolean) => void;
  labsSwarmEnabled: boolean;
  onToggleLabsSwarm: (enabled: boolean) => void;
  activeDirectoryGrants: string[];
  onRevokeDirectoryGrant: (dirPath: string) => void;
  onChangeUpdateChannel: (channel: UpdateChannel) => Promise<void>;
  onChangeLocale: (pref: LocalePreference) => void;
  onRestartDaemon: () => Promise<void>;
  onInspectDocument: (docId: string) => void;
  onClose: () => void;
}

export function SettingsDialogHost({
  store,
  open,
  macOverlay,
  initialSection,
  initialProviderId,
  notice,
  locale,
  activeProject,
  dataDirPath,
  updateChannel,
  developerDiagnosticsEnabled,
  onToggleDeveloperDiagnostics,
  labsSwarmEnabled,
  onToggleLabsSwarm,
  activeDirectoryGrants,
  onRevokeDirectoryGrant,
  onChangeUpdateChannel,
  onChangeLocale,
  onRestartDaemon,
  onInspectDocument,
  onClose
}: SettingsDialogHostProps) {
  const [skillsLoading, setSkillsLoading] = useState(false);
  const handleCheckAcpAgentUpdates = useCallback(
    () => store.checkAcpAgentUpdates(),
    [store]
  );

  const s = useWorkbenchSelector(
    store,
    (state: WorkbenchState) => ({
      themePreference: state.themePreference,
      localePreference: state.localePreference,
      sendShortcut: state.sendShortcut,
      permissionPolicy: state.permissionPolicy,
      generalPreferences: state.generalPreferences,
      mcpServers: state.mcpServers,
      mcpStatuses: state.mcpStatuses,
      updateState: state.updateState,
      skills: state.skills,
      globalMemory: state.globalMemory,
      globalMemoryPath: state.globalMemoryPath,
      projectMemory: activeProject
        ? ownRecordGet(state.projectMemoryByProjectId, activeProject.projectId)
        : undefined,
      projectMemoryPath: activeProject
        ? ownRecordGet(state.projectMemoryPathByProjectId, activeProject.projectId)
        : undefined,
      providerCredentials: state.providerCredentials,
      providerAccounts: state.providerAccounts,
      vaultState: state.vaultState,
      vaultError: state.vaultError,
      bridgeStatuses: state.bridgeStatuses,
      acpAgents: state.acpAgents,
      acpHealthById: state.acpHealthById,
      acpScanning: state.acpScanning,
      models: state.models,
      configuredModels: state.configuredModels,
      fetchedModelsByProvider: state.fetchedModelsByProvider,
      fetchedModelsByAccount: state.fetchedModelsByAccount,
      kbCollections: state.kbCollections,
      kbDocuments: state.kbDocuments,
      kbEmbeddingConfig: state.kbEmbeddingConfig,
      kbEmbeddingStatus: state.kbEmbeddingStatus
    }),
    shallowEqualObject
  );

  if (!open) {
    return null;
  }

  return (
    <Suspense fallback={null}>
      <SettingsDialog
        open={open}
        macOverlay={macOverlay}
        initialSection={initialSection}
        initialProviderId={initialProviderId}
        notice={notice}
        locale={locale}
        themePreference={s.themePreference}
        localePreference={s.localePreference}
        sendShortcut={s.sendShortcut}
        permissionPolicy={s.permissionPolicy}
        generalPreferences={s.generalPreferences}
        mcpServers={s.mcpServers}
        mcpStatuses={s.mcpStatuses}
        dataDirPath={dataDirPath}
        updateState={s.updateState}
        updateChannel={updateChannel}
        onChangeUpdateChannel={onChangeUpdateChannel}
        activeProjectId={activeProject?.projectId}
        activeProjectName={activeProject?.name}
        skills={s.skills}
        globalMemory={s.globalMemory}
        projectMemory={activeProject ? (s.projectMemory ?? '') : undefined}
        globalMemoryPath={s.globalMemoryPath}
        projectMemoryPath={s.projectMemoryPath}
        skillsLoading={skillsLoading}
        onRefreshSkills={async (projectId) => {
          setSkillsLoading(true);
          try {
            return (await store.loadSkills(projectId ?? activeProject?.projectId)) ?? undefined;
          } finally {
            setSkillsLoading(false);
          }
        }}
        onGetSkill={(id, projectId) => store.getSkill(id, projectId ?? activeProject?.projectId)}
        onUpsertSkill={async (params) => (await store.upsertSkill(params)) ?? undefined}
        onToggleSkill={async (params) => {
          await store.toggleSkill(
            params.id,
            params.enabled,
            params.projectId ?? activeProject?.projectId
          );
        }}
        onDeleteSkill={async (params) => {
          await store.deleteSkill(params.id, params.projectId ?? activeProject?.projectId);
        }}
        onImportExternalSkills={async (params) =>
          (await store.importExternalSkills(params)) ?? undefined
        }
        onUpdateMemory={async (params) => (await store.updateMemory(params)) ?? undefined}
        credentials={s.providerCredentials}
        providerAccounts={s.providerAccounts}
        vaultState={s.vaultState}
        vaultError={s.vaultError}
        onRestartDaemon={onRestartDaemon}
        bridges={s.bridgeStatuses}
        acpAgents={s.acpAgents}
        acpHealthById={s.acpHealthById}
        acpScanning={s.acpScanning}
        onScanLocalAcpAgents={async () => {
          await store.scanLocalAcpAgents({ persistAutoProbe: false });
        }}
        developerDiagnosticsEnabled={developerDiagnosticsEnabled}
        onToggleDeveloperDiagnostics={onToggleDeveloperDiagnostics}
        labsSwarmEnabled={labsSwarmEnabled}
        onToggleLabsSwarm={onToggleLabsSwarm}
        directoryGrants={activeDirectoryGrants}
        onRevokeDirectoryGrant={onRevokeDirectoryGrant}
        models={s.models}
        configuredModels={s.configuredModels}
        fetchedModelsByProvider={s.fetchedModelsByProvider}
        fetchedModelsByAccount={s.fetchedModelsByAccount}
        collections={s.kbCollections}
        documents={s.kbDocuments}
        kbEmbeddingConfig={s.kbEmbeddingConfig}
        kbEmbeddingStatus={s.kbEmbeddingStatus}
        onClose={onClose}
        onChangeTheme={(pref) => store.setThemePreference(pref)}
        onChangeLocale={onChangeLocale}
        onChangeSendShortcut={(pref) => store.setSendShortcut(pref)}
        onUpdatePermissionPolicy={(patch) => store.updatePermissionPolicy(patch)}
        onUpdateGeneralPreferences={(patch) => store.updateGeneralPreferences(patch)}
        onExportDiagnosticsBundle={() => store.exportRedactedDiagnosticsBundle()}
        onUpsertMcpServer={async (server) => {
          await store.upsertMcpServer(server);
        }}
        onRemoveMcpServer={(id) => store.removeMcpServer(id)}
        onTestMcpServer={async (id) => {
          await store.testMcpServer(id);
        }}
        onRevealDataDir={() => revealDataDir()}
        onGetStorageStats={() => store.getSystemStorageStats()}
        onClearSafeCaches={() => store.clearSystemSafeCaches()}
        onCheckForUpdate={() => store.checkForUpdate({ silent: false, source: 'settings' })}
        onDownloadUpdate={() => store.downloadUpdate({ silent: false })}
        onInstallUpdate={() => store.installAndRestartUpdate()}
        onSetAutoDownloadUpdates={(enabled) => store.setAutoDownloadUpdates(enabled)}
        onSaveCredential={(provider, apiKey, baseUrl, providerId) =>
          store.setProviderCredential(provider, apiKey, baseUrl, providerId)
        }
        onUpdateBaseUrl={(provider, baseUrl, providerId) =>
          store.updateProviderBaseUrl(provider, baseUrl, providerId)
        }
        onClearCredential={(provider, providerId) =>
          store.clearProviderCredential(provider, providerId)
        }
        onFetchProviderModels={(provider, apiKey, baseUrl, providerId) =>
          store.fetchProviderModels(provider, apiKey, baseUrl, providerId)
        }
        onUpdateModelConfig={(params) => store.updateModelConfig(params)}
        onRemoveModel={(modelId) => store.removeModelConfig(modelId)}
        onConfigureBridge={(params) => store.configureBridge(params)}
        onConfigureAcpAgent={(params) => store.configureAcpAgent(params)}
        onRemoveCustomAcpAgent={(id) => store.removeCustomAcpAgent(id)}
        onInstallAcpAgent={(params) => store.installAcpAgent(params)}
        onUpdateAcpAgent={(params) => store.updateAcpAgent(params)}
        onUninstallAcpAgent={(params) => store.uninstallAcpAgent(params)}
        onCancelAcpAgentTask={(id) => store.cancelAcpAgentTask(id)}
        onCheckAcpAgentUpdates={handleCheckAcpAgentUpdates}
        onSetAcpRegistryMirror={(mirror) => store.setAcpRegistryMirror(mirror)}
        onInspectDocument={onInspectDocument}
        onCreateKbCollection={async (input) => {
          await store.createKbCollection(input);
        }}
        onIngestKbDocument={async (input) => {
          await store.ingestKbDocument(input);
        }}
        onIngestKbFile={(input) => store.ingestKbFile(input)}
        onUpdateKbEmbeddingConfig={(params) => store.updateKbEmbeddingConfig(params)}
        onDeleteKbDocument={(docId) => store.deleteKbDocument(docId)}
      />
    </Suspense>
  );
}
