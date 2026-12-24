import type {
  AcpAgentDescriptor,
  AcpAgentInstallProgress,
  AcpAgentInstallState,
  AcpCancelAgentTaskRpcParams,
  AcpCancelAgentTaskRpcResult,
  AcpCheckAgentUpdatesRpcParams,
  AcpCheckAgentUpdatesRpcResult,
  AcpConfigureAgentRpcParams,
  AcpConfigureAgentRpcResult,
  AcpInstallAgentRpcParams,
  AcpInstallAgentRpcResult,
  AcpSetRegistryMirrorRpcParams,
  AcpSetRegistryMirrorRpcResult,
  AcpUninstallAgentRpcParams,
  AcpUninstallAgentRpcResult,
  AcpUpdateAgentRpcParams,
  AcpUpdateAgentRpcResult
} from '@fugue/protocol';
import { createEmptyHostCache } from './selectors';
import type { MobileStoreInternals } from './types';

const DEFAULT_LIFECYCLE_RPC_TIMEOUT_MS = 15_000;
const LONG_LIFECYCLE_RPC_TIMEOUT_MS = 900_000;
const MEDIUM_LIFECYCLE_RPC_TIMEOUT_MS = 60_000;

function handleLifecycleFailure(
  store: MobileStoreInternals,
  deviceId: string,
  agentId: string,
  operation: AcpAgentInstallProgress['operation'],
  err: unknown
): never {
  applyHostAcpLifecycleProgressEvent(store, deviceId, {
    agentId,
    operation,
    phase: 'failed',
    error: err instanceof Error ? err.message : String(err),
    updatedAt: store.nowFn()
  });
  throw err;
}

function isTerminalLifecycleProgress(progress: AcpAgentInstallProgress): boolean {
  return progress.phase === 'done' || progress.phase === 'cancelled';
}

function progressToInstallState(op: AcpAgentInstallProgress['operation']): AcpAgentInstallState {
  if (op === 'update') return 'updating';
  if (op === 'uninstall') return 'uninstalling';
  return 'installing';
}

function callHostAcpRpc<TResult>(
  store: MobileStoreInternals,
  deviceId: string,
  method: string,
  params: unknown,
  timeoutMs: number = DEFAULT_LIFECYCLE_RPC_TIMEOUT_MS
): Promise<TResult> {
  const lan = store.getLanEndpoint(deviceId);
  return lan
    ? store.lanClient.callRpc<TResult>(lan, method, params, undefined, timeoutMs)
    : store.relayClient.callRpc<TResult>(deviceId, method, params, timeoutMs);
}

/**
 * Ensures an active LAN SSE stream exists on `deviceId` (even in Pocket Direct mode or 0-project hosts)
 * so real-time `acp.lifecycle.progress` events always reach the store during install/update/uninstall.
 */
export function ensureStoreHostLifecycleEventStream(
  store: MobileStoreInternals,
  deviceId: string
): void {
  const lan = store.getLanEndpoint(deviceId);
  if (!lan || !store.isHostReachable(deviceId)) return;
  const prefix = `${deviceId}:`;
  for (const key of store.lanSubscriptions.keys()) {
    if (key.startsWith(prefix)) return;
  }
  const subKey = `${deviceId}:__lifecycle__`;
  const sub = store.lanClient.subscribeProjectEvents(
    lan,
    {
      projectId: 'proj-general',
      scope: 'all',
      lastSeenSeq: 0,
      clientId: store.snapshot.deviceId,
      onGiveUp: () => {
        if (store.lanSubscriptions.get(subKey) === sub) {
          store.lanSubscriptions.delete(subKey);
        }
      }
    },
    (envelope) => store.ingestRemoteEvent(deviceId, envelope)
  );
  store.lanSubscriptions.set(subKey, sub);
}

function clearProgressEntry(
  prev: Readonly<Record<string, AcpAgentInstallProgress>> | undefined,
  agentId: string
): Record<string, AcpAgentInstallProgress> {
  const next = { ...(prev ?? {}) };
  delete next[agentId];
  return next;
}

function patchDescriptorWithProgress(
  desc: AcpAgentDescriptor,
  progress?: AcpAgentInstallProgress
): AcpAgentDescriptor {
  if (!progress || progress.error || isTerminalLifecycleProgress(progress)) {
    if (!progress?.error && !desc.installProgress) return desc;
    return {
      ...desc,
      installProgress: progress?.error ? progress : undefined
    };
  }
  return {
    ...desc,
    installState: progressToInstallState(progress.operation),
    installProgress: progress
  };
}

export function setCachedHostAcpAgents(
  store: MobileStoreInternals,
  deviceId: string,
  agents: readonly AcpAgentDescriptor[]
): void {
  const current = store.snapshot.hostWorkspaces[deviceId] ?? createEmptyHostCache(deviceId);
  const progressMap = current.acpProgressByAgentId ?? {};
  const merged = agents.map((a) => patchDescriptorWithProgress(a, progressMap[a.id]));
  const inferredMirror = merged.find((a) => a.registryMirror)?.registryMirror;
  store.updateSnapshot(
    {
      hostWorkspaces: {
        ...store.snapshot.hostWorkspaces,
        [deviceId]: {
          ...current,
          acpAgents: merged,
          ...(inferredMirror ? { acpRegistryMirror: inferredMirror } : {})
        }
      }
    },
    false
  );
}

export function upsertCachedHostAcpDescriptor(
  store: MobileStoreInternals,
  deviceId: string,
  descriptor: AcpAgentDescriptor,
  clearProgress = true
): void {
  const current = store.snapshot.hostWorkspaces[deviceId] ?? createEmptyHostCache(deviceId);
  const nextProgressMap = clearProgress
    ? clearProgressEntry(current.acpProgressByAgentId, descriptor.id)
    : { ...(current.acpProgressByAgentId ?? {}) };
  const existing = current.acpAgents ?? [];
  const idx = existing.findIndex(
    (a) => a.id === descriptor.id || a.engineType === descriptor.engineType
  );
  const nextAgents =
    idx >= 0 ? existing.map((a, i) => (i === idx ? descriptor : a)) : [...existing, descriptor];
  store.updateSnapshot(
    {
      hostWorkspaces: {
        ...store.snapshot.hostWorkspaces,
        [deviceId]: {
          ...current,
          acpAgents: nextAgents,
          acpProgressByAgentId: nextProgressMap,
          ...(descriptor.registryMirror ? { acpRegistryMirror: descriptor.registryMirror } : {})
        }
      }
    },
    false
  );
}

export function applyHostAcpLifecycleProgressEvent(
  store: MobileStoreInternals,
  deviceId: string,
  progress: AcpAgentInstallProgress
): void {
  const current = store.snapshot.hostWorkspaces[deviceId] ?? createEmptyHostCache(deviceId);
  const terminal = isTerminalLifecycleProgress(progress);
  const nextProgressMap = terminal
    ? clearProgressEntry(current.acpProgressByAgentId, progress.agentId)
    : { ...(current.acpProgressByAgentId ?? {}), [progress.agentId]: progress };

  const nextAgents = (current.acpAgents ?? []).map((desc) => {
    if (desc.id !== progress.agentId && desc.presetId !== progress.agentId) return desc;
    if (terminal) {
      return { ...desc, installProgress: undefined };
    }
    if (progress.error || progress.phase === 'failed') {
      const recoveredState: AcpAgentInstallState =
        desc.installState === 'installing'
          ? 'not_installed'
          : desc.installState === 'updating' || desc.installState === 'uninstalling'
            ? 'installed_managed'
            : (desc.installState ?? 'not_installed');
      return {
        ...desc,
        installState: recoveredState,
        installProgress: progress
      };
    }
    return {
      ...desc,
      installState: progressToInstallState(progress.operation),
      installProgress: progress
    };
  });

  store.updateSnapshot(
    {
      hostWorkspaces: {
        ...store.snapshot.hostWorkspaces,
        [deviceId]: {
          ...current,
          acpProgressByAgentId: nextProgressMap,
          ...(current.acpAgents ? { acpAgents: nextAgents } : {})
        }
      }
    },
    false
  );
}

function isAuthScopeStale(store: MobileStoreInternals, epoch: number, userId: string | undefined): boolean {
  return store.authEpoch !== epoch || store.snapshot.authSession?.user?.userId !== userId;
}

export async function listStoreHostAcpAgents(store: MobileStoreInternals, deviceId: string): Promise<AcpAgentDescriptor[]> {
  const startEpoch = store.authEpoch;
  const startUserId = store.snapshot.authSession?.user?.userId;
  const lan = store.getLanEndpoint(deviceId);
  const list = lan ? await store.lanClient.listAcpAgents(lan) : await store.relayClient.listAcpAgents(deviceId);
  if (isAuthScopeStale(store, startEpoch, startUserId)) return [];
  setCachedHostAcpAgents(store, deviceId, list);
  return store.snapshot.hostWorkspaces[deviceId]?.acpAgents ?? list;
}

export async function installStoreHostAcpAgent(store: MobileStoreInternals, deviceId: string, params: AcpInstallAgentRpcParams): Promise<AcpInstallAgentRpcResult> {
  const startEpoch = store.authEpoch;
  const startUserId = store.snapshot.authSession?.user?.userId;
  ensureStoreHostLifecycleEventStream(store, deviceId);
  const payload: AcpInstallAgentRpcParams = {
    id: params.id,
    ...(params.registryMirror ? { registryMirror: params.registryMirror } : {}),
    enableOnComplete: params.enableOnComplete ?? true
  };
  applyHostAcpLifecycleProgressEvent(store, deviceId, {
    agentId: params.id, operation: 'install', phase: 'bootstrapping_runtime', percent: 0, updatedAt: store.nowFn()
  });
  try {
    const res = await callHostAcpRpc<AcpInstallAgentRpcResult>(store, deviceId, 'acp.installAgent', payload, LONG_LIFECYCLE_RPC_TIMEOUT_MS);
    if (isAuthScopeStale(store, startEpoch, startUserId)) return res;
    upsertCachedHostAcpDescriptor(store, deviceId, res.agent, true);
    return res;
  } catch (err) {
    if (isAuthScopeStale(store, startEpoch, startUserId)) throw err;
    return handleLifecycleFailure(store, deviceId, params.id, 'install', err);
  }
}

export async function updateStoreHostAcpAgent(store: MobileStoreInternals, deviceId: string, params: AcpUpdateAgentRpcParams): Promise<AcpUpdateAgentRpcResult> {
  const startEpoch = store.authEpoch;
  const startUserId = store.snapshot.authSession?.user?.userId;
  ensureStoreHostLifecycleEventStream(store, deviceId);
  applyHostAcpLifecycleProgressEvent(store, deviceId, {
    agentId: params.id, operation: 'update', phase: 'downloading', percent: 0, updatedAt: store.nowFn()
  });
  try {
    const res = await callHostAcpRpc<AcpUpdateAgentRpcResult>(store, deviceId, 'acp.updateAgent', params, LONG_LIFECYCLE_RPC_TIMEOUT_MS);
    if (isAuthScopeStale(store, startEpoch, startUserId)) return res;
    upsertCachedHostAcpDescriptor(store, deviceId, res.agent, true);
    return res;
  } catch (err) {
    if (isAuthScopeStale(store, startEpoch, startUserId)) throw err;
    return handleLifecycleFailure(store, deviceId, params.id, 'update', err);
  }
}

export async function uninstallStoreHostAcpAgent(store: MobileStoreInternals, deviceId: string, params: AcpUninstallAgentRpcParams): Promise<AcpUninstallAgentRpcResult> {
  const startEpoch = store.authEpoch;
  const startUserId = store.snapshot.authSession?.user?.userId;
  ensureStoreHostLifecycleEventStream(store, deviceId);
  const payload: AcpUninstallAgentRpcParams = { id: params.id, purgeOfficialConfig: params.purgeOfficialConfig ?? true };
  applyHostAcpLifecycleProgressEvent(store, deviceId, {
    agentId: params.id, operation: 'uninstall', phase: 'cleaning', percent: 0, updatedAt: store.nowFn()
  });
  try {
    const res = await callHostAcpRpc<AcpUninstallAgentRpcResult>(store, deviceId, 'acp.uninstallAgent', payload, MEDIUM_LIFECYCLE_RPC_TIMEOUT_MS);
    if (isAuthScopeStale(store, startEpoch, startUserId)) return res;
    upsertCachedHostAcpDescriptor(store, deviceId, res.agent, true);
    return res;
  } catch (err) {
    if (isAuthScopeStale(store, startEpoch, startUserId)) throw err;
    return handleLifecycleFailure(store, deviceId, params.id, 'uninstall', err);
  }
}

export async function cancelStoreHostAcpTask(store: MobileStoreInternals, deviceId: string, params: AcpCancelAgentTaskRpcParams): Promise<AcpCancelAgentTaskRpcResult> {
  const startEpoch = store.authEpoch;
  const startUserId = store.snapshot.authSession?.user?.userId;
  const res = await callHostAcpRpc<AcpCancelAgentTaskRpcResult>(store, deviceId, 'acp.cancelAgentTask', params);
  if (isAuthScopeStale(store, startEpoch, startUserId)) return res;
  if (res.cancelled) {
    const current = store.snapshot.hostWorkspaces[deviceId];
    if (current) {
      const nextProgress = clearProgressEntry(current.acpProgressByAgentId, params.id);
      const nextAgents = current.acpAgents?.map((d) =>
        d.id === params.id || d.presetId === params.id
          ? {
              ...d,
              installState:
                d.installState === 'updating' || d.installState === 'uninstalling'
                  ? ('installed_managed' as const)
                  : d.installState === 'installing'
                    ? ('not_installed' as const)
                    : d.installState,
              installProgress: undefined
            }
          : d
      );
      store.updateSnapshot(
        {
          hostWorkspaces: {
            ...store.snapshot.hostWorkspaces,
            [deviceId]: {
              ...current,
              acpProgressByAgentId: nextProgress,
              ...(nextAgents ? { acpAgents: nextAgents } : {})
            }
          }
        },
        false
      );
    }
  }
  return res;
}

export async function checkStoreHostAcpUpdates(store: MobileStoreInternals, deviceId: string, params: AcpCheckAgentUpdatesRpcParams = {}): Promise<AcpCheckAgentUpdatesRpcResult> {
  const startEpoch = store.authEpoch;
  const startUserId = store.snapshot.authSession?.user?.userId;
  const res = await callHostAcpRpc<AcpCheckAgentUpdatesRpcResult>(store, deviceId, 'acp.checkAgentUpdates', params, MEDIUM_LIFECYCLE_RPC_TIMEOUT_MS);
  if (isAuthScopeStale(store, startEpoch, startUserId)) return res;
  if (Array.isArray(res.agents)) setCachedHostAcpAgents(store, deviceId, res.agents);
  const latest = store.snapshot.hostWorkspaces[deviceId];
  if (latest && res.registryMirror) {
    store.updateSnapshot({ hostWorkspaces: { ...store.snapshot.hostWorkspaces, [deviceId]: { ...latest, acpRegistryMirror: res.registryMirror } } }, false);
  }
  return res;
}

export async function setStoreHostAcpRegistryMirror(store: MobileStoreInternals, deviceId: string, params: AcpSetRegistryMirrorRpcParams): Promise<AcpSetRegistryMirrorRpcResult> {
  const startEpoch = store.authEpoch;
  const startUserId = store.snapshot.authSession?.user?.userId;
  const res = await callHostAcpRpc<AcpSetRegistryMirrorRpcResult>(store, deviceId, 'acp.setRegistryMirror', params);
  if (isAuthScopeStale(store, startEpoch, startUserId)) return res;
  const current = store.snapshot.hostWorkspaces[deviceId] ?? createEmptyHostCache(deviceId);
  const nextAgents = current.acpAgents?.map((a) => ({ ...a, registryMirror: res.mirror }));
  store.updateSnapshot({
    hostWorkspaces: {
      ...store.snapshot.hostWorkspaces,
      [deviceId]: { ...current, acpRegistryMirror: res.mirror, ...(nextAgents ? { acpAgents: nextAgents } : {}) }
    }
  }, false);
  return res;
}

export async function toggleStoreHostAcpAgentEnabled(store: MobileStoreInternals, deviceId: string, params: AcpConfigureAgentRpcParams): Promise<AcpConfigureAgentRpcResult> {
  const startEpoch = store.authEpoch;
  const startUserId = store.snapshot.authSession?.user?.userId;
  const res = await callHostAcpRpc<AcpConfigureAgentRpcResult>(store, deviceId, 'acp.configureAgent', params);
  if (!isAuthScopeStale(store, startEpoch, startUserId) && res?.agent) upsertCachedHostAcpDescriptor(store, deviceId, res.agent, false);
  return res;
}
