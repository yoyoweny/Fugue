import type {
  AcpAgentDescriptor,
  AcpAgentInstallProgress,
  AcpAgentInstallState,
  AcpCancelAgentTaskRpcResult,
  AcpCheckAgentUpdatesRpcParams,
  AcpCheckAgentUpdatesRpcResult,
  AcpInstallAgentRpcParams,
  AcpInstallAgentRpcResult,
  AcpRegistryMirrorId,
  AcpUninstallAgentRpcParams,
  AcpUninstallAgentRpcResult,
  AcpUpdateAgentRpcParams,
  AcpUpdateAgentRpcResult
} from '@fugue/protocol';
import { deriveAcpHealthMap } from './acp-health';
import { scheduleConvergentAcpRefresh } from './acp-slice';
import type { WorkbenchStoreContext } from './context';

function matchesAcpAgent(agent: AcpAgentDescriptor, idOrEngine: string): boolean {
  const clean = idOrEngine.trim();
  return agent.id === clean || agent.engineType === clean || agent.presetId === clean;
}

function replaceOrMergeAgent(
  list: readonly AcpAgentDescriptor[],
  updated: AcpAgentDescriptor
): AcpAgentDescriptor[] {
  const exists = list.some((a) => a.id === updated.id || a.engineType === updated.engineType);
  return exists
    ? list.map((a) => (a.id === updated.id || a.engineType === updated.engineType ? updated : a))
    : [...list, updated];
}

function commitAgents(
  ctx: WorkbenchStoreContext,
  updater: (prevAgents: AcpAgentDescriptor[]) => AcpAgentDescriptor[]
): void {
  ctx.setState((prev) => {
    const nextAgents = updater(prev.acpAgents);
    return { ...prev, acpAgents: nextAgents, acpHealthById: deriveAcpHealthMap(nextAgents) };
  });
}

function deriveStateFromProgress(
  prevState: AcpAgentInstallState | undefined,
  progress: AcpAgentInstallProgress
): AcpAgentInstallState | undefined {
  if (progress.phase === 'done') {
    return progress.operation === 'uninstall' ? 'not_installed' : 'installed_managed';
  }
  if (progress.phase === 'cancelled' || progress.phase === 'failed') {
    if (prevState === 'installing') return 'not_installed';
    if (prevState === 'updating' || prevState === 'uninstalling') return 'installed_managed';
    return prevState;
  }
  if (progress.operation === 'install') return 'installing';
  if (progress.operation === 'update') return 'updating';
  return 'uninstalling';
}

export function applyAcpLifecycleProgressEvent(
  ctx: WorkbenchStoreContext,
  progress: AcpAgentInstallProgress
): void {
  if (ctx.isDisposed()) return;
  ctx.setState((prev) => {
    let changed = false;
    const nextAgents = prev.acpAgents.map((agent) => {
      if (!matchesAcpAgent(agent, progress.agentId)) return agent;
      changed = true;
      const nextInstallState = deriveStateFromProgress(agent.installState, progress);
      const keepProgress = progress.phase !== 'done' && progress.phase !== 'cancelled';
      const next: AcpAgentDescriptor = {
        ...agent,
        ...(nextInstallState ? { installState: nextInstallState } : {})
      };
      if (keepProgress) {
        next.installProgress = progress;
      } else {
        delete next.installProgress;
      }
      return next;
    });
    if (!changed) return prev;
    return {
      ...prev,
      acpAgents: nextAgents,
      acpHealthById: deriveAcpHealthMap(nextAgents)
    };
  });

  if (progress.phase === 'done' || progress.phase === 'cancelled' || progress.phase === 'failed') {
    ctx.bumpAcpMutationEpoch();
    if (progress.phase !== 'failed') scheduleConvergentAcpRefresh(ctx);
  }
}

export async function installAcpAgent(
  ctx: WorkbenchStoreContext,
  params: AcpInstallAgentRpcParams
): Promise<AcpInstallAgentRpcResult> {
  const client = ctx.getClient();
  const state = ctx.getState();
  const myEpoch = ctx.bumpAcpMutationEpoch();

  ctx.setState((prev) => ({
    ...prev,
    ...(params.registryMirror
      ? {
          generalPreferences: {
            ...prev.generalPreferences,
            acpRegistryMirror: params.registryMirror
          }
        }
      : {}),
    acpAgents: prev.acpAgents.map((agent) =>
      matchesAcpAgent(agent, params.id)
        ? {
            ...agent,
            installState: 'installing',
            ...(params.registryMirror ? { registryMirror: params.registryMirror } : {}),
            installProgress: {
              agentId: agent.id,
              operation: 'install',
              phase: 'bootstrapping_runtime',
              percent: 5,
              updatedAt: Date.now()
            }
          }
        : agent
    )
  }));

  if (state.connectionMode === 'live' && client) {
    try {
      const res = await client.installAcpAgent(params);
      if (ctx.isDisposed() || ctx.getClient() !== client) return res;
      const hadConcurrentMutation = ctx.getAcpMutationEpoch() !== myEpoch;
      ctx.bumpAcpMutationEpoch();
      commitAgents(ctx, (prevAgents) => replaceOrMergeAgent(prevAgents, res.agent));
      if (hadConcurrentMutation) scheduleConvergentAcpRefresh(ctx);
      return res;
    } catch (err) {
      if (ctx.isDisposed() || ctx.getClient() !== client) throw err;
      ctx.bumpAcpMutationEpoch();
      const errMsg = err instanceof Error ? err.message : String(err);
      const isCancelled = /cancel/i.test(errMsg);
      commitAgents(ctx, (prevAgents) =>
        prevAgents.map((agent) => {
          if (!matchesAcpAgent(agent, params.id)) return agent;
          const next: AcpAgentDescriptor = { ...agent, installState: 'not_installed' };
          if (isCancelled) delete next.installProgress;
          else {
            next.installProgress = agent.installProgress?.phase === 'failed'
              ? agent.installProgress
              : { agentId: agent.id, operation: 'install', phase: 'failed', percent: 0, error: errMsg, logTail: agent.installProgress?.logTail, updatedAt: Date.now() };
          }
          return next;
        })
      );
      throw err;
    }
  }

  // Offline / preview simulation
  const existing = state.acpAgents.find((a) => matchesAcpAgent(a, params.id));
  const installed: AcpAgentDescriptor = {
    ...(existing ?? {
      engineType: `acp:${params.id}` as AcpAgentDescriptor['engineType'],
      presetId: params.id as AcpAgentDescriptor['presetId'],
      id: params.id,
      displayName: params.id,
      command: params.id,
      args: ['--acp'],
      enabled: true,
      available: true,
      capabilities: {
        supportsInteractiveApproval: true,
        supportsSessionHistory: true,
        supportsMidRunModelSwitch: true,
        supportsTokenUsage: true
      }
    }),
    enabled: params.enableOnComplete !== false,
    available: params.enableOnComplete !== false,
    healthStatus: params.enableOnComplete !== false ? 'ready' : 'disabled',
    installState: 'installed_managed',
    installable: true,
    installedVersion: '1.0.0',
    updateAvailable: false,
    managedSizeBytes: 38 * 1024 * 1024,
    registryMirror: params.registryMirror ?? state.generalPreferences.acpRegistryMirror ?? 'official'
  };
  delete installed.installProgress;
  ctx.setState((prev) => {
    const nextAgents = replaceOrMergeAgent(prev.acpAgents, installed);
    return {
      ...prev,
      acpAgents: nextAgents,
      acpHealthById: deriveAcpHealthMap(nextAgents)
    };
  });
  return { agent: installed, installedVersion: installed.installedVersion };
}

export async function updateAcpAgent(
  ctx: WorkbenchStoreContext,
  params: AcpUpdateAgentRpcParams
): Promise<AcpUpdateAgentRpcResult> {
  const client = ctx.getClient();
  const state = ctx.getState();
  ctx.bumpAcpMutationEpoch();

  ctx.setState((prev) => ({
    ...prev,
    acpAgents: prev.acpAgents.map((agent) =>
      matchesAcpAgent(agent, params.id)
        ? {
            ...agent,
            installState: 'updating',
            installProgress: {
              agentId: agent.id,
              operation: 'update',
              phase: 'bootstrapping_runtime',
              percent: 5,
              updatedAt: Date.now()
            }
          }
        : agent
    )
  }));

  if (state.connectionMode === 'live' && client) {
    try {
      const res = await client.updateAcpAgent(params);
      if (ctx.isDisposed() || ctx.getClient() !== client) return res;
      ctx.bumpAcpMutationEpoch();
      commitAgents(ctx, (prevAgents) => replaceOrMergeAgent(prevAgents, res.agent));
      return res;
    } catch (err) {
      if (ctx.isDisposed() || ctx.getClient() !== client) throw err;
      ctx.bumpAcpMutationEpoch();
      const errMsg = err instanceof Error ? err.message : String(err);
      const isCancelled = /cancel/i.test(errMsg);
      commitAgents(ctx, (prevAgents) =>
        prevAgents.map((agent) => {
          if (!matchesAcpAgent(agent, params.id)) return agent;
          const next: AcpAgentDescriptor = { ...agent, installState: 'installed_managed' };
          if (isCancelled) delete next.installProgress;
          else {
            next.installProgress = agent.installProgress?.phase === 'failed'
              ? agent.installProgress
              : { agentId: agent.id, operation: 'update', phase: 'failed', percent: 0, error: errMsg, logTail: agent.installProgress?.logTail, updatedAt: Date.now() };
          }
          return next;
        })
      );
      throw err;
    }
  }

  const existing = state.acpAgents.find((a) => matchesAcpAgent(a, params.id));
  const updated: AcpAgentDescriptor = {
    ...(existing as AcpAgentDescriptor),
    installState: 'installed_managed',
    installedVersion: existing?.latestVersion ?? existing?.installedVersion ?? '1.0.1',
    updateAvailable: false
  };
  delete updated.installProgress;
  ctx.setState((prev) => {
    const nextAgents = replaceOrMergeAgent(prev.acpAgents, updated);
    return {
      ...prev,
      acpAgents: nextAgents,
      acpHealthById: deriveAcpHealthMap(nextAgents)
    };
  });
  return {
    agent: updated,
    previousVersion: existing?.installedVersion,
    installedVersion: updated.installedVersion
  };
}

export async function uninstallAcpAgent(
  ctx: WorkbenchStoreContext,
  params: AcpUninstallAgentRpcParams
): Promise<AcpUninstallAgentRpcResult> {
  const client = ctx.getClient();
  const state = ctx.getState();
  ctx.bumpAcpMutationEpoch();

  ctx.setState((prev) => ({
    ...prev,
    acpAgents: prev.acpAgents.map((agent) =>
      matchesAcpAgent(agent, params.id)
        ? {
            ...agent,
            installState: 'uninstalling',
            installProgress: {
              agentId: agent.id,
              operation: 'uninstall',
              phase: 'stopping',
              percent: 15,
              updatedAt: Date.now()
            }
          }
        : agent
    )
  }));

  if (state.connectionMode === 'live' && client) {
    try {
      const res = await client.uninstallAcpAgent({
        id: params.id,
        ...(params.purgeOfficialConfig !== undefined
          ? { purgeOfficialConfig: params.purgeOfficialConfig }
          : {})
      });
      if (ctx.isDisposed() || ctx.getClient() !== client) return res;
      ctx.bumpAcpMutationEpoch();
      commitAgents(ctx, (prevAgents) => replaceOrMergeAgent(prevAgents, res.agent));
      return res;
    } catch (err) {
      if (ctx.isDisposed() || ctx.getClient() !== client) throw err;
      ctx.bumpAcpMutationEpoch();
      const errMsg = err instanceof Error ? err.message : String(err);
      const isCancelled = /cancel/i.test(errMsg);
      commitAgents(ctx, (prevAgents) =>
        prevAgents.map((agent) => {
          if (!matchesAcpAgent(agent, params.id)) return agent;
          const next: AcpAgentDescriptor = { ...agent, installState: 'installed_managed' };
          if (isCancelled) delete next.installProgress;
          else {
            next.installProgress = agent.installProgress?.phase === 'failed'
              ? agent.installProgress
              : { agentId: agent.id, operation: 'uninstall', phase: 'failed', percent: 0, error: errMsg, logTail: agent.installProgress?.logTail, updatedAt: Date.now() };
          }
          return next;
        })
      );
      scheduleConvergentAcpRefresh(ctx);
      throw err;
    }
  }

  const existing = state.acpAgents.find((a) => matchesAcpAgent(a, params.id));
  const reset: AcpAgentDescriptor = {
    ...(existing as AcpAgentDescriptor),
    enabled: false,
    available: false,
    healthStatus: 'disabled',
    installState: 'not_installed',
    updateAvailable: false,
    removableConfigPaths: []
  };
  delete reset.installedVersion;
  delete reset.managedDir;
  delete reset.managedSizeBytes;
  delete reset.resolvedBinaryPath;
  delete reset.installProgress;
  ctx.setState((prev) => {
    const nextAgents = replaceOrMergeAgent(prev.acpAgents, reset);
    return {
      ...prev,
      acpAgents: nextAgents,
      acpHealthById: deriveAcpHealthMap(nextAgents)
    };
  });
  return { ok: true, agent: reset, removedPaths: [], freedBytes: existing?.managedSizeBytes ?? 0 };
}

export async function cancelAcpAgentTask(
  ctx: WorkbenchStoreContext,
  id: string
): Promise<AcpCancelAgentTaskRpcResult> {
  const client = ctx.getClient();
  const state = ctx.getState();
  if (state.connectionMode === 'live' && client) {
    const res = await client.cancelAcpAgentTask({ id });
    if (!ctx.isDisposed() && ctx.getClient() === client) {
      scheduleConvergentAcpRefresh(ctx);
    }
    return res;
  }
  return { ok: true, id, cancelled: true };
}

export async function checkAcpAgentUpdates(
  ctx: WorkbenchStoreContext,
  params?: AcpCheckAgentUpdatesRpcParams
): Promise<AcpCheckAgentUpdatesRpcResult> {
  const client = ctx.getClient();
  const state = ctx.getState();
  if (state.connectionMode === 'live' && client) {
    const res = await client.checkAcpAgentUpdates(params);
    if (!ctx.isDisposed() && ctx.getClient() === client && Array.isArray(res.agents)) {
      ctx.setState((prev) => ({
        ...prev,
        acpAgents: res.agents,
        acpHealthById: deriveAcpHealthMap(res.agents)
      }));
    }
    return res;
  }
  return {
    agents: state.acpAgents,
    checkedAt: Date.now(),
    registryMirror: state.generalPreferences.acpRegistryMirror ?? 'official'
  };
}

export async function setAcpRegistryMirror(
  ctx: WorkbenchStoreContext,
  mirror: AcpRegistryMirrorId
): Promise<AcpRegistryMirrorId> {
  const client = ctx.getClient();
  const state = ctx.getState();
  ctx.setState((prev) => ({
    ...prev,
    generalPreferences: {
      ...prev.generalPreferences,
      acpRegistryMirror: mirror
    },
    acpAgents: prev.acpAgents.map((agent) => ({ ...agent, registryMirror: mirror }))
  }));
  if (state.connectionMode === 'live' && client) {
    const res = await client.setAcpRegistryMirror({ mirror });
    return res.mirror;
  }
  return mirror;
}
