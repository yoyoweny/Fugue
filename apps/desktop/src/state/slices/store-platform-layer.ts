import type {
  AcpAgentDescriptor,
  AcpCancelAgentTaskRpcResult,
  AcpCheckAgentUpdatesRpcParams,
  AcpCheckAgentUpdatesRpcResult,
  AcpConfigureAgentRpcParams,
  AcpInstallAgentRpcParams,
  AcpInstallAgentRpcResult,
  AcpListAgentsRpcParams,
  AcpProbeAgentsRpcParams,
  AcpRegistryMirrorId,
  AcpUninstallAgentRpcParams,
  AcpUninstallAgentRpcResult,
  AcpUpdateAgentRpcParams,
  AcpUpdateAgentRpcResult,
  AgentInstanceSummary,
  BridgeConfigureRpcParams,
  BridgeStatusSummary,
  ChatImageAttachment,
  CloudCompleteOAuthRpcParams,
  CloudConnectionStatus,
  CloudCreatePairTokenRpcResult,
  CloudProxyRemoteRpcParams,
  CloudProxyRemoteRpcResult,
  CloudRequestEmailCodeRpcParams,
  CloudRequestEmailCodeRpcResult,
  CloudSetHostRelayRpcParams,
  CloudStartOAuthRpcParams,
  CloudStartOAuthRpcResult,
  CloudSyncNowRpcResult,
  CloudUnlockSyncRpcResult,
  CloudVerifyEmailRpcParams,
  DiagnosticsExportBundleRpcResult,
  KbGetEmbeddingConfigRpcResult,
  KbIngestFileRpcResult,
  KbUpdateEmbeddingConfigRpcParams,
  KbUpdateEmbeddingConfigRpcResult,
  KnowledgeCollection,
  KnowledgeDocumentMeta,
  McpServerConfigItem,
  McpTestServerRpcParams,
  McpTestServerRpcResult,
  McpUpsertServerRpcParams,
  MemoryUpdateRpcParams,
  MemoryUpdateRpcResult,
  ModelUpdateConfigRpcParams,
  PermissionsUpdatePolicyRpcParams,
  PreferencesUpdateRpcParams,
  ProviderFamily,
  ProviderFetchModelsRpcResult,
  ProviderModelConfigItem,
  SessionExtractFileAttachmentRpcParams,
  SessionExtractFileAttachmentRpcResult,
  SessionSearchHit,
  SessionSearchMessagesRpcParams,
  SkillDetail,
  SkillsDeleteRpcResult,
  SkillsImportExternalRpcParams,
  SkillsImportExternalRpcResult,
  SkillsListRpcResult,
  SkillsUpsertRpcParams,
  SkillSummary,
  SwarmSessionSnapshot
} from '@fugue/protocol';
import type {
  CreateKbCollectionInput,
  IngestKbDocumentInput,
  IngestKbFileInput
} from '../../components/KnowledgeManagerView';
import type { UpdaterClient } from '../../services/updater-client';
import type {
  LocalePreference,
  SendShortcutPreference,
  ThemePreference
} from '../helpers/preferences-storage';
import type { PersistedUnsentAttachments } from '../snapshot/types';
import type { ComposerChipState } from '../../components/chat/composer/composer-chips-types';
import type {
  ChatTurnMessage,
  KnowledgeDocumentExcerpt,
  WorkbenchTabId
} from '../workbench-types';
import * as acpLifecycleOps from './acp-lifecycle-ops';
import * as acpScanOps from './acp-scan-ops';
import * as acpSlice from './acp-slice';
import * as cloudSlice from './cloud-sync-slice';
import * as providersSlice from './providers-slice';
import * as settingsSlice from './settings-updates-slice';
import { WorkbenchStoreWorkspaceLayer } from './store-workspace-layer';
import * as swarmSlice from './swarm-slice';
import type {
  AcpPresetHealthView,
  AcpScanSummary,
  ActiveMainView,
  AgentContextProjectionStatus,
  RemoteExecutionTarget,
  UpdateCheckSource
} from './types';
import * as uiSlice from './ui-overlays-slice';

export class WorkbenchStorePlatformLayer extends WorkbenchStoreWorkspaceLayer {
  listEnabledModels(): ProviderModelConfigItem[] {
    return providersSlice.listEnabledModels(this.ctx);
  }
  hasAnyActiveModel(): boolean {
    return providersSlice.hasAnyActiveModel(this.ctx);
  }
  updatePermissionPolicy(patch: PermissionsUpdatePolicyRpcParams): Promise<void> {
    return providersSlice.updatePermissionPolicy(this.ctx, patch);
  }
  updateGeneralPreferences(patch: PreferencesUpdateRpcParams): Promise<void> {
    return providersSlice.updateGeneralPreferences(this.ctx, patch);
  }
  exportRedactedDiagnosticsBundle(note?: string): Promise<DiagnosticsExportBundleRpcResult> {
    return providersSlice.exportRedactedDiagnosticsBundle(this.ctx, note);
  }
  upsertMcpServer(server: McpUpsertServerRpcParams): Promise<McpServerConfigItem> {
    return providersSlice.upsertMcpServer(this.ctx, server);
  }
  removeMcpServer(id: string): Promise<void> {
    return providersSlice.removeMcpServer(this.ctx, id);
  }
  testMcpServer(idOrParams: string | McpTestServerRpcParams): Promise<McpTestServerRpcResult> {
    return providersSlice.testMcpServer(this.ctx, idOrParams);
  }
  loadSkills(projectId?: string): Promise<SkillsListRpcResult | null> {
    return providersSlice.loadSkills(this.ctx, projectId);
  }
  getSkill(id: string, projectId?: string): Promise<SkillDetail | null> {
    return providersSlice.getSkill(this.ctx, id, projectId);
  }
  upsertSkill(params: SkillsUpsertRpcParams): Promise<SkillDetail | null> {
    return providersSlice.upsertSkill(this.ctx, params);
  }
  toggleSkill(id: string, enabled: boolean, projectId?: string): Promise<SkillSummary | null> {
    return providersSlice.toggleSkill(this.ctx, id, enabled, projectId);
  }
  deleteSkill(id: string, projectId?: string): Promise<SkillsDeleteRpcResult> {
    return providersSlice.deleteSkill(this.ctx, id, projectId);
  }
  importExternalSkills(
    params?: SkillsImportExternalRpcParams
  ): Promise<SkillsImportExternalRpcResult | null> {
    return providersSlice.importExternalSkills(this.ctx, params);
  }
  updateMemory(params: MemoryUpdateRpcParams): Promise<MemoryUpdateRpcResult | null> {
    return providersSlice.updateMemory(this.ctx, params);
  }
  fetchProviderModels(
    provider: ProviderFamily,
    apiKey?: string,
    baseUrl?: string,
    providerId?: string
  ): Promise<ProviderFetchModelsRpcResult> {
    return providersSlice.fetchProviderModels(this.ctx, provider, apiKey, baseUrl, providerId);
  }
  updateModelConfig(params: ModelUpdateConfigRpcParams): Promise<void> {
    return providersSlice.updateModelConfig(this.ctx, params);
  }
  removeModelConfig(modelId: string): Promise<void> {
    return providersSlice.removeModelConfig(this.ctx, modelId);
  }
  updateModelSweetSpot(modelId: string, requestedLimit: number): Promise<void> {
    return providersSlice.updateModelSweetSpot(this.ctx, modelId, requestedLimit);
  }
  setProviderCredential(
    provider: ProviderFamily,
    apiKey: string,
    baseUrl?: string,
    providerId?: string
  ): Promise<void> {
    return providersSlice.setProviderCredential(this.ctx, provider, apiKey, baseUrl, providerId);
  }
  updateProviderBaseUrl(
    provider: ProviderFamily,
    baseUrl: string | undefined,
    providerId?: string
  ): Promise<void> {
    return providersSlice.updateProviderBaseUrl(this.ctx, provider, baseUrl, providerId);
  }
  clearProviderCredential(provider: ProviderFamily, providerId?: string): Promise<void> {
    return providersSlice.clearProviderCredential(this.ctx, provider, providerId);
  }
  refreshRuntimeSettings(): Promise<void> {
    return providersSlice.refreshRuntimeSettings(this.ctx);
  }
  createKbCollection(input: CreateKbCollectionInput): Promise<KnowledgeCollection> {
    return providersSlice.createKbCollection(this.ctx, input);
  }
  ingestKbDocument(input: IngestKbDocumentInput): Promise<KnowledgeDocumentMeta> {
    return providersSlice.ingestKbDocument(this.ctx, input);
  }
  ingestKbFile(input: IngestKbFileInput): Promise<KbIngestFileRpcResult> {
    return providersSlice.ingestKbFile(this.ctx, input);
  }
  refreshKbEmbeddingConfig(): Promise<KbGetEmbeddingConfigRpcResult> {
    return providersSlice.refreshKbEmbeddingConfig(this.ctx);
  }
  updateKbEmbeddingConfig(
    params: KbUpdateEmbeddingConfigRpcParams
  ): Promise<KbUpdateEmbeddingConfigRpcResult> {
    return providersSlice.updateKbEmbeddingConfig(this.ctx, params);
  }
  deleteKbDocument(docId: string): Promise<void> {
    return providersSlice.deleteKbDocument(this.ctx, docId);
  }
  loadCitationExcerpt(
    docId: string,
    startLine: number,
    endLine: number
  ): Promise<KnowledgeDocumentExcerpt | undefined> {
    return providersSlice.loadCitationExcerpt(this.ctx, docId, startLine, endLine);
  }

  configureBridge(params: BridgeConfigureRpcParams): Promise<BridgeStatusSummary> {
    return acpSlice.configureBridge(this.ctx, params);
  }
  refreshAcpAgents(params?: AcpListAgentsRpcParams): Promise<AcpAgentDescriptor[]> {
    return acpSlice.refreshAcpAgents(this.ctx, params);
  }
  scanLocalAcpAgents(params?: AcpProbeAgentsRpcParams): Promise<AcpScanSummary> {
    return acpScanOps.scanLocalAcpAgents(this.ctx, params);
  }
  configureAcpAgent(params: AcpConfigureAgentRpcParams): Promise<AcpAgentDescriptor> {
    return acpSlice.configureAcpAgent(this.ctx, params);
  }
  removeCustomAcpAgent(id: string): Promise<boolean> {
    return acpSlice.removeCustomAcpAgent(this.ctx, id);
  }
  getAcpAgentHealth(idOrEngineType: string): AcpPresetHealthView | undefined {
    return acpSlice.getAcpAgentHealth(this.ctx, idOrEngineType);
  }
  installAcpAgent(params: AcpInstallAgentRpcParams): Promise<AcpInstallAgentRpcResult> {
    return acpLifecycleOps.installAcpAgent(this.ctx, params);
  }
  updateAcpAgent(params: AcpUpdateAgentRpcParams): Promise<AcpUpdateAgentRpcResult> {
    return acpLifecycleOps.updateAcpAgent(this.ctx, params);
  }
  uninstallAcpAgent(params: AcpUninstallAgentRpcParams): Promise<AcpUninstallAgentRpcResult> {
    return acpLifecycleOps.uninstallAcpAgent(this.ctx, params);
  }
  cancelAcpAgentTask(id: string): Promise<AcpCancelAgentTaskRpcResult> {
    return acpLifecycleOps.cancelAcpAgentTask(this.ctx, id);
  }
  checkAcpAgentUpdates(
    params?: AcpCheckAgentUpdatesRpcParams
  ): Promise<AcpCheckAgentUpdatesRpcResult> {
    return acpLifecycleOps.checkAcpAgentUpdates(this.ctx, params);
  }
  setAcpRegistryMirror(mirror: AcpRegistryMirrorId): Promise<AcpRegistryMirrorId> {
    return acpLifecycleOps.setAcpRegistryMirror(this.ctx, mirror);
  }

  toggleSwarmMode(agentId?: string, enabled?: boolean): void {
    swarmSlice.toggleSwarmMode(this.ctx, agentId, enabled);
  }
  refreshSwarmSession(agentId?: string): Promise<SwarmSessionSnapshot | null> {
    return swarmSlice.refreshSwarmSession(this.ctx, agentId);
  }
  stopSwarm(agentId?: string): Promise<void> {
    return swarmSlice.stopSwarm(this.ctx, agentId);
  }
  loadSwarmWorkerMessages(workerAgentId: string, projectId?: string): Promise<ChatTurnMessage[]> {
    return swarmSlice.loadSwarmWorkerMessages(this.ctx, workerAgentId, projectId);
  }
  postHumanBoardMessage(groupId: string, content: string, mentions: string[]): Promise<void> {
    return swarmSlice.postHumanBoardMessage(this.ctx, groupId, content, mentions);
  }

  setRemoteExecutionTarget(composerKey: string, target: RemoteExecutionTarget | null): void {
    cloudSlice.setRemoteExecutionTarget(this.ctx, composerKey, target);
  }
  refreshCloudStatus(): Promise<CloudConnectionStatus> {
    return cloudSlice.refreshCloudStatus(this.ctx);
  }
  requestCloudEmailCode(
    params: CloudRequestEmailCodeRpcParams
  ): Promise<CloudRequestEmailCodeRpcResult> {
    return cloudSlice.requestCloudEmailCode(this.ctx, params);
  }
  verifyCloudEmail(params: CloudVerifyEmailRpcParams): Promise<CloudConnectionStatus> {
    return cloudSlice.verifyCloudEmail(this.ctx, params);
  }
  startCloudOAuth(params: CloudStartOAuthRpcParams): Promise<CloudStartOAuthRpcResult> {
    return cloudSlice.startCloudOAuth(this.ctx, params);
  }
  completeCloudOAuth(params: CloudCompleteOAuthRpcParams): Promise<CloudConnectionStatus> {
    return cloudSlice.completeCloudOAuth(this.ctx, params);
  }
  logoutCloud(): Promise<CloudConnectionStatus> {
    return cloudSlice.logoutCloud(this.ctx);
  }
  deleteCloudAccount(): Promise<CloudConnectionStatus> {
    return cloudSlice.deleteCloudAccount(this.ctx);
  }
  unlockCloudSync(passphrase: string): Promise<CloudUnlockSyncRpcResult> {
    return cloudSlice.unlockCloudSync(this.ctx, passphrase);
  }
  syncCloudNow(): Promise<CloudSyncNowRpcResult> {
    return cloudSlice.syncCloudNow(this.ctx);
  }
  setCloudHostRelay(params: CloudSetHostRelayRpcParams): Promise<CloudConnectionStatus> {
    return cloudSlice.setCloudHostRelay(this.ctx, params);
  }
  revokeCloudDevice(targetDeviceId: string): Promise<CloudConnectionStatus> {
    return cloudSlice.revokeCloudDevice(this.ctx, targetDeviceId);
  }
  createCloudPairToken(): Promise<CloudCreatePairTokenRpcResult> {
    return cloudSlice.createCloudPairToken(this.ctx);
  }
  proxyRemoteRpc(params: CloudProxyRemoteRpcParams): Promise<CloudProxyRemoteRpcResult> {
    return cloudSlice.proxyRemoteRpc(this.ctx, params);
  }

  setUpdaterClient(client: UpdaterClient): void {
    settingsSlice.setUpdaterClient(this.ctx, client);
  }
  setAutoDownloadUpdates(enabled: boolean): void {
    settingsSlice.setAutoDownloadUpdates(this.ctx, enabled);
  }
  dismissUpdateNotice(): void {
    settingsSlice.dismissUpdateNotice(this.ctx);
  }
  resetUpdateStateForChannelSwitch(nextChannel?: 'stable' | 'beta'): void {
    settingsSlice.resetUpdateStateForChannelSwitch(this.ctx, nextChannel);
  }
  setStatusBanner(banner: string | undefined): void {
    settingsSlice.setStatusBanner(this.ctx, banner);
  }
  checkForUpdate(options?: { silent?: boolean; source?: UpdateCheckSource; force?: boolean }): Promise<void> {
    return settingsSlice.checkForUpdate(this.ctx, options);
  }
  downloadUpdate(options?: { silent?: boolean }): Promise<void> {
    return settingsSlice.downloadUpdate(this.ctx, options);
  }
  installAndRestartUpdate(): Promise<void> {
    return settingsSlice.installAndRestartUpdate(this.ctx);
  }
  checkForUpdateIfStale(minIntervalMs?: number): Promise<void> {
    return settingsSlice.checkForUpdateIfStale(this.ctx, minIntervalMs);
  }
  setThemePreference(pref: ThemePreference): void {
    settingsSlice.setThemePreference(this.ctx, pref);
  }
  setLocalePreference(pref: LocalePreference): void {
    settingsSlice.setLocalePreference(this.ctx, pref);
  }
  setSendShortcut(pref: SendShortcutPreference): void {
    settingsSlice.setSendShortcut(this.ctx, pref);
  }
  flushWorkspaceSnapshot(): boolean {
    return settingsSlice.flushWorkspaceSnapshot(this.ctx);
  }

  isAgentPinned(agentId: string): boolean {
    return uiSlice.isAgentPinned(this.ctx, agentId);
  }
  togglePinAgent(agentId: string): boolean {
    return uiSlice.togglePinAgent(this.ctx, agentId);
  }
  getStandaloneChats(): AgentInstanceSummary[] {
    return uiSlice.getStandaloneChats(this.ctx);
  }
  getProjectAgents(projectId: string): AgentInstanceSummary[] {
    return uiSlice.getProjectAgents(this.ctx, projectId);
  }
  setActiveTab(tab: WorkbenchTabId): void {
    uiSlice.setActiveTab(this.ctx, tab);
  }
  setActiveMainView(view: ActiveMainView): void {
    uiSlice.setActiveMainView(this.ctx, view);
  }
  setSidebarOpen(open: boolean): void {
    uiSlice.setSidebarOpen(this.ctx, open);
  }
  toggleSidebar(): void {
    uiSlice.toggleSidebar(this.ctx);
  }
  toggleProjectCollapsed(projectId: string): void {
    uiSlice.toggleProjectCollapsed(this.ctx, projectId);
  }
  togglePinProject(projectId: string): boolean {
    return uiSlice.togglePinProject(this.ctx, projectId);
  }
  markAgentUnread(agentId: string): void {
    uiSlice.markAgentUnread(this.ctx, agentId);
  }
  markAgentRead(agentId: string): void {
    uiSlice.markAgentRead(this.ctx, agentId);
  }
  toggleAgentUnread(agentId: string): boolean {
    return uiSlice.toggleAgentUnread(this.ctx, agentId);
  }
  insertIntoComposer(
    agentId: string,
    text: string,
    mode: 'append' | 'replace' = 'append',
    images?: readonly ChatImageAttachment[]
  ): void {
    uiSlice.insertIntoComposer(this.ctx, agentId, text, mode, images);
  }
  setComposerDraft(key: string, text: string): void {
    uiSlice.setComposerDraft(this.ctx, key, text);
  }
  clearPendingComposerInsert(): void {
    uiSlice.clearPendingComposerInsert(this.ctx);
  }
  setComposerAttachments(composerKey: string, next: PersistedUnsentAttachments): void {
    uiSlice.setComposerAttachments(this.ctx, composerKey, next);
  }
  setComposerChips(composerKey: string, next: ComposerChipState | null): void {
    uiSlice.setComposerChips(this.ctx, composerKey, next);
  }
  setAgentScrollTop(agentId: string, scrollTop: number): void {
    uiSlice.setAgentScrollTop(this.ctx, agentId, scrollTop);
  }
  restorePreviousDraft(agentId: string): void {
    uiSlice.restorePreviousDraft(this.ctx, agentId);
  }
  dismissPreviousDraft(agentId: string): void {
    uiSlice.dismissPreviousDraft(this.ctx, agentId);
  }
  selectInspectorTurn(turnId: string): void {
    uiSlice.selectInspectorTurn(this.ctx, turnId);
  }
  getAgentContextProjectionStatus(agentId?: string): AgentContextProjectionStatus | null {
    return uiSlice.getAgentContextProjectionStatus(this.ctx, agentId);
  }
  openCitation(docId: string, startLine: number, endLine: number): void {
    uiSlice.openCitation(this.ctx, docId, startLine, endLine);
  }
  closeCitation(): void {
    uiSlice.closeCitation(this.ctx);
  }
  searchSessionMessages(params: SessionSearchMessagesRpcParams): Promise<SessionSearchHit[]> {
    return uiSlice.searchSessionMessages(this.ctx, params);
  }
  extractFileAttachment(
    params: SessionExtractFileAttachmentRpcParams
  ): Promise<SessionExtractFileAttachmentRpcResult | null> {
    return uiSlice.extractFileAttachment(this.ctx, params);
  }
}
