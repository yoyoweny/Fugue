import type { CloudDeviceSummary, CloudRelayFrame } from '@fugue/protocol';
import { encryptE2eeEnvelope } from './e2ee-helpers.js';
import type { CloudHttpClient } from './http-client.js';
import {
  CloudHttpStatusError,
  DEFAULT_REMOTE_RPC_TIMEOUT_MS,
  isRecord,
  type UnlockedE2eeState
} from './types.js';

export const DEFAULT_RELAY_HEARTBEAT_INTERVAL_MS = 25_000;
export const DEFAULT_RELAY_HEARTBEAT_TIMEOUT_MS = 15_000;

export function buildRelayHelloFrame(self: CloudDeviceSummary): CloudRelayFrame {
  return {
    type: 'relay.hello',
    deviceId: self.deviceId,
    name: self.name,
    platform: self.platform,
    isHostNode: self.isHostNode,
    activeRunCount: self.activeRunCount,
    engines: self.engines,
    ...(self.appVersion !== undefined ? { appVersion: self.appVersion } : {}),
    ...(self.e2eeEnabled !== undefined ? { e2eeEnabled: self.e2eeEnabled } : {})
  };
}

export function extractRelayMessageText(data: unknown): string | undefined {
  if (typeof data === 'string') return data;
  if (Buffer.isBuffer(data)) return data.toString('utf8');
  return undefined;
}

export function computeRelayReconnectDelayMs(attempts: number, baseMs = 1_000): number {
  const safeBase = baseMs > 0 ? baseMs : 1_000;
  const baseDelay = Math.min(30_000, safeBase * Math.pow(2, Math.min(5, attempts)));
  return baseDelay + Math.floor(Math.random() * Math.min(400, safeBase));
}

export function resolveRemoteRpcTimeoutMs(method: string): number {
  if (method === 'acp.installAgent' || method === 'acp.updateAgent') return 900_000;
  if (method === 'acp.uninstallAgent') return 60_000;
  return DEFAULT_REMOTE_RPC_TIMEOUT_MS;
}

export function buildRelayRpcRequestFrame(params: {
  requestId: string;
  sourceDeviceId: string;
  targetDeviceId: string;
  method: string;
  rpcParams: unknown;
  unlocked?: UnlockedE2eeState;
  calibratedNowMs: number;
}): CloudRelayFrame {
  if (params.unlocked) {
    return {
      type: 'relay.rpc_request',
      requestId: params.requestId,
      sourceDeviceId: params.sourceDeviceId,
      targetDeviceId: params.targetDeviceId,
      method: 'e2ee.encrypted',
      encryptedPayload: encryptE2eeEnvelope({
        payload: { method: params.method, params: params.rpcParams ?? {} },
        key: params.unlocked.key,
        kdfSaltBase64: params.unlocked.kdfSaltBase64,
        keyFingerprint: params.unlocked.keyFingerprint,
        revision: 1,
        deviceId: params.sourceDeviceId,
        now: params.calibratedNowMs
      })
    };
  }
  return {
    type: 'relay.rpc_request',
    requestId: params.requestId,
    sourceDeviceId: params.sourceDeviceId,
    targetDeviceId: params.targetDeviceId,
    method: params.method,
    ...(params.rpcParams !== undefined ? { params: params.rpcParams } : {})
  };
}

const RELAY_AUTH_FAILURE_RE =
  /\b401\b|unauthori[sz]ed|invalid[_\s-]?token|token[_\s-]?expired|auth(?:entication)?[_\s-]?(?:failed|required|rejected)/i;

export function isRelayAuthFailureEvent(ev: unknown): boolean {
  if (!isRecord(ev)) return false;
  const code = typeof ev.code === 'number' ? ev.code : undefined;
  if (code === 4001 || code === 4401) return true;
  const parts: string[] = [];
  if (typeof ev.reason === 'string') parts.push(ev.reason);
  if (typeof ev.message === 'string') parts.push(ev.message);
  if (ev.error instanceof Error) parts.push(ev.error.message);
  else if (isRecord(ev.error) && typeof ev.error.message === 'string') parts.push(ev.error.message);
  if (code === 1008 && (parts.length === 0 || RELAY_AUTH_FAILURE_RE.test(parts.join(' ')))) {
    return true;
  }
  return parts.length > 0 && RELAY_AUTH_FAILURE_RE.test(parts.join(' '));
}

export async function probeRelayAuthUnauthorized(params: {
  httpClient: { requestJson?: CloudHttpClient['requestJson'] };
  serverUrl: string;
  accessToken: string;
  timeoutMs?: number;
}): Promise<boolean> {
  if (typeof params.httpClient.requestJson !== 'function' || !params.accessToken) {
    return false;
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  const probeP = params.httpClient
    .requestJson<unknown>({
      serverUrl: params.serverUrl,
      path: '/v1/me',
      method: 'GET',
      authenticated: false,
      bearerToken: params.accessToken
    })
    .then(
      () => false,
      (err) => err instanceof CloudHttpStatusError && err.status === 401
    );
  const timeoutP = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(false), params.timeoutMs ?? 5_000);
    timer.unref?.();
  });
  try {
    return await Promise.race([probeP, timeoutP]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export class RelayHeartbeatMonitor {
  private readonly intervalMs: number;
  private readonly timeoutMs: number;
  private readonly nowFn: () => number;
  private intervalTimer: ReturnType<typeof setInterval> | undefined;
  private pongTimer: ReturnType<typeof setTimeout> | undefined;
  private awaitingPong = false;

  constructor(options: {
    intervalMs?: number;
    timeoutMs?: number;
    nowFn: () => number;
  }) {
    this.intervalMs =
      options.intervalMs !== undefined && options.intervalMs > 0
        ? options.intervalMs
        : DEFAULT_RELAY_HEARTBEAT_INTERVAL_MS;
    this.timeoutMs =
      options.timeoutMs !== undefined && options.timeoutMs > 0
        ? options.timeoutMs
        : DEFAULT_RELAY_HEARTBEAT_TIMEOUT_MS;
    this.nowFn = options.nowFn;
  }

  start(params: {
    sendPing: (frame: Extract<CloudRelayFrame, { type: 'relay.ping' }>) => void;
    onTimeout: () => void;
  }): void {
    this.stop();
    this.intervalTimer = setInterval(() => {
      if (this.awaitingPong) {
        this.stop();
        params.onTimeout();
        return;
      }
      this.awaitingPong = true;
      try {
        params.sendPing({ type: 'relay.ping', ts: this.nowFn() });
      } catch {
        this.stop();
        params.onTimeout();
        return;
      }
      if (this.pongTimer) clearTimeout(this.pongTimer);
      this.pongTimer = setTimeout(() => {
        if (!this.awaitingPong) return;
        this.stop();
        params.onTimeout();
      }, this.timeoutMs);
      this.pongTimer.unref?.();
    }, this.intervalMs);
    this.intervalTimer.unref?.();
  }

  markActivity(): void {
    this.awaitingPong = false;
    if (this.pongTimer) {
      clearTimeout(this.pongTimer);
      this.pongTimer = undefined;
    }
  }

  stop(): void {
    this.awaitingPong = false;
    if (this.intervalTimer) {
      clearInterval(this.intervalTimer);
      this.intervalTimer = undefined;
    }
    if (this.pongTimer) {
      clearTimeout(this.pongTimer);
      this.pongTimer = undefined;
    }
  }
}
