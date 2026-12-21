import { getAcpPresetSpec, listAcpPresetSpecs } from '@fugue/bridges';
import {
  isAcpEngineType,
  normalizeReasoningEffort,
  type AcpConfigureAgentRpcParams,
  type AgentEngineType
} from '@fugue/protocol';
import { OrchestratorValidationError } from '../orchestrator.js';
import {
  cloneAcpSessionConfigOptions,
  cloneAcpSessionModels,
  sanitizeStoredAcpConfigOptions,
  sanitizeStoredAcpModels
} from './acp-metadata.js';
import { sanitizeMcpHeaders } from './mcp-sanitizer.js';
import type {
  StoredAcpAgentConfig,
  StoredAcpLastKnownStatus,
  StoredBridgeConfig
} from './types.js';

const VALID_LAST_KNOWN_STATUS = new Set<StoredAcpLastKnownStatus>([
  'ready',
  'auth_required',
  'missing_binary',
  'error'
]);

export function cloneAcpAgentConfig(item: StoredAcpAgentConfig): StoredAcpAgentConfig {
  const discoveredModels = cloneAcpSessionModels(item.discoveredModels);
  const discoveredConfigOptions = cloneAcpSessionConfigOptions(item.discoveredConfigOptions);
  return {
    id: item.id,
    presetId: item.presetId,
    engineType: item.engineType,
    displayName: item.displayName,
    ...(item.description !== undefined ? { description: item.description } : {}),
    enabled: item.enabled,
    command: item.command,
    args: [...item.args],
    ...(item.env !== undefined ? { env: { ...item.env } } : {}),
    ...(item.defaultModel !== undefined ? { defaultModel: item.defaultModel } : {}),
    ...(item.fallbackModelId !== undefined ? { fallbackModelId: item.fallbackModelId } : {}),
    ...(item.lastKnownStatus !== undefined ? { lastKnownStatus: item.lastKnownStatus } : {}),
    ...(item.lastKnownDetail !== undefined ? { lastKnownDetail: item.lastKnownDetail } : {}),
    ...(discoveredModels !== undefined ? { discoveredModels } : {}),
    ...(discoveredConfigOptions !== undefined ? { discoveredConfigOptions } : {})
  };
}

export function sanitizeAcpCustomId(raw: string): string {
  const stripped = raw
    .trim()
    .replace(/^acp:custom:/i, '')
    .replace(/^acp:/i, '')
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  if (!stripped || !/^[a-z0-9]/.test(stripped)) {
    throw new OrchestratorValidationError(
      `Invalid custom ACP agent id "${raw}" (expected lowercase letters, numbers, "-" or "_").`
    );
  }
  return stripped;
}

export function resolveCanonicalAcpAgentId(rawId?: string, presetId?: string): string | undefined {
  const trimmedId = typeof rawId === 'string' ? rawId.trim() : '';
  const presetFromParam =
    presetId && presetId !== 'custom' ? getAcpPresetSpec(presetId) : undefined;
  if (presetFromParam) return presetFromParam.id;
  if (!trimmedId) return undefined;
  const directPreset = getAcpPresetSpec(trimmedId);
  if (directPreset) return directPreset.id;
  try {
    const sanitized = sanitizeAcpCustomId(trimmedId);
    const sanitizedPreset = getAcpPresetSpec(sanitized);
    return sanitizedPreset ? sanitizedPreset.id : sanitized;
  } catch {
    return undefined;
  }
}

export function normalizeStoredAcpAgent(
  raw: unknown,
  expectedKey?: string
): StoredAcpAgentConfig | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return undefined;
  }
  const obj = raw as Record<string, unknown>;
  if (obj.id !== undefined && typeof obj.id !== 'string') return undefined;
  if (obj.engineType !== undefined && typeof obj.engineType !== 'string') return undefined;
  if (obj.presetId !== undefined && typeof obj.presetId !== 'string') return undefined;
  const rawId = typeof obj.id === 'string' ? obj.id.trim() : '';
  const rawEngine = typeof obj.engineType === 'string' ? obj.engineType.trim() : '';
  const rawPresetId = typeof obj.presetId === 'string' ? obj.presetId.trim() : '';
  const rawKey = typeof expectedKey === 'string' ? expectedKey.trim() : '';
  if (rawPresetId && rawPresetId !== 'custom' && !getAcpPresetSpec(rawPresetId)) return undefined;
  if (rawEngine && !isAcpEngineType(rawEngine)) return undefined;

  const isExplicitCustom =
    rawPresetId === 'custom' ||
    /^acp:custom:/i.test(rawId) ||
    /^acp:custom:/i.test(rawEngine) ||
    /^acp:custom:/i.test(rawKey);

  const resolveTokenId = (token: string): string | undefined => {
    const direct = getAcpPresetSpec(token);
    if (direct) return direct.id;
    try {
      const sanitized = sanitizeAcpCustomId(token);
      return getAcpPresetSpec(sanitized)?.id ?? sanitized;
    } catch {
      return undefined;
    }
  };

  const identityCandidates: string[] = [];
  for (const token of [rawId, rawEngine, rawPresetId !== 'custom' ? rawPresetId : '', rawKey]) {
    if (!token) continue;
    const resolved = resolveTokenId(token);
    if (!resolved) return undefined;
    identityCandidates.push(resolved);
  }
  if (identityCandidates.length === 0) return undefined;
  const canonicalId = identityCandidates[0]!;
  if (identityCandidates.some((cid) => cid !== canonicalId)) {
    return undefined;
  }

  const preset = getAcpPresetSpec(canonicalId);
  if (isExplicitCustom && preset) {
    return undefined;
  }

  const id = preset ? preset.id : canonicalId;
  const engineType: Exclude<AgentEngineType, 'native'> = preset
    ? preset.engineType
    : (`acp:custom:${id}` as Exclude<AgentEngineType, 'native'>);
  if (!isAcpEngineType(engineType)) {
    return undefined;
  }
  const command =
    typeof obj.command === 'string' && obj.command.trim().length > 0
      ? obj.command.trim()
      : (preset?.command ?? '');
  if (!command) {
    return undefined;
  }
  const args = Array.isArray(obj.args)
    ? obj.args.filter((a): a is string => typeof a === 'string')
    : preset
      ? [...preset.args]
      : [];
  const env = sanitizeMcpHeaders(obj.env);
  const displayName =
    typeof obj.displayName === 'string' && obj.displayName.trim().length > 0
      ? obj.displayName.trim()
      : (preset?.displayName ?? id);
  const description =
    typeof obj.description === 'string' && obj.description.trim().length > 0
      ? obj.description.trim()
      : preset?.description;
  const defaultModel =
    typeof obj.defaultModel === 'string' && obj.defaultModel.trim().length > 0
      ? obj.defaultModel.trim()
      : preset?.defaultModel;
  const fallbackModelId =
    typeof obj.fallbackModelId === 'string' && obj.fallbackModelId.trim().length > 0
      ? obj.fallbackModelId.trim()
      : undefined;
  const lastKnownStatus =
    typeof obj.lastKnownStatus === 'string' &&
    VALID_LAST_KNOWN_STATUS.has(obj.lastKnownStatus as StoredAcpLastKnownStatus)
      ? (obj.lastKnownStatus as StoredAcpLastKnownStatus)
      : undefined;
  const lastKnownDetail =
    typeof obj.lastKnownDetail === 'string' && obj.lastKnownDetail.trim().length > 0
      ? obj.lastKnownDetail.trim().slice(0, 400)
      : undefined;
  const discoveredModels = sanitizeStoredAcpModels(obj.discoveredModels);
  const discoveredConfigOptions = sanitizeStoredAcpConfigOptions(obj.discoveredConfigOptions);

  return {
    id,
    presetId: preset ? preset.presetId : 'custom',
    engineType,
    displayName,
    ...(description !== undefined ? { description } : {}),
    enabled: obj.enabled === true,
    command,
    args,
    ...(env !== undefined ? { env } : {}),
    ...(defaultModel !== undefined ? { defaultModel } : {}),
    ...(fallbackModelId !== undefined ? { fallbackModelId } : {}),
    ...(lastKnownStatus !== undefined ? { lastKnownStatus } : {}),
    ...(lastKnownDetail !== undefined ? { lastKnownDetail } : {}),
    ...(discoveredModels !== undefined ? { discoveredModels } : {}),
    ...(discoveredConfigOptions !== undefined ? { discoveredConfigOptions } : {})
  };
}

export function listMergedAcpAgents(
  storedMap: Record<string, StoredAcpAgentConfig>
): StoredAcpAgentConfig[] {
  const out: StoredAcpAgentConfig[] = [];
  const seenIds = new Set<string>();

  for (const preset of listAcpPresetSpecs()) {
    seenIds.add(preset.id);
    const saved = Object.hasOwn(storedMap, preset.id) ? storedMap[preset.id] : undefined;
    if (saved) {
      out.push(cloneAcpAgentConfig(saved));
    } else {
      out.push({
        id: preset.id,
        presetId: preset.presetId,
        engineType: preset.engineType,
        displayName: preset.displayName,
        description: preset.description,
        enabled: false,
        command: preset.command,
        args: [...preset.args],
        ...(preset.defaultModel !== undefined ? { defaultModel: preset.defaultModel } : {})
      });
    }
  }

  const customItems = Object.values(storedMap)
    .filter((item) => !seenIds.has(item.id))
    .sort((a, b) => a.id.localeCompare(b.id));
  for (const item of customItems) {
    out.push(cloneAcpAgentConfig(item));
  }
  return out;
}

export function buildUpsertedAcpAgent(
  params: AcpConfigureAgentRpcParams,
  existingLookup: (id: string) => StoredAcpAgentConfig | undefined
): StoredAcpAgentConfig {
  const rawId = params.id.trim();
  if (!rawId) {
    throw new OrchestratorValidationError('ACP agent "id" must be non-empty.');
  }
  const isExplicitCustom = params.presetId === 'custom' || /^acp:custom:/i.test(rawId);
  const idDirectPreset = getAcpPresetSpec(rawId);
  const sanitizedRawId = idDirectPreset ? idDirectPreset.id : sanitizeAcpCustomId(rawId);
  const idPreset = idDirectPreset ?? getAcpPresetSpec(sanitizedRawId);

  if (params.presetId !== undefined && params.presetId !== 'custom') {
    const paramPreset = getAcpPresetSpec(params.presetId);
    if (!paramPreset) {
      throw new OrchestratorValidationError(`Unknown built-in ACP preset "${params.presetId}".`);
    }
    if (paramPreset.id !== sanitizedRawId) {
      throw new OrchestratorValidationError(
        `ACP agent id "${rawId}" conflicts with presetId "${params.presetId}".`
      );
    }
  }
  if (isExplicitCustom && idPreset) {
    throw new OrchestratorValidationError(
      `Built-in ACP preset "${idPreset.id}" cannot be shadowed as a custom agent.`
    );
  }
  const preset = idPreset;
  const id = preset ? preset.id : sanitizedRawId;
  const existing = existingLookup(id);
  const engineType: Exclude<AgentEngineType, 'native'> = preset
    ? preset.engineType
    : (`acp:custom:${id}` as Exclude<AgentEngineType, 'native'>);

  const command =
    params.command !== undefined && params.command.trim().length > 0
      ? params.command.trim()
      : (existing?.command ?? preset?.command ?? '');
  if (!command) {
    throw new OrchestratorValidationError(
      `Custom ACP agent "${id}" requires a non-empty executable "command".`
    );
  }

  const args =
    params.args !== undefined
      ? params.args.filter((a): a is string => typeof a === 'string')
      : existing
        ? [...existing.args]
        : preset
          ? [...preset.args]
          : [];
  const env = params.env !== undefined ? sanitizeMcpHeaders(params.env) : existing?.env;
  const displayName =
    params.displayName !== undefined && params.displayName.trim().length > 0
      ? params.displayName.trim()
      : (existing?.displayName ?? preset?.displayName ?? id);
  const description =
    params.description !== undefined
      ? params.description.trim() || undefined
      : (existing?.description ?? preset?.description);
  const defaultModel =
    params.defaultModel === null
      ? undefined
      : params.defaultModel !== undefined
        ? params.defaultModel.trim() || undefined
        : (existing?.defaultModel ?? preset?.defaultModel);
  const fallbackModelId =
    params.fallbackModelId === null
      ? undefined
      : params.fallbackModelId !== undefined
        ? params.fallbackModelId.trim() || undefined
        : existing?.fallbackModelId;

  const commandChanged =
    existing !== undefined &&
    (existing.command !== command ||
      JSON.stringify(existing.args) !== JSON.stringify(args) ||
      JSON.stringify(existing.env ?? {}) !== JSON.stringify(env ?? {}));
  const preservedStatus = commandChanged ? undefined : existing?.lastKnownStatus;
  const preservedDetail = commandChanged ? undefined : existing?.lastKnownDetail;
  const preservedModels = commandChanged ? undefined : cloneAcpSessionModels(existing?.discoveredModels);
  const preservedConfigOptions = commandChanged
    ? undefined
    : cloneAcpSessionConfigOptions(existing?.discoveredConfigOptions);

  return {
    id,
    presetId: preset ? preset.presetId : 'custom',
    engineType,
    displayName,
    ...(description !== undefined ? { description } : {}),
    enabled: Boolean(params.enabled),
    command,
    args,
    ...(env !== undefined ? { env } : {}),
    ...(defaultModel !== undefined ? { defaultModel } : {}),
    ...(fallbackModelId !== undefined ? { fallbackModelId } : {}),
    ...(preservedStatus !== undefined ? { lastKnownStatus: preservedStatus } : {}),
    ...(preservedDetail !== undefined ? { lastKnownDetail: preservedDetail } : {}),
    ...(preservedModels !== undefined ? { discoveredModels: preservedModels } : {}),
    ...(preservedConfigOptions !== undefined ? { discoveredConfigOptions: preservedConfigOptions } : {})
  };
}

export function cloneBridgeConfig(cfg: StoredBridgeConfig): StoredBridgeConfig {
  return {
    enabled: cfg.enabled,
    ...(cfg.binaryPath !== undefined ? { binaryPath: cfg.binaryPath } : {}),
    ...(cfg.endpointUrl !== undefined ? { endpointUrl: cfg.endpointUrl } : {}),
    ...(cfg.model !== undefined ? { model: cfg.model } : {}),
    ...(cfg.reasoningEffort !== undefined ? { reasoningEffort: cfg.reasoningEffort } : {}),
    ...(cfg.fallbackModelId !== undefined ? { fallbackModelId: cfg.fallbackModelId } : {})
  };
}

export function normalizeBridgeConfig(raw: unknown): StoredBridgeConfig {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { enabled: false };
  }
  const obj = raw as Record<string, unknown>;
  const enabled = obj.enabled === true;
  const binaryPath =
    typeof obj.binaryPath === 'string' && obj.binaryPath.trim().length > 0
      ? obj.binaryPath.trim()
      : undefined;
  const endpointUrl =
    typeof obj.endpointUrl === 'string' && obj.endpointUrl.trim().length > 0
      ? obj.endpointUrl.trim()
      : undefined;
  const model =
    typeof obj.model === 'string' && obj.model.trim().length > 0 ? obj.model.trim() : undefined;
  const reasoningEffort = normalizeReasoningEffort(obj.reasoningEffort);
  const fallbackModelId =
    typeof obj.fallbackModelId === 'string' && obj.fallbackModelId.trim().length > 0
      ? obj.fallbackModelId.trim()
      : undefined;

  return {
    enabled,
    ...(binaryPath !== undefined ? { binaryPath } : {}),
    ...(endpointUrl !== undefined ? { endpointUrl } : {}),
    ...(model !== undefined ? { model } : {}),
    ...(reasoningEffort !== undefined ? { reasoningEffort } : {}),
    ...(fallbackModelId !== undefined ? { fallbackModelId } : {})
  };
}
