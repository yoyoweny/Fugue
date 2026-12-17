import {
  ALL_CLOUD_DEVICE_PLATFORMS,
  isValidAgentEngineType,
  type CloudDeviceEngineCapability,
  type CloudDevicePlatform,
  type CloudDeviceSummary,
  type CloudRelayFrame
} from '@fugue/protocol';
import { buildPushNotificationForAgentEvent } from './push-gateway.js';
import type {
  CloudStore,
  CloudSyncUpdatedFrame,
  CloudWireFrame,
  PushSender
} from './types.js';
import type { NativeWebSocket } from './ws-server.js';

const VALID_PLATFORMS = new Set<CloudDevicePlatform>(ALL_CLOUD_DEVICE_PLATFORMS);

interface ConnectedDeviceSession {
  userId: string;
  ws: NativeWebSocket;
  deviceId?: string;
  name?: string;
  platform?: CloudDevicePlatform;
  isHostNode: boolean;
  activeRunCount: number;
  engines: CloudDeviceEngineCapability[];
  appVersion?: string;
  lastSeenAt: number;
  replaced: boolean;
}

export class CloudRelayHub {
  private readonly store: CloudStore;
  private readonly pushSender: PushSender;
  private readonly maxDevicesPerUser: number;
  private readonly onPushError?: (err: unknown) => void;
  private readonly connectionsByUser = new Map<string, Set<ConnectedDeviceSession>>();
  private readonly heartbeatTimer: ReturnType<typeof setInterval>;

  constructor(
    store: CloudStore,
    pushSender: PushSender,
    options: {
      heartbeatIntervalMs?: number;
      maxDevicesPerUser?: number;
      onPushError?: (err: unknown) => void;
    } = {}
  ) {
    this.store = store;
    this.pushSender = pushSender;
    this.maxDevicesPerUser = options.maxDevicesPerUser ?? 32;
    if (options.onPushError) {
      this.onPushError = options.onPushError;
    }

    const intervalMs = options.heartbeatIntervalMs ?? 25_000;
    this.heartbeatTimer = setInterval(() => {
      const ts = Date.now();
      for (const userPool of this.connectionsByUser.values()) {
        for (const session of userPool) {
          if (session.ws.isOpen) {
            session.ws.sendJson({ type: 'relay.ping', ts, serverTimeMs: ts });
          }
        }
      }
    }, intervalMs);
    this.heartbeatTimer.unref();
  }

  attachConnection(userId: string, ws: NativeWebSocket): void {
    const session: ConnectedDeviceSession = {
      userId,
      ws,
      isHostNode: false,
      activeRunCount: 0,
      engines: [],
      lastSeenAt: Date.now(),
      replaced: false
    };

    let userPool = this.connectionsByUser.get(userId);
    if (!userPool) {
      userPool = new Set();
      this.connectionsByUser.set(userId, userPool);
    }
    userPool.add(session);

    ws.onMessage((data, isBinary) => {
      if (isBinary || typeof data !== 'string') {
        ws.close(1003, 'Binary frames are not supported');
        return;
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(data);
      } catch {
        ws.close(1002, 'Invalid JSON frame');
        return;
      }
      this.handleFrame(session, parsed);
    });

    ws.onPong(() => {
      session.lastSeenAt = Date.now();
    });

    ws.onClose(() => {
      const pool = this.connectionsByUser.get(userId);
      if (pool) {
        pool.delete(session);
        if (pool.size === 0) {
          this.connectionsByUser.delete(userId);
        }
      }
      if (!session.replaced && session.deviceId) {
        this.store.touchDeviceLastSeen(userId, session.deviceId, Date.now());
        this.broadcastPresence(userId);
      }
    });
  }

  isDeviceOnline(userId: string, deviceId: string): boolean {
    const pool = this.connectionsByUser.get(userId);
    if (!pool) {
      return false;
    }
    for (const session of pool) {
      if (session.deviceId === deviceId && session.ws.isOpen) {
        return true;
      }
    }
    return false;
  }

  listDevicesWithPresence(userId: string): CloudDeviceSummary[] {
    const persisted = this.store.listDevices(userId);
    const pool = this.connectionsByUser.get(userId);
    const liveMap = new Map<string, ConnectedDeviceSession>();
    if (pool) {
      for (const session of pool) {
        if (session.deviceId && session.ws.isOpen) {
          liveMap.set(session.deviceId, session);
        }
      }
    }
    return persisted.map((device) => {
      const live = liveMap.get(device.deviceId);
      if (!live) {
        return { ...device, online: false };
      }
      return {
        ...device,
        online: true,
        lastSeenAt: live.lastSeenAt,
        isHostNode: live.isHostNode,
        activeRunCount: live.activeRunCount,
        engines: live.engines
      };
    });
  }

  disconnectDevice(userId: string, deviceId: string, reason = 'Device removed'): void {
    const pool = this.connectionsByUser.get(userId);
    if (!pool) {
      return;
    }
    let disconnected = false;
    for (const session of [...pool]) {
      if (session.deviceId === deviceId) {
        disconnected = true;
        session.replaced = true;
        pool.delete(session);
        session.ws.close(4001, reason);
      }
    }
    if (pool.size === 0) {
      this.connectionsByUser.delete(userId);
    }
    if (disconnected) {
      this.store.touchDeviceLastSeen(userId, deviceId, Date.now());
    }
    this.broadcastPresence(userId);
  }

  broadcastPresence(userId: string): void {
    const pool = this.connectionsByUser.get(userId);
    if (!pool || pool.size === 0) {
      return;
    }
    this.broadcastFrame(userId, {
      type: 'relay.presence',
      devices: this.listDevicesWithPresence(userId)
    });
  }

  broadcastSyncUpdated(userId: string, frame: CloudSyncUpdatedFrame): void {
    this.broadcastFrame(userId, frame, frame.updatedByDeviceId);
  }

  broadcastSyncDelta(
    userId: string,
    frame: Extract<CloudRelayFrame, { type: 'sync.delta' }>
  ): void {
    this.broadcastFrame(userId, frame, frame.sourceDeviceId);
  }

  private broadcastFrame(
    userId: string,
    frame: CloudWireFrame,
    excludeDeviceId?: string
  ): void {
    const pool = this.connectionsByUser.get(userId);
    if (!pool || pool.size === 0) {
      return;
    }
    const serialized = JSON.stringify(frame);
    for (const session of pool) {
      if (
        session.ws.isOpen &&
        (excludeDeviceId === undefined || session.deviceId !== excludeDeviceId)
      ) {
        session.ws.sendText(serialized);
      }
    }
  }

  closeAll(): void {
    clearInterval(this.heartbeatTimer);
    for (const pool of this.connectionsByUser.values()) {
      for (const session of pool) {
        session.replaced = true;
        session.ws.close(1001, 'Server shutting down');
      }
    }
    this.connectionsByUser.clear();
  }

  private findOnlineSession(
    userId: string,
    deviceId: string
  ): ConnectedDeviceSession | undefined {
    const pool = this.connectionsByUser.get(userId);
    if (!pool) {
      return undefined;
    }
    for (const session of pool) {
      if (session.deviceId === deviceId && session.ws.isOpen) {
        return session;
      }
    }
    return undefined;
  }

  private handleFrame(session: ConnectedDeviceSession, raw: unknown): void {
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
      this.handleHello(session, raw as Record<string, unknown>, now);
      return;
    }

    if (!session.deviceId) {
      session.ws.close(4002, 'Must send relay.hello before relaying messages');
      return;
    }

    if (frame.type === 'relay.rpc_request') {
      const req = frame as Extract<CloudRelayFrame, { type: 'relay.rpc_request' }>;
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
          targetDeviceId: session.deviceId,
          ok: false,
          error: { code: 403, message: 'sourceDeviceId mismatch' }
        });
        return;
      }
      const target = this.findOnlineSession(session.userId, req.targetDeviceId);
      if (!target) {
        session.ws.sendJson({
          type: 'relay.rpc_response',
          requestId: req.requestId,
          sourceDeviceId: req.targetDeviceId,
          targetDeviceId: session.deviceId,
          ok: false,
          error: { code: 404, message: 'Target device is offline or unavailable' }
        });
        return;
      }
      target.ws.sendJson(req);
      return;
    }

    if (frame.type === 'relay.rpc_response') {
      const res = frame as Extract<CloudRelayFrame, { type: 'relay.rpc_response' }>;
      if (
        typeof res.requestId !== 'string' ||
        typeof res.targetDeviceId !== 'string' ||
        res.sourceDeviceId !== session.deviceId
      ) {
        return;
      }
      const target = this.findOnlineSession(session.userId, res.targetDeviceId);
      if (target) {
        target.ws.sendJson(res);
      }
      return;
    }

    if (frame.type === 'relay.event') {
      const ev = frame as Extract<CloudRelayFrame, { type: 'relay.event' }>;
      if (ev.sourceDeviceId !== session.deviceId) {
        return;
      }
      const pool = this.connectionsByUser.get(session.userId);
      if (pool) {
        const serialized = JSON.stringify(ev);
        if (typeof ev.targetDeviceId === 'string' && ev.targetDeviceId.length > 0) {
          const target = this.findOnlineSession(session.userId, ev.targetDeviceId);
          if (target) {
            target.ws.sendText(serialized);
          }
        } else {
          for (const candidate of pool) {
            if (candidate.deviceId !== session.deviceId && candidate.ws.isOpen) {
              candidate.ws.sendText(serialized);
            }
          }
        }
      }

      if (session.isHostNode && ev.envelope) {
        this.maybeDispatchOfflineMobilePush(session, ev.envelope);
      }
    }
  }

  private handleHello(
    session: ConnectedDeviceSession,
    raw: Record<string, unknown>,
    now: number
  ): void {
    const deviceId =
      typeof raw.deviceId === 'string' ? raw.deviceId.trim() : '';
    const name = typeof raw.name === 'string' ? raw.name.trim() : '';
    const platform =
      typeof raw.platform === 'string' &&
      VALID_PLATFORMS.has(raw.platform as CloudDevicePlatform)
        ? (raw.platform as CloudDevicePlatform)
        : null;
    if (!deviceId || !name || !platform) {
      session.ws.close(4003, 'Invalid relay.hello payload');
      return;
    }

    const isHostNode = Boolean(raw.isHostNode);
    const activeRunCount =
      typeof raw.activeRunCount === 'number' &&
      Number.isFinite(raw.activeRunCount) &&
      raw.activeRunCount >= 0
        ? Math.floor(raw.activeRunCount)
        : 0;
    const appVersion =
      typeof raw.appVersion === 'string' && raw.appVersion.trim().length > 0
        ? raw.appVersion.trim()
        : undefined;

    const engines: CloudDeviceEngineCapability[] = [];
    if (Array.isArray(raw.engines)) {
      for (const item of raw.engines) {
        if (!item || typeof item !== 'object') {
          continue;
        }
        const entry = item as Record<string, unknown>;
        if (
          typeof entry.engineType === 'string' &&
          isValidAgentEngineType(entry.engineType) &&
          typeof entry.displayName === 'string' &&
          typeof entry.available === 'boolean'
        ) {
          engines.push({
            engineType: entry.engineType,
            displayName: entry.displayName,
            available: entry.available,
            ...(typeof entry.modelId === 'string' && entry.modelId.trim().length > 0
              ? { modelId: entry.modelId.trim() }
              : {})
          });
        }
      }
    }

    try {
      this.store.upsertDevice({
        userId: session.userId,
        deviceId,
        name,
        platform,
        isHostNode,
        activeRunCount,
        engines,
        ...(appVersion !== undefined ? { appVersion } : {}),
        maxDevicesPerUser: this.maxDevicesPerUser,
        now
      });
    } catch (err) {
      const pool = this.connectionsByUser.get(session.userId);
      if (pool) {
        pool.delete(session);
        if (pool.size === 0) {
          this.connectionsByUser.delete(session.userId);
        }
      }
      session.ws.close(
        4008,
        err instanceof Error ? err.message : 'Device limit reached'
      );
      return;
    }

    // Replace any stale connection holding the same (userId, deviceId).
    const pool = this.connectionsByUser.get(session.userId);
    if (pool) {
      for (const other of [...pool]) {
        if (other !== session && other.deviceId === deviceId) {
          other.replaced = true;
          pool.delete(other);
          other.ws.close(4000, 'Superseded by new connection for this deviceId');
        }
      }
    }

    session.deviceId = deviceId;
    session.name = name;
    session.platform = platform;
    session.isHostNode = isHostNode;
    session.activeRunCount = activeRunCount;
    session.engines = engines;
    if (appVersion !== undefined) {
      session.appVersion = appVersion;
    } else {
      delete session.appVersion;
    }

    this.broadcastPresence(session.userId);
  }

  private maybeDispatchOfflineMobilePush(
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

    const pushTokens = this.store.listPushTokens(hostSession.userId);
    if (pushTokens.length === 0) {
      return;
    }

    for (const target of pushTokens) {
      if (this.isDeviceOnline(hostSession.userId, target.deviceId)) {
        // Mobile app already has an active foreground/WS connection.
        continue;
      }
      void this.pushSender.send(target, notification).catch((err) => {
        this.onPushError?.(err);
      });
    }
  }
}
