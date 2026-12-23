import type { ProviderModelConfigItem } from '@fugue/protocol';
import { GeneralSettingsPanel } from '../GeneralSettingsPanel';
import { ProvidersSettingsPanel } from '../ProvidersSettingsPanel';
import type { ProviderSelectionId } from '../shared';
import { AdvancedLabsPanel } from './AdvancedLabsPanel';
import { PermissionsAndGrantsPanel } from './PermissionsAndGrantsPanel';
import { SkillsAndKnowledgePanel } from './SkillsAndKnowledgePanel';
import type { CanonicalSettingsSection, SettingsDialogProps } from './types';

export interface SettingsSectionContentProps {
  section: CanonicalSettingsSection;
  resetNonce: number;
  selectedProvider: ProviderSelectionId;
  skillsKbInitialTab: 'skills' | 'knowledge';
  dialogProps: SettingsDialogProps;
  onSelectProvider: (nextId: ProviderSelectionId) => void;
  onEditModel: (model: ProviderModelConfigItem) => void;
  onModelRemoved: (modelId: string) => void;
  onError: (message: string | null) => void;
}

export function SettingsSectionContent({
  section,
  resetNonce,
  selectedProvider,
  skillsKbInitialTab,
  dialogProps,
  onSelectProvider,
  onEditModel,
  onModelRemoved,
  onError
}: SettingsSectionContentProps) {
  if (section === 'general') {
    return (
      <GeneralSettingsPanel
        locale={dialogProps.locale}
        resetNonce={resetNonce}
        themePreference={dialogProps.themePreference}
        localePreference={dialogProps.localePreference}
        sendShortcut={dialogProps.sendShortcut}
        generalPreferences={dialogProps.generalPreferences}
        onChangeTheme={dialogProps.onChangeTheme}
        onChangeLocale={dialogProps.onChangeLocale}
        onChangeSendShortcut={dialogProps.onChangeSendShortcut}
        onUpdateGeneralPreferences={dialogProps.onUpdateGeneralPreferences}
        onExportDiagnosticsBundle={dialogProps.onExportDiagnosticsBundle}
        onError={onError}
      />
    );
  }

  if (section === 'models') {
    return (
      <ProvidersSettingsPanel
        locale={dialogProps.locale}
        resetNonce={resetNonce}
        selectedProvider={selectedProvider}
        onSelectProvider={onSelectProvider}
        credentials={dialogProps.credentials}
        providerAccounts={dialogProps.providerAccounts}
        vaultState={dialogProps.vaultState}
        vaultError={dialogProps.vaultError}
        onRestartDaemon={dialogProps.onRestartDaemon}
        bridges={dialogProps.bridges}
        acpAgents={dialogProps.acpAgents}
        acpHealthById={dialogProps.acpHealthById}
        acpScanning={dialogProps.acpScanning}
        hideInlineScanButton={true}
        onScanLocalAcpAgents={dialogProps.onScanLocalAcpAgents}
        generalPreferences={dialogProps.generalPreferences}
        onUpdateGeneralPreferences={dialogProps.onUpdateGeneralPreferences}
        models={dialogProps.models}
        configuredModels={dialogProps.configuredModels}
        fetchedModelsByProvider={dialogProps.fetchedModelsByProvider}
        fetchedModelsByAccount={dialogProps.fetchedModelsByAccount}
        onSaveCredential={dialogProps.onSaveCredential}
        onUpdateBaseUrl={dialogProps.onUpdateBaseUrl}
        onClearCredential={dialogProps.onClearCredential}
        onFetchProviderModels={dialogProps.onFetchProviderModels}
        onUpdateModelConfig={dialogProps.onUpdateModelConfig}
        onRemoveModel={dialogProps.onRemoveModel}
        onConfigureBridge={dialogProps.onConfigureBridge}
        onConfigureAcpAgent={dialogProps.onConfigureAcpAgent}
        onRemoveCustomAcpAgent={dialogProps.onRemoveCustomAcpAgent}
        onInstallAcpAgent={dialogProps.onInstallAcpAgent}
        onUpdateAcpAgent={dialogProps.onUpdateAcpAgent}
        onUninstallAcpAgent={dialogProps.onUninstallAcpAgent}
        onCancelAcpAgentTask={dialogProps.onCancelAcpAgentTask}
        onCheckAcpAgentUpdates={dialogProps.onCheckAcpAgentUpdates}
        onSetAcpRegistryMirror={dialogProps.onSetAcpRegistryMirror}
        onEditModel={onEditModel}
        onModelRemoved={onModelRemoved}
        onError={onError}
      />
    );
  }

  if (section === 'permissions') {
    return (
      <PermissionsAndGrantsPanel
        locale={dialogProps.locale}
        resetNonce={resetNonce}
        permissionPolicy={dialogProps.permissionPolicy}
        directoryGrants={dialogProps.directoryGrants}
        onUpdatePermissionPolicy={dialogProps.onUpdatePermissionPolicy}
        onRevokeDirectoryGrant={dialogProps.onRevokeDirectoryGrant}
        onError={onError}
      />
    );
  }

  if (section === 'skills-kb') {
    return (
      <SkillsAndKnowledgePanel
        locale={dialogProps.locale}
        resetNonce={resetNonce}
        initialSubTab={skillsKbInitialTab}
        activeProjectId={dialogProps.activeProjectId}
        activeProjectName={dialogProps.activeProjectName}
        skills={dialogProps.skills}
        globalMemory={dialogProps.globalMemory}
        projectMemory={dialogProps.projectMemory}
        globalMemoryPath={dialogProps.globalMemoryPath}
        projectMemoryPath={dialogProps.projectMemoryPath}
        skillsLoading={dialogProps.skillsLoading}
        generalPreferences={dialogProps.generalPreferences}
        onUpdateGeneralPreferences={dialogProps.onUpdateGeneralPreferences}
        collections={dialogProps.collections}
        documents={dialogProps.documents}
        kbEmbeddingConfig={dialogProps.kbEmbeddingConfig}
        kbEmbeddingStatus={dialogProps.kbEmbeddingStatus}
        providerAccounts={dialogProps.providerAccounts ?? dialogProps.credentials}
        onRefreshSkills={dialogProps.onRefreshSkills}
        onGetSkill={dialogProps.onGetSkill}
        onUpsertSkill={dialogProps.onUpsertSkill}
        onToggleSkill={dialogProps.onToggleSkill}
        onDeleteSkill={dialogProps.onDeleteSkill}
        onImportExternalSkills={dialogProps.onImportExternalSkills}
        onUpdateMemory={dialogProps.onUpdateMemory}
        onInspectDocument={dialogProps.onInspectDocument}
        onCreateKbCollection={dialogProps.onCreateKbCollection}
        onIngestKbDocument={dialogProps.onIngestKbDocument}
        onIngestKbFile={dialogProps.onIngestKbFile}
        onUpdateKbEmbeddingConfig={dialogProps.onUpdateKbEmbeddingConfig}
        onDeleteKbDocument={dialogProps.onDeleteKbDocument}
        onError={onError}
      />
    );
  }

  return (
    <AdvancedLabsPanel
      locale={dialogProps.locale}
      resetNonce={resetNonce}
      developerDiagnosticsEnabled={dialogProps.developerDiagnosticsEnabled}
      onToggleDeveloperDiagnostics={dialogProps.onToggleDeveloperDiagnostics}
      labsSwarmEnabled={dialogProps.labsSwarmEnabled}
      onToggleLabsSwarm={dialogProps.onToggleLabsSwarm}
      generalPreferences={dialogProps.generalPreferences}
      onUpdateGeneralPreferences={dialogProps.onUpdateGeneralPreferences}
      mcpServers={dialogProps.mcpServers}
      mcpStatuses={dialogProps.mcpStatuses}
      onUpsertMcpServer={dialogProps.onUpsertMcpServer}
      onRemoveMcpServer={dialogProps.onRemoveMcpServer}
      onTestMcpServer={dialogProps.onTestMcpServer}
      dataDirPath={dialogProps.dataDirPath}
      vaultState={dialogProps.vaultState}
      updateState={dialogProps.updateState}
      updateChannel={dialogProps.updateChannel}
      onRevealDataDir={dialogProps.onRevealDataDir}
      onGetStorageStats={dialogProps.onGetStorageStats}
      onClearSafeCaches={dialogProps.onClearSafeCaches}
      onRestartDaemon={dialogProps.onRestartDaemon}
      onCheckForUpdate={dialogProps.onCheckForUpdate}
      onDownloadUpdate={dialogProps.onDownloadUpdate}
      onInstallUpdate={dialogProps.onInstallUpdate}
      onSetAutoDownloadUpdates={dialogProps.onSetAutoDownloadUpdates}
      onChangeUpdateChannel={dialogProps.onChangeUpdateChannel}
      onError={onError}
    />
  );
}
