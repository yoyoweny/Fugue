import type { IncomingMessage, ServerResponse } from 'node:http';
import type { CloudDeviceSummary, CloudRelayFrame } from '@fugue/protocol';
import { routeRelayFrame } from './relay/frame-router.js';
import { handleRelayHello } from './relay/hello-handler.js';
import { PreHelloGuard } from './relay/pre-hello-guard.js';
import { RelaySseManager } from './relay/sse-stream.js';
import type {
  CloudRelayHubOptions,
  CloudRelayStats,
  ConnectedDeviceSession
} from './relay/types.js';
import type {
  CloudStore,
  CloudSyncUpdatedFrame,
  CloudWireFrame,
  PushSender
} from './types.js';
import type { NativeWebSocket } from './ws-server.js';

export class CloudRelayHub {
  private readonly store: CloudStore;
  private readonly pushSender: PushSender;
  private readonly maxDevicesPerUser: number;
  private readonly heartbeatTimeoutMs: number;
  private readonly onPushError?: (err: unknown) => void;
  private readonly connectionsByUser = new Map<string, Set<ConnectedDeviceSession>>();
  private readonly preHelloGuard: PreHelloGuard;
  private readonly sseManager = new RelaySseManager();
  private readonly heartbeatTimer: ReturnType<typeof setInterval>;

  constructor(
    store: CloudStore,
    pushSender: PushSender,
    options: CloudRelayHubOptions = {}
  ) {
    this.store = store;
    this.pushSender = pushSender;
    this.maxDevicesPerUser = options.maxDevicesPerUser ?? 32;
    this.preHelloGuard = new PreHelloGuard({
      maxPerIp: options.maxPreHelloPerIp ?? 8,
      maxGlobal: options.maxPreHelloGlobal ?? 256,
      maxPerUser: this.maxDevicesPerUser,
      helloTimeoutMs: options.preHelloTimeoutMs ?? 10_000
    });
    const intervalMs = Math.max(10, options.heartbeatIntervalMs ?? 25_000);
    this.heartbeatTimeoutMs =
      options.heartbeatTimeoutMs ?? Math.max(intervalMs * 3, 75_000);
    if (options.onPushError) {
      this.onPushError = options.onPushError;
    }

    this.heartbeatTimer = setInterval(() => {
      this.runHeartbeatTick();
    }, intervalMs);
    this.heartbeatTimer.unref();
  }

  canAcceptPreHello(userId: string, clientIp: string): { ok: true } | { ok: false; reason: string } {
    return this.preHelloGuard.canAccept(userId, clientIp);
  }

  getStats(): CloudRelayStats {
    let connectedDevices = 0;
    for (const pool of this.connectionsByUser.values()) {
      for (const session of pool) {
        if (session.ws.isOpen && session.deviceId !== undefined) {
          connectedDevices += 1;
        }
      }
    }
    return {
      activeUsers: this.connectionsByUser.size,
      connectedDevices,
      pendingPreHello: this.preHelloGuard.totalPending,
      sseSubscribers: this.sseManager.totalSubscribers
    };
  }

  subscribeSse(params: {
    userId: string;
    deviceId?: string;
    afterSeq?: number;
    req: IncomingMessage;
    res: ServerResponse;
  }): () => void {
    return this.sseManager.subscribe({
      ...params,
      store: this.store
    });
  }

  private runHeartbeatTick(): void {
    const now = Date.now();
    for (const [userId, userPool] of this.connectionsByUser.entries()) {
      let evictedAny = false;
      for (const session of [...userPool]) {
        if (!session.ws.isOpen) {
          this.preHelloGuard.release(session);
          userPool.delete(session);
          continue;
        }
        if (now - session.lastSeenAt > this.heartbeatTimeoutMs) {
          this.preHelloGuard.release(session);
          session.replaced = true;
          userPool.delete(session);
          evictedAny = true;
          session.ws.close(4009, 'Heartbeat timeout', { forceDestroyGraceMs: 1_000 });
          if (session.deviceId) {
            this.store.touchDeviceLastSeen(userId, session.deviceId, now);
          }
          continue;
        }
        session.ws.sendJson({ type: 'relay.ping', ts: now, serverTimeMs: now });
        session.ws.sendPing();
      }
      if (userPool.size === 0) {
        this.connectionsByUser.delete(userId);
      }
      if (evictedAny) {
        this.broadcastPresence(userId);
      }
    }
    this.sseManager.sendHeartbeatAll(now);
  }

  attachConnection(
    userId: string,
    ws: NativeWebSocket,
    options: { afterSeq?: number; clientIp?: string } = {}
  ): void {
    const clientIp = options.clientIp ?? 'unknown';
    const session: ConnectedDeviceSession = {
      userId,
      ws,
      isHostNode: false,
      activeRunCount: 0,
      engines: [],
      lastSeenAt: Date.now(),
      replaced: false,
      ...(options.afterSeq !== undefined
        ? { catchupAfterSeq: options.afterSeq }
        : {})
    };

    let userPool = this.connectionsByUser.get(userId);
    if (!userPool) {
      userPool = new Set();
      this.connectionsByUser.set(userId, userPool);
    }
    userPool.add(session);

    this.preHelloGuard.track(session, clientIp, () => {
      if (session.deviceId !== undefined || session.replaced) {
        return;
      }
      session.replaced = true;
      const pool = this.connectionsByUser.get(userId);
      if (pool) {
        pool.delete(session);
        if (pool.size === 0) {
          this.connectionsByUser.delete(userId);
        }
      }
      session.ws.close(4008, 'Relay hello timeout', { forceDestroyGraceMs: 1_000 });
    });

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
      routeRelayFrame(
        {
          store: this.store,
          pushSender: this.pushSender,
          sseManager: this.sseManager,
          connectionsByUser: this.connectionsByUser,
          findOnlineSession: (uid, did) => this.findOnlineSession(uid, did),
          isDeviceOnline: (uid, did) => this.isDeviceOnline(uid, did),
          onHello: (sess, raw, now) => {
            handleRelayHello({
              store: this.store,
              maxDevicesPerUser: this.maxDevicesPerUser,
              connectionsByUser: this.connectionsByUser,
              session: sess,
              raw,
              now,
              broadcastPresence: (uid) => this.broadcastPresence(uid)
            });
            if (sess.deviceId !== undefined) {
              this.preHelloGuard.release(sess);
            }
          },
          ...(this.onPushError ? { onPushError: this.onPushError } : {})
        },
        session,
        parsed
      );
    });

    ws.onPong(() => {
      session.lastSeenAt = Date.now();
    });

    ws.onClose(() => {
      this.preHelloGuard.release(session);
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
    return Boolean(this.findOnlineSession(userId, deviceId));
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

  disconnectUser(userId: string, reason = 'Account deleted'): number {
    const pool = this.connectionsByUser.get(userId);
    let disconnected = 0;
    if (pool) {
      this.connectionsByUser.delete(userId);
      for (const session of [...pool]) {
        disconnected += 1;
        this.preHelloGuard.release(session);
        session.replaced = true;
        session.ws.close(4003, reason);
      }
    }
    this.sseManager.closeUser(userId);
    return disconnected;
  }

  broadcastPresence(userId: string): void {
    const frame: CloudWireFrame = {
      type: 'relay.presence',
      devices: this.listDevicesWithPresence(userId)
    };
    this.broadcastFrame(userId, frame);
    this.sseManager.broadcast(userId, 'relay.presence', frame);
  }

  broadcastSyncUpdated(userId: string, frame: CloudSyncUpdatedFrame): void {
    this.broadcastFrame(userId, frame, frame.updatedByDeviceId);
    this.sseManager.broadcast(userId, 'sync.updated', frame, {
      excludeDeviceId: frame.updatedByDeviceId,
      eventId: frame.revision
    });
  }

  broadcastSyncDelta(
    userId: string,
    frame: Extract<CloudRelayFrame, { type: 'sync.delta' }>
  ): void {
    this.broadcastFrame(userId, frame, frame.sourceDeviceId);
    this.sseManager.broadcast(userId, 'sync.delta', frame, {
      excludeDeviceId: frame.sourceDeviceId,
      eventId: frame.latestSeq
    });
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
        session.deviceId !== undefined &&
        (excludeDeviceId === undefined || session.deviceId !== excludeDeviceId)
      ) {
        session.ws.sendText(serialized);
      }
    }
  }

  closeAll(): void {
    clearInterval(this.heartbeatTimer);
    this.preHelloGuard.clearAll();
    for (const pool of this.connectionsByUser.values()) {
      for (const session of pool) {
        session.replaced = true;
        session.ws.close(1001, 'Server shutting down');
      }
    }
    this.connectionsByUser.clear();
    this.sseManager.closeAll();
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
}
