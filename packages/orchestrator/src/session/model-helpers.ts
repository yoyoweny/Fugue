import {
  normalizeReasoningEffort,
  resolveModelThinkingSupport,
  type AgentInstanceSummary,
  type ExplicitReasoningEffort,
  type ModelProfile,
  type ReasoningEffortLevel
} from '@fugue/protocol';
import { OrchestratorNotFoundError } from '../orchestrator.js';
import type {
  BridgedAgentEngineType,
  ModelProfileLookup,
  ModelProfileResolver
} from './types.js';

export { createRecallSessionHistoryTool } from './recall-tool.js';

export const ALL_BRIDGED_ENGINES: readonly BridgedAgentEngineType[] = [
  'bridge:codex',
  'bridge:opencode'
];

const GENERIC_BRIDGE_MODEL_ALIASES = new Set<string>([
  'codex-default',
  'codex-cli',
  'codex',
  'dsh',
  'gemini',
  'opencode',
  'opencode-default',
  'opencode/default',
  'claude-code',
  'acp:claude-code',
  'acp:codex',
  'acp:gemini',
  'acp:dsh',
  'acp:opencode'
]);

const REASONING_EFFORT_RANK_ORDER: readonly Exclude<ExplicitReasoningEffort, 'none'>[] = [
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max'
];

export function isModelProfileLookup(
  value: ModelProfileLookup | ReadonlyMap<string, ModelProfile> | Record<string, ModelProfile>
): value is ModelProfileLookup {
  return typeof (value as { get?: unknown }).get === 'function';
}

export function resolveBridgeDispatchModel(
  _engineType: BridgedAgentEngineType,
  modelId: string,
  configuredModel?: string
): string | undefined {
  const trimmed = modelId.trim();
  if (
    trimmed &&
    !GENERIC_BRIDGE_MODEL_ALIASES.has(trimmed.toLowerCase()) &&
    !trimmed.toLowerCase().startsWith('acp:custom:')
  ) {
    return trimmed;
  }
  const fallback = configuredModel?.trim();
  if (
    fallback &&
    !GENERIC_BRIDGE_MODEL_ALIASES.has(fallback.toLowerCase()) &&
    !fallback.toLowerCase().startsWith('acp:custom:')
  ) {
    return fallback;
  }
  return undefined;
}

export function detectProviderAuthHttpStatus(errOrMessage: unknown): 401 | 403 | undefined {
  if (typeof errOrMessage === 'object' && errOrMessage !== null && 'status' in errOrMessage) {
    const status = (errOrMessage as { status?: unknown }).status;
    if (status === 401 || status === 403) {
      return status;
    }
  }
  const text =
    errOrMessage instanceof Error
      ? errOrMessage.message
      : typeof errOrMessage === 'string'
        ? errOrMessage
        : '';
  if (!text) {
    return undefined;
  }
  if (
    /\bHTTP\s*401\b|\b401\s+Unauthorized\b|\binvalid_api_key\b|\bauthentication_error\b|Incorrect API key/i.test(
      text
    )
  ) {
    return 401;
  }
  if (/\bHTTP\s*403\b|\b403\s+Forbidden\b/i.test(text)) {
    return 403;
  }
  return undefined;
}

/**
 * Reconciles a requested or agent-stored reasoning effort against the target model's
 * live thinking capabilities so switching mid-session from e.g. `xhigh` on an effort-tier
 * model to a `none` or `always_on` model never forwards an incompatible effort parameter.
 */
export function reconcileReasoningEffortForModel(
  effort: ReasoningEffortLevel | undefined,
  model: ModelProfile
): ReasoningEffortLevel | undefined {
  if (effort === undefined || effort === 'default') {
    return effort;
  }
  const support = resolveModelThinkingSupport(model.capabilities);
  if (support.mode === 'none' || support.mode === 'always_on') {
    return undefined;
  }
  if (support.efforts.includes(effort)) {
    return effort;
  }
  if (effort === 'none') {
    return undefined;
  }
  const targetRank = REASONING_EFFORT_RANK_ORDER.indexOf(effort);
  if (targetRank < 0) {
    return undefined;
  }
  let best: Exclude<ExplicitReasoningEffort, 'none'> | undefined;
  let bestDist = Number.POSITIVE_INFINITY;
  for (let i = 0; i < REASONING_EFFORT_RANK_ORDER.length; i += 1) {
    const candidate = REASONING_EFFORT_RANK_ORDER[i];
    if (!candidate || !support.efforts.includes(candidate)) {
      continue;
    }
    const dist = Math.abs(i - targetRank);
    if (dist <= bestDist) {
      bestDist = dist;
      best = candidate;
    }
  }
  return best;
}

export async function resolveAgentModelProfile(params: {
  agent: AgentInstanceSummary;
  fallbackModelId?: string;
  agentModelOverrides: ReadonlyMap<string, ModelProfile>;
  resolveModelFn?: ModelProfileResolver;
  modelRegistry: ReadonlyMap<string, ModelProfile>;
  externalModelRegistry?: ModelProfileLookup;
}): Promise<ModelProfile> {
  const {
    agent,
    fallbackModelId,
    agentModelOverrides,
    resolveModelFn,
    modelRegistry,
    externalModelRegistry
  } = params;
  const explicit = agentModelOverrides.get(agent.agentId);
  if (explicit && explicit.id === agent.modelId) {
    return explicit;
  }
  if (resolveModelFn) {
    return resolveModelFn(agent);
  }
  for (const id of [agent.modelId, fallbackModelId]) {
    if (!id) continue;
    const profile = modelRegistry.get(id) ?? externalModelRegistry?.get(id);
    if (profile) return profile;
  }
  if (explicit) {
    return explicit;
  }
  throw new OrchestratorNotFoundError(
    `No ModelProfile resolved for agent "${agent.agentId}" (modelId="${agent.modelId}").`
  );
}

export function resolveEffectiveReasoningEffort(params: {
  agent: AgentInstanceSummary;
  storedEffort?: ReasoningEffortLevel;
  overrideEffort?: ReasoningEffortLevel;
}): ReasoningEffortLevel | undefined {
  const storedEffort = params.storedEffort ?? normalizeReasoningEffort(params.agent.reasoningEffort);
  const normalizedOverride = normalizeReasoningEffort(params.overrideEffort);
  // Treat `'default'` passed on `session.send` as deferring to any explicitly stored agent effort
  // rather than stomping it; users explicitly reset to `'default'` via `agent.updateConfig`.
  if (normalizedOverride !== undefined && normalizedOverride !== 'default') {
    return normalizedOverride;
  }
  if (storedEffort !== undefined) {
    return storedEffort;
  }
  return normalizedOverride;
}
