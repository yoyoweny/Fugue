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
import type { WorkbenchStoreContext } from './context';
import type { AcpPresetHealthView } from './types';

const MISSING_BINARY_REGEX =
  /not found|enoent|no such file|missing.*binary|command not found|not installed|cannot find|executable.*not/i;
const AUTH_REQUIRED_REGEX =
  /\b(auth[_ -]?required|not logged in|logged out|unauthenticated|unauthorized|sign in|please\s+log\s*in|login required|not authenticated|requires authentication|authentication\s+(?:required|failed|error))\b|(?:http|status|error)\s*:?\s*(?:401|403)\b|run\s+`?(?:claude|codex|gemini|opencode|dsh)\s+(?:auth|login)\b`?|api[\s_-]?key\s+(?:is\s+)?(?:not\s+set|missing|required|invalid)|(?:missing|invalid|expired)\s+(?:api[\s_-]?key|credential|token)|token\s+expired|未登录|需要登录|请先登录|认证失败/i;

function formatBridgeDisplayName(engineType: string): string {
  if (engineType === 'bridge:codex') return 'Codex';
  if (engineType === 'bridge:opencode') return 'OpenCode';
  return engineType;
}

function buildMissingBinaryGuidance(agent: AcpAgentDescriptor): string {
  switch (agent.presetId) {
    case 'claude-code':
      return 'Install Claude Code CLI (`npm i -g @anthropic-ai/claude-code`) and verify `claude` is on PATH.';
    case 'codex':
      return 'Install OpenAI Codex CLI (`npm i -g @openai/codex`) and verify `codex` is on PATH.';
    case 'gemini':
      return 'Install Gemini CLI (`npm i -g @google/gemini-cli`) and verify `gemini` is on PATH.';
    case 'dsh':
      return 'Install DSH (`dsh`) and ensure the binary is available on PATH.';
    case 'opencode':
      return 'Install OpenCode CLI and verify `opencode` is available on PATH.';
    default:
      return `Install "${agent.command}" and ensure it is on PATH or specify an absolute command path.`;
  }
}

function buildAuthGuidance(agent: AcpAgentDescriptor): string {
  const authCmd =
    agent.presetId === 'gemini'
      ? 'gemini auth'
      : agent.presetId === 'opencode'
        ? 'opencode auth login'
        : `${agent.command} login`;
  return `Authenticate "${agent.command}" in your terminal (e.g. run \`${authCmd}\`) and re-probe.`;
}

/**
 * Derives a structured health status & actionable guidance record from an `AcpAgentDescriptor`
 * so Settings UI can render unified API + Local CLI Engine diagnostics cleanly.
 */
export function deriveAcpAgentHealth(agent: AcpAgentDescriptor): AcpPresetHealthView {
  const detail = agent.detail?.trim() ?? '';
  const quotaExhausted = Boolean(agent.quotaExhausted);
  const base = {
    id: agent.id,
    presetId: agent.presetId,
    engineType: agent.engineType,
    displayName: agent.displayName,
    command: agent.command,
    quotaExhausted
  };

  if (agent.healthStatus === 'auth_required') {
    return { ...base, status: 'auth_required', ready: false, detail: detail || 'Authentication required.', guidance: buildAuthGuidance(agent) };
  }
  if (agent.healthStatus === 'missing_binary') {
    return { ...base, status: 'missing_binary', ready: false, detail: detail || `${agent.displayName} binary not found.`, guidance: buildMissingBinaryGuidance(agent) };
  }
  if (agent.healthStatus === 'disabled' && !agent.enabled) {
    return { ...base, status: 'disabled', ready: false, detail: detail || 'Disabled by default (strict opt-in local agent).', guidance: 'Scan or enable this local agent to connect.' };
  }
  if (agent.healthStatus === 'ready' && agent.enabled && agent.available) {
    return {
      ...base, status: 'available', ready: true, detail: detail || `${agent.displayName} detected and ready.`,
      ...(quotaExhausted ? { guidance: 'Subscription quota reached; backup model will be used until reset.' } : {})
    };
  }
  if (agent.healthStatus === 'error' && agent.enabled && !agent.available) {
    return { ...base, status: 'error', ready: false, detail: detail || `${agent.displayName} health probe failed.`, guidance: `Check "${agent.command}" installation or run a re-probe in Settings.` };
  }

  if (!agent.enabled) {
    const isBenignDetail = detail.length === 0 || /^disabled\b/i.test(detail);
    if (!isBenignDetail && AUTH_REQUIRED_REGEX.test(detail)) {
      return {
        ...base,
        status: 'auth_required',
        ready: false,
        detail,
        guidance: buildAuthGuidance(agent)
      };
    }
    if (!isBenignDetail && MISSING_BINARY_REGEX.test(detail)) {
      return {
        ...base,
        status: 'missing_binary',
        ready: false,
        detail,
        guidance: buildMissingBinaryGuidance(agent)
      };
    }
    return {
      ...base,
      status: 'disabled',
      ready: false,
      detail: detail || 'Disabled by default (strict opt-in local agent).',
      guidance: 'Scan or enable this local agent to connect.'
    };
  }

  if (agent.available) {
    return {
      ...base,
      status: 'available',
      ready: true,
      detail: detail || `${agent.displayName} detected and ready.`,
      ...(quotaExhausted
        ? { guidance: 'Subscription quota reached; backup model will be used until reset.' }
        : {})
    };
  }

  if (MISSING_BINARY_REGEX.test(detail)) {
    return {
      ...base,
      status: 'missing_binary',
      ready: false,
      detail,
      guidance: buildMissingBinaryGuidance(agent)
    };
  }

  if (AUTH_REQUIRED_REGEX.test(detail)) {
    return {
      ...base,
      status: 'auth_required',
      ready: false,
      detail,
      guidance: buildAuthGuidance(agent)
    };
  }

  return {
    ...base,
    status: 'error',
    ready: false,
    detail: detail || `${agent.displayName} is unavailable.`,
    guidance: `Verify "${agent.command}" installation and permissions, then re-probe.`
  };
}

export function deriveAcpHealthMap(
  agents: readonly AcpAgentDescriptor[]
): Record<string, AcpPresetHealthView> {
  const map: Record<string, AcpPresetHealthView> = {};
  for (const agent of agents) {
    map[agent.id] = deriveAcpAgentHealth(agent);
  }
  return map;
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
  const direct = state.acpHealthById[clean];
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
    const res = await client.listAcpAgents(params);
    const next =
      Array.isArray(res?.agents) && res.agents.length > 0
        ? res.agents
        : defaultAcpAgentDescriptors();
    ctx.setState((prev) => ({
      ...prev,
      acpAgents: next,
      acpHealthById: deriveAcpHealthMap(next)
    }));
    return next;
  }
  return state.acpAgents;
}

export async function configureAcpAgent(
  ctx: WorkbenchStoreContext,
  params: AcpConfigureAgentRpcParams
): Promise<AcpAgentDescriptor> {
  const state = ctx.getState();
  const client = ctx.getClient();
  let updated: AcpAgentDescriptor;

  if (state.connectionMode === 'live' && client) {
    const res = await client.configureAcpAgent(params);
    updated = res.agent;
  } else {
    const existing = state.acpAgents.find((a) => a.id === params.id);
    const presetId = params.presetId ?? existing?.presetId ?? 'custom';
    const engineType =
      existing?.engineType ??
      (presetId === 'custom'
        ? (`acp:custom:${params.id}` as Exclude<AgentEngineType, 'native'>)
        : (`acp:${presetId}` as Exclude<AgentEngineType, 'native'>));
    const probeNow = params.probeNow !== false;
    updated = {
      engineType,
      presetId,
      id: params.id,
      displayName: params.displayName?.trim() || existing?.displayName || params.id,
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

  return updated;
}

export async function removeCustomAcpAgent(ctx: WorkbenchStoreContext, id: string): Promise<boolean> {
  const cleanId = id.trim();
  if (!cleanId) return false;
  const normId = cleanId
    .replace(/^acp:custom:/i, '').replace(/^acp:/i, '')
    .toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48);
  const state = ctx.getState();
  const client = ctx.getClient();
  const isLive = state.connectionMode === 'live' && Boolean(client);
  let resolvedId = normId || cleanId;
  if (isLive && client) {
    const res = await client.removeCustomAcpAgent({ id: cleanId });
    if (!res.ok) return false;
    if (typeof res.id === 'string' && res.id.trim().length > 0) resolvedId = res.id.trim();
  }
  let removed = false;
  ctx.setState((prev) => {
    const nextAcpAgents = prev.acpAgents.filter((a) =>
      a.presetId !== 'custom' ||
      (a.id !== resolvedId && a.id !== normId && a.id !== cleanId && a.engineType !== cleanId && (!normId || a.engineType !== `acp:custom:${normId}`))
    );
    removed = nextAcpAgents.length !== prev.acpAgents.length;
    return removed ? { ...prev, acpAgents: nextAcpAgents, acpHealthById: deriveAcpHealthMap(nextAcpAgents) } : prev;
  });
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
