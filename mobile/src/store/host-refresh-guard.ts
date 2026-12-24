import type { CloudDeviceSummary, SwarmSessionSnapshot } from '@fugue/protocol';
import { trackReconnectCatchupMs } from '../core/mobile-diagnostics';
import { POCKET_DIRECT_NODE_ID } from '../core/mobile-types';
import type { MobileStoreInternals } from './types';

export function attachFetchedSwarmToHostAgent(
  store: MobileStoreInternals,
  deviceId: string,
  agentId: string,
  swarm: SwarmSessionSnapshot | null
): void {
  const cache = store.snapshot.hostWorkspaces[deviceId];
  if (!cache) return;
  store.updateSnapshot({
    hostWorkspaces: {
      ...store.snapshot.hostWorkspaces,
      [deviceId]: { ...cache, activeSwarmByAgent: { ...cache.activeSwarmByAgent, [agentId]: swarm } }
    }
  });
}

const inFlightRefreshesByStore = new WeakMap<MobileStoreInternals, Map<string, Promise<void>>>();
const pendingReconnectRefreshStores = new WeakSet<MobileStoreInternals>();

function getStoreRefreshMap(store: MobileStoreInternals): Map<string, Promise<void>> {
  let map = inFlightRefreshesByStore.get(store);
  if (!map) {
    map = new Map<string, Promise<void>>();
    inFlightRefreshesByStore.set(store, map);
  }
  return map;
}

/**
 * Clears stale pre-disconnect refresh promises synchronously and marks the store
 * as needing an automatic workspace catch-up refresh on the next live connection.
 */
export function resetInFlightRefreshesForDisconnect(store: MobileStoreInternals): void {
  inFlightRefreshesByStore.get(store)?.clear();
  pendingReconnectRefreshStores.add(store);
}

/**
 * Deduplicates concurrent `refreshHostWorkspace` calls for the same device so
 * simultaneous `relay.connected` and `relay.presence` triggers issue only one RPC burst.
 */
export function runDedupedHostRefresh(
  store: MobileStoreInternals,
  deviceId: string,
  runner: () => Promise<void>
): Promise<void> {
  let isReconnectCatchup = false;
  if (deviceId === store.snapshot.selectedNodeId && store.snapshot.relayState === 'connected') {
    isReconnectCatchup = pendingReconnectRefreshStores.has(store);
    pendingReconnectRefreshStores.delete(store);
  }
  const map = getStoreRefreshMap(store);
  const existing = map.get(deviceId);
  if (existing) {
    return existing;
  }
  const startedAt = isReconnectCatchup ? store.nowFn() : 0;
  const trackedRunner = isReconnectCatchup
    ? () =>
        runner().then(
          () => {
            trackReconnectCatchupMs(store.nowFn() - startedAt, true);
          },
          (err) => {
            trackReconnectCatchupMs(store.nowFn() - startedAt, false);
            throw err;
          }
        )
    : runner;
  const promise = trackedRunner().finally(() => {
    if (map.get(deviceId) === promise) {
      map.delete(deviceId);
    }
  });
  map.set(deviceId, promise);
  return promise;
}

export function maybeAutoRefreshSelectedCloudHost(store: MobileStoreInternals): void {
  const nodeId = store.snapshot.selectedNodeId;
  if (nodeId === POCKET_DIRECT_NODE_ID || store.isLanNode(nodeId) || !store.isHostReachable(nodeId)) {
    return;
  }
  void store.refreshHostWorkspace(nodeId, { silent: true }).catch(() => undefined);
}

export function reconcileHostE2eeLocksFromPresence(
  store: MobileStoreInternals,
  cloudDevices: readonly CloudDeviceSummary[],
  prevSelectedOnline: boolean
): {
  nextLockedByDeviceId: Record<string, 'locked' | 'decrypt_failed'>;
  shouldAutoRefreshSelected: boolean;
} {
  const nextLockedByDeviceId = { ...store.snapshot.hostE2eeLockedByDeviceId };
  for (const device of cloudDevices) {
    if (!device.isHostNode) continue;
    if (device.e2eeEnabled === false) {
      delete nextLockedByDeviceId[device.deviceId];
    } else if (device.e2eeEnabled === true && !(store.snapshot.e2eeUnlocked && store.e2eePassphrase)) {
      if (nextLockedByDeviceId[device.deviceId] !== 'decrypt_failed') {
        nextLockedByDeviceId[device.deviceId] = 'locked';
      }
    }
  }

  const selectedId = store.snapshot.selectedNodeId;
  const selectedCloud = cloudDevices.find((d) => d.deviceId === selectedId);
  const cache = store.snapshot.hostWorkspaces[selectedId];
  const shouldAutoRefreshSelected =
    selectedId !== POCKET_DIRECT_NODE_ID &&
    !store.isLanNode(selectedId) &&
    store.snapshot.relayState === 'connected' &&
    Boolean(selectedCloud?.online) &&
    (!prevSelectedOnline || !cache?.selectedAgentId || pendingReconnectRefreshStores.has(store));

  return { nextLockedByDeviceId, shouldAutoRefreshSelected };
}

export function handleStoreHostE2eeState(
  store: MobileStoreInternals,
  sourceDeviceId: string,
  e2eeEnabled: boolean
): void {
  const nextLocked = { ...store.snapshot.hostE2eeLockedByDeviceId };
  let lockChanged = false;
  if (!e2eeEnabled) {
    if (sourceDeviceId in nextLocked) {
      delete nextLocked[sourceDeviceId];
      lockChanged = true;
    }
  } else if (!(store.snapshot.e2eeUnlocked && store.e2eePassphrase) && nextLocked[sourceDeviceId] !== 'decrypt_failed') {
    if (nextLocked[sourceDeviceId] !== 'locked') {
      nextLocked[sourceDeviceId] = 'locked';
      lockChanged = true;
    }
  }

  let devicesChanged = false;
  const nextHostDevices = store.snapshot.hostDevices.map((d) => {
    if (d.deviceId !== sourceDeviceId || d.e2eeEnabled === e2eeEnabled) return d;
    devicesChanged = true;
    return { ...d, e2eeEnabled };
  });
  const nextAccountDevices = store.snapshot.accountDevices.map((d) => {
    if (d.deviceId !== sourceDeviceId || d.e2eeEnabled === e2eeEnabled) return d;
    devicesChanged = true;
    return { ...d, e2eeEnabled };
  });

  if (lockChanged || devicesChanged) {
    store.updateSnapshot(
      {
        ...(lockChanged ? { hostE2eeLockedByDeviceId: nextLocked } : {}),
        ...(devicesChanged
          ? { hostDevices: nextHostDevices, accountDevices: nextAccountDevices }
          : {})
      },
      false
    );
  }
}

export function handleStoreEncryptedEventError(
  store: MobileStoreInternals,
  sourceDeviceId: string,
  reason: 'locked' | 'decrypt_failed',
  error?: Error
): void {
  store.recordLog(
    'relay',
    'warn',
    reason === 'locked'
      ? `Encrypted relay event from ${sourceDeviceId} requires E2EE passphrase unlock`
      : `Failed to decrypt relay event from ${sourceDeviceId}`,
    error?.message
  );
  if (store.snapshot.hostE2eeLockedByDeviceId[sourceDeviceId] === reason) {
    return;
  }
  store.updateSnapshot(
    {
      hostE2eeLockedByDeviceId: {
        ...store.snapshot.hostE2eeLockedByDeviceId,
        [sourceDeviceId]: reason
      }
    },
    false
  );
}
