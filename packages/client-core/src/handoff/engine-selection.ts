import type {
  AgentEngineType,
  CrossEngineContextHandoff,
  MessageOriginEngineType,
  PersistedHandoffSummary
} from '@fugue/protocol';

/**
 * Locked RFC default ready-engine priority order:
 * DeepSeek Harness (`acp:dsh`) FIRST among ready ACP CLIs, followed by
 * Claude Code -> Codex -> Gemini CLI -> OpenCode, then custom ACP agents,
 * then configured Direct API (`native`) models.
 */
export const DEFAULT_ACP_ENGINE_PRIORITY: readonly Exclude<AgentEngineType, 'native'>[] = [
  'acp:dsh',
  'acp:claude-code',
  'acp:codex',
  'acp:gemini',
  'acp:opencode'
];

const ENGINE_DISPLAY_NAMES: Readonly<Record<string, string>> = {
  native: 'Direct API',
  direct: 'Direct API',
  'acp:dsh': 'DSH',
  'acp:claude-code': 'Claude Code',
  'acp:codex': 'Codex',
  'acp:gemini': 'Gemini CLI',
  'acp:opencode': 'OpenCode',
  'bridge:codex': 'Codex CLI',
  'bridge:opencode': 'OpenCode'
};

export interface ReadyAcpEngineCandidate {
  engineType: Exclude<AgentEngineType, 'native'>;
  displayName?: string;
  enabled: boolean;
  available: boolean;
  quotaExhausted?: boolean;
  defaultModel?: string;
}

export interface ReadyDirectModelCandidate {
  modelId: string;
  displayName?: string;
  enabled: boolean;
  providerConfigured?: boolean;
}

export interface PreferredEngineSelection {
  engineType: AgentEngineType;
  modelId?: string;
}

export interface PickDefaultReadyEngineInput {
  acpAgents?: readonly ReadyAcpEngineCandidate[];
  directModels?: readonly ReadyDirectModelCandidate[];
  preferredEngine?: PreferredEngineSelection;
}

export interface PickDefaultReadyEngineResult {
  engineType: AgentEngineType;
  modelId?: string;
  displayName: string;
  reason: 'preserved_selection' | 'default_acp_priority' | 'default_direct_fallback';
}

/**
 * Returns a concise human-readable engine label for UI attribution chips and handoff headers.
 */
export function getEngineDisplayName(engineType?: MessageOriginEngineType): string {
  if (!engineType) {
    return 'Direct API';
  }
  const known = Object.hasOwn(ENGINE_DISPLAY_NAMES, engineType)
    ? ENGINE_DISPLAY_NAMES[engineType]
    : undefined;
  if (known) {
    return known;
  }
  if (engineType.startsWith('acp:custom:')) {
    const customId = engineType.slice('acp:custom:'.length).trim();
    return customId || 'Custom ACP';
  }
  return engineType;
}

const GENERIC_ENGINE_MODEL_ALIASES = new Set<string>([
  'dsh',
  'codex',
  'claude-code',
  'gemini',
  'opencode',
  'codex-default',
  'codex-cli',
  'opencode-default',
  'opencode/default',
  'acp:dsh',
  'acp:claude-code',
  'acp:codex',
  'acp:gemini',
  'acp:opencode',
  'bridge:codex',
  'bridge:opencode'
]);

/**
 * Returns true when `modelId` is an empty or synthetic engine placeholder alias (e.g. `dsh`,
 * `codex-default`, `acp:dsh`, `bridge:codex`) rather than a concrete upstream model ID.
 */
export function isGenericEngineModelAlias(
  engineType?: MessageOriginEngineType,
  modelId?: string
): boolean {
  const trimmed = modelId?.trim().toLowerCase() ?? '';
  if (!trimmed) {
    return true;
  }
  if (
    GENERIC_ENGINE_MODEL_ALIASES.has(trimmed) ||
    trimmed.startsWith('acp:') ||
    trimmed.startsWith('bridge:')
  ) {
    return true;
  }
  if (engineType) {
    const normEngine = engineType.toLowerCase();
    if (trimmed === normEngine) {
      return true;
    }
    if (normEngine.startsWith('acp:custom:')) {
      const customId = normEngine.slice('acp:custom:'.length).trim();
      if (customId && trimmed === customId) {
        return true;
      }
    }
    const display = getEngineDisplayName(engineType).trim().toLowerCase();
    if (display && trimmed === display) {
      return true;
    }
  }
  return false;
}

/**
 * Formats a compact attribution label combining engine name and optional concrete model ID.
 */
export function formatEngineAttribution(
  originEngineType?: MessageOriginEngineType,
  originModelId?: string
): string {
  const engineLabel = getEngineDisplayName(originEngineType);
  const trimmedModel = originModelId?.trim() ?? '';
  if (!trimmedModel) {
    return engineLabel;
  }
  if (!originEngineType || originEngineType === 'native' || originEngineType === 'direct') {
    return trimmedModel;
  }
  if (isGenericEngineModelAlias(originEngineType, trimmedModel)) {
    return engineLabel;
  }
  return `${engineLabel} · ${trimmedModel}`;
}

/**
 * Converts a runtime `CrossEngineContextHandoff` into a compact `PersistedHandoffSummary`
 * suitable for message metadata and multi-device Cloud Sync attribution.
 */
export function buildPersistedHandoffSummary(
  handoff: CrossEngineContextHandoff,
  fromModelId?: string
): PersistedHandoffSummary | undefined {
  if (handoff.handoffMode === 'reuse_warm' && handoff.recentTurnCount <= 0) {
    return undefined;
  }
  return {
    syncedTurnCount: Math.max(0, Math.floor(handoff.recentTurnCount)),
    ...(handoff.fromEngine !== undefined ? { fromEngineType: handoff.fromEngine } : {}),
    ...(fromModelId && fromModelId.trim().length > 0 ? { fromModelId: fromModelId.trim() } : {}),
    handoffMode: handoff.handoffMode
  };
}

function isReadyAcpCandidate(agent: ReadyAcpEngineCandidate): boolean {
  return agent.enabled && agent.available && !agent.quotaExhausted;
}

function isReadyDirectModel(model: ReadyDirectModelCandidate): boolean {
  return model.enabled && model.providerConfigured !== false;
}

/**
 * Selects the default ready engine according to Fugue's locked priority policy:
 * 1. Preserves `preferredEngine` across restarts when still ready/available.
 * 2. Otherwise chooses ready ACP CLIs in priority order:
 *    `acp:dsh` -> `acp:claude-code` -> `acp:codex` -> `acp:gemini` -> `acp:opencode` -> custom ACP.
 * 3. Otherwise falls back to configured Direct API (`native`) models.
 */
export function pickDefaultReadyEngine(
  input: PickDefaultReadyEngineInput
): PickDefaultReadyEngineResult | undefined {
  const readyAcp = (input.acpAgents ?? []).filter(isReadyAcpCandidate);
  const readyDirect = (input.directModels ?? []).filter(isReadyDirectModel);

  const preferred = input.preferredEngine;
  if (preferred) {
    if (preferred.engineType === 'native') {
      const matchedModel = preferred.modelId
        ? readyDirect.find((m) => m.modelId === preferred.modelId)
        : readyDirect[0];
      if (matchedModel) {
        return {
          engineType: 'native',
          modelId: matchedModel.modelId,
          displayName: matchedModel.displayName ?? matchedModel.modelId,
          reason: 'preserved_selection'
        };
      }
    } else {
      const matchedAcp = readyAcp.find((a) => a.engineType === preferred.engineType);
      if (matchedAcp) {
        const modelId = preferred.modelId?.trim() || matchedAcp.defaultModel?.trim();
        return {
          engineType: matchedAcp.engineType,
          ...(modelId ? { modelId } : {}),
          displayName: matchedAcp.displayName ?? getEngineDisplayName(matchedAcp.engineType),
          reason: 'preserved_selection'
        };
      }
    }
  }

  for (const priorityEngine of DEFAULT_ACP_ENGINE_PRIORITY) {
    const found = readyAcp.find((a) => a.engineType === priorityEngine);
    if (found) {
      const modelId = found.defaultModel?.trim();
      return {
        engineType: found.engineType,
        ...(modelId ? { modelId } : {}),
        displayName: found.displayName ?? getEngineDisplayName(found.engineType),
        reason: 'default_acp_priority'
      };
    }
  }

  const customReady = readyAcp
    .filter((a) => !DEFAULT_ACP_ENGINE_PRIORITY.includes(a.engineType))
    .sort((a, b) => (a.engineType === b.engineType ? 0 : a.engineType > b.engineType ? 1 : -1));
  if (customReady[0]) {
    const firstCustom = customReady[0];
    const modelId = firstCustom.defaultModel?.trim();
    return {
      engineType: firstCustom.engineType,
      ...(modelId ? { modelId } : {}),
      displayName: firstCustom.displayName ?? getEngineDisplayName(firstCustom.engineType),
      reason: 'default_acp_priority'
    };
  }

  const firstDirect = readyDirect[0];
  if (firstDirect) {
    return {
      engineType: 'native',
      modelId: firstDirect.modelId,
      displayName: firstDirect.displayName ?? firstDirect.modelId,
      reason: 'default_direct_fallback'
    };
  }

  return undefined;
}
