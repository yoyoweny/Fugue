import {
  DEFAULT_ACP_ENGINE_PRIORITY,
  getEngineDisplayName,
  isGenericEngineModelAlias
} from '@fugue/client-core';
import type {
  AcpAgentDescriptor,
  AcpSessionModelInfo,
  AgentEngineType,
  CloudDeviceEngineCapability,
  ReasoningEffortLevel
} from '@fugue/protocol';
import { formatCompactModelShortName, type ResolvedMobileLocale } from '../../i18n/mobile-i18n';

export interface MobileAcpEngineItem {
  engineType: Exclude<AgentEngineType, 'native'>;
  id: string;
  displayName: string;
  ready: boolean;
  authRequired: boolean;
  quotaExhausted: boolean;
  installed: boolean;
  defaultModel?: string;
  models: Array<{ modelId: string; label: string }>;
  thoughtLevels: ReasoningEffortLevel[];
}

const DEFAULT_FALLBACK_NAMES: Readonly<Record<string, string>> = {
  'acp:dsh': 'DSH',
  'acp:claude-code': 'Claude Code',
  'acp:codex': 'Codex',
  'acp:gemini': 'Gemini',
  'acp:opencode': 'OpenCode'
};

function isGenericAlias(engineType: AgentEngineType, modelId?: string): boolean {
  const lower = modelId?.trim().toLowerCase() ?? '';
  return !lower || lower === 'claude' || isGenericEngineModelAlias(engineType, lower);
}

function mergeSubModels(
  engineType: AgentEngineType,
  discovered: readonly AcpSessionModelInfo[] | undefined,
  defaultModel?: string,
  activeModelId?: string
): Array<{ modelId: string; label: string }> {
  const seen = new Set<string>();
  const out: Array<{ modelId: string; label: string }> = [];
  const push = (rawId: string | undefined, rawName?: string) => {
    const id = rawId?.trim();
    if (!id || seen.has(id) || isGenericAlias(engineType, id)) return;
    seen.add(id);
    out.push({
      modelId: id,
      label: rawName?.trim() || formatCompactModelShortName(id)
    });
  };
  for (const m of discovered ?? []) {
    push(m.modelId, m.name);
  }
  push(activeModelId);
  push(defaultModel);
  return out;
}

/**
 * Builds local ACP agent items for both the 360dp switcher accordion and Settings
 * strictly ordered `DSH -> Claude Code -> Codex -> Gemini -> OpenCode`, with custom
 * ACP agents appended afterwards (`mobile-v1-spec.zh-CN.md` §2 & §5).
 */
export function buildMobileAcpEngineItems(params: {
  acpAgents: readonly AcpAgentDescriptor[];
  hostCapabilities?: readonly CloudDeviceEngineCapability[];
  activeEngineType?: AgentEngineType;
  activeModelId?: string;
  hostOnline: boolean;
  locale?: ResolvedMobileLocale;
}): MobileAcpEngineItem[] {
  const {
    acpAgents,
    hostCapabilities = [],
    activeEngineType,
    activeModelId,
    hostOnline
  } = params;

  const byEngine = new Map<AgentEngineType, AcpAgentDescriptor>();
  for (const desc of acpAgents) {
    byEngine.set(desc.engineType, desc);
  }
  const capByEngine = new Map<AgentEngineType, CloudDeviceEngineCapability>();
  for (const cap of hostCapabilities) {
    if (cap.engineType !== 'native') capByEngine.set(cap.engineType, cap);
  }

  const orderedEngines: Array<Exclude<AgentEngineType, 'native'>> = [
    ...DEFAULT_ACP_ENGINE_PRIORITY
  ];
  for (const desc of acpAgents) {
    if (!orderedEngines.includes(desc.engineType)) {
      orderedEngines.push(desc.engineType);
    }
  }
  for (const cap of hostCapabilities) {
    if (cap.engineType !== 'native' && !orderedEngines.includes(cap.engineType)) {
      orderedEngines.push(cap.engineType);
    }
  }

  return orderedEngines.map((engineType) => {
    const desc = byEngine.get(engineType);
    const cap = capByEngine.get(engineType);
    const rawDisplayName =
      (engineType === 'acp:dsh' ? 'DSH' : undefined) ??
      (engineType === 'acp:gemini' ? 'Gemini' : undefined) ??
      desc?.displayName?.trim() ??
      cap?.displayName?.trim() ??
      DEFAULT_FALLBACK_NAMES[engineType] ??
      getEngineDisplayName(engineType);
    const displayName = rawDisplayName.replace(/\s+CLI$/i, '');

    const authRequired = desc?.healthStatus === 'auth_required';
    const quotaExhausted = Boolean(desc?.quotaExhausted);
    const rawAvailable = desc ? Boolean(desc.enabled && desc.available) : Boolean(cap?.available);
    const ready = hostOnline && rawAvailable && !authRequired && !quotaExhausted;
    const installed = desc ? desc.healthStatus !== 'missing_binary' : true;

    const defaultModelRaw = desc?.defaultModel ?? cap?.modelId;
    const defaultModel =
      defaultModelRaw && !isGenericAlias(engineType, defaultModelRaw)
        ? defaultModelRaw
        : undefined;

    const models = mergeSubModels(
      engineType,
      desc?.discoveredModels,
      defaultModel,
      activeEngineType === engineType ? activeModelId : undefined
    );

    return {
      engineType,
      id: desc?.id ?? engineType,
      displayName,
      ready,
      authRequired,
      quotaExhausted,
      installed,
      ...(defaultModel ? { defaultModel } : {}),
      models,
      thoughtLevels: ['low', 'medium', 'high', 'max']
    };
  });
}
