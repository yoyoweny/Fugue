import { randomUUID } from 'node:crypto';
import type { CloudDeviceSummary, CloudProxyRemoteRpcParams, CloudProxyRemoteRpcResult, CloudRelayFrame, EventEnvelope } from '@fugue/protocol';
import { OrchestratorValidationError } from '../orchestrator.js';
import type { CloudHttpClient } from './http-client.js';
import { buildOutboundRelayEventFrame, handleIncomingRelayFrame, type PendingRemoteRpcEntry } from './relay-frame-handler.js';
import {
  buildRelayHelloFrame,
  buildRelayRpcRequestFrame,
  computeRelayReconnectDelayMs,
  extractRelayMessageText,
  isRelayAuthFailureEvent,
  probeRelayAuthUnauthorized,
  RelayHeartbeatMonitor,
  resolveRemoteRpcTimeoutMs
} from './relay-health.js';
import type { CloudStateStore } from './state-store.js';
import {
  isRecord, REMOTE_SYNC_EVENT_RUN_PREFIX, toRelayWebSocketUrl,
  type RelayWebSocketEventLike, type RelayWebSocketFactory, type RelayWebSocketLike, type UnlockedE2eeState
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
  heartbeatIntervalMs?: number;
  heartbeatTimeoutMs?: number;
  reconnectBaseDelayMs?: number;
}

export class CloudRelayTunnel {
  private readonly deps: CloudRelayTunnelDeps;
  private readonly heartbeat: RelayHeartbeatMonitor;
  private relaySocket: RelayWebSocketLike | undefined;
  private relayConnected = false;
  private relayConnectPromise: Promise<void> | undefined;
  private relayConnectEpoch = 0;
  private disconnectEpoch = 0;
  private cancelPendingHandshake: (() => void) | undefined;
  private clientRelayDemand = false;
  private reconnectTimer: ReturnType<typeof setTimeout> | undefined;
  private reconnectAttempts = 0;
  private consecutiveAuthFailures = 0;
  private authHaltedForToken: string | undefined;
  private authRefreshEpoch: number | undefined;
  private authProbeEpoch: number | undefined;
  private readonly pendingRemoteRpcs = new Map<string, PendingRemoteRpcEntry>();

  constructor(deps: CloudRelayTunnelDeps) {
    this.deps = deps;
    this.heartbeat = new RelayHeartbeatMonitor({
      intervalMs: deps.heartbeatIntervalMs,
      timeoutMs: deps.heartbeatTimeoutMs,
      nowFn: deps.nowFn
    });
  }
  isConnected(): boolean { return this.relayConnected; }
  isConnecting(): boolean { return Boolean(this.relayConnectPromise || this.relaySocket); }
  hasClientDemand(): boolean { return this.clientRelayDemand; }
  clearDemandAndDisconnect(): void { this.clientRelayDemand = false; this.disconnectRelay(); }

  shouldMaintainRelay(): boolean {
    if (this.authRefreshEpoch === this.relayConnectEpoch || this.authProbeEpoch === this.relayConnectEpoch) return false;
    const session = this.deps.httpClient.safeGetCloudSession();
    if (this.authHaltedForToken && session?.accessToken === this.authHaltedForToken) return false;
    return (
      !this.deps.isClosed() &&
      Boolean(session) &&
      (this.deps.stateStore.isHostRelayEnabled() ||
        this.clientRelayDemand ||
        Boolean(this.deps.getUnlockedE2ee()))
    );
  }

  private rejectAllPendingRpcs(reason: string): void {
    for (const pending of this.pendingRemoteRpcs.values()) {
      clearTimeout(pending.timer);
      pending.reject(new Error(reason));
    }
    this.pendingRemoteRpcs.clear();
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
    const frame = buildRelayRpcRequestFrame({
      requestId,
      sourceDeviceId: selfDeviceId,
      targetDeviceId,
      method,
      rpcParams: params.params,
      ...(unlocked !== undefined ? { unlocked } : {}),
      calibratedNowMs: this.deps.stateStore.calibratedNowMs()
    });
    const rpcTimeoutMs = resolveRemoteRpcTimeoutMs(method);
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
    this.authRefreshEpoch = undefined; this.authProbeEpoch = undefined;
    const connectPromise: Promise<void> = (async () => {
      const activeSession =
        this.deps.stateStore.calibratedNowMs() >= session.expiresAt - 60_000 && session.refreshToken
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

      if (this.authHaltedForToken && activeSession.accessToken !== this.authHaltedForToken) {
        this.authHaltedForToken = undefined;
        this.consecutiveAuthFailures = 0;
      }

      const wsUrl = toRelayWebSocketUrl(
        activeSession.serverUrl,
        this.deps.stateStore.getDeviceId()
      );

      await new Promise<void>((resolve, reject) => {
        let settled = false;
        let opened = false;
        let sawAuthErrorOnSocket = false;
        let authRecoveryStarted = false;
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
          settled = true; clearHandshake();
          const wasActive = this.relaySocket === ws;
          if (wasActive) { this.relaySocket = undefined; this.relayConnected = false; this.heartbeat.stop(); }
          try { ws.close(); } catch { /* ignore */ }
          reject(new Error('Timed out connecting to Fugue Cloud /v1/relay WebSocket.'));
          if (wasActive && this.relayConnectEpoch === connectEpoch) this.scheduleRelayReconnect();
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
          opened = true;
          this.relayConnected = true;
          this.reconnectAttempts = 0;
          this.consecutiveAuthFailures = 0;
          this.authHaltedForToken = undefined;
          this.authRefreshEpoch = undefined; this.authProbeEpoch = undefined;
          this.deps.setLastError(undefined);
          if (this.reconnectTimer) { clearTimeout(this.reconnectTimer); this.reconnectTimer = undefined; }
          this.heartbeat.start({
            sendPing: (frame) => {
              if (this.deps.isClosed() || this.relaySocket !== ws || !this.relayConnected) {
                throw new Error('Relay socket no longer active.');
              }
              ws.send(JSON.stringify(frame));
            },
            onTimeout: () => {
              if (this.relaySocket !== ws) return;
              try { ws.close(4000, 'Heartbeat timeout'); } catch { /* ignore */ }
              handleCloseOrError({ code: 4000, reason: 'Heartbeat timeout' });
            }
          });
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
          this.heartbeat.markActivity();
          const rawText = extractRelayMessageText(ev.data);
          if (!rawText) return;
          void handleIncomingRelayFrame({
            isClosed: () => this.deps.isClosed() || this.relaySocket !== ws,
            stateStore: this.deps.stateStore, nowFn: this.deps.nowFn,
            getUnlockedE2ee: this.deps.getUnlockedE2ee,
            sendRelayFrame: (frame) => { if (!this.deps.isClosed() && this.relaySocket === ws && this.relayConnected) ws.send(JSON.stringify(frame)); },
            setRemoteDevices: this.deps.setRemoteDevices, handleSyncDeltaFrame: this.deps.handleSyncDeltaFrame,
            pendingRemoteRpcs: this.pendingRemoteRpcs, onRemoteRelayEvent: this.deps.onRemoteRelayEvent,
            getDispatchLocalRpc: this.deps.getDispatchLocalRpc
          }, rawText);
        };

        const handleCloseOrError = (ev?: RelayWebSocketEventLike): void => {
          if (isRelayAuthFailureEvent(ev)) sawAuthErrorOnSocket = true;
          const wasActiveSocket = this.relaySocket === ws;
          if (wasActiveSocket) {
            this.heartbeat.stop();
            this.relaySocket = undefined;
            this.relayConnected = false;
            this.rejectAllPendingRpcs('Cloud WebSocket relay disconnected.');
          }
          if (!settled) {
            settled = true;
            clearHandshake();
            reject(new Error(sawAuthErrorOnSocket
              ? 'CLOUD_RELAY_UNAUTHORIZED: Cloud WebSocket relay authentication failed (401).'
              : 'Cloud WebSocket relay connection failed or closed during handshake.'));
          }
          if (this.relayConnectEpoch !== connectEpoch || !wasActiveSocket) return;
          if (sawAuthErrorOnSocket) {
            if (!authRecoveryStarted) { authRecoveryStarted = true; this.handleRelayAuthFailure(activeSession.accessToken, connectEpoch); }
            return;
          }
          if (!opened) {
            if (!authRecoveryStarted) { authRecoveryStarted = true; this.probeHandshakeAuthOrReconnect(activeSession.serverUrl, activeSession.accessToken, connectEpoch); }
            return;
          }
          this.scheduleRelayReconnect();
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

  private probeHandshakeAuthOrReconnect(serverUrl: string, accessToken: string, failedEpoch: number): void {
    if (this.deps.isClosed() || this.relayConnectEpoch !== failedEpoch) return;
    this.authProbeEpoch = failedEpoch;
    void probeRelayAuthUnauthorized({ httpClient: this.deps.httpClient, serverUrl, accessToken }).then((unauthorized) => {
      if (this.deps.isClosed() || this.relayConnectEpoch !== failedEpoch) return;
      if (this.authProbeEpoch === failedEpoch) this.authProbeEpoch = undefined;
      if (unauthorized) this.handleRelayAuthFailure(accessToken, failedEpoch);
      else this.scheduleRelayReconnect();
    });
  }

  private handleRelayAuthFailure(failedAccessToken: string, failedEpoch: number): void {
    if (this.deps.isClosed() || this.relayConnectEpoch !== failedEpoch) return;
    const halt = (msg: string): void => { this.authHaltedForToken = failedAccessToken; this.deps.setLastError(msg); };
    if (this.consecutiveAuthFailures >= 1) { halt('CLOUD_RELAY_UNAUTHORIZED: Cloud relay authentication rejected after token refresh; reconnect paused.'); return; }
    this.consecutiveAuthFailures += 1;
    const live = this.deps.httpClient.safeGetCloudSession();
    if (!live?.refreshToken) { halt('CLOUD_RELAY_UNAUTHORIZED: Cloud relay authentication failed (401); sign in again.'); return; }
    this.authRefreshEpoch = failedEpoch;
    void this.deps.httpClient.tryRefreshSession(live).then(
      (refreshed) => {
        if (this.deps.isClosed() || this.relayConnectEpoch !== failedEpoch) return;
        if (this.authRefreshEpoch === failedEpoch) this.authRefreshEpoch = undefined;
        if (!refreshed.accessToken || refreshed.accessToken === failedAccessToken) {
          halt('CLOUD_RELAY_UNAUTHORIZED: Cloud session token refresh failed; relay reconnect paused.');
          return;
        }
        this.authHaltedForToken = undefined;
        this.scheduleRelayReconnect();
      },
      () => {
        if (this.deps.isClosed() || this.relayConnectEpoch !== failedEpoch) return;
        if (this.authRefreshEpoch === failedEpoch) this.authRefreshEpoch = undefined;
        halt('CLOUD_RELAY_UNAUTHORIZED: Cloud session token refresh failed; relay reconnect paused.');
      }
    );
  }

  private scheduleRelayReconnect(): void {
    if (!this.shouldMaintainRelay() || this.reconnectTimer) return;
    const delayMs = computeRelayReconnectDelayMs(this.reconnectAttempts, this.deps.reconnectBaseDelayMs);
    this.reconnectAttempts += 1;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = undefined;
      if (!this.shouldMaintainRelay()) return;
      const startDisconnectEpoch = this.disconnectEpoch;
      void this.ensureRelayConnected().catch(() => {
        if (!this.deps.isClosed() && this.disconnectEpoch === startDisconnectEpoch && this.authRefreshEpoch !== this.relayConnectEpoch && this.authProbeEpoch !== this.relayConnectEpoch) {
          this.scheduleRelayReconnect();
        }
      });
    }, delayMs);
    this.reconnectTimer.unref?.();
  }

  disconnectRelay(): void {
    this.disconnectEpoch += 1;
    this.relayConnectEpoch += 1;
    this.heartbeat.stop();
    this.consecutiveAuthFailures = 0;
    this.authHaltedForToken = undefined;
    this.authRefreshEpoch = undefined; this.authProbeEpoch = undefined;
    if (this.reconnectTimer) { clearTimeout(this.reconnectTimer); this.reconnectTimer = undefined; }
    const cancelHandshake = this.cancelPendingHandshake;
    this.cancelPendingHandshake = undefined;
    const ws = this.relaySocket;
    this.relaySocket = undefined;
    this.relayConnected = false;
    this.relayConnectPromise = undefined;
    if (cancelHandshake) cancelHandshake();
    else if (ws) { try { ws.close(1000, 'Relay disabled'); } catch { /* ignore */ } }
    this.rejectAllPendingRpcs('Cloud WebSocket relay disconnected.');
  }

  sendRelayFrame(frame: CloudRelayFrame): void {
    if (!this.relaySocket || !this.relayConnected) throw new OrchestratorValidationError('Cloud WebSocket relay is not connected.');
    this.relaySocket.send(JSON.stringify(frame));
  }

  async sendRelayHello(): Promise<void> {
    if (this.deps.isClosed() || !this.relaySocket || !this.relayConnected) return;
    const self = await this.deps.buildSelfDeviceSummary();
    if (this.deps.isClosed() || !this.relaySocket || !this.relayConnected) return;
    this.sendRelayFrame(buildRelayHelloFrame(self));
  }

  forwardLiveEventOverRelay(envelope: EventEnvelope): void {
    if (!this.relayConnected || !this.deps.stateStore.isHostRelayEnabled() || !this.relaySocket || envelope.runId.startsWith(REMOTE_SYNC_EVENT_RUN_PREFIX)) return;
    try {
      this.sendRelayFrame(buildOutboundRelayEventFrame({
        envelope, deviceId: this.deps.stateStore.getDeviceId(),
        unlocked: this.deps.getUnlockedE2ee(), calibratedNowMs: this.deps.stateStore.calibratedNowMs()
      }));
    } catch { /* Never disrupt local orchestrator event dispatch on transient relay socket errors. */ }
  }
}
