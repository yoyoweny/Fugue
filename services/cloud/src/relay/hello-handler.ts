import {
  ALL_CLOUD_DEVICE_PLATFORMS,
  isValidAgentEngineType,
  type CloudDeviceEngineCapability,
  type CloudDevicePlatform
} from '@fugue/protocol';
import type { CloudStore } from '../types.js';
import type { ConnectedDeviceSession } from './types.js';

const VALID_PLATFORMS = new Set<CloudDevicePlatform>(ALL_CLOUD_DEVICE_PLATFORMS);

function parseEnginesList(rawEngines: unknown): CloudDeviceEngineCapability[] {
  const engines: CloudDeviceEngineCapability[] = [];
  if (!Array.isArray(rawEngines)) {
    return engines;
  }
  for (const item of rawEngines) {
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
  return engines;
}

export function replayRelayDeltaCatchup(
  store: CloudStore,
  session: ConnectedDeviceSession,
  afterSeq: number
): void {
  let cursor = afterSeq;
  for (let pageCount = 0; pageCount < 50; pageCount += 1) {
    if (!session.ws.isOpen) {
      return;
    }
    const pulled = store.pullDelta(session.userId, {
      afterSeq: cursor,
      limit: 500,
      serverTimeMs: Date.now()
    });
    if (pulled.items.length === 0 && pulled.events.length === 0) {
      break;
    }
    session.ws.sendJson({
      type: 'sync.delta',
      serverTimeMs: pulled.serverTimeMs,
      latestSeq: pulled.latestSeq,
      sourceDeviceId: 'cloud-catchup',
      ...(pulled.items.length > 0 ? { items: pulled.items } : {}),
      ...(pulled.events.length > 0 ? { events: pulled.events } : {})
    });
    if (!pulled.hasMore || pulled.latestSeq <= cursor) {
      break;
    }
    cursor = pulled.latestSeq;
  }
}

export function handleRelayHello(params: {
  store: CloudStore;
  maxDevicesPerUser: number;
  connectionsByUser: Map<string, Set<ConnectedDeviceSession>>;
  session: ConnectedDeviceSession;
  raw: Record<string, unknown>;
  now: number;
  broadcastPresence: (userId: string) => void;
}): void {
  const {
    store,
    maxDevicesPerUser,
    connectionsByUser,
    session,
    raw,
    now,
    broadcastPresence
  } = params;

  const deviceId = typeof raw.deviceId === 'string' ? raw.deviceId.trim() : '';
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
  const engines = parseEnginesList(raw.engines);

  try {
    store.upsertDevice({
      userId: session.userId,
      deviceId,
      name,
      platform,
      isHostNode,
      activeRunCount,
      engines,
      ...(appVersion !== undefined ? { appVersion } : {}),
      maxDevicesPerUser,
      now
    });
  } catch (err) {
    const pool = connectionsByUser.get(session.userId);
    if (pool) {
      pool.delete(session);
      if (pool.size === 0) {
        connectionsByUser.delete(session.userId);
      }
    }
    session.ws.close(4008, err instanceof Error ? err.message : 'Device limit reached');
    return;
  }

  const pool = connectionsByUser.get(session.userId);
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

  broadcastPresence(session.userId);

  const helloAfterSeq =
    typeof raw.afterSeq === 'number' &&
    Number.isSafeInteger(raw.afterSeq) &&
    raw.afterSeq >= 0
      ? raw.afterSeq
      : session.catchupAfterSeq;
  if (helloAfterSeq !== undefined) {
    replayRelayDeltaCatchup(store, session, helloAfterSeq);
  }
}
