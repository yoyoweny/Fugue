import { randomUUID } from 'node:crypto';
import type { CloudDeviceSummary, CloudProxyRemoteRpcParams, CloudProxyRemoteRpcResult, CloudRelayFrame, EventEnvelope } from '@fugue/protocol';
import { OrchestratorValidationError } from '../orchestrator.js';
import { encryptE2eeEnvelope } from './e2ee-helpers.js';
import type { CloudHttpClient } from './http-client.js';
import { buildOutboundRelayEventFrame, handleIncomingRelayFrame, type PendingRemoteRpcEntry } from './relay-frame-handler.js';
import type { CloudStateStore } from './state-store.js';
import {
  DEFAULT_REMOTE_RPC_TIMEOUT_MS, isRecord, REMOTE_SYNC_EVENT_RUN_PREFIX, toRelayWebSocketUrl,
  type RelayWebSocketFactory, type RelayWebSocketLike, type UnlockedE2eeState
} from './types.js';

export interface CloudRelayTunnelDeps {
  stateStore: CloudStateStore;
  httpClient: CloudHttpClient;
  webSocketFactory: RelayWebSocketFactory;
  nowFn: () => number;
  isClosed: () => boolean;
  getUnlockedE2ee: () => UnlockedE2eeState | undefined;
  setLastError: (err: string | undefined) => void;
  buildSelfDeviceSummary: () => Promise<CloudDeviceSummary>;
  setRemoteDevices: (devices: CloudDeviceSummary[]) => void;
  handleSyncDeltaFrame: (frame: Extract<CloudRelayFrame, { type: 'sync.delta' }>) => void;
  onRemoteRelayEvent?: (sourceDeviceId: string, envelope: EventEnvelope) => void;
  getDispatchLocalRpc: () =>
    | ((method: string, params: Record<string, unknown>) => Promise<unknown>)
    | undefined;
}

export class CloudRelayTunnel {
  private readonly deps: CloudRelayTunnelDeps;
  private relaySocket: RelayWebSocketLike | undefined;
  private relayConnected = false;
  private relayConnectPromise: Promise<void> | undefined;
  private relayConnectEpoch = 0;
  private disconnectEpoch = 0;
  private cancelPendingHandshake: (() => void) | undefined;
  private clientRelayDemand = false;
  private reconnectTimer: ReturnType<typeof setTimeout> | undefined;
  private reconnectAttempts = 0;
  private readonly pendingRemoteRpcs = new Map<string, PendingRemoteRpcEntry>();

  constructor(deps: CloudRelayTunnelDeps) { this.deps = deps; }
  isConnected(): boolean { return this.relayConnected; }
  isConnecting(): boolean { return Boolean(this.relayConnectPromise || this.relaySocket); }
  hasClientDemand(): boolean { return this.clientRelayDemand; }
  clearDemandAndDisconnect(): void { this.clientRelayDemand = false; this.disconnectRelay(); }

  shouldMaintainRelay(): boolean {
    return (
      !this.deps.isClosed() &&
      Boolean(this.deps.httpClient.safeGetCloudSession()) &&
      (this.deps.stateStore.isHostRelayEnabled() ||
        this.clientRelayDemand ||
        Boolean(this.deps.getUnlockedE2ee()))
    );
  }

  async notifyCapabilitiesChanged(): Promise<void> {
    if (this.relayConnected) {
      await this.sendRelayHello().catch(() => undefined);
    }
  }

  async proxyRemoteRpc(params: CloudProxyRemoteRpcParams): Promise<CloudProxyRemoteRpcResult> {
    const targetDeviceId = params.targetDeviceId.trim();
    const method = params.method.trim();
    if (!targetDeviceId || !method) {
      throw new OrchestratorValidationError(
        'cloud.proxyRemoteRpc requires non-empty targetDeviceId and method.'
      );
    }
    const selfDeviceId = this.deps.stateStore.getDeviceId();
    if (targetDeviceId === selfDeviceId) {
      const dispatchLocalRpc = this.deps.getDispatchLocalRpc();
      if (!dispatchLocalRpc) {
        throw new OrchestratorValidationError('Local RPC dispatcher is not attached.');
      }
      const localParams = isRecord(params.params) ? params.params : {};
      return { result: await dispatchLocalRpc(method, localParams) };
    }
    if (!this.deps.httpClient.safeGetCloudSession()) {
      throw new OrchestratorValidationError(
        'CLOUD_UNAUTHENTICATED: Sign in before proxying RPCs to another device.'
      );
    }

    this.clientRelayDemand = true;
    await this.ensureRelayConnected();

    const requestId = `rrpc_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
    const unlocked = this.deps.getUnlockedE2ee();
    const frame: CloudRelayFrame = unlocked
      ? {
          type: 'relay.rpc_request',
          requestId,
          sourceDeviceId: selfDeviceId,
          targetDeviceId,
          method: 'e2ee.encrypted',
          encryptedPayload: encryptE2eeEnvelope({
            payload: { method, params: params.params ?? {} },
            key: unlocked.key,
            kdfSaltBase64: unlocked.kdfSaltBase64,
            keyFingerprint: unlocked.keyFingerprint,
            revision: 1,
            deviceId: selfDeviceId,
            now: this.deps.stateStore.calibratedNowMs()
          })
        }
      : {
          type: 'relay.rpc_request',
          requestId,
          sourceDeviceId: selfDeviceId,
          targetDeviceId,
          method,
          ...(params.params !== undefined ? { params: params.params } : {})
        };

    const rpcTimeoutMs =
      method === 'acp.installAgent' || method === 'acp.updateAgent'
        ? 900_000
        : method === 'acp.uninstallAgent'
          ? 60_000
          : DEFAULT_REMOTE_RPC_TIMEOUT_MS;
    const result = await new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingRemoteRpcs.delete(requestId);
        reject(
          new OrchestratorValidationError(
            `Timed out waiting for remote Host Node "${targetDeviceId}" to respond to "${method}".`
          )
        );
      }, rpcTimeoutMs);
      timer.unref?.();
      this.pendingRemoteRpcs.set(requestId, { resolve, reject, timer, encrypted: Boolean(unlocked) });
      try {
        this.sendRelayFrame(frame);
      } catch (err) {
        this.pendingRemoteRpcs.delete(requestId);
        clearTimeout(timer);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });

    return { result };
  }

  ensureRelayConnected(): Promise<void> {
    if (this.deps.isClosed()) {
      return Promise.reject(new OrchestratorValidationError('CLOUD_CLOSED: Cloud relay tunnel is closed.'));
    }
    if (this.relayConnected && this.relaySocket?.readyState === 1) {
      return Promise.resolve();
    }
    if (this.relayConnectPromise) {
      return this.relayConnectPromise;
    }

    const session = this.deps.httpClient.safeGetCloudSession();
    if (!session) {
      return Promise.reject(new OrchestratorValidationError('CLOUD_UNAUTHENTICATED: Not signed in.'));
    }

    const connectEpoch = ++this.relayConnectEpoch;
    const connectPromise: Promise<void> = (async () => {
      const activeSession =
        this.deps.nowFn() >= session.expiresAt - 60_000 && session.refreshToken
          ? await this.deps.httpClient.tryRefreshSession(session)
          : session;
      const currentSession = this.deps.httpClient.safeGetCloudSession();
      if (
        this.deps.isClosed() ||
        this.relayConnectEpoch !== connectEpoch ||
        !currentSession ||
        currentSession.user?.userId !== session.user?.userId
      ) {
        throw new OrchestratorValidationError('CLOUD_CLOSED: Cloud relay tunnel is closed.');
      }
      if (this.relayConnected && this.relaySocket?.readyState === 1) {
        return;
      }

      const wsUrl = toRelayWebSocketUrl(
        activeSession.serverUrl,
        activeSession.accessToken,
        this.deps.stateStore.getDeviceId()
      );

      await new Promise<void>((resolve, reject) => {
        let settled = false;
        let ws: RelayWebSocketLike;
        try {
          ws = this.deps.webSocketFactory(wsUrl, {
            Authorization: `Bearer ${activeSession.accessToken}`
          });
        } catch (err) {
          reject(err instanceof Error ? err : new Error(String(err)));
          return;
        }

        const prevSocket = this.relaySocket;
        if (prevSocket && prevSocket !== ws) {
          try { prevSocket.close(1000, 'Replaced by new relay socket'); } catch { /* ignore */ }
        }
        this.relaySocket = ws;
        const clearHandshake = (): void => {
          clearTimeout(connectTimeout);
          if (this.cancelPendingHandshake === cancelHandshake) this.cancelPendingHandshake = undefined;
        };
        const cancelHandshake = (): void => {
          if (settled) return;
          settled = true;
          clearHandshake();
          if (this.relaySocket === ws) { this.relaySocket = undefined; this.relayConnected = false; }
          try { ws.close(1000, 'Relay disconnected'); } catch { /* ignore */ }
          reject(new OrchestratorValidationError('CLOUD_CLOSED: Cloud relay tunnel disconnected during handshake.'));
        };
        const connectTimeout = setTimeout(() => {
          if (settled) return;
          settled = true;
          clearHandshake();
          if (this.relaySocket === ws) { this.relaySocket = undefined; this.relayConnected = false; }
          try { ws.close(); } catch { /* ignore */ }
          reject(new Error('Timed out connecting to Fugue Cloud /v1/relay WebSocket.'));
        }, 10_000);
        connectTimeout.unref?.();
        this.cancelPendingHandshake = cancelHandshake;

        const handleOpen = (): void => {
          if (this.deps.isClosed() || this.relaySocket !== ws) {
            if (this.relaySocket === ws) { this.relaySocket = undefined; this.relayConnected = false; }
            try { ws.close(1000, 'Relay closed'); } catch { /* ignore */ }
            if (!settled) { settled = true; clearHandshake(); reject(new OrchestratorValidationError('CLOUD_CLOSED: Cloud relay tunnel is closed.')); }
            return;
          }
          this.relayConnected = true;
          this.reconnectAttempts = 0;
          this.deps.setLastError(undefined);
          if (this.reconnectTimer) { clearTimeout(this.reconnectTimer); this.reconnectTimer = undefined; }
          void this.sendRelayHello()
            .catch(() => undefined)
            .finally(() => {
              if (settled) return;
              settled = true;
              clearHandshake();
              if (this.deps.isClosed() || this.relaySocket !== ws) {
                if (this.relaySocket === ws) { this.relaySocket = undefined; this.relayConnected = false; }
                try { ws.close(1000, 'Relay closed'); } catch { /* ignore */ }
                reject(new OrchestratorValidationError('CLOUD_CLOSED: Cloud relay tunnel is closed.'));
                return;
              }
              resolve();
            });
        };

        const handleMessage = (ev: { data?: unknown }): void => {
          if (this.deps.isClosed() || this.relaySocket !== ws) return;
          const rawText =
            typeof ev.data === 'string'
              ? ev.data
              : Buffer.isBuffer(ev.data)
                ? ev.data.toString('utf8')
                : undefined;
          if (!rawText) return;
          void handleIncomingRelayFrame(
            {
              isClosed: () => this.deps.isClosed() || this.relaySocket !== ws,
              stateStore: this.deps.stateStore,
              nowFn: this.deps.nowFn,
              getUnlockedE2ee: this.deps.getUnlockedE2ee,
              sendRelayFrame: (frame) => {
                if (this.deps.isClosed() || this.relaySocket !== ws || !this.relayConnected) return;
                ws.send(JSON.stringify(frame));
              },
              setRemoteDevices: this.deps.setRemoteDevices,
              handleSyncDeltaFrame: this.deps.handleSyncDeltaFrame,
              pendingRemoteRpcs: this.pendingRemoteRpcs,
              onRemoteRelayEvent: this.deps.onRemoteRelayEvent,
              getDispatchLocalRpc: this.deps.getDispatchLocalRpc
            },
            rawText
          );
        };

        const handleCloseOrError = (): void => {
          if (this.relaySocket === ws) { this.relaySocket = undefined; this.relayConnected = false; }
          if (!settled) { settled = true; clearHandshake(); reject(new Error('Cloud WebSocket relay connection failed or closed during handshake.')); }
          if (this.relayConnectEpoch === connectEpoch) this.scheduleRelayReconnect();
        };

        if (typeof ws.addEventListener === 'function') {
          ws.addEventListener('open', handleOpen); ws.addEventListener('message', handleMessage);
          ws.addEventListener('close', handleCloseOrError); ws.addEventListener('error', handleCloseOrError);
        } else {
          ws.onopen = handleOpen; ws.onmessage = handleMessage; ws.onclose = handleCloseOrError; ws.onerror = handleCloseOrError;
        }
      });
    })().finally(() => {
      if (this.relayConnectEpoch === connectEpoch) this.relayConnectPromise = undefined;
    });

    this.relayConnectPromise = connectPromise;
    return connectPromise;
  }

  private scheduleRelayReconnect(): void {
    if (!this.shouldMaintainRelay() || this.reconnectTimer) return;
    const baseDelay = Math.min(30_000, 1_000 * Math.pow(2, Math.min(5, this.reconnectAttempts)));
    const jitter = Math.floor(Math.random() * 400);
    this.reconnectAttempts += 1;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = undefined;
      if (!this.shouldMaintainRelay()) return;
      const startDisconnectEpoch = this.disconnectEpoch;
      void this.ensureRelayConnected().catch(() => {
        if (!this.deps.isClosed() && this.disconnectEpoch === startDisconnectEpoch) this.scheduleRelayReconnect();
      });
    }, baseDelay + jitter);
    this.reconnectTimer.unref?.();
  }

  disconnectRelay(): void {
    this.disconnectEpoch += 1;
    this.relayConnectEpoch += 1;
    if (this.reconnectTimer) { clearTimeout(this.reconnectTimer); this.reconnectTimer = undefined; }
    const cancelHandshake = this.cancelPendingHandshake;
    this.cancelPendingHandshake = undefined;
    const ws = this.relaySocket;
    this.relaySocket = undefined;
    this.relayConnected = false;
    this.relayConnectPromise = undefined;
    if (cancelHandshake) {
      cancelHandshake();
    } else if (ws) {
      try { ws.close(1000, 'Relay disabled'); } catch { /* ignore */ }
    }
    for (const pending of this.pendingRemoteRpcs.values()) {
      clearTimeout(pending.timer);
      pending.reject(new Error('Cloud WebSocket relay disconnected.'));
    }
    this.pendingRemoteRpcs.clear();
  }

  sendRelayFrame(frame: CloudRelayFrame): void {
    if (!this.relaySocket || !this.relayConnected) {
      throw new OrchestratorValidationError('Cloud WebSocket relay is not connected.');
    }
    this.relaySocket.send(JSON.stringify(frame));
  }

  async sendRelayHello(): Promise<void> {
    if (this.deps.isClosed() || !this.relaySocket || !this.relayConnected) return;
    const self = await this.deps.buildSelfDeviceSummary();
    if (this.deps.isClosed() || !this.relaySocket || !this.relayConnected) return;
    this.sendRelayFrame({
      type: 'relay.hello',
      deviceId: self.deviceId,
      name: self.name,
      platform: self.platform,
      isHostNode: self.isHostNode,
      activeRunCount: self.activeRunCount,
      engines: self.engines,
      ...(self.appVersion !== undefined ? { appVersion: self.appVersion } : {}),
      ...(self.e2eeEnabled !== undefined ? { e2eeEnabled: self.e2eeEnabled } : {})
    });
  }

  forwardLiveEventOverRelay(envelope: EventEnvelope): void {
    if (
      !this.relayConnected ||
      !this.deps.stateStore.isHostRelayEnabled() ||
      !this.relaySocket ||
      envelope.runId.startsWith(REMOTE_SYNC_EVENT_RUN_PREFIX)
    ) {
      return;
    }
    try {
      this.sendRelayFrame(
        buildOutboundRelayEventFrame({
          envelope,
          deviceId: this.deps.stateStore.getDeviceId(),
          unlocked: this.deps.getUnlockedE2ee(),
          calibratedNowMs: this.deps.stateStore.calibratedNowMs()
        })
      );
    } catch {
      // Never disrupt local orchestrator event dispatch on transient relay socket errors.
    }
  }
}
