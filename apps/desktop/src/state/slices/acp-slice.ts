import {
  normalizeReasoningEffort,
  type AcpAgentDescriptor,
  type AcpConfigureAgentRpcParams,
  type AcpListAgentsRpcParams,
  type AgentEngineType,
  type BridgeConfigureRpcParams,
  type BridgeStatusSummary
} from '@fugue/protocol';
import { defaultAcpAgentDescriptors } from '../helpers/provider-defaults';
import { deriveAcpAgentHealth, deriveAcpHealthMap } from './acp-health';
import type { WorkbenchStoreContext } from './context';
import type { AcpPresetHealthView } from './types';

export { deriveAcpAgentHealth, deriveAcpHealthMap };

const BUILTIN_ACP_PRESET_IDS = new Set(['dsh', 'claude-code', 'codex', 'gemini', 'opencode']);

function normalizePreviewAcpId(raw: string): string {
  const stripped = raw
    .trim()
    .replace(/^acp:custom:/i, '')
    .replace(/^acp:/i, '')
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return stripped && /^[a-z0-9]/.test(stripped) ? stripped : '';
}

function formatBridgeDisplayName(engineType: string): string {
  if (engineType === 'bridge:codex') return 'Codex';
  if (engineType === 'bridge:opencode') return 'OpenCode';
  return engineType;
}

export function getAcpAgentHealth(
  ctx: WorkbenchStoreContext,
  idOrEngineType: string
): AcpPresetHealthView | undefined {
  const clean = idOrEngineType.trim();
  if (!clean) {
    return undefined;
  }
  const state = ctx.getState();
  const direct = Object.hasOwn(state.acpHealthById, clean)
    ? state.acpHealthById[clean]
    : undefined;
  if (direct) {
    return direct;
  }
  return Object.values(state.acpHealthById).find((item) => item.engineType === clean);
}

export async function refreshAcpAgents(
  ctx: WorkbenchStoreContext,
  params?: AcpListAgentsRpcParams
): Promise<AcpAgentDescriptor[]> {
  const state = ctx.getState();
  const client = ctx.getClient();
  if (state.connectionMode === 'live' && client) {
    const startEpoch = ctx.getAcpMutationEpoch();
    const res = await client.listAcpAgents(params);
    if (ctx.isDisposed() || ctx.getClient() !== client) return ctx.getState().acpAgents;
    if (ctx.getAcpMutationEpoch() !== startEpoch) {
      if (params?.probeNow === true) scheduleConvergentAcpRefresh(ctx);
      return ctx.getState().acpAgents;
    }
    const next =
      Array.isArray(res?.agents) && res.agents.length > 0
        ? res.agents
        : defaultAcpAgentDescriptors();
    lastConvergentRefreshEpoch.set(ctx, startEpoch);
    convergentRefreshSeq.set(ctx, (convergentRefreshSeq.get(ctx) ?? 0) + 1);
    pendingConvergentAcpRefresh.delete(ctx);
    ctx.setState((prev) => ({
      ...prev,
      acpAgents: next,
      acpHealthById: deriveAcpHealthMap(next)
    }));
    return next;
  }
  return state.acpAgents;
}

const pendingConvergentAcpRefresh = new WeakSet<WorkbenchStoreContext>();
const lastConvergentRefreshEpoch = new WeakMap<WorkbenchStoreContext, number>();
const convergentRefreshSeq = new WeakMap<WorkbenchStoreContext, number>();

export function scheduleConvergentAcpRefresh(ctx: WorkbenchStoreContext): void {
  if (ctx.isDisposed()) { pendingConvergentAcpRefresh.delete(ctx); return; }
  pendingConvergentAcpRefresh.add(ctx);
  const client = ctx.getClient();
  if (!client || typeof client.listAcpAgents !== 'function' || ctx.getState().connectionMode !== 'live') return;
  const refreshEpoch = ctx.getAcpMutationEpoch();
  const mySeq = (convergentRefreshSeq.get(ctx) ?? 0) + 1;
  convergentRefreshSeq.set(ctx, mySeq);
  void client
    .listAcpAgents({ probeNow: false })
    .then((refreshed) => {
      if (ctx.isDisposed() || ctx.getClient() !== client) { pendingConvergentAcpRefresh.delete(ctx); return; }
      if (convergentRefreshSeq.get(ctx) !== mySeq) return;
      const currentEpoch = ctx.getAcpMutationEpoch();
      if (currentEpoch !== refreshEpoch) {
        if ((lastConvergentRefreshEpoch.get(ctx) ?? -1) < currentEpoch) pendingConvergentAcpRefresh.add(ctx);
        return;
      }
      if (!Array.isArray(refreshed?.agents) || refreshed.agents.length === 0) return;
      lastConvergentRefreshEpoch.set(ctx, refreshEpoch);
      pendingConvergentAcpRefresh.delete(ctx);
      ctx.setState((prev) => ({ ...prev, acpAgents: refreshed.agents, acpHealthById: deriveAcpHealthMap(refreshed.agents) }));
    })
    .catch(() => undefined);
}

export function flushPendingConvergentAcpRefresh(ctx: WorkbenchStoreContext): void {
  if (pendingConvergentAcpRefresh.has(ctx)) scheduleConvergentAcpRefresh(ctx);
}

export function markConvergentAcpRefreshApplied(ctx: WorkbenchStoreContext, epoch: number): void {
  lastConvergentRefreshEpoch.set(ctx, epoch);
  pendingConvergentAcpRefresh.delete(ctx);
}

export async function configureAcpAgent(
  ctx: WorkbenchStoreContext,
  params: AcpConfigureAgentRpcParams
): Promise<AcpAgentDescriptor> {
  const myEpoch = ctx.bumpAcpMutationEpoch();
  const state = ctx.getState();
  const client = ctx.getClient();
  let updated: AcpAgentDescriptor;

  if (state.connectionMode === 'live' && client) {
    try {
      const res = await client.configureAcpAgent(params);
      updated = res.agent;
    } catch (err) {
      if (ctx.isDisposed() || ctx.getClient() !== client) throw err;
      const msg = err instanceof Error ? err.message : String(err);
      if (ctx.getAcpMutationEpoch() !== myEpoch && /concurrently removed/i.test(msg)) {
        scheduleConvergentAcpRefresh(ctx);
        const normId = normalizePreviewAcpId(params.id);
        const trimmedId = params.id.trim();
        const existingLatest = ctx.getState().acpAgents.find(
          (a) => a.id === normId || a.id === trimmedId || a.engineType === trimmedId
        );
        if (existingLatest) return existingLatest;
        const canonicalId = normId || trimmedId;
        const presetId = params.presetId ??
          (BUILTIN_ACP_PRESET_IDS.has(canonicalId) ? (canonicalId as AcpAgentDescriptor['presetId']) : 'custom');
        const engineType = (presetId === 'custom' ? `acp:custom:${canonicalId}` : `acp:${presetId}`) as Exclude<AgentEngineType, 'native'>;
        return {
          id: canonicalId, presetId, engineType,
          displayName: params.displayName?.trim() || canonicalId,
          enabled: false, available: false, command: params.command?.trim() || canonicalId, args: params.args ?? [],
          capabilities: { supportsInteractiveApproval: true, supportsSessionHistory: true, supportsMidRunModelSwitch: true, supportsTokenUsage: true }
        };
      }
      flushPendingConvergentAcpRefresh(ctx);
      throw err;
    }
    if (ctx.isDisposed() || ctx.getClient() !== client) return updated;
    if (ctx.getAcpMutationEpoch() !== myEpoch) {
      scheduleConvergentAcpRefresh(ctx);
      return updated;
    }
  } else {
    const rawId = params.id.trim();
    const normId = normalizePreviewAcpId(rawId);
    if (!normId) {
      throw new Error(`Invalid custom ACP agent id "${params.id}".`);
    }
    if (
      params.presetId !== undefined &&
      params.presetId !== 'custom' &&
      !BUILTIN_ACP_PRESET_IDS.has(params.presetId)
    ) {
      throw new Error(`Unknown built-in ACP preset "${params.presetId}".`);
    }
    const isExplicitCustom = params.presetId === 'custom' || /^acp:custom:/i.test(rawId);
    if (isExplicitCustom && BUILTIN_ACP_PRESET_IDS.has(normId)) {
      throw new Error(`Built-in ACP preset "${normId}" cannot be shadowed as a custom agent.`);
    }
    if (params.presetId && params.presetId !== 'custom' && params.presetId !== normId) {
      throw new Error(`ACP agent id "${rawId}" conflicts with presetId "${params.presetId}".`);
    }
    const canonicalId = normId;
    const existing = state.acpAgents.find((a) => a.id === canonicalId || a.id === rawId);
    const presetId =
      params.presetId ??
      existing?.presetId ??
      (BUILTIN_ACP_PRESET_IDS.has(canonicalId)
        ? (canonicalId as AcpAgentDescriptor['presetId'])
        : 'custom');
    const engineType =
      existing?.engineType ??
      (presetId === 'custom'
        ? (`acp:custom:${canonicalId}` as Exclude<AgentEngineType, 'native'>)
        : (`acp:${presetId}` as Exclude<AgentEngineType, 'native'>));
    const probeNow = params.probeNow !== false;
    updated = {
      engineType,
      presetId,
      id: canonicalId,
      displayName: params.displayName?.trim() || existing?.displayName || canonicalId,
      ...(params.description !== undefined
        ? { description: params.description }
        : existing?.description !== undefined
          ? { description: existing.description }
          : {}),
      enabled: params.enabled,
      available: params.enabled ? (probeNow ? true : Boolean(existing?.available)) : false,
      command: params.command?.trim() || existing?.command || params.id,
      args: params.args ? [...params.args] : [...(existing?.args ?? [])],
      ...(params.env !== undefined
        ? { env: { ...params.env } }
        : existing?.env !== undefined
          ? { env: { ...existing.env } }
          : {}),
      ...(params.defaultModel === null || params.defaultModel === ''
        ? {}
        : params.defaultModel !== undefined
          ? { defaultModel: params.defaultModel.trim() }
          : existing?.defaultModel !== undefined
            ? { defaultModel: existing.defaultModel }
            : {}),
      ...(params.fallbackModelId === null || params.fallbackModelId === ''
        ? {}
        : params.fallbackModelId !== undefined
          ? { fallbackModelId: params.fallbackModelId.trim() }
          : existing?.fallbackModelId !== undefined
            ? { fallbackModelId: existing.fallbackModelId }
            : {}),
      quotaExhausted: false,
      detail: params.enabled
        ? probeNow
          ? `${params.displayName?.trim() || existing?.displayName || params.id} detected and ready.`
          : 'Enabled (probe skipped).'
        : 'Disabled by user.',
      capabilities: existing?.capabilities ?? {
        supportsInteractiveApproval: true,
        supportsSessionHistory: true,
        supportsMidRunModelSwitch: true,
        supportsTokenUsage: true
      }
    };
  }

  ctx.bumpAcpMutationEpoch();
  ctx.setState((prev) => {
    const exists = prev.acpAgents.some((a) => a.id === updated.id);
    const nextAcpAgents = exists
      ? prev.acpAgents.map((a) => (a.id === updated.id ? updated : a))
      : [...prev.acpAgents, updated];
    return {
      ...prev,
      acpAgents: nextAcpAgents,
      acpHealthById: deriveAcpHealthMap(nextAcpAgents),
      statusBanner: updated.enabled
        ? `Enabled ${updated.displayName} (${updated.available ? 'ready' : 'unavailable'}).`
        : `Disabled ${updated.displayName}.`
    };
  });
  flushPendingConvergentAcpRefresh(ctx);

  return updated;
}

export async function removeCustomAcpAgent(ctx: WorkbenchStoreContext, id: string): Promise<boolean> {
  const cleanId = id.trim();
  if (!cleanId) return false;
  const myEpoch = ctx.bumpAcpMutationEpoch();
  const normId = normalizePreviewAcpId(cleanId);
  const state = ctx.getState();
  const client = ctx.getClient();
  const isLive = state.connectionMode === 'live' && Boolean(client);
  let resolvedId = normId || cleanId;
  if (isLive && client) {
    let res: { ok: boolean; id?: string };
    try {
      res = await client.removeCustomAcpAgent({ id: cleanId });
    } catch (err) {
      if (ctx.isDisposed() || ctx.getClient() !== client) throw err;
      flushPendingConvergentAcpRefresh(ctx);
      throw err;
    }
    if (ctx.isDisposed() || ctx.getClient() !== client) return Boolean(res.ok);
    if (!res.ok) {
      flushPendingConvergentAcpRefresh(ctx);
      return false;
    }
    if (typeof res.id === 'string' && res.id.trim().length > 0) resolvedId = res.id.trim();
    if (ctx.getAcpMutationEpoch() !== myEpoch) {
      scheduleConvergentAcpRefresh(ctx);
      return true;
    }
  }
  ctx.bumpAcpMutationEpoch();
  let removed = false;
  ctx.setState((prev) => {
    const nextAcpAgents = prev.acpAgents.filter((a) =>
      a.presetId !== 'custom' ||
      (a.id !== resolvedId && a.id !== normId && a.id !== cleanId && a.engineType !== cleanId && (!normId || a.engineType !== `acp:custom:${normId}`))
    );
    removed = nextAcpAgents.length !== prev.acpAgents.length;
    return removed ? { ...prev, acpAgents: nextAcpAgents, acpHealthById: deriveAcpHealthMap(nextAcpAgents) } : prev;
  });
  flushPendingConvergentAcpRefresh(ctx);
  return isLive ? true : removed;
}

export async function configureBridge(
  ctx: WorkbenchStoreContext,
  params: BridgeConfigureRpcParams
): Promise<BridgeStatusSummary> {
  const state = ctx.getState();
  const client = ctx.getClient();
  let updated: BridgeStatusSummary;

  if (state.connectionMode === 'live' && client) {
    updated = await client.configureBridge(params);
    if (ctx.isDisposed() || ctx.getClient() !== client) return updated;
  } else {
    const prev = state.bridgeStatuses.find((b) => b.engineType === params.engineType);
    const model =
      params.model === null || params.model === ''
        ? undefined
        : params.model?.trim() ||
          prev?.model ||
          (params.engineType === 'bridge:codex' ? 'gpt-6.3-astra' : 'gpt-4.1');
    const reasoningEffort =
      normalizeReasoningEffort(params.reasoningEffort) ??
      normalizeReasoningEffort(prev?.reasoningEffort) ??
      'default';
    const fallbackModelId =
      params.fallbackModelId === null || params.fallbackModelId === ''
        ? undefined
        : params.fallbackModelId?.trim() || prev?.fallbackModelId;
    const binaryOrEndpoint =
      params.binaryPath?.trim() ||
      params.endpointUrl?.trim() ||
      prev?.binaryOrEndpoint ||
      (params.engineType === 'bridge:codex'
        ? '/opt/homebrew/bin/codex'
        : 'http://127.0.0.1:4096');

    if (!params.enabled) {
      updated = {
        engineType: params.engineType,
        enabled: false,
        available: false,
        ...(model ? { model } : {}),
        reasoningEffort,
        ...(fallbackModelId ? { fallbackModelId } : {}),
        quotaExhausted: false,
        detail: 'Disabled by user (strict opt-in).'
      };
    } else {
      const probeNow = params.probeNow !== false;
      const reqLabel = formatBridgeDisplayName(params.engineType);
      updated = {
        engineType: params.engineType,
        enabled: true,
        available: probeNow ? true : Boolean(prev?.available),
        binaryOrEndpoint,
        ...(model ? { model } : {}),
        reasoningEffort,
        ...(fallbackModelId ? { fallbackModelId } : {}),
        quotaExhausted: false,
        detail: probeNow
          ? `Opt-in ${reqLabel} enabled and verified.`
          : `Opt-in ${reqLabel} enabled (probe skipped).`
      };
    }
  }

  ctx.setState((prev) => {
    const exists = prev.bridgeStatuses.some((b) => b.engineType === updated.engineType);
    const nextBridges = exists
      ? prev.bridgeStatuses.map((b) => (b.engineType === updated.engineType ? updated : b))
      : [...prev.bridgeStatuses, updated];
    const displayLabel = formatBridgeDisplayName(updated.engineType);
    return {
      ...prev,
      bridgeStatuses: nextBridges,
      statusBanner: updated.enabled
        ? `Enabled ${displayLabel} (${updated.available ? 'available' : 'unavailable'}).`
        : `Disabled ${displayLabel}.`
    };
  });

  return updated;
}
