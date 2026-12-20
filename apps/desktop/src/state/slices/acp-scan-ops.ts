import { pickDefaultReadyEngine } from '@fugue/client-core';
import {
  inferProviderAccountId,
  type AcpAgentDescriptor,
  type AcpProbeAgentsRpcParams,
  type AcpSessionHandleState,
  type AgentEngineType
} from '@fugue/protocol';
import { ownRecordGet, withOwnRecordValue } from '../helpers/preferences-storage';
import {
  deriveAcpAgentHealth,
  deriveAcpHealthMap,
  flushPendingConvergentAcpRefresh,
  markConvergentAcpRefreshApplied,
  scheduleConvergentAcpRefresh
} from './acp-slice';
import type { WorkbenchStoreContext } from './context';
import { GENERAL_PROJECT_ID, type AcpScanSummary } from './types';

const agentConfigQueueByAgent = new Map<string, Promise<void>>();
const configMutationEpochByAgent = new Map<string, number>();
const inFlightConfigUpdateCountByAgent = new Map<string, number>();

export function bumpAgentConfigMutationEpoch(agentId: string): number {
  const next = (configMutationEpochByAgent.get(agentId) ?? 0) + 1;
  configMutationEpochByAgent.set(agentId, next);
  return next;
}

export function getAgentConfigMutationEpoch(agentId: string): number {
  return configMutationEpochByAgent.get(agentId) ?? 0;
}

export function beginAgentConfigMutation(agentId: string): number {
  inFlightConfigUpdateCountByAgent.set(
    agentId,
    (inFlightConfigUpdateCountByAgent.get(agentId) ?? 0) + 1
  );
  return bumpAgentConfigMutationEpoch(agentId);
}

export function endAgentConfigMutation(agentId: string): void {
  const nextCount = (inFlightConfigUpdateCountByAgent.get(agentId) ?? 1) - 1;
  if (nextCount <= 0) inFlightConfigUpdateCountByAgent.delete(agentId);
  else inFlightConfigUpdateCountByAgent.set(agentId, nextCount);
  bumpAgentConfigMutationEpoch(agentId);
}

export function hasInFlightAgentConfigMutation(agentId: string): boolean {
  return (inFlightConfigUpdateCountByAgent.get(agentId) ?? 0) > 0;
}

export async function runSerializedAgentConfigUpdate(
  agentId: string,
  fn: () => Promise<void>
): Promise<void> {
  const prevTail = agentConfigQueueByAgent.get(agentId);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const tail = (prevTail ? prevTail.catch(() => undefined) : Promise.resolve()).then(() => gate);
  agentConfigQueueByAgent.set(agentId, tail);
  if (prevTail) {
    await prevTail.catch(() => undefined);
  }
  try {
    await fn();
  } finally {
    release();
    if (agentConfigQueueByAgent.get(agentId) === tail) {
      agentConfigQueueByAgent.delete(agentId);
    }
  }
}

export function mergeOptimisticAcpConfigOptions(params: {
  prevHandles: Readonly<Record<string, AcpSessionHandleState>>;
  acpAgents: readonly AcpAgentDescriptor[];
  agentId: string;
  engineType: Exclude<AgentEngineType, 'native'>;
  patchOptions: Readonly<Record<string, string>>;
}): Record<string, AcpSessionHandleState> {
  const { prevHandles, acpAgents, agentId, engineType, patchOptions } = params;
  const existingHandle = ownRecordGet(prevHandles, agentId);
  const currentHandle = existingHandle?.engineType === engineType ? existingHandle : undefined;
  const descriptor = acpAgents.find((a) => a.engineType === engineType);
  const discoveredById = new Map(
    (descriptor?.discoveredConfigOptions ?? []).map((opt) => [opt.id, opt])
  );
  const baseOpts =
    currentHandle?.configOptions && currentHandle.configOptions.length > 0
      ? currentHandle.configOptions
      : (descriptor?.discoveredConfigOptions ?? []);
  const mergedOpts = baseOpts.map((opt) => {
    const discovered = discoveredById.get(opt.id);
    const base =
      discovered && discovered.options.length > opt.options.length ? discovered : opt;
    return {
      ...base,
      options: base.options.map((c) => ({ ...c })),
      currentValue: (Object.hasOwn(patchOptions, opt.id) ? patchOptions[opt.id] : undefined) ?? opt.currentValue ?? base.currentValue
    };
  });
  const seenIds = new Set(mergedOpts.map((opt) => opt.id));
  for (const [configId, value] of Object.entries(patchOptions)) {
    if (!seenIds.has(configId)) {
      const discovered = discoveredById.get(configId);
      mergedOpts.push(
        discovered
          ? { ...discovered, options: discovered.options.map((c) => ({ ...c })), currentValue: value }
          : { id: configId, name: configId, currentValue: value, options: [] }
      );
    }
  }
  return withOwnRecordValue(prevHandles, agentId, {
    ...currentHandle,
    engineType,
    warm: currentHandle?.warm ?? false,
    ...(currentHandle?.currentModelId ? { currentModelId: currentHandle.currentModelId } : {}),
    ...(currentHandle?.availableModels ? { availableModels: currentHandle.availableModels } : {}),
    configOptions: mergedOpts
  });
}

export async function convergeStandaloneAgentsAfterCloudSync(
  ctx: WorkbenchStoreContext
): Promise<void> {
  const client = ctx.getClient();
  if (!client || ctx.isDisposed() || ctx.getState().connectionMode !== 'live') {
    return;
  }
  const standaloneAgents = await client.listAgents(GENERAL_PROJECT_ID).catch(() => null);
  if (ctx.isDisposed() || ctx.getClient() !== client || !Array.isArray(standaloneAgents)) {
    return;
  }
  let fellBackToAgentProjectId: string | undefined;
  ctx.setState((prev) => {
    const projectAgents = prev.agents.filter((a) => a.projectId !== GENERAL_PROJECT_ID);
    const mergedAgents = [...standaloneAgents, ...projectAgents];
    const activeStillExists =
      !prev.activeAgentId || mergedAgents.some((a) => a.agentId === prev.activeAgentId);
    const fallbackAgent = activeStillExists ? undefined : mergedAgents[0];
    const nextActiveProjectId = activeStillExists
      ? prev.activeProjectId
      : fallbackAgent
        ? fallbackAgent.projectId === GENERAL_PROJECT_ID
          ? ''
          : fallbackAgent.projectId
        : '';
    if (!activeStillExists && nextActiveProjectId !== prev.activeProjectId) {
      fellBackToAgentProjectId = fallbackAgent?.projectId ?? GENERAL_PROJECT_ID;
    }
    return {
      ...prev,
      agents: mergedAgents,
      activeAgentId: activeStillExists ? prev.activeAgentId : (fallbackAgent?.agentId ?? ''),
      activeProjectId: nextActiveProjectId
    };
  });
  const latest = ctx.getState();
  const activeAgent = latest.agents.find((a) => a.agentId === latest.activeAgentId);
  if (fellBackToAgentProjectId && latest.connectionMode === 'live') {
    ctx.connectProjectStream(fellBackToAgentProjectId);
  }
  if (activeAgent) {
    await ctx.hydrateAgentHistory(activeAgent.projectId, activeAgent.agentId).catch(() => undefined);
  }
}

export function runPostBootstrapConvergence(
  ctx: WorkbenchStoreContext,
  opts: { autoProbeLocalAcpOnBoot: boolean; cloudAutoSync: boolean; syncNow: () => Promise<unknown> }
): void {
  const client = ctx.getClient();
  if (!client || ctx.isDisposed()) {
    return;
  }
  if (opts.autoProbeLocalAcpOnBoot) {
    const startEpoch = ctx.getAcpMutationEpoch();
    void client
      .listAcpAgents({ probeNow: true })
      .then((refreshed) => {
        if (ctx.isDisposed() || ctx.getClient() !== client) return;
        if (ctx.getAcpMutationEpoch() !== startEpoch) {
          scheduleConvergentAcpRefresh(ctx);
          return;
        }
        if (!Array.isArray(refreshed?.agents) || refreshed.agents.length === 0) return;
        markConvergentAcpRefreshApplied(ctx, startEpoch);
        ctx.setState((prev) => ({
          ...prev,
          acpAgents: refreshed.agents,
          acpHealthById: deriveAcpHealthMap(refreshed.agents)
        }));
      })
      .catch(() => undefined);
  }
  if (opts.cloudAutoSync) {
    void opts.syncNow().catch(() => undefined);
  }
}

/**
 * Explicitly user-authorized scan of local CLI agents (`一键扫描本机智能体` / Settings Scan).
 * 1. Invokes `acp.probeAgents` (enables ready CLIs & persists `autoProbeLocalAcpOnBoot: true`).
 * 2. Runs `@fugue/client-core` `pickDefaultReadyEngine()` (`DSH -> Claude Code -> Codex -> Gemini -> OpenCode -> Direct API`).
 * 3. Transitions Cold Empty smoothly into Ready Draft with the picked engine when ready,
 *    or populates a calm inline scan summary guiding login / API key setup when 0 ready CLIs exist.
 */
export async function scanLocalAcpAgents(
  ctx: WorkbenchStoreContext,
  params?: AcpProbeAgentsRpcParams
): Promise<AcpScanSummary> {
  if (ctx.isDisposed()) return { probedAt: Date.now(), readyCount: 0, authRequiredAgents: [] };
  const prevState = ctx.getState();
  if (prevState.acpScanning) {
    return prevState.acpScanSummary ?? { probedAt: Date.now(), readyCount: 0, authRequiredAgents: [] };
  }

  const myEpoch = ctx.bumpAcpMutationEpoch();
  const client = ctx.getClient();
  const isStaleSession = (): boolean =>
    ctx.isDisposed() || (prevState.connectionMode === 'live' && ctx.getClient() !== client);
  ctx.setState((prev) => ({
    ...prev,
    acpScanning: true
  }));

  try {
    const enableReady = params?.enableReady !== false;
    const persistAutoProbe = params?.persistAutoProbe !== false;
    let nextAgents: AcpAgentDescriptor[];
    let probedAt = Date.now();

    if (prevState.connectionMode === 'live' && client) {
      const res = await client.probeAcpAgents({
        ...(params?.presetIds ? { presetIds: params.presetIds } : {}),
        enableReady,
        persistAutoProbe
      });
      if (isStaleSession()) {
        return { probedAt: Date.now(), readyCount: 0, authRequiredAgents: [] };
      }
      nextAgents = Array.isArray(res?.agents) ? res.agents : prevState.acpAgents;
      probedAt = typeof res?.probedAt === 'number' ? res.probedAt : Date.now();
    } else {
      nextAgents = prevState.acpAgents;
    }

    const healthMap = deriveAcpHealthMap(nextAgents);
    const authRequiredAgents = nextAgents
      .filter((a) => deriveAcpAgentHealth(a).status === 'auth_required')
      .map((a) => ({ id: a.id, displayName: a.displayName, command: a.command }));

    const current = ctx.getState();
    const readyAcpCount = nextAgents.filter((a) => a.enabled && a.available).length;
    const directCandidates = current.configuredModels
      .filter((m) => m.enabled)
      .map((item) => {
        const accountId = inferProviderAccountId({
          providerId: item.providerId,
          provider: item.provider,
          dialect: item.dialect,
          baseUrl: item.baseUrl
        });
        const acct = current.providerAccounts.find((a) => a.providerId === accountId);
        const cred = current.providerCredentials.find((c) => c.provider === item.provider);
        return {
          modelId: item.modelId,
          displayName: item.displayName,
          enabled: item.enabled,
          providerConfigured: Boolean(acct?.configured || cred?.configured)
        };
      });

    const hadExistingReadyEngine =
      prevState.configuredModels.some((m) => m.enabled) ||
      prevState.acpAgents.some((a) => a.enabled && a.available) ||
      prevState.bridgeStatuses.some((b) => b.enabled && b.available);
    const picked = pickDefaultReadyEngine({
      acpAgents: nextAgents.map((agent) => ({
        engineType: agent.engineType,
        displayName: agent.displayName,
        enabled: agent.enabled,
        available: agent.available,
        quotaExhausted: agent.quotaExhausted,
        ...(agent.defaultModel !== undefined ? { defaultModel: agent.defaultModel } : {})
      })),
      directModels: directCandidates,
      ...(hadExistingReadyEngine && current.lastSelectedEngine
        ? { preferredEngine: current.lastSelectedEngine }
        : {})
    });

    const summary: AcpScanSummary = {
      probedAt,
      readyCount: readyAcpCount,
      authRequiredAgents,
      ...(picked
        ? {
            selectedEngineType: picked.engineType,
            selectedDisplayName: picked.displayName
          }
        : {})
    };

    const superseded = ctx.getAcpMutationEpoch() !== myEpoch;
    if (!superseded) {
      ctx.bumpAcpMutationEpoch();
    }
    ctx.setState((prev) => {
      const nextGeneralPrefs = persistAutoProbe
        ? { ...prev.generalPreferences, autoProbeLocalAcpOnBoot: true }
        : prev.generalPreferences;
      const shouldEnterDraft =
        !superseded && Boolean(picked) && !prev.activeAgentId && prev.activeMainView === 'chat';
      const pickedModelId = picked ? picked.modelId?.trim() || picked.engineType : undefined;
      const preserveDraftAcpOpts =
        prev.newChatDraft?.engineType === picked?.engineType &&
        prev.newChatDraft?.acpConfigOptions !== undefined
          ? { acpConfigOptions: prev.newChatDraft.acpConfigOptions }
          : {};
      const nextDraft = superseded
        ? prev.newChatDraft
        : shouldEnterDraft && picked && pickedModelId
        ? {
            projectId: prev.newChatDraft?.projectId ?? null,
            baseBranch: prev.newChatDraft?.baseBranch ?? null,
            isolationMode: prev.newChatDraft?.isolationMode ?? ('shared_tree' as const),
            engineType: picked.engineType,
            modelId: pickedModelId,
            reasoningEffort: prev.newChatDraft?.reasoningEffort ?? ('default' as const),
            ...(prev.newChatDraft?.permissionMode !== undefined
              ? { permissionMode: prev.newChatDraft.permissionMode }
              : {}),
            ...(prev.newChatDraft?.swarmMode !== undefined
              ? { swarmMode: prev.newChatDraft.swarmMode }
              : {}),
            ...preserveDraftAcpOpts
          }
        : prev.newChatDraft && picked && pickedModelId
          ? (() => {
              const { acpConfigOptions: _droppedOpts, ...restDraft } = prev.newChatDraft;
              return {
                ...restDraft,
                engineType: picked.engineType,
                modelId: pickedModelId,
                ...preserveDraftAcpOpts
              };
            })()
          : prev.newChatDraft;

      return {
        ...prev,
        ...(superseded
          ? {}
          : {
              acpAgents: nextAgents,
              acpHealthById: healthMap,
              acpScanSummary: summary
            }),
        acpScanning: false,
        generalPreferences: nextGeneralPrefs,
        ...(!superseded && picked && pickedModelId
          ? { lastSelectedEngine: { engineType: picked.engineType, modelId: pickedModelId } }
          : {}),
        newChatDraft: nextDraft
      };
    });

    if (superseded) {
      scheduleConvergentAcpRefresh(ctx);
    } else {
      flushPendingConvergentAcpRefresh(ctx);
    }

    ctx.scheduleWorkspaceSnapshotPersist();
    return summary;
  } catch (err) {
    if (isStaleSession()) {
      throw err;
    }
    ctx.setState((prev) => ({
      ...prev,
      acpScanning: false,
      statusBanner: err instanceof Error ? err.message : String(err)
    }));
    flushPendingConvergentAcpRefresh(ctx);
    throw err;
  }
}
