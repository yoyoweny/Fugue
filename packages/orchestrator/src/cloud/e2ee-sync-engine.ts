import {
  ALL_CLOUD_SYNC_DOMAINS, type CanonicalMessage, type CloudConnectionStatus, type CloudDeltaPullResponse,
  type CloudRelayFrame, type CloudSyncEventRecord, type CloudSyncItemRecord, type CloudSyncNowRpcResult,
  type CloudUnlockSyncRpcParams, type CloudUnlockSyncRpcResult, type EventEnvelope, type ProviderModelConfigItem
} from '@fugue/protocol';
import { OrchestratorValidationError, type LocalWorkspaceOrchestrator } from '../orchestrator.js';
import type { LocalProviderVault } from '../provider-vault.js';
import type { RuntimeSettingsStore } from '../runtime-config.js';
import type { SkillsManager } from '../skills-manager.js';
import { observeLocalStandaloneConversationEvent, type ActiveStandaloneRunEntry } from './delta-event-observer.js';
import { enqueueLocalStateDiffs, type DeltaOutboxBuffers } from './delta-local-diff.js';
import { scrubDeletedOutboxEntries, stageDeletedConversationTombstones } from './delta-outbox-scrub.js';
import { decryptAndApplyDeltaBatch, flushDeltaOutboxBatch } from './delta-transport.js';
import { deriveE2eeKey } from './e2ee-helpers.js';
import type { CloudHttpClient } from './http-client.js';
import { runLegacyDomainSync } from './legacy-domain-sync.js';
import type { CloudStateStore } from './state-store.js';
import {
  CloudHttpStatusError, type CloudKnowledgeClearanceReader, type CloudStateCardAnchorAccess,
  type StandaloneAgentConfigSyncEvent, type UnlockedE2eeState
} from './types.js';

export interface CloudE2eeSyncEngineDeps {
  orchestrator: LocalWorkspaceOrchestrator;
  providerVault: LocalProviderVault;
  runtimeSettings?: RuntimeSettingsStore;
  skillsManager?: SkillsManager;
  anchors?: CloudStateCardAnchorAccess;
  knowledge?: CloudKnowledgeClearanceReader;
  isAgentRunActive?: (agentId: string) => boolean;
  stateStore: CloudStateStore;
  httpClient: CloudHttpClient;
  isClosed: () => boolean;
  getAuthEpoch?: () => number;
  setLastError: (err: string | undefined) => void;
  ensureRelayConnected: () => Promise<void>;
  buildStatusSnapshot: () => Promise<CloudConnectionStatus>;
  onStandaloneSessionSynced?: (agentId: string, messages: CanonicalMessage[]) => void;
  onStandaloneAgentDeleted?: (agentId: string) => Promise<void> | void;
  onStandaloneAgentConfigSynced?: (event: StandaloneAgentConfigSyncEvent) => Promise<void> | void;
  onModelConfigSynced?: (item: ProviderModelConfigItem, deleted: boolean) => Promise<void> | void;
  onProviderCredentialSynced?: (accountId: string, deleted: boolean) => void;
}

export class CloudE2eeSyncEngine {
  private readonly deps: CloudE2eeSyncEngineDeps;
  private syncQueue: Promise<void> = Promise.resolve();
  private unlockedE2ee: UnlockedE2eeState | undefined;
  private unlockedAuthEpoch: number | undefined;
  private unlockedUserId: string | undefined;
  private pendingUnlock = false;
  private deltaEndpointSupported: boolean | undefined;
  private readonly outbox: DeltaOutboxBuffers = { pendingItemOutbox: new Map(), pendingEventOutbox: [], pendingOutboxEventIds: new Set() };
  private readonly activeStandaloneRunText = new Map<string, ActiveStandaloneRunEntry>();
  private readonly rewindEpochs = new Map<string, number>();

  constructor(deps: CloudE2eeSyncEngineDeps) { this.deps = deps; }

  getUnlockedE2ee(): UnlockedE2eeState | undefined { return this.pendingUnlock ? undefined : this.getActiveE2ee(); }
  isUnlocked(): boolean { return !this.pendingUnlock && Boolean(this.getActiveE2ee()); }
  clearUnlockedOnClose(): void { this.unlockedE2ee = undefined; this.unlockedAuthEpoch = undefined; this.unlockedUserId = undefined; this.pendingUnlock = false; this.rewindEpochs.clear(); }
  resetDeltaSupport(): void { this.deltaEndpointSupported = undefined; }
  clearOutboxOnLogin(): void {
    this.outbox.pendingItemOutbox.clear(); this.outbox.pendingEventOutbox.length = 0; this.outbox.pendingOutboxEventIds.clear(); this.rewindEpochs.clear();
  }
  clearOnLogout(): void { this.clearUnlockedOnClose(); this.clearOutboxOnLogin(); }
  getPendingOutboxCount(): number { return this.outbox.pendingItemOutbox.size + this.outbox.pendingEventOutbox.length; }

  private getSessionUserId(): string | undefined {
    const s = this.deps.httpClient.safeGetCloudSession() as { user?: { userId?: string }; userId?: string } | undefined;
    return s?.user?.userId ?? s?.userId;
  }

  private isSessionEpochMatch(expectedEpoch?: number, expectedUserId?: string): boolean {
    if (this.deps.isClosed()) return false;
    if (this.deps.getAuthEpoch && expectedEpoch !== undefined && this.deps.getAuthEpoch() !== expectedEpoch) return false;
    if (expectedUserId !== undefined && this.getSessionUserId() !== expectedUserId) return false;
    return true;
  }

  private getActiveE2ee(): UnlockedE2eeState | undefined {
    return this.isSessionEpochMatch(this.unlockedAuthEpoch, this.unlockedUserId) ? this.unlockedE2ee : undefined;
  }

  private runSerializedSync<T>(task: () => Promise<T>): Promise<T> {
    const next = this.syncQueue.catch(() => undefined).then(task);
    this.syncQueue = next.then(() => undefined, () => undefined);
    return next;
  }

  private async persistDeltaSyncMetadata(): Promise<void> {
    const canPersist = (): boolean =>
      Boolean(this.getActiveE2ee()) &&
      (this.deps.httpClient.safeGetCloudSession ? Boolean(this.deps.httpClient.safeGetCloudSession()) : true);
    if (!canPersist()) return;
    await this.deps.stateStore.persistMetadata((draft) => {
      const activeE2ee = this.getActiveE2ee();
      if (!activeE2ee) return;
      const uid = this.getSessionUserId();
      if (uid) draft.lastAccountUserId = uid;
      draft.kdfSaltBase64 = activeE2ee.kdfSaltBase64;
      draft.keyFingerprint = activeE2ee.keyFingerprint;
      draft.lastSyncedAt = this.deps.stateStore.calibratedNowMs();
    }, { shouldProceed: canPersist });
  }

  private assertNotClosed(): void {
    if (!this.deps.isClosed()) return;
    this.clearUnlockedOnClose();
    throw new OrchestratorValidationError('CLOUD_CLOSED: Cloud sync engine is closed.');
  }

  private assertActiveSync(): void {
    this.assertNotClosed();
    if (!this.isSessionEpochMatch(this.unlockedAuthEpoch, this.unlockedUserId)) {
      this.clearUnlockedOnClose();
      throw new OrchestratorValidationError('CLOUD_AUTH_ABORTED: Cloud session changed or logged out.');
    }
    if (!this.unlockedE2ee) throw new OrchestratorValidationError('E2EE_LOCKED: Cloud sync locked.');
  }

  private clearUnlockedOnPassphraseMismatch(err: unknown): boolean {
    if (!(err instanceof Error) || !err.message.includes('E2EE_PASSPHRASE_MISMATCH')) return false;
    this.clearUnlockedOnClose();
    return true;
  }

  private adoptUnlockedE2ee(state: UnlockedE2eeState): void {
    if (!this.getActiveE2ee()) return;
    this.unlockedE2ee = state;
    this.deps.stateStore.current.kdfSaltBase64 = state.kdfSaltBase64;
    this.deps.stateStore.current.keyFingerprint = state.keyFingerprint;
  }

  private handleBackgroundSyncError(err: unknown, startEpoch?: number): void {
    if (this.deps.isClosed()) return;
    if (this.deps.getAuthEpoch && startEpoch !== undefined && this.deps.getAuthEpoch() !== startEpoch) return;
    const wasMismatch = this.clearUnlockedOnPassphraseMismatch(err);
    if (wasMismatch || this.getActiveE2ee() !== undefined) this.deps.setLastError(err instanceof Error ? err.message : String(err));
  }

  async unlockSync(params: CloudUnlockSyncRpcParams): Promise<CloudUnlockSyncRpcResult> {
    this.assertNotClosed();
    if (!this.deps.httpClient.safeGetCloudSession()) throw new OrchestratorValidationError('CLOUD_UNAUTHENTICATED: Sign in before unlocking E2EE sync.');
    const startAuthEpoch = this.deps.getAuthEpoch?.();
    const startUserId = this.getSessionUserId();
    const assertUnlockSession = (): void => {
      this.assertNotClosed();
      if (!this.deps.httpClient.safeGetCloudSession() || !this.isSessionEpochMatch(startAuthEpoch, startUserId)) {
        throw new OrchestratorValidationError('CLOUD_AUTH_ABORTED: Cloud session changed or logged out during unlock.');
      }
    };
    return this.runSerializedSync(async () => {
      assertUnlockSession();
      const derived = await deriveE2eeKey(params.passphrase, this.deps.stateStore.current.kdfSaltBase64);
      assertUnlockSession();
      this.pendingUnlock = true;
      this.unlockedAuthEpoch = startAuthEpoch;
      this.unlockedUserId = startUserId;
      this.unlockedE2ee = { passphrase: params.passphrase, key: derived.key, kdfSaltBase64: derived.kdfSaltBase64, keyFingerprint: derived.keyFingerprint };
      try {
        const synced = await this.executeSyncNowUnlocked();
        assertUnlockSession();
        this.pendingUnlock = false;
        void this.deps.ensureRelayConnected().catch(() => undefined);
        return synced;
      } catch (err) {
        this.clearUnlockedOnClose();
        throw err;
      }
    });
  }

  async syncNow(): Promise<CloudSyncNowRpcResult> {
    this.assertNotClosed();
    if (!this.deps.httpClient.safeGetCloudSession()) throw new OrchestratorValidationError('CLOUD_UNAUTHENTICATED: Sign in before syncing.');
    if (!this.getActiveE2ee()) throw new OrchestratorValidationError('E2EE_LOCKED: Unlock E2EE sync with your passphrase first.');
    return this.runSerializedSync(() => this.executeSyncNowUnlocked());
  }

  private async executeSyncNowUnlocked(): Promise<CloudSyncNowRpcResult> {
    this.assertNotClosed();
    if (!this.deps.httpClient.safeGetCloudSession()) throw new OrchestratorValidationError('CLOUD_UNAUTHENTICATED: Sign in before syncing.');
    if (!this.getActiveE2ee()) throw new OrchestratorValidationError('E2EE_LOCKED: Unlock E2EE sync with your passphrase first.');
    try {
      await this.deps.httpClient.calibrateClock();
      this.assertActiveSync();
      if (this.deltaEndpointSupported !== false) {
        try {
          return await this.syncNowViaDeltaEngine();
        } catch (err) {
          if (err instanceof CloudHttpStatusError && err.status === 404) this.deltaEndpointSupported = false;
          else throw err;
        }
      }
      return await runLegacyDomainSync({
        isClosed: this.deps.isClosed, stateStore: this.deps.stateStore, httpClient: this.deps.httpClient,
        snapshotCtx: {
          orchestrator: this.deps.orchestrator, providerVault: this.deps.providerVault,
          runtimeSettings: this.deps.runtimeSettings, skillsManager: this.deps.skillsManager,
          knowledge: this.deps.knowledge, activeStandaloneRunText: this.activeStandaloneRunText,
          isAgentRunActive: this.deps.isAgentRunActive, onStandaloneSessionSynced: this.deps.onStandaloneSessionSynced,
          onModelConfigSynced: this.deps.onModelConfigSynced, onProviderCredentialSynced: this.deps.onProviderCredentialSynced
        },
        outbox: this.outbox, getUnlockedE2ee: () => this.getActiveE2ee(),
        setUnlockedE2ee: (state) => this.adoptUnlockedE2ee(state),
        setLastError: this.deps.setLastError,
        buildStatusSnapshot: async () => { this.assertActiveSync(); this.pendingUnlock = false; const st = await this.deps.buildStatusSnapshot(); this.assertActiveSync(); return st; }
      });
    } catch (err) {
      this.clearUnlockedOnPassphraseMismatch(err);
      throw err;
    }
  }

  private buildLocalDiffContext() {
    return {
      orchestrator: this.deps.orchestrator, providerVault: this.deps.providerVault,
      runtimeSettings: this.deps.runtimeSettings, skillsManager: this.deps.skillsManager,
      anchors: this.deps.anchors, knowledge: this.deps.knowledge,
      activeStandaloneRunText: this.activeStandaloneRunText, isAgentRunActive: this.deps.isAgentRunActive,
      stateStore: this.deps.stateStore, outbox: this.outbox, assertActive: () => this.assertActiveSync()
    };
  }

  private async syncNowViaDeltaEngine(): Promise<CloudSyncNowRpcResult> {
    this.assertActiveSync();
    await this.pullAndApplyDeltasInternal();
    this.assertActiveSync();
    await enqueueLocalStateDiffs(this.buildLocalDiffContext());
    this.assertActiveSync();
    await this.flushOutboxInternal();
    this.assertActiveSync();
    await this.pullAndApplyDeltasInternal();
    this.assertActiveSync();
    this.deltaEndpointSupported = true;
    await this.persistDeltaSyncMetadata();
    this.assertActiveSync();
    this.pendingUnlock = false;
    this.deps.setLastError(undefined);
    const status = await this.deps.buildStatusSnapshot();
    this.assertActiveSync();
    return { status, syncedDomains: [...ALL_CLOUD_SYNC_DOMAINS] };
  }

  private async pullAndApplyDeltasInternal(): Promise<void> {
    this.assertActiveSync();
    let safetyPages = 0;
    while (safetyPages < 50) {
      safetyPages += 1;
      const prevSalt = this.deps.stateStore.current.kdfSaltBase64;
      const pullRes = await this.deps.httpClient.requestJson<CloudDeltaPullResponse>({
        path: `/v1/delta/pull?afterSeq=${this.deps.stateStore.current.syncCursorSeq}`, method: 'GET', authenticated: true
      });
      this.assertActiveSync();
      this.deltaEndpointSupported = true;
      const items = Array.isArray(pullRes.items) ? pullRes.items : [];
      const events = Array.isArray(pullRes.events) ? pullRes.events : [];
      const { hasRetryableFailure, hasRetryableProviderFailure } = await this.applyBatch(items, events);
      this.assertActiveSync();
      if (hasRetryableFailure) {
        await this.persistDeltaSyncMetadata().catch(() => undefined);
        const msg = hasRetryableProviderFailure
          ? 'CLOUD_SYNC_RETRYABLE_PROVIDER_WRITE_FAILED: Provider vault could not persist synced credential; sync cursor held for retry.'
          : 'CLOUD_SYNC_RETRYABLE_WRITE_FAILED: Local storage could not persist synced item; sync cursor held for retry.';
        this.deps.setLastError(msg);
        throw new Error(msg);
      }
      const liveMeta = this.deps.stateStore.current;
      let shouldPersist = liveMeta.kdfSaltBase64 !== prevSalt;
      if (typeof pullRes.latestSeq === 'number' && pullRes.latestSeq > liveMeta.syncCursorSeq) { liveMeta.syncCursorSeq = pullRes.latestSeq; shouldPersist = true; }
      if (shouldPersist) { await this.persistDeltaSyncMetadata(); this.assertActiveSync(); }
      if (!pullRes.hasMore || (items.length === 0 && events.length === 0)) break;
    }
  }

  private async applyBatch(items: readonly CloudSyncItemRecord[], events: readonly CloudSyncEventRecord[]): Promise<{ hasRetryableFailure: boolean; hasRetryableProviderFailure: boolean }> {
    return decryptAndApplyDeltaBatch({
      isClosed: this.deps.isClosed,
      getUnlockedE2ee: () => this.getActiveE2ee(),
      setUnlockedE2ee: (state) => this.adoptUnlockedE2ee(state),
      applyItemsCtx: {
        orchestrator: this.deps.orchestrator, providerVault: this.deps.providerVault, runtimeSettings: this.deps.runtimeSettings,
        skillsManager: this.deps.skillsManager, anchors: this.deps.anchors, knowledge: this.deps.knowledge,
        stateStore: this.deps.stateStore, pendingItemOutbox: this.outbox.pendingItemOutbox,
        onStandaloneAgentDeleted: this.deps.onStandaloneAgentDeleted, onStandaloneAgentConfigSynced: this.deps.onStandaloneAgentConfigSynced,
        onModelConfigSynced: this.deps.onModelConfigSynced, onProviderCredentialSynced: this.deps.onProviderCredentialSynced
      },
      applyEventsCtx: {
        orchestrator: this.deps.orchestrator, anchors: this.deps.anchors, stateStore: this.deps.stateStore,
        onStandaloneSessionSynced: this.deps.onStandaloneSessionSynced, onStandaloneAgentDeleted: this.deps.onStandaloneAgentDeleted,
        onStandaloneAgentConfigSynced: this.deps.onStandaloneAgentConfigSynced
      }
    }, items, events);
  }

  private async flushOutboxInternal(): Promise<void> {
    this.assertActiveSync();
    const { ackedDeletedConvIds } = scrubDeletedOutboxEntries({
      orchestrator: this.deps.orchestrator, stateStore: this.deps.stateStore, outbox: this.outbox,
      isAgentRunActive: this.deps.isAgentRunActive, activeStandaloneRunText: this.activeStandaloneRunText, rewindEpochs: this.rewindEpochs
    });
    stageDeletedConversationTombstones(this.deps.stateStore, this.outbox, ackedDeletedConvIds);
    const { sawLwwRejection } = await flushDeltaOutboxBatch({
      isClosed: this.deps.isClosed, stateStore: this.deps.stateStore, httpClient: this.deps.httpClient,
      outbox: this.outbox, getUnlockedE2ee: () => this.getActiveE2ee(),
      markDeltaSupported: () => { this.deltaEndpointSupported = true; }
    });
    this.assertActiveSync();
    if (sawLwwRejection) await this.pullAndApplyDeltasInternal();
  }

  notifyLocalMutation(): void {
    if (!this.getActiveE2ee() || this.pendingUnlock || !this.deps.httpClient.safeGetCloudSession() || this.deltaEndpointSupported === false) return;
    const startEpoch = this.deps.getAuthEpoch?.();
    void this.runSerializedSync(async () => {
      if ((this.deps.getAuthEpoch && this.deps.getAuthEpoch() !== startEpoch) || !this.getActiveE2ee() || this.pendingUnlock || !this.deps.httpClient.safeGetCloudSession() || this.deltaEndpointSupported === false) return;
      await enqueueLocalStateDiffs(this.buildLocalDiffContext());
      if (!this.getActiveE2ee()) return;
      await this.flushOutboxInternal();
      if (!this.getActiveE2ee()) return;
      await this.persistDeltaSyncMetadata();
    }).catch((err) => this.handleBackgroundSyncError(err, startEpoch));
  }

  observeLocalEvent(envelope: EventEnvelope): void {
    observeLocalStandaloneConversationEvent({
      isClosed: this.deps.isClosed,
      getSyncScope: () => {
        if (this.pendingUnlock || !this.getActiveE2ee()) return undefined;
        const userId = this.getSessionUserId();
        return userId ? { authEpoch: this.deps.getAuthEpoch?.() ?? 0, userId } : undefined;
      },
      orchestrator: this.deps.orchestrator, anchors: this.deps.anchors, knowledge: this.deps.knowledge,
      stateStore: this.deps.stateStore, outbox: this.outbox, activeStandaloneRunText: this.activeStandaloneRunText, rewindEpochs: this.rewindEpochs,
      isAgentRunActive: this.deps.isAgentRunActive, flushRealtimeOutboxIfUnlocked: () => this.flushRealtimeOutboxIfUnlocked()
    }, envelope);
  }

  private flushRealtimeOutboxIfUnlocked(): void {
    if (!this.getActiveE2ee() || this.pendingUnlock || !this.deps.httpClient.safeGetCloudSession() || this.deltaEndpointSupported === false) return;
    const startEpoch = this.deps.getAuthEpoch?.();
    void this.runSerializedSync(async () => {
      if ((this.deps.getAuthEpoch && this.deps.getAuthEpoch() !== startEpoch) || !this.getActiveE2ee() || this.pendingUnlock || !this.deps.httpClient.safeGetCloudSession() || this.deltaEndpointSupported === false) return;
      try {
        await this.flushOutboxInternal();
        if (!this.getActiveE2ee()) return;
        await this.persistDeltaSyncMetadata();
      } catch (err) {
        if (err instanceof CloudHttpStatusError && err.status === 404) { this.deltaEndpointSupported = false; return; }
        throw err;
      }
    }).catch((err) => this.handleBackgroundSyncError(err, startEpoch));
  }

  handleIncomingSyncDeltaFrame(frame: Extract<CloudRelayFrame, { type: 'sync.delta' }>): void {
    if (this.deps.isClosed()) return;
    if (typeof frame.serverTimeMs === 'number') this.deps.stateStore.updateClockOffsetFromServerTime(frame.serverTimeMs);
    if (!this.isUnlocked() || !this.getActiveE2ee()) return;
    const startEpoch = this.deps.getAuthEpoch?.();
    void this.runSerializedSync(async () => {
      if ((this.deps.getAuthEpoch && this.deps.getAuthEpoch() !== startEpoch) || !this.isUnlocked() || !this.getActiveE2ee()) return;
      const items = Array.isArray(frame.items) ? frame.items : [];
      const events = Array.isArray(frame.events) ? frame.events : [];
      const allSeqs = [...items.map((i) => i.seq), ...events.map((e) => e.seq)].filter((s): s is number => typeof s === 'number' && Number.isSafeInteger(s));
      const uniqueSeqs = [...new Set(allSeqs)].sort((a, b) => a - b);
      const minSeq = uniqueSeqs[0]; const maxSeq = uniqueSeqs[uniqueSeqs.length - 1];
      const hasInternalGap = uniqueSeqs.some((seq, i) => i > 0 && seq > uniqueSeqs[i - 1]! + 1);
      const startCursor = this.deps.stateStore.current.syncCursorSeq;
      const hasLeadingOrInternalGap = (minSeq !== undefined && minSeq > startCursor + 1) || hasInternalGap;
      const isEmptyHigherSeq = uniqueSeqs.length === 0 && typeof frame.latestSeq === 'number' && frame.latestSeq > startCursor;
      if (hasLeadingOrInternalGap || isEmptyHigherSeq) {
        await this.pullAndApplyDeltasInternal();
        if (!this.getActiveE2ee()) return;
        await this.persistDeltaSyncMetadata();
        return;
      }
      const { hasRetryableFailure, hasRetryableProviderFailure } = await this.applyBatch(items, events);
      if (!this.getActiveE2ee()) return;
      if (hasRetryableFailure) {
        this.deps.setLastError(hasRetryableProviderFailure ? 'CLOUD_SYNC_RETRYABLE_PROVIDER_WRITE_FAILED' : 'CLOUD_SYNC_RETRYABLE_WRITE_FAILED');
        await this.persistDeltaSyncMetadata();
        return;
      }
      const postApplyMeta = this.deps.stateStore.current;
      if (maxSeq !== undefined && typeof frame.latestSeq === 'number' && frame.latestSeq > postApplyMeta.syncCursorSeq && maxSeq < frame.latestSeq) {
        if (maxSeq > postApplyMeta.syncCursorSeq) postApplyMeta.syncCursorSeq = maxSeq;
        await this.persistDeltaSyncMetadata();
        if (!this.getActiveE2ee()) return;
        await this.pullAndApplyDeltasInternal();
      } else if (typeof frame.latestSeq === 'number' && frame.latestSeq > postApplyMeta.syncCursorSeq) {
        postApplyMeta.syncCursorSeq = frame.latestSeq;
      }
      if (!this.getActiveE2ee()) return;
      await this.persistDeltaSyncMetadata();
    }).catch((err) => this.handleBackgroundSyncError(err, startEpoch));
  }
}
