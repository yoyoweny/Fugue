import type { DerivedE2eeKeyMaterial } from '@fugue/client-core';
import type {
  AgentCreateRpcParams, AgentInstanceSummary, CloudAuthProvider,
  CloudAuthSession, CloudDeviceSummary, CloudRelayFrame, CloudSyncConversationEventType,
  CloudSyncDomain, CloudSyncItemKind, EventEnvelope, ReasoningEffortLevel,
  SwarmSessionSnapshot, SyncedConversationMetaPayload, UserChoiceRequest, WorkspaceGitDiffRpcResult
} from '@fugue/protocol';
import type * as ProtocolAcp from '@fugue/protocol';
import { BUILTIN_DIRECT_MODELS, DirectProviderClient } from '../core/direct';
import {
  DEFAULT_CLOUD_SERVER_URL, MAX_DIAGNOSTIC_LOG_ENTRIES, MOBILE_APP_VERSION, POCKET_DIRECT_NODE_ID,
  type AndroidReleaseUpdateInfo, type DiagnosticLogCategory, type DiagnosticLogEntry, type DiagnosticLogLevel,
  type DirectVendorSlotId, type HostNodeSummary, type LanHostRecord, type MobileDirectModelSpec, type MobileUiError,
  type MobileUiErrorCode, type PendingToolApproval, type QueuedMobilePrompt, type StandaloneMobileSession,
  type SyncedSkillEntry, type WorkspaceRootState
} from '../core/mobile-types';
import { CloudApiClient, HostRelayClient, LanDirectClient, normalizeCloudServerUrl, type LanEndpointTarget, type MobileFetchLike } from '../core/relay';
import { clearMarkdownAstCaches } from '../utils/markdown-ast';
import { applyAuthSession, checkStoreAndroidAppUpdate, connectStoreRelayWithFreshToken, deleteStoreAccount, loginStoreWithEmail, loginStoreWithOAuth, logoutStore, pairStoreWithDesktopQr, refreshStoreAccountDevices, refreshStoreRelayTokenIfExpiring, revokeStoreAccountDevice } from './auth-slice';
import { clearStoreNonActiveDocumentCache, getStoreDocumentCacheStats, type DocumentStorageStats } from './document-lru';
import { handleStoreEncryptedEventError, handleStoreHostE2eeState, maybeAutoRefreshSelectedCloudHost, resetInFlightRefreshesForDisconnect, runDedupedHostRefresh } from './host-refresh-guard';
import * as AcpLifecycle from './host-acp-lifecycle';
import { buildCombinedHostDevicesList, connectStoreLanHost, createStoreRemoteAgentOnHost, getStoreHostWorkspaceGitDiff, handleStorePresenceUpdate, reconnectStoreLanHost, refreshStoreHostWorkspace, removeStoreLanHost, selectStoreNode, selectStoreRemoteAgent, stopStoreAllSwarmOnHost } from './hosts-slice';
import { switchStoreThreadToHostEngine } from './host-thread-bridge';
import { appendStoreDiagnosticLog, applyStorePreferences, createRedactedDiagnosticEntry, exportStoreDiagnosticsReport, resolveMobileWorkspaceRootState, updateStoreServerUrl } from './preferences-slice';
import { clearStoreDirectCredential, fetchStoreModelsForProvider, setStoreDirectCredential, testStoreProviderConnection, toggleStoreDirectModelEnabled, toggleStoreGlobalSkill, updateStoreGlobalMemory, upsertStoreDirectModel, upsertStoreGlobalSkill } from './providers-slice';
import { classifyMobileErrorCode, createInitialStandaloneSession, generateShortId, selectActiveStandaloneSession, selectActiveTargetKey, selectHostDisplayName, selectIsTargetRunning } from './selectors';
import { ingestStoreRemoteEvent } from './sessions-events';
import {
  forkStoreSessionFromMessage,
  retryStoreAssistantTurnWithEngine,
  selectStoreAssistantMessageVersion,
  type RetryAssistantEngineParams
} from './sessions-turn-actions';
import { consumeStoreRetractedQueueAssets, convertStoreQueuedToSteer, createStoreStandaloneSession, deleteStoreStandaloneSession, enqueueStorePrompt, renameStoreStandaloneSession, respondStoreToToolApproval, respondStoreToUserChoice, retractStoreQueuedPrompt, selectStoreStandaloneSession, sendStorePrompt, sendStoreQueuedPromptNow, setStoreActiveDirectModel, setStoreActiveReasoningEffort, stopStoreActiveRun, tryStoreAutoDequeueForTarget, type RetractedQueueAssets } from './sessions-slice';
import { hydrateMobileStoreFromStorage, persistMobileStoreToStorage, resetMobileLocalCache, ensureStoreConversationLoaded } from './storage-hydration';
import { syncStoreAllDomains, syncStoreSingleDomain } from './sync-legacy';
import { buildStoreConversationMetaPayload, calibrateStoreClockWithServer, enqueueStoreConversationEvent, flushAndPullStoreDeltasBestEffort, getOrDeriveStoreKeyMaterial, ingestStoreSyncDeltaFrame, pullStoreRemoteDeltas, pushStoreOutboxDeltas, recordStoreLocalLwwAndEnqueue, unlockStoreE2eeAndSync } from './sync-outbox-slice';
import { InMemoryMobileDocumentStore, InMemoryMobileStorage, type LwwItemTimestampEntry, type MobileDocumentStore, type MobilePreferencesPatch, type MobileStorageAdapter, type MobileStoreInternals, type MobileStoreOptions, type MobileStoreSnapshot, type PendingOutboxEventIntent, type PendingOutboxItemIntent, type SendPromptOptions, type SendPromptResult, type UnlockCredentialOverride } from './types';

const defaultDocStoreByStorage = new WeakMap<MobileStorageAdapter, MobileDocumentStore>();

function resolveDefaultDocumentStore(storage: MobileStorageAdapter): MobileDocumentStore {
  let existing = defaultDocStoreByStorage.get(storage);
  if (!existing) {
    existing = new InMemoryMobileDocumentStore();
    defaultDocStoreByStorage.set(storage, existing);
  }
  return existing;
}

export class MobileStore implements MobileStoreInternals {
  snapshot: MobileStoreSnapshot;
  readonly defaultServerUrl: string;
  private readonly listeners = new Set<() => void>();
  readonly storage: MobileStorageAdapter;
  readonly documentStore: MobileDocumentStore;
  readonly fetchImpl: MobileFetchLike | undefined;
  readonly cloudApi: CloudApiClient;
  readonly relayClient: HostRelayClient;
  readonly lanClient: LanDirectClient;
  readonly directClient: DirectProviderClient;
  readonly nowFn: () => number;

  e2eePassphrase: string | undefined;
  authEpoch = 0;
  lastAccountUserId: string | undefined = undefined;
  readonly derivedKeyCache = new Map<string, DerivedE2eeKeyMaterial>();
  activeDirectAbortController: AbortController | null = null;
  cloudRelayDevices: CloudDeviceSummary[] = [];
  readonly lanSubscriptions = new Map<string, { close: () => void }>();
  readonly outboxItems = new Map<string, PendingOutboxItemIntent>();
  readonly outboxEvents: PendingOutboxEventIntent[] = [];
  readonly seenSyncEventIds = new Set<string>();
  readonly syncedLocalMessageIds = new Set<string>();
  readonly deletedConversationIds = new Set<string>();
  readonly dirtyConversationIds = new Set<string>();
  readonly conversationVersions = new Map<string, number>();
  persistChain: Promise<void> = Promise.resolve();
  hydrationInFlight: Promise<void> | null = null;
  deltaPushInFlight: Promise<void> | null = null;

  constructor(options?: MobileStoreOptions) {
    this.nowFn = options?.now ?? Date.now;
    const now = this.nowFn();
    const deviceId = options?.deviceId ?? generateShortId('mob');
    const platform = options?.platform ?? 'ios';
    const deviceName = options?.deviceName ?? (platform === 'ios' ? 'Fugue Go iPhone' : 'Fugue Go Android');
    const serverUrl = normalizeCloudServerUrl(options?.serverUrl ?? DEFAULT_CLOUD_SERVER_URL);
    this.defaultServerUrl = serverUrl;
    this.fetchImpl = options?.fetchImpl;
    this.storage = options?.storage ?? new InMemoryMobileStorage();
    this.documentStore = options?.documentStore ?? resolveDefaultDocumentStore(this.storage);
    this.cloudApi = new CloudApiClient({ serverUrl, fetchImpl: options?.fetchImpl });
    this.lanClient = new LanDirectClient({ fetchImpl: options?.fetchImpl, now: this.nowFn });
    this.directClient = new DirectProviderClient({ fetchImpl: options?.fetchImpl });
    const initialSession = { ...createInitialStandaloneSession(now), transcriptLoaded: true, messageCount: 0 };

    this.snapshot = {
      deviceId, deviceName, platform, onboardingDismissed: false,
      themePreference: 'system', themeTint: 'graphite', fontScalePreset: 'normal',
      compactMode: false, localePreference: 'system', hapticsEnabled: true,
      hapticsIntensity: 'medium', voiceEngine: 'auto', voiceLanguage: 'system', voiceTriggerMode: 'hold',
      pushNotifications: { approvals: true, runCompleted: true, swarmAlerts: true },
      anonymousDiagnosticsEnabled: true,
      shareCrossEngineMemory: true, allowPeerAgentCollaboration: true, syncedGeneralPreferences: {}, deletedConversationIds: [],
      serverUrl, authSession: null, relayState: 'disconnected', e2eeUnlocked: false, hostE2eeLockedByDeviceId: {}, syncInFlight: false,
      domainRevisions: {}, clockOffsetMs: 0, syncCursorSeq: 0, pendingOutboxCount: 0, itemTimestamps: {},
      accountDevices: [], selectedNodeId: POCKET_DIRECT_NODE_ID, hostDevices: [], lanHosts: [],
      hostWorkspaces: {}, directCredentials: {}, directModels: [...BUILTIN_DIRECT_MODELS],
      standaloneSessions: [initialSession], activeStandaloneSessionId: initialSession.sessionId,
      activeDirectStreaming: false, remoteGeneratingBySessionId: {}, globalSkills: [],
      globalMemory: '', globalMemoryUpdatedAt: 0, queuedPromptsByTarget: {}, draftsByTargetKey: {},
      unreadCountByTarget: {}, totalUnreadCount: 0, diagnosticLogs: []
    };

    this.relayClient = new HostRelayClient({
      deviceId, deviceName, platform,
      webSocketFactory: options?.webSocketFactory,
      autoReconnect: options?.autoReconnectRelay ?? true,
      encryptOutboundRpc: options?.encryptRelayRpc ?? true,
      getE2eePassphrase: () => (this.snapshot.e2eeUnlocked ? this.e2eePassphrase : undefined),
      getE2eeKdfSalt: () => this.snapshot.kdfSaltBase64,
      resolveE2eeKey: (pass, salt) => this.getOrDeriveKeyMaterial(pass, salt),
      onStateChange: (state, error) => {
        this.updateSnapshot({ relayState: state, relayError: error }, false);
        this.recordLog('relay', state === 'connected' ? 'info' : error ? 'warn' : 'info', `Relay ${state}`, error);
        if (state === 'connected') {
          maybeAutoRefreshSelectedCloudHost(this);
          if (this.snapshot.authSession && this.snapshot.e2eeUnlocked && this.e2eePassphrase) void this.flushAndPullDeltasBestEffort();
        } else if (state === 'disconnected' || state === 'reconnecting') {
          resetInFlightRefreshesForDisconnect(this);
          if (state === 'reconnecting') void refreshStoreRelayTokenIfExpiring(this);
        }
      },
      onPresenceUpdate: (devices) => handleStorePresenceUpdate(this, devices),
      onRemoteEvent: (src, env) => { if (this.snapshot.authSession) this.ingestRemoteEvent(src, env); },
      onHostE2eeState: (src, enabled) => { if (this.snapshot.authSession) handleStoreHostE2eeState(this, src, enabled); },
      onEncryptedEventError: (src, reason, err) => { if (this.snapshot.authSession) handleStoreEncryptedEventError(this, src, reason, err); },
      onServerTimeSample: (ts) => this.applyServerTimeSample(ts),
      onSyncDelta: (frame) => { if (this.snapshot.authSession) void this.ingestSyncDeltaFrame(frame).catch(() => undefined); },
      onSyncUpdated: () => {
        if (this.snapshot.authSession && this.snapshot.e2eeUnlocked && this.e2eePassphrase && !this.snapshot.syncInFlight) {
          void this.flushAndPullDeltasBestEffort();
        }
      }
    });
  }

  getSnapshot = (): MobileStoreSnapshot => this.snapshot;
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  getRelayClient(): HostRelayClient { return this.relayClient; }
  getLanClient(): LanDirectClient { return this.lanClient; }
  getCloudApiClient(): CloudApiClient { return this.cloudApi; }
  computeOutboxCount(): number { return this.outboxItems.size + this.outboxEvents.length; }

  updateSnapshot(patch: Partial<MobileStoreSnapshot>, persist = true): void {
    const unreadMap = patch.unreadCountByTarget ?? this.snapshot.unreadCountByTarget;
    let totalUnread = 0;
    for (const count of Object.values(unreadMap)) totalUnread += Math.max(0, count);
    this.snapshot = {
      ...this.snapshot,
      ...patch,
      pendingOutboxCount: patch.pendingOutboxCount ?? this.computeOutboxCount(),
      totalUnreadCount: totalUnread
    };
    for (const listener of this.listeners) listener();
    if (persist) void this.persistToStorage();
  }

  resolveWorkspaceRootState(): WorkspaceRootState { return resolveMobileWorkspaceRootState(this); }
  dismissOnboarding(dismissed = true): void {
    if (this.snapshot.onboardingDismissed !== dismissed) this.updateSnapshot({ onboardingDismissed: dismissed });
  }
  clearUiError(): void { if (this.snapshot.lastUiError !== undefined || this.snapshot.lastBannerError !== undefined) this.updateSnapshot({ lastUiError: undefined, lastBannerError: undefined }, false); }
  clearBannerError(): void { this.clearUiError(); }

  raiseUiError(code: MobileUiErrorCode, params?: Record<string, string>, targetKey?: string): MobileUiError {
    const uiErr: MobileUiError = {
      code, ...(params ? { params } : {}), ...(targetKey ? { targetKey } : {}), timestamp: this.nowFn()
    };
    this.updateSnapshot({ lastUiError: uiErr, lastBannerError: undefined }, false);
    return uiErr;
  }

  resolveEffectiveLocale(): 'zh-CN' | 'en' {
    const pref = this.snapshot.localePreference;
    if (pref === 'zh-CN' || pref === 'en') return pref;
    try {
      if ((Intl.DateTimeFormat().resolvedOptions().locale ?? '').toLowerCase().startsWith('zh')) return 'zh-CN';
    } catch { /* Ignore */ }
    return 'en';
  }

  resolveHostDisplayName(deviceId: string): string { return selectHostDisplayName(this.snapshot, deviceId); }
  buildHostErrorParams(deviceId: string, extra?: Record<string, string>): Record<string, string> {
    const host = this.resolveHostDisplayName(deviceId);
    return { deviceId, host, deviceName: host, ...(extra ?? {}) };
  }
  classifyErrorCode(err: unknown, fallback: MobileUiErrorCode): MobileUiErrorCode {
    return classifyMobileErrorCode(err, fallback);
  }

  appendDiagnosticLog(entry: { category: DiagnosticLogCategory; level: DiagnosticLogLevel; summary: string; detail?: string }): DiagnosticLogEntry {
    return appendStoreDiagnosticLog(this, entry);
  }
  recordLog(category: DiagnosticLogCategory, level: DiagnosticLogLevel, summary: string, detail?: string): void {
    const cleanEntry = createRedactedDiagnosticEntry(this.nowFn, category, level, summary, detail);
    this.snapshot = { ...this.snapshot, diagnosticLogs: [...this.snapshot.diagnosticLogs, cleanEntry].slice(-MAX_DIAGNOSTIC_LOG_ENTRIES) };
  }
  exportDiagnosticsReport(): string { return exportStoreDiagnosticsReport(this); }
  resetLocalCache(): Promise<void> { return resetMobileLocalCache(this); }
  getStorageCacheStats(): Promise<DocumentStorageStats> { return getStoreDocumentCacheStats(this); }
  async clearLocalDocumentCache(): Promise<{ evictedCount: number; freedBytes: number }> {
    clearMarkdownAstCaches();
    return clearStoreNonActiveDocumentCache(this);
  }
  hydrateFromStorage(): Promise<void> { return hydrateMobileStoreFromStorage(this); }
  persistToStorage(): Promise<void> { return persistMobileStoreToStorage(this); }
  ensureConversationLoaded(conversationId: string): Promise<void> { return ensureStoreConversationLoaded(this, conversationId); }
  markConversationDirty(conversationId: string): void {
    if (!conversationId || this.deletedConversationIds.has(conversationId)) return;
    this.dirtyConversationIds.add(conversationId);
    this.conversationVersions.set(
      conversationId,
      (this.conversationVersions.get(conversationId) ?? 0) + 1
    );
  }

  calibratedNowMs(): number { return Math.round(this.nowFn() + this.snapshot.clockOffsetMs); }
  applyServerTimeSample(serverTimeMs: number, midpointLocalMs?: number): void {
    if (!Number.isFinite(serverTimeMs) || serverTimeMs <= 0) return;
    const nextOffset = Math.round(serverTimeMs - (midpointLocalMs ?? this.nowFn()));
    if (nextOffset !== this.snapshot.clockOffsetMs) this.updateSnapshot({ clockOffsetMs: nextOffset }, false);
  }
  calibrateClockWithServer(): Promise<{ serverTimeMs: number; clockOffsetMs: number; rttMs: number }> {
    return calibrateStoreClockWithServer(this);
  }

  recordLocalLwwAndEnqueue(params: { itemKind: CloudSyncItemKind; itemKey: string; payload: unknown; deleted?: boolean; calibratedTsMs?: number }): LwwItemTimestampEntry {
    return recordStoreLocalLwwAndEnqueue(this, params);
  }
  enqueueConversationEvent(params: { eventId: string; conversationId: string; eventType: CloudSyncConversationEventType; payload: unknown; calibratedTsMs?: number }): void {
    enqueueStoreConversationEvent(this, params);
  }
  buildConversationMetaPayload(session: StandaloneMobileSession, updatedAtMs: number): SyncedConversationMetaPayload {
    return buildStoreConversationMetaPayload(this, session, updatedAtMs);
  }

  setPreferences(patch: MobilePreferencesPatch): void { applyStorePreferences(this, patch); }
  setServerUrl(serverUrl: string): void { updateStoreServerUrl(this, serverUrl); }
  connectRelayWithFreshToken(): Promise<void> { return connectStoreRelayWithFreshToken(this); }

  getActiveTargetKey(): string { return selectActiveTargetKey(this.snapshot); }
  getActiveDraft(): string { return this.snapshot.draftsByTargetKey[this.getActiveTargetKey()] ?? ''; }
  setDraftForActiveTarget(draftText: string): void {
    const key = this.getActiveTargetKey();
    const nextDrafts = { ...this.snapshot.draftsByTargetKey };
    if (draftText.length === 0) delete nextDrafts[key];
    else nextDrafts[key] = draftText;
    this.updateSnapshot({ draftsByTargetKey: nextDrafts });
  }
  restoreDraft(targetKey: string, text: string): void {
    if (text) this.updateSnapshot({ draftsByTargetKey: { ...this.snapshot.draftsByTargetKey, [targetKey]: text } });
  }
  clearUnreadForTargetKey(targetKey: string): Record<string, number> {
    if (!this.snapshot.unreadCountByTarget[targetKey]) return this.snapshot.unreadCountByTarget;
    const next = { ...this.snapshot.unreadCountByTarget };
    delete next[targetKey];
    return next;
  }

  isLanNode(deviceId: string): boolean { return this.snapshot.lanHosts.some((h) => h.deviceId === deviceId); }
  getLanEndpoint(deviceId: string): LanEndpointTarget | null {
    const lan = this.snapshot.lanHosts.find((h) => h.deviceId === deviceId);
    return lan ? { host: lan.host, port: lan.port, token: lan.token } : null;
  }
  buildCombinedHostDevices(cloudDevices: readonly CloudDeviceSummary[], lanHosts: readonly LanHostRecord[]): HostNodeSummary[] {
    return buildCombinedHostDevicesList(this.snapshot.deviceId, cloudDevices, lanHosts);
  }
  closeLanSubscriptionsForDevice(deviceId: string): void {
    for (const [key, sub] of this.lanSubscriptions.entries()) {
      if (key.startsWith(`${deviceId}:`)) { sub.close(); this.lanSubscriptions.delete(key); }
    }
  }
  isHostReachable(deviceId: string): boolean {
    const lan = this.snapshot.lanHosts.find((h) => h.deviceId === deviceId);
    if (lan) return lan.online;
    const hostSummary = this.snapshot.hostDevices.find((d) => d.deviceId === deviceId);
    return this.snapshot.relayState === 'connected' && Boolean(hostSummary?.online);
  }

  connectLanHost(input: { host: string; port: number; token: string; name?: string; deviceId?: string; selectImmediately?: boolean }): Promise<LanHostRecord> {
    return connectStoreLanHost(this, input);
  }
  reconnectLanHost(deviceId: string): Promise<LanHostRecord> { return reconnectStoreLanHost(this, deviceId); }
  removeLanHost(deviceId: string): void { removeStoreLanHost(this, deviceId); }
  listHostAcpAgents(d: string): Promise<ProtocolAcp.AcpAgentDescriptor[]> { return AcpLifecycle.listStoreHostAcpAgents(this, d); }
  ensureHostLifecycleEventStream(d: string): void { AcpLifecycle.ensureStoreHostLifecycleEventStream(this, d); }
  installHostAcpAgent(d: string, p: ProtocolAcp.AcpInstallAgentRpcParams): Promise<ProtocolAcp.AcpInstallAgentRpcResult> { return AcpLifecycle.installStoreHostAcpAgent(this, d, p); }
  updateHostAcpAgent(d: string, p: ProtocolAcp.AcpUpdateAgentRpcParams): Promise<ProtocolAcp.AcpUpdateAgentRpcResult> { return AcpLifecycle.updateStoreHostAcpAgent(this, d, p); }
  uninstallHostAcpAgent(d: string, p: ProtocolAcp.AcpUninstallAgentRpcParams): Promise<ProtocolAcp.AcpUninstallAgentRpcResult> { return AcpLifecycle.uninstallStoreHostAcpAgent(this, d, p); }
  cancelHostAcpTask(d: string, p: ProtocolAcp.AcpCancelAgentTaskRpcParams): Promise<ProtocolAcp.AcpCancelAgentTaskRpcResult> { return AcpLifecycle.cancelStoreHostAcpTask(this, d, p); }
  checkHostAcpUpdates(d: string, p?: ProtocolAcp.AcpCheckAgentUpdatesRpcParams): Promise<ProtocolAcp.AcpCheckAgentUpdatesRpcResult> { return AcpLifecycle.checkStoreHostAcpUpdates(this, d, p); }
  setHostAcpRegistryMirror(d: string, p: ProtocolAcp.AcpSetRegistryMirrorRpcParams): Promise<ProtocolAcp.AcpSetRegistryMirrorRpcResult> { return AcpLifecycle.setStoreHostAcpRegistryMirror(this, d, p); }
  toggleHostAcpAgentEnabled(d: string, p: ProtocolAcp.AcpConfigureAgentRpcParams): Promise<ProtocolAcp.AcpConfigureAgentRpcResult> { return AcpLifecycle.toggleStoreHostAcpAgentEnabled(this, d, p); }
  stopAllSwarmOnHost(deviceId?: string, params?: { projectId?: string; coordinatorAgentId?: string }): Promise<SwarmSessionSnapshot | null> {
    return stopStoreAllSwarmOnHost(this, deviceId, params);
  }
  getHostWorkspaceGitDiff(deviceId?: string, params?: { projectId?: string; agentId?: string }): Promise<WorkspaceGitDiffRpcResult> {
    return getStoreHostWorkspaceGitDiff(this, deviceId, params);
  }
  selectNode(nodeId: string): Promise<void> { return selectStoreNode(this, nodeId); }
  refreshHostWorkspace(deviceId: string, options?: { silent?: boolean }): Promise<void> {
    return runDedupedHostRefresh(this, deviceId, () =>
      refreshStoreHostWorkspace(this, deviceId, (src, env) => this.ingestRemoteEvent(src, env), options)
    );
  }
  selectRemoteAgent(deviceId: string, projectId: string, agentId: string): Promise<void> {
    return selectStoreRemoteAgent(this, deviceId, projectId, agentId, (src, env) => this.ingestRemoteEvent(src, env));
  }
  createRemoteAgentOnHost(deviceId: string, params: AgentCreateRpcParams): Promise<AgentInstanceSummary> { return createStoreRemoteAgentOnHost(this, deviceId, params); }
  switchThreadToHostEngine(params: { deviceId: string; engineType: AgentCreateRpcParams['engineType']; modelId?: string; reasoningEffort?: ReasoningEffortLevel; acpConfigOptions?: Record<string, string>; mode?: 'continue' | 'new'; }): Promise<void> { return switchStoreThreadToHostEngine(this, params); }

  setDirectCredential(slotId: DirectVendorSlotId, apiKey: string, baseUrl?: string): void {
    setStoreDirectCredential(this, slotId, apiKey, baseUrl);
  }
  clearDirectCredential(slotId: DirectVendorSlotId): void { clearStoreDirectCredential(this, slotId); }
  upsertDirectModel(params: { modelId: string; slotId: DirectVendorSlotId; displayName?: string; baseUrl?: string; enabled?: boolean }): MobileDirectModelSpec {
    return upsertStoreDirectModel(this, params);
  }
  toggleDirectModelEnabled(modelId: string, enabled: boolean): void { toggleStoreDirectModelEnabled(this, modelId, enabled); }
  fetchModelsForProvider(slotId: DirectVendorSlotId): Promise<MobileDirectModelSpec[]> { return fetchStoreModelsForProvider(this, slotId); }
  testProviderConnection(slotId: DirectVendorSlotId): Promise<{ ok: boolean; latencyMs: number; modelCount: number }> {
    return testStoreProviderConnection(this, slotId);
  }

  createStandaloneSession(options?: { title?: string; modelId?: string; reasoningEffort?: ReasoningEffortLevel }): StandaloneMobileSession {
    return createStoreStandaloneSession(this, options);
  }
  renameStandaloneSession(sessionId: string, rawTitle: string): void { renameStoreStandaloneSession(this, sessionId, rawTitle); }
  selectStandaloneSession(sessionId: string): void { selectStoreStandaloneSession(this, sessionId); }
  deleteStandaloneSession(sessionId: string): void { deleteStoreStandaloneSession(this, sessionId); }
  getActiveStandaloneSession(): StandaloneMobileSession | undefined { return selectActiveStandaloneSession(this.snapshot); }
  isSessionGeneratingOnOtherDevice(sessionId?: string): boolean {
    return Boolean(this.snapshot.remoteGeneratingBySessionId[sessionId ?? this.snapshot.activeStandaloneSessionId]);
  }
  setActiveDirectModel(modelId: string): void { setStoreActiveDirectModel(this, modelId); }
  setActiveReasoningEffort(effort: ReasoningEffortLevel): void { setStoreActiveReasoningEffort(this, effort); }
  updateStandaloneSession(sessionId: string, updater: (session: StandaloneMobileSession) => StandaloneMobileSession): void {
    let dirtied = false;
    const nextSessions = this.snapshot.standaloneSessions.map((s) => {
      if (s.sessionId !== sessionId) return s;
      const next = updater(s);
      const stayLazy = s.transcriptLoaded === false && next.messages.length === 0;
      if (!stayLazy) dirtied = true;
      return {
        ...next,
        transcriptLoaded: !stayLazy,
        messageCount: stayLazy ? (s.messageCount ?? next.messageCount ?? 0) : next.messages.length
      };
    });
    if (dirtied) this.markConversationDirty(sessionId);
    this.updateSnapshot({ standaloneSessions: nextSessions });
  }

  upsertGlobalSkill(input: { id?: string; slug?: string; name: string; description?: string; enabled?: boolean; content: string }): SyncedSkillEntry {
    return upsertStoreGlobalSkill(this, input);
  }
  toggleGlobalSkill(idOrSlug: string, enabled: boolean): void { toggleStoreGlobalSkill(this, idOrSlug, enabled); }
  updateGlobalMemory(content: string): void { updateStoreGlobalMemory(this, content); }

  isTargetRunning(targetKey?: string): boolean { return selectIsTargetRunning(this, targetKey); }
  getActiveQueuedPrompts(): QueuedMobilePrompt[] { return this.snapshot.queuedPromptsByTarget[this.getActiveTargetKey()] ?? []; }
  enqueuePrompt(rawPrompt: string, options?: SendPromptOptions, targetKey?: string): QueuedMobilePrompt {
    return enqueueStorePrompt(this, rawPrompt, options, targetKey);
  }
  retractQueuedPrompt(queueId: string): QueuedMobilePrompt | null { return retractStoreQueuedPrompt(this, queueId); }
  consumeRetractedQueueAssets(targetKey?: string): RetractedQueueAssets | null {
    return consumeStoreRetractedQueueAssets(this, targetKey ?? this.getActiveTargetKey());
  }
  sendQueuedPromptNow(queueId: string): Promise<SendPromptResult | null> { return sendStoreQueuedPromptNow(this, queueId); }
  convertQueuedToSteer(queueId: string): Promise<SendPromptResult | null> { return convertStoreQueuedToSteer(this, queueId); }
  tryAutoDequeueForTarget(targetKey: string): void { tryStoreAutoDequeueForTarget(this, targetKey); }
  forkSessionFromMessage(messageId: string): StandaloneMobileSession | null {
    return forkStoreSessionFromMessage(this, messageId);
  }
  selectAssistantMessageVersion(messageId: string, versionIndex: number): void {
    selectStoreAssistantMessageVersion(this, messageId, versionIndex);
  }
  retryAssistantTurnWithEngine(params: RetryAssistantEngineParams): Promise<void> {
    return retryStoreAssistantTurnWithEngine(this, params);
  }
  sendPrompt(rawPrompt: string, options?: SendPromptOptions): Promise<SendPromptResult> { return sendStorePrompt(this, rawPrompt, options); }
  stopActiveRun(): void { stopStoreActiveRun(this); }
  respondToToolApproval(params: { deviceId?: string; approval: PendingToolApproval; approved: boolean; rememberForSession?: boolean; feedback?: string }): Promise<void> {
    return respondStoreToToolApproval(this, params);
  }
  respondToUserChoice(params: { deviceId?: string; choice: UserChoiceRequest; selectedOptionIds: string[]; customText?: string; cancelled?: boolean }): Promise<void> {
    return respondStoreToUserChoice(this, params);
  }
  ingestRemoteEvent(sourceDeviceId: string, envelope: EventEnvelope): void { ingestStoreRemoteEvent(this, sourceDeviceId, envelope); }

  setAuthSession(session: CloudAuthSession): void { applyAuthSession(this, session); }
  loginWithEmail(params: { email: string; code?: string; password?: string; displayName?: string; serverUrl?: string }): Promise<CloudAuthSession> {
    return loginStoreWithEmail(this, params);
  }
  loginWithOAuth(params: { provider: Exclude<CloudAuthProvider, 'email'>; code: string; state?: string; idToken?: string; displayName?: string; serverUrl?: string }): Promise<CloudAuthSession> {
    return loginStoreWithOAuth(this, params);
  }
  pairWithDesktopQr(rawQr: string): Promise<CloudAuthSession | null> { return pairStoreWithDesktopQr(this, rawQr); }
  refreshAccountDevices(options?: { silent?: boolean }): Promise<CloudDeviceSummary[]> {
    return refreshStoreAccountDevices(this, options);
  }
  revokeAccountDevice(targetDeviceId: string): Promise<void> { return revokeStoreAccountDevice(this, targetDeviceId); }
  checkAndroidAppUpdate(currentVersion: string = MOBILE_APP_VERSION): Promise<AndroidReleaseUpdateInfo> {
    return checkStoreAndroidAppUpdate(this, currentVersion);
  }
  logout(): Promise<void> { return logoutStore(this); }
  deleteAccount(): Promise<void> { return deleteStoreAccount(this); }

  getOrDeriveKeyMaterial(passphrase: string, kdfSaltBase64?: string): Promise<DerivedE2eeKeyMaterial> {
    return getOrDeriveStoreKeyMaterial(this, passphrase, kdfSaltBase64);
  }
  pushOutboxDeltas(): Promise<void> { return pushStoreOutboxDeltas(this); }
  pullRemoteDeltas(): Promise<{ latestSeq: number; appliedItems: number; appliedEvents: number; canonicalSaltBase64?: string; canonicalFingerprint?: string }> {
    return pullStoreRemoteDeltas(this);
  }
  ingestSyncDeltaFrame(frame: Extract<CloudRelayFrame, { type: 'sync.delta' }>): Promise<void> { return ingestStoreSyncDeltaFrame(this, frame); }
  flushAndPullDeltasBestEffort(): Promise<void> { return flushAndPullStoreDeltasBestEffort(this); }
  unlockE2eeAndSync(passphrase: string): Promise<{ keyFingerprint: string; syncedDomains: CloudSyncDomain[] }> {
    return unlockStoreE2eeAndSync(this, passphrase);
  }
  syncAllDomains(initialSaltBase64?: string, initialFingerprint?: string, unlockOverride?: UnlockCredentialOverride): Promise<CloudSyncDomain[]> {
    return syncStoreAllDomains(this, initialSaltBase64, initialFingerprint, unlockOverride);
  }
  syncDomain(domain: CloudSyncDomain, unlockOverride?: UnlockCredentialOverride): Promise<void> { return syncStoreSingleDomain(this, domain, unlockOverride); }
}
