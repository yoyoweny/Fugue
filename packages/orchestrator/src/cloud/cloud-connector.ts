import path from 'node:path';
import type {
  CloudAuthProvider, CloudCompleteOAuthRpcParams, CloudCompleteOAuthRpcResult, CloudConnectionStatus,
  CloudCreatePairTokenRpcResult, CloudDeleteAccountRpcResult, CloudDeviceSummary, CloudGetStatusRpcResult, CloudLanPairingInfo,
  CloudLogoutRpcResult, CloudProxyRemoteRpcParams, CloudProxyRemoteRpcResult, CloudRequestEmailCodeRpcParams,
  CloudRequestEmailCodeRpcResult, CloudRevokeDeviceRpcParams, CloudRevokeDeviceRpcResult,
  CloudSetHostRelayRpcParams, CloudSetHostRelayRpcResult, CloudStartOAuthRpcParams, CloudStartOAuthRpcResult,
  CloudSyncNowRpcResult, CloudUnlockSyncRpcParams, CloudUnlockSyncRpcResult,
  CloudVerifyEmailRpcParams, CloudVerifyEmailRpcResult, EventEnvelope
} from '@fugue/protocol';
import { CloudAuthClient } from './auth-client.js';
import { CloudE2eeSyncEngine } from './e2ee-sync-engine.js';
import { CloudHttpClient } from './http-client.js';
import { CloudRelayTunnel } from './relay-tunnel.js';
import { CloudStateStore } from './state-store.js';
import {
  DEFAULT_OAUTH_PROVIDERS, detectHostPlatform, normalizeServerUrl,
  resolveDefaultCloudServerUrl, type CloudConnectorOptions, type RelayWebSocketLike
} from './types.js';

/**
 * Local daemon Cloud Lock-Free Delta Sync, Zero-Knowledge E2EE & Host-Node Relay Connector (`v0.8.0`).
 */
export class CloudConnector {
  private readonly appVersion: string;
  private readonly getDeviceEnginesFn?: CloudConnectorOptions['getDeviceEngines'];
  private readonly getActiveRunCountFn?: () => number;
  private getLanPairingInfoFn?: (deviceName: string) => CloudLanPairingInfo | undefined;
  private dispatchLocalRpcFn?: (
    method: string,
    params: Record<string, unknown>
  ) => Promise<unknown>;

  private readonly stateStore: CloudStateStore;
  private readonly httpClient: CloudHttpClient;
  private readonly syncEngine: CloudE2eeSyncEngine;
  private readonly relayTunnel: CloudRelayTunnel;
  private readonly authClient: CloudAuthClient;

  private readonly availableOAuthProviders: CloudAuthProvider[] = [...DEFAULT_OAUTH_PROVIDERS];
  private remoteDevices: CloudDeviceSummary[] = [];
  private lastError?: string;
  private closed = false;
  private authEpoch = 0;
  private runCountHelloTimer?: ReturnType<typeof setTimeout>;
  private readonly unsubscribeOrchestratorEvents: () => void;

  constructor(options: CloudConnectorOptions) {
    const defaultUrl = normalizeServerUrl(
      options.defaultServerUrl,
      resolveDefaultCloudServerUrl()
    );
    const filePath = path.resolve(options.dataDir, 'cloud-state.json');
    const nowFn = options.now ?? Date.now;
    const fetchImpl = options.fetchImpl ?? ((input, init) => fetch(input, init));
    const webSocketFactory =
      options.webSocketFactory ??
      ((url, headers) => {
        const GlobalWs = (
          globalThis as unknown as {
            WebSocket?: new (
              u: string,
              opts?: { headers?: Record<string, string> }
            ) => RelayWebSocketLike;
          }
        ).WebSocket;
        if (!GlobalWs) {
          throw new Error('Global WebSocket runtime is unavailable in this Node.js process.');
        }
        return Object.keys(headers).length > 0 ? new GlobalWs(url, { headers }) : new GlobalWs(url);
      });

    this.appVersion = options.appVersion ?? '0.10.0';
    this.getDeviceEnginesFn = options.getDeviceEngines;
    this.getActiveRunCountFn = options.getActiveRunCount;
    this.getLanPairingInfoFn = options.getLanPairingInfo;
    this.dispatchLocalRpcFn = options.dispatchLocalRpc;

    this.stateStore = new CloudStateStore(filePath, defaultUrl, nowFn);
    this.httpClient = new CloudHttpClient({
      providerVault: options.providerVault,
      stateStore: this.stateStore,
      fetchImpl,
      nowFn,
      isClosed: () => this.closed,
      getAuthEpoch: () => this.authEpoch
    });

    this.syncEngine = new CloudE2eeSyncEngine({
      orchestrator: options.orchestrator,
      providerVault: options.providerVault,
      runtimeSettings: options.runtimeSettings,
      skillsManager: options.skillsManager,
      anchors: options.anchors,
      knowledge: options.knowledge,
      isAgentRunActive: options.isAgentRunActive,
      stateStore: this.stateStore,
      httpClient: this.httpClient,
      isClosed: () => this.closed,
      getAuthEpoch: () => this.authEpoch,
      setLastError: (err) => {
        this.lastError = err;
      },
      ensureRelayConnected: async () => {
        await this.relayTunnel.ensureRelayConnected();
        await this.relayTunnel.notifyCapabilitiesChanged();
      },
      buildStatusSnapshot: () => this.buildStatusSnapshot(),
      onStandaloneSessionSynced: options.onStandaloneSessionSynced,
      onStandaloneAgentDeleted: options.onStandaloneAgentDeleted,
      onStandaloneAgentConfigSynced: options.onStandaloneAgentConfigSynced,
      onModelConfigSynced: options.onModelConfigSynced,
      onProviderCredentialSynced: options.onProviderCredentialSynced
    });

    this.relayTunnel = new CloudRelayTunnel({
      stateStore: this.stateStore,
      httpClient: this.httpClient,
      webSocketFactory,
      nowFn,
      isClosed: () => this.closed,
      getUnlockedE2ee: () => this.syncEngine.getUnlockedE2ee(),
      setLastError: (err) => {
        this.lastError = err;
      },
      buildSelfDeviceSummary: () => this.buildSelfDeviceSummary(),
      setRemoteDevices: (devices) => {
        if (!this.closed && this.httpClient.safeGetCloudSession()) {
          this.remoteDevices = devices;
        }
      },
      handleSyncDeltaFrame: (frame) => this.syncEngine.handleIncomingSyncDeltaFrame(frame),
      onRemoteRelayEvent: options.onRemoteRelayEvent,
      getDispatchLocalRpc: () => this.dispatchLocalRpcFn
    });

    this.authClient = new CloudAuthClient({
      providerVault: options.providerVault,
      stateStore: this.stateStore,
      httpClient: this.httpClient,
      isClosed: () => this.closed,
      getAuthEpoch: () => this.authEpoch,
      bumpAuthEpoch: () => {
        this.authEpoch += 1;
        return this.authEpoch;
      },
      setLastError: (err) => {
        this.lastError = err;
      },
      resetDeltaSupport: () => this.syncEngine.resetDeltaSupport(),
      clearOutboxOnLogin: () => this.syncEngine.clearOutboxOnLogin(),
      onSameAccountRelogin: () => { this.relayTunnel.clearDemandAndDisconnect(); this.syncEngine.clearOnLogout(); },
      onAccountSwitched: () => {
        this.relayTunnel.clearDemandAndDisconnect();
        this.syncEngine.clearOnLogout();
        this.remoteDevices = [];
      },
      refreshRemoteDevicesBestEffort: () => this.refreshRemoteDevicesBestEffort(),
      removeRemoteDeviceLocally: (deviceId) => {
        this.remoteDevices = this.remoteDevices.filter((dev) => dev.deviceId !== deviceId);
      },
      ensureRelayConnected: () => this.relayTunnel.ensureRelayConnected(),
      onLogoutReset: () => {
        this.relayTunnel.clearDemandAndDisconnect();
        this.syncEngine.clearOnLogout();
        this.remoteDevices = [];
      },
      buildStatusSnapshot: () => this.buildStatusSnapshot()
    });

    this.unsubscribeOrchestratorEvents = options.orchestrator.onEvent((envelope) => {
      this.relayTunnel.forwardLiveEventOverRelay(envelope);
      this.syncEngine.observeLocalEvent(envelope);
      if (
        envelope.payload.type === 'run.started' ||
        envelope.payload.type === 'run.finished' ||
        envelope.payload.type === 'run.paused'
      ) {
        this.scheduleRelayPresenceBroadcast();
      }
    });

    const vaultState = options.providerVault.getVaultState();
    const vaultReadable = vaultState === 'ready' || vaultState === 'uninitialized';
    const existingSession = vaultReadable ? this.httpClient.safeGetCloudSession() : undefined;
    const persistedUserId = this.stateStore.current.lastAccountUserId;
    const hasSplitBrainState =
      vaultReadable &&
      ((existingSession !== undefined && persistedUserId !== undefined && persistedUserId !== existingSession.user.userId) ||
        (existingSession === undefined && this.stateStore.hasAccountSyncData()));
    if (hasSplitBrainState) {
      void this.stateStore
        .resetAccountSyncState({ shouldProceed: () => !this.closed && this.authEpoch === 0 })
        .catch(() => undefined);
    }
    if (existingSession && this.stateStore.isHostRelayEnabled()) {
      queueMicrotask(() => { if (!this.closed) void this.relayTunnel.ensureRelayConnected().catch(() => undefined); });
    }
  }

  setLocalRpcDispatcher(dispatcher: (method: string, params: Record<string, unknown>) => Promise<unknown>): void { this.dispatchLocalRpcFn = dispatcher; }
  setLanPairingInfoProvider(provider: (deviceName: string) => CloudLanPairingInfo | undefined): void { this.getLanPairingInfoFn = provider; }
  getDeviceId(): string { return this.stateStore.getDeviceId(); }
  getDeviceName(): string { return this.stateStore.getDeviceName(); }
  isHostRelayEnabled(): boolean { return this.stateStore.isHostRelayEnabled(); }
  getClockOffsetMs(): number { return this.stateStore.getClockOffsetMs(); }
  calibratedNowMs(): number { return this.stateStore.calibratedNowMs(); }
  async calibrateClock(serverUrl?: string): Promise<number> { return this.httpClient.calibrateClock(serverUrl); }
  getPendingOutboxCount(): number { return this.syncEngine.getPendingOutboxCount(); }

  private async buildSelfDeviceSummary(): Promise<CloudDeviceSummary> {
    const engines = (await this.getDeviceEnginesFn?.()) ?? [];
    const activeRunCount = this.getActiveRunCountFn?.() ?? 0;
    return {
      deviceId: this.stateStore.getDeviceId(),
      name: this.stateStore.getDeviceName(),
      platform: detectHostPlatform(),
      isHostNode: this.stateStore.isHostRelayEnabled(),
      online: true,
      lastSeenAt: this.stateStore.calibratedNowMs(),
      activeRunCount,
      engines,
      appVersion: this.appVersion,
      e2eeEnabled: this.syncEngine.isUnlocked()
    };
  }

  private async buildStatusSnapshot(): Promise<CloudConnectionStatus> {
    const selfDevice = await this.buildSelfDeviceSummary();
    const meta = this.stateStore.current;
    const session = this.httpClient.safeGetCloudSession();
    const serverUrl = session?.serverUrl ?? meta.serverUrl;
    const mergedDevices: CloudDeviceSummary[] = [];
    if (session) {
      mergedDevices.push(selfDevice);
      for (const dev of this.remoteDevices) {
        if (dev.deviceId !== selfDevice.deviceId) {
          mergedDevices.push(dev);
        }
      }
    }

    const unlocked = this.syncEngine.getUnlockedE2ee();
    const keyFingerprint = unlocked?.keyFingerprint ?? meta.keyFingerprint;
    const lanPairing = this.getLanPairingInfoFn?.(meta.deviceName);

    return {
      loggedIn: Boolean(session),
      serverUrl,
      ...(session ? { user: session.user } : {}),
      deviceId: meta.deviceId,
      deviceName: meta.deviceName,
      hostRelayEnabled: meta.hostRelayEnabled,
      relayConnected: this.relayTunnel.isConnected(),
      e2eeUnlocked: Boolean(unlocked),
      ...(keyFingerprint !== undefined ? { keyFingerprint } : {}),
      ...(meta.lastSyncedAt !== undefined ? { lastSyncedAt: meta.lastSyncedAt } : {}),
      availableOAuthProviders: [...this.availableOAuthProviders],
      devices: mergedDevices,
      syncCursorSeq: meta.syncCursorSeq,
      clockOffsetMs: meta.clockOffsetMs,
      pendingOutboxCount: this.getPendingOutboxCount(),
      ...(lanPairing !== undefined ? { lanPairing } : {}),
      ...(this.lastError !== undefined ? { error: this.lastError } : {})
    };
  }

  private async refreshRemoteDevicesBestEffort(): Promise<void> {
    if (this.closed) return;
    const startEpoch = this.authEpoch;
    const startUserId = this.httpClient.safeGetCloudSession()?.user.userId;
    if (!startUserId) return;
    const fetched = await this.httpClient.fetchRemoteDevicesBestEffort();
    if (
      this.closed ||
      this.authEpoch !== startEpoch ||
      this.httpClient.safeGetCloudSession()?.user.userId !== startUserId
    ) {
      return;
    }
    if (fetched) {
      this.remoteDevices = fetched;
    }
  }

  async getStatus(): Promise<CloudGetStatusRpcResult> {
    if (this.httpClient.safeGetCloudSession() && !this.relayTunnel.isConnected()) {
      await this.refreshRemoteDevicesBestEffort();
    }
    return {
      status: await this.buildStatusSnapshot()
    };
  }

  async requestEmailCode(
    params: CloudRequestEmailCodeRpcParams
  ): Promise<CloudRequestEmailCodeRpcResult> {
    return this.authClient.requestEmailCode(params);
  }

  async verifyEmail(params: CloudVerifyEmailRpcParams): Promise<CloudVerifyEmailRpcResult> {
    return this.authClient.verifyEmail(params);
  }

  async startOAuth(params: CloudStartOAuthRpcParams): Promise<CloudStartOAuthRpcResult> {
    return this.authClient.startOAuth(params);
  }

  async completeOAuth(params: CloudCompleteOAuthRpcParams): Promise<CloudCompleteOAuthRpcResult> {
    return this.authClient.completeOAuth(params);
  }

  async createPairToken(): Promise<CloudCreatePairTokenRpcResult> {
    return this.authClient.createPairToken();
  }

  async revokeDevice(params: CloudRevokeDeviceRpcParams): Promise<CloudRevokeDeviceRpcResult> {
    return this.authClient.revokeDevice(params);
  }

  async logout(): Promise<CloudLogoutRpcResult> {
    return this.authClient.logout();
  }

  async deleteAccount(): Promise<CloudDeleteAccountRpcResult> {
    return this.authClient.deleteAccount();
  }

  async unlockSync(params: CloudUnlockSyncRpcParams): Promise<CloudUnlockSyncRpcResult> {
    return this.syncEngine.unlockSync(params);
  }

  async syncNow(): Promise<CloudSyncNowRpcResult> {
    return this.syncEngine.syncNow();
  }

  notifyLocalMutation(): void {
    this.syncEngine.notifyLocalMutation();
  }

  async setHostRelay(params: CloudSetHostRelayRpcParams): Promise<CloudSetHostRelayRpcResult> {
    const trimmedName = params.deviceName?.trim();
    await this.stateStore.persistMetadata(
      (draft) => {
        draft.hostRelayEnabled = Boolean(params.enabled);
        if (trimmedName && trimmedName.length > 0) {
          draft.deviceName = trimmedName.slice(0, 80);
        }
      },
      { shouldProceed: () => !this.closed }
    );

    const startEpoch = this.authEpoch;
    const session = this.httpClient.safeGetCloudSession();
    const startUserId = session?.user.userId;
    if (session && !this.closed) {
      if (this.stateStore.isHostRelayEnabled()) {
        await this.relayTunnel.ensureRelayConnected().catch((err) => {
          if (
            !this.closed &&
            this.authEpoch === startEpoch &&
            this.httpClient.safeGetCloudSession()?.user.userId === startUserId &&
            this.stateStore.isHostRelayEnabled()
          ) {
            this.lastError = err instanceof Error ? err.message : String(err);
          }
        });
        if (
          !this.closed &&
          this.authEpoch === startEpoch &&
          this.httpClient.safeGetCloudSession()?.user.userId === startUserId &&
          this.stateStore.isHostRelayEnabled()
        ) {
          await this.relayTunnel.sendRelayHello();
        }
      } else if (this.relayTunnel.hasClientDemand() || this.syncEngine.isUnlocked()) {
        if (this.relayTunnel.isConnected()) {
          await this.relayTunnel.sendRelayHello();
        }
      } else {
        this.relayTunnel.disconnectRelay();
      }
    } else if (!this.stateStore.isHostRelayEnabled()) {
      this.relayTunnel.disconnectRelay();
    }

    return {
      status: await this.buildStatusSnapshot()
    };
  }

  private scheduleRelayPresenceBroadcast(): void {
    if (this.closed || !this.relayTunnel.isConnected()) return;
    if (this.runCountHelloTimer !== undefined) {
      clearTimeout(this.runCountHelloTimer);
    }
    this.runCountHelloTimer = setTimeout(() => {
      this.runCountHelloTimer = undefined;
      if (!this.closed && this.relayTunnel.isConnected()) {
        void this.relayTunnel.sendRelayHello().catch(() => undefined);
      }
    }, 250);
    this.runCountHelloTimer.unref?.();
  }

  async notifyCapabilitiesChanged(): Promise<void> {
    return this.relayTunnel.notifyCapabilitiesChanged();
  }

  /**
   * Forwards a daemon-originated global live event (such as `acp.lifecycle.progress`)
   * over the active `/v1/relay` WebSocket tunnel when Host Relay is enabled so remote
   * Mobile/iPad clients receive real-time progress updates alongside local SSE subscribers.
   */
  forwardLiveEvent(envelope: EventEnvelope): void {
    if (this.closed) return;
    this.relayTunnel.forwardLiveEventOverRelay(envelope);
  }

  async proxyRemoteRpc(params: CloudProxyRemoteRpcParams): Promise<CloudProxyRemoteRpcResult> {
    return this.relayTunnel.proxyRemoteRpc(params);
  }

  close(): void {
    this.closed = true;
    this.authEpoch += 1;
    if (this.runCountHelloTimer !== undefined) {
      clearTimeout(this.runCountHelloTimer);
      this.runCountHelloTimer = undefined;
    }
    this.unsubscribeOrchestratorEvents();
    this.relayTunnel.disconnectRelay();
    this.syncEngine.clearUnlockedOnClose();
  }
}
