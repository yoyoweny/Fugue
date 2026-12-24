import { encryptE2eeEnvelope } from '@fugue/client-core';
import type {
  AcpAgentDescriptor, AgentCreateRpcParams, AgentInstanceSummary, CloudDeviceSummary,
  CloudRelayFrame, E2eeEncryptedEnvelope, ProjectWorkspace,
  SessionAbortRpcParams, SessionAbortRpcResult, SessionAnswerChoiceRpcParams, SessionAnswerChoiceRpcResult,
  SessionApproveToolRpcParams, SessionApproveToolRpcResult, SessionGetHistoryRpcParams, SessionGetHistoryRpcResult,
  SessionSendRpcParams, SessionSendRpcResult, SwarmSessionSnapshot, WorkspaceGitDiffRpcResult
} from '@fugue/protocol';
import { DEFAULT_CLOUD_SERVER_URL, MOBILE_APP_VERSION } from '../mobile-types';
import {
  handleInboundRelayEvent,
  handleInboundRelayRpcResponse,
  type PendingRelayRpc
} from './relay-e2ee';
import type { HostRelayClientOptions, RelayConnectionState, WebSocketFactory, WebSocketLike } from './types';
import { computeReconnectDelayMs, normalizeCloudServerUrl, toRelayWebSocketUrl } from './url-pairing';

const WS_READY_OPEN = 1;

type RelayInboundWireFrame =
  | CloudRelayFrame
  | { type: 'sync.updated'; domain: string; revision: number; updatedAt: number; updatedByDeviceId: string };

export class HostRelayClient {
  private readonly options: HostRelayClientOptions;
  private readonly wsFactory: WebSocketFactory;
  private socket: WebSocketLike | null = null;
  private state: RelayConnectionState = 'disconnected';
  private serverUrl: string = DEFAULT_CLOUD_SERVER_URL;
  private accessToken: string | undefined;
  private manualDisconnect = false;
  private reconnectAttempt = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private requestCounter = 0;
  private connectionEpoch = 0;
  private readonly pendingRpcs = new Map<string, PendingRelayRpc>();
  private readonly hostE2eeByDeviceId = new Map<string, boolean>();
  private devices: CloudDeviceSummary[] = [];

  constructor(options: HostRelayClientOptions) {
    this.options = options;
    this.wsFactory =
      options.webSocketFactory ?? ((url: string) => new WebSocket(url) as unknown as WebSocketLike);
  }

  getState(): RelayConnectionState {
    return this.state;
  }

  getDevices(): CloudDeviceSummary[] {
    return this.devices;
  }

  connect(serverUrl: string, accessToken?: string): void {
    this.connectionEpoch += 1;
    this.manualDisconnect = false;
    this.serverUrl = normalizeCloudServerUrl(serverUrl);
    this.accessToken = accessToken;
    this.reconnectAttempt = 0;
    this.clearReconnectTimer();
    if (this.pendingRpcs.size > 0) {
      this.rejectAllPending('Relay connection switched');
    }
    this.openSocket(false);
  }

  setAccessToken(accessToken: string | undefined): void {
    this.accessToken = accessToken;
  }

  sendHelloIfConnected(): void {
    if (this.socket && this.socket.readyState === WS_READY_OPEN) {
      this.sendHelloFrame();
    }
  }

  private sendHelloFrame(): void {
    this.sendFrame({
      type: 'relay.hello',
      deviceId: this.options.deviceId,
      name: this.options.deviceName,
      platform: this.options.platform,
      isHostNode: false,
      activeRunCount: 0,
      engines: [],
      appVersion: this.options.appVersion ?? MOBILE_APP_VERSION,
      e2eeEnabled: Boolean(this.options.getE2eePassphrase?.())
    });
  }

  disconnect(): void {
    this.connectionEpoch += 1;
    this.manualDisconnect = true;
    this.clearReconnectTimer();
    this.rejectAllPending('Relay connection closed');
    this.hostE2eeByDeviceId.clear();
    this.devices = [];
    if (this.socket) {
      const sock = this.socket;
      this.socket = null;
      sock.onopen = null;
      sock.onmessage = null;
      sock.onerror = null;
      sock.onclose = null;
      try {
        sock.close(1000, 'client_disconnect');
      } catch {
        // Ignore close errors on already-closed sockets.
      }
    }
    this.setState('disconnected');
  }

  private setState(next: RelayConnectionState, error?: string): void {
    this.state = next;
    this.options.onStateChange?.(next, error);
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private openSocket(isReconnect: boolean): void {
    this.connectionEpoch += 1;
    if (this.socket) {
      if (this.pendingRpcs.size > 0) {
        this.rejectAllPending('Relay connection replaced');
      }
      const prev = this.socket;
      this.socket = null;
      prev.onopen = null;
      prev.onmessage = null;
      prev.onerror = null;
      prev.onclose = null;
      try {
        prev.close();
      } catch {
        // Ignore stale socket cleanup.
      }
    }

    this.setState(isReconnect ? 'reconnecting' : 'connecting');
    const url = toRelayWebSocketUrl(this.serverUrl, {
      accessToken: this.accessToken,
      deviceId: this.options.deviceId
    });

    let ws: WebSocketLike;
    try {
      ws = this.wsFactory(url);
    } catch (err) {
      this.scheduleReconnect(err instanceof Error ? err.message : String(err));
      return;
    }

    this.socket = ws;

    ws.onopen = () => {
      if (this.socket !== ws) return;
      this.reconnectAttempt = 0;
      this.sendHelloFrame();
      this.setState('connected');
    };

    ws.onmessage = (event) => {
      if (this.socket === ws && typeof event.data === 'string') {
        this.handleRawFrame(event.data);
      }
    };

    ws.onerror = () => undefined;

    ws.onclose = (event) => {
      if (this.socket !== ws) return;
      this.connectionEpoch += 1;
      this.socket = null;
      this.rejectAllPending(event?.reason || 'Relay WebSocket disconnected');
      if (!this.manualDisconnect && (this.options.autoReconnect ?? true)) {
        this.scheduleReconnect(event?.reason);
      } else {
        this.setState('disconnected');
      }
    };
  }

  private scheduleReconnect(error?: string): void {
    if (this.manualDisconnect || !(this.options.autoReconnect ?? true)) {
      this.setState('disconnected', error);
      return;
    }
    this.clearReconnectTimer();
    const delayMs = computeReconnectDelayMs(
      this.reconnectAttempt,
      this.options.baseReconnectMs ?? 800,
      this.options.maxReconnectMs ?? 20_000
    );
    this.reconnectAttempt += 1;
    this.setState('reconnecting', error);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (!this.manualDisconnect) this.openSocket(true);
    }, delayMs);
  }

  private sendFrame(frame: CloudRelayFrame): void {
    if (!this.socket || this.socket.readyState !== WS_READY_OPEN) {
      throw new Error('Host relay socket is not connected');
    }
    this.socket.send(JSON.stringify(frame));
  }

  private handleRawFrame(raw: string): void {
    let frame: RelayInboundWireFrame;
    try {
      frame = JSON.parse(raw) as RelayInboundWireFrame;
    } catch {
      return;
    }
    if (frame.type === 'sync.updated') {
      this.options.onSyncUpdated?.(frame);
      return;
    }
    switch (frame.type) {
      case 'relay.ping': {
        if (typeof frame.serverTimeMs === 'number' && Number.isFinite(frame.serverTimeMs)) {
          this.options.onServerTimeSample?.(frame.serverTimeMs);
        }
        if (this.socket && this.socket.readyState === WS_READY_OPEN) {
          this.sendFrame({ type: 'relay.pong', ts: frame.ts });
        }
        return;
      }
      case 'relay.pong': {
        if (typeof frame.serverTimeMs === 'number' && Number.isFinite(frame.serverTimeMs)) {
          this.options.onServerTimeSample?.(frame.serverTimeMs);
        }
        return;
      }
      case 'sync.delta': {
        if (typeof frame.serverTimeMs === 'number' && Number.isFinite(frame.serverTimeMs)) {
          this.options.onServerTimeSample?.(frame.serverTimeMs);
        }
        this.options.onSyncDelta?.(frame);
        return;
      }
      case 'relay.presence': {
        this.devices = frame.devices;
        this.hostE2eeByDeviceId.clear();
        for (const dev of frame.devices) {
          if (typeof dev.e2eeEnabled === 'boolean') {
            this.hostE2eeByDeviceId.set(dev.deviceId, dev.e2eeEnabled);
          }
        }
        this.options.onPresenceUpdate?.(frame.devices);
        return;
      }
      case 'relay.rpc_response': {
        if (frame.targetDeviceId && frame.targetDeviceId !== this.options.deviceId) return;
        if (typeof frame.e2eeEnabled === 'boolean' && frame.sourceDeviceId) {
          this.hostE2eeByDeviceId.set(frame.sourceDeviceId, frame.e2eeEnabled);
          this.options.onHostE2eeState?.(frame.sourceDeviceId, frame.e2eeEnabled);
        }
        const pending = this.pendingRpcs.get(frame.requestId);
        if (!pending) return;
        this.pendingRpcs.delete(frame.requestId);
        clearTimeout(pending.timer);
        const startEpoch = this.connectionEpoch;
        handleInboundRelayRpcResponse(
          frame,
          pending,
          this.options.getE2eePassphrase,
          this.options.resolveE2eeKey,
          () => this.connectionEpoch === startEpoch
        );
        return;
      }
      case 'relay.event': {
        if (frame.sourceDeviceId === this.options.deviceId) return;
        if (frame.targetDeviceId && frame.targetDeviceId !== this.options.deviceId) return;
        const startEpoch = this.connectionEpoch;
        handleInboundRelayEvent(frame, this.hostE2eeByDeviceId.get(frame.sourceDeviceId) === true, {
          getPassphrase: this.options.getE2eePassphrase,
          resolveE2eeKey: this.options.resolveE2eeKey,
          isConnectionActive: () => this.connectionEpoch === startEpoch,
          onRemoteEvent: this.options.onRemoteEvent,
          onEncryptedEventError: this.options.onEncryptedEventError
        });
        return;
      }
      default:
        return;
    }
  }

  private rejectAllPending(reason: string): void {
    for (const [reqId, entry] of this.pendingRpcs.entries()) {
      clearTimeout(entry.timer);
      entry.reject(new Error(reason));
      this.pendingRpcs.delete(reqId);
    }
  }

  async callRpc<TResult = unknown>(
    targetDeviceId: string,
    method: string,
    params?: unknown,
    timeoutMs?: number
  ): Promise<TResult> {
    const startEpoch = this.connectionEpoch;
    const startSocket = this.socket;
    if (!startSocket || startSocket.readyState !== WS_READY_OPEN) {
      throw new Error('Cannot send remote RPC while relay is offline');
    }
    this.requestCounter += 1;
    const requestId = `mob-rpc-${Date.now()}-${this.requestCounter}`;
    const passphrase = this.options.getE2eePassphrase?.();
    if (
      this.options.encryptOutboundRpc &&
      !passphrase &&
      this.hostE2eeByDeviceId.get(targetDeviceId) === true &&
      method !== 'project.list'
    ) {
      throw new Error('E2EE_REQUIRED: unlock sync passphrase before sending RPC to an E2EE-enabled host');
    }
    const shouldEncrypt = Boolean(this.options.encryptOutboundRpc && passphrase);
    const cachedSalt = this.options.getE2eeKdfSalt?.();
    const cachedKey =
      shouldEncrypt && passphrase && cachedSalt && this.options.resolveE2eeKey
        ? await this.options.resolveE2eeKey(passphrase, cachedSalt)
        : undefined;
    if (this.connectionEpoch !== startEpoch || this.socket !== startSocket || this.socket.readyState !== WS_READY_OPEN) {
      throw new Error('Relay connection switched before RPC dispatch');
    }
    const encryptedPayload = shouldEncrypt && passphrase
      ? await encryptE2eeEnvelope({ method, params: params ?? {} }, {
          passphrase,
          deviceId: this.options.deviceId,
          ...(cachedKey ? { kdfSaltBase64: cachedKey.kdfSaltBase64, cachedKey } : {})
        })
      : undefined;
    if (this.connectionEpoch !== startEpoch || this.socket !== startSocket || this.socket.readyState !== WS_READY_OPEN) {
      throw new Error('Relay connection switched before RPC dispatch');
    }
    const effectiveTimeout = timeoutMs ?? this.options.rpcTimeoutMs ?? 15_000;

    return new Promise<TResult>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingRpcs.delete(requestId);
        reject(new Error(`Remote RPC ${method} timed out after ${effectiveTimeout}ms`));
      }, effectiveTimeout);
      this.pendingRpcs.set(requestId, {
        resolve: (val) => resolve(val as TResult),
        reject,
        timer,
        targetDeviceId,
        method,
        encrypted: shouldEncrypt
      });
      try {
        this.sendFrame({
          type: 'relay.rpc_request',
          requestId,
          sourceDeviceId: this.options.deviceId,
          targetDeviceId,
          method: shouldEncrypt ? 'e2ee.encrypted' : method,
          ...(shouldEncrypt ? { encryptedPayload } : { params })
        });
      } catch (err) {
        clearTimeout(timer);
        this.pendingRpcs.delete(requestId);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  async listProjects(targetDeviceId: string): Promise<ProjectWorkspace[]> {
    const res = await this.callRpc<ProjectWorkspace[] | { projects: ProjectWorkspace[] }>(targetDeviceId, 'project.list', {});
    return Array.isArray(res) ? res : (res?.projects ?? []);
  }

  async listAgents(targetDeviceId: string, projectId: string): Promise<AgentInstanceSummary[]> {
    const res = await this.callRpc<AgentInstanceSummary[] | { agents: AgentInstanceSummary[] }>(targetDeviceId, 'agent.list', { projectId });
    return Array.isArray(res) ? res : (res?.agents ?? []);
  }

  async listAcpAgents(targetDeviceId: string): Promise<AcpAgentDescriptor[]> {
    const res = await this.callRpc<{ agents: AcpAgentDescriptor[] } | AcpAgentDescriptor[]>(targetDeviceId, 'acp.listAgents', {});
    return Array.isArray(res) ? res : (res?.agents ?? []);
  }

  async createAgent(targetDeviceId: string, params: AgentCreateRpcParams): Promise<AgentInstanceSummary> {
    const res = await this.callRpc<AgentInstanceSummary | { agent: AgentInstanceSummary }>(targetDeviceId, 'agent.create', params);
    return 'agent' in res ? res.agent : res;
  }

  getSessionHistory(targetDeviceId: string, params: SessionGetHistoryRpcParams): Promise<SessionGetHistoryRpcResult> {
    return this.callRpc<SessionGetHistoryRpcResult>(targetDeviceId, 'session.getHistory', params);
  }

  sendPrompt(targetDeviceId: string, params: SessionSendRpcParams): Promise<SessionSendRpcResult> {
    return this.callRpc<SessionSendRpcResult>(targetDeviceId, 'session.send', params);
  }

  abortSession(targetDeviceId: string, params: SessionAbortRpcParams): Promise<SessionAbortRpcResult> {
    return this.callRpc<SessionAbortRpcResult>(targetDeviceId, 'session.abort', params);
  }

  approveTool(targetDeviceId: string, params: SessionApproveToolRpcParams): Promise<SessionApproveToolRpcResult> {
    return this.callRpc<SessionApproveToolRpcResult>(targetDeviceId, 'session.approveTool', params);
  }

  answerChoice(targetDeviceId: string, params: SessionAnswerChoiceRpcParams): Promise<SessionAnswerChoiceRpcResult> {
    return this.callRpc<SessionAnswerChoiceRpcResult>(targetDeviceId, 'session.answerChoice', params);
  }

  async getSwarmSession(targetDeviceId: string, params: { projectId: string; agentId: string }): Promise<SwarmSessionSnapshot | null> {
    const res = await this.callRpc<{ swarm: SwarmSessionSnapshot | null }>(targetDeviceId, 'swarm.getSession', params);
    return res?.swarm ?? null;
  }

  async stopAllSwarm(targetDeviceId: string, params: { projectId: string; coordinatorAgentId: string }): Promise<SwarmSessionSnapshot | null> {
    const res = await this.callRpc<{ ok: boolean; swarm: SwarmSessionSnapshot | null }>(targetDeviceId, 'swarm.stopAll', params);
    return res?.swarm ?? null;
  }

  getWorkspaceGitDiff(targetDeviceId: string, params: { projectId: string; agentId?: string }): Promise<WorkspaceGitDiffRpcResult> {
    return this.callRpc<WorkspaceGitDiffRpcResult>(targetDeviceId, 'workspace.gitDiff', params);
  }
}
