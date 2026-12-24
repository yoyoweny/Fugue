import type { CloudRelayFrame } from '@fugue/protocol';
import { buildPushNotificationForAgentEvent } from '../push-gateway.js';
import type { CloudStore, PushSender } from '../types.js';
import type { RelaySseManager } from './sse-stream.js';
import type { ConnectedDeviceSession } from './types.js';

export interface RelayFrameRouterDeps {
  store: CloudStore;
  pushSender: PushSender;
  sseManager: RelaySseManager;
  connectionsByUser: Map<string, Set<ConnectedDeviceSession>>;
  findOnlineSession: (userId: string, deviceId: string) => ConnectedDeviceSession | undefined;
  isDeviceOnline: (userId: string, deviceId: string) => boolean;
  onHello: (session: ConnectedDeviceSession, raw: Record<string, unknown>, now: number) => void;
  onPushError?: (err: unknown) => void;
}

export function routeRelayFrame(
  deps: RelayFrameRouterDeps,
  session: ConnectedDeviceSession,
  raw: unknown
): void {
  if (!raw || typeof raw !== 'object') {
    return;
  }
  const frame = raw as Partial<CloudRelayFrame>;
  const now = Date.now();
  session.lastSeenAt = now;

  if (frame.type === 'relay.ping') {
    session.ws.sendJson({
      type: 'relay.pong',
      ts: typeof frame.ts === 'number' ? frame.ts : now,
      serverTimeMs: now
    });
    return;
  }
  if (frame.type === 'relay.pong') {
    return;
  }
  if (frame.type === 'relay.hello') {
    deps.onHello(session, raw as Record<string, unknown>, now);
    return;
  }
  if (!session.deviceId) {
    session.ws.close(4002, 'Must send relay.hello before relaying messages');
    return;
  }
  if (frame.type === 'relay.rpc_request') {
    handleRpcRequest(deps, session, frame as Extract<CloudRelayFrame, { type: 'relay.rpc_request' }>);
    return;
  }
  if (frame.type === 'relay.rpc_response') {
    const res = frame as Extract<CloudRelayFrame, { type: 'relay.rpc_response' }>;
    if (
      typeof res.requestId === 'string' &&
      typeof res.targetDeviceId === 'string' &&
      res.sourceDeviceId === session.deviceId
    ) {
      deps.findOnlineSession(session.userId, res.targetDeviceId)?.ws.sendJson(res);
    }
    return;
  }
  if (frame.type === 'relay.event') {
    handleRelayEvent(deps, session, frame as Extract<CloudRelayFrame, { type: 'relay.event' }>);
  }
}

function handleRpcRequest(
  deps: RelayFrameRouterDeps,
  session: ConnectedDeviceSession,
  req: Extract<CloudRelayFrame, { type: 'relay.rpc_request' }>
): void {
  if (
    typeof req.requestId !== 'string' ||
    typeof req.targetDeviceId !== 'string' ||
    typeof req.method !== 'string'
  ) {
    return;
  }
  if (req.sourceDeviceId !== session.deviceId) {
    session.ws.sendJson({
      type: 'relay.rpc_response',
      requestId: req.requestId,
      sourceDeviceId: req.targetDeviceId,
      targetDeviceId: session.deviceId ?? '',
      ok: false,
      error: { code: 403, message: 'sourceDeviceId mismatch' }
    });
    return;
  }
  const target = deps.findOnlineSession(session.userId, req.targetDeviceId);
  if (!target) {
    session.ws.sendJson({
      type: 'relay.rpc_response',
      requestId: req.requestId,
      sourceDeviceId: req.targetDeviceId,
      targetDeviceId: session.deviceId ?? '',
      ok: false,
      error: { code: 404, message: 'Target device is offline or unavailable' }
    });
    return;
  }
  target.ws.sendJson(req);
}

function handleRelayEvent(
  deps: RelayFrameRouterDeps,
  session: ConnectedDeviceSession,
  ev: Extract<CloudRelayFrame, { type: 'relay.event' }>
): void {
  if (ev.sourceDeviceId !== session.deviceId) {
    return;
  }
  const pool = deps.connectionsByUser.get(session.userId);
  if (pool) {
    const serialized = JSON.stringify(ev);
    if (typeof ev.targetDeviceId === 'string' && ev.targetDeviceId.length > 0) {
      deps.findOnlineSession(session.userId, ev.targetDeviceId)?.ws.sendText(serialized);
    } else {
      for (const candidate of pool) {
        if (
          candidate.deviceId !== undefined &&
          candidate.deviceId !== session.deviceId &&
          candidate.ws.isOpen
        ) {
          candidate.ws.sendText(serialized);
        }
      }
    }
  }
  deps.sseManager.broadcast(session.userId, 'relay.event', ev, {
    excludeDeviceId: session.deviceId
  });
  if (session.isHostNode && ev.envelope) {
    maybeDispatchOfflineMobilePush(deps, session, ev.envelope);
  }
}

function maybeDispatchOfflineMobilePush(
  deps: RelayFrameRouterDeps,
  hostSession: ConnectedDeviceSession,
  envelope: Parameters<typeof buildPushNotificationForAgentEvent>[0]['envelope']
): void {
  const notification = buildPushNotificationForAgentEvent({
    hostDeviceId: hostSession.deviceId ?? '',
    hostDeviceName: hostSession.name ?? 'Fugue Desktop',
    envelope
  });
  if (!notification) {
    return;
  }
  const pushTokens = deps.store.listPushTokens(hostSession.userId);
  for (const target of pushTokens) {
    if (deps.isDeviceOnline(hostSession.userId, target.deviceId)) {
      continue;
    }
    void deps.pushSender.send(target, notification).catch((err) => {
      deps.onPushError?.(err);
    });
  }
}
