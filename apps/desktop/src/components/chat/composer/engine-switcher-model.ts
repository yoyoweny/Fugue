import { DEFAULT_ACP_ENGINE_PRIORITY, isGenericEngineModelAlias } from '@fugue/client-core';
import {
  inferProviderAccountId,
  type AcpAgentDescriptor,
  type AcpSessionConfigOption,
  type AcpSessionHandleState,
  type AcpSessionModelInfo,
  type AgentEngineType,
  type BridgeStatusSummary,
  type CloudConnectionStatus,
  type ModelProfile,
  type ProviderModelConfigItem
} from '@fugue/protocol';
import { formatEngineLabel, type EffectiveLocale } from '../../../i18n';
import {
  deriveAcpAgentHealth,
  type AcpPresetHealthStatus,
  type AcpPresetHealthView,
  type RemoteExecutionTarget
} from '../../../state/workbench-store';
import { BUILT_IN_ACP_PRESETS } from '../../settings/shared';
import { resolveAssistantDisplayName } from '../../chat-stage/model-selector-helpers';

export interface SwitcherLocalAgentItem {
  key: Exclude<AgentEngineType, 'native'>;
  id: string;
  displayName: string;
  command: string;
  status: AcpPresetHealthStatus;
  ready: boolean;
  quotaExhausted: boolean;
  defaultModel?: string;
  models: AcpSessionModelInfo[];
  configOptions: AcpSessionConfigOption[];
}

export interface SwitcherDirectModelGroup {
  groupId: string;
  label: string;
  models: ProviderModelConfigItem[];
}

export interface SwitcherRemoteEngineItem {
  key: string;
  deviceId: string;
  deviceName: string;
  engineType: AgentEngineType;
  modelId: string;
  displayName: string;
}

function normalizeDisplayNameForEngine(
  engineType: Exclude<AgentEngineType, 'native'>,
  rawName: string | undefined,
  locale: EffectiveLocale
): string {
  if (engineType === 'acp:dsh') {
    return 'DSH';
  }
  const clean = rawName?.trim();
  if (clean && !/harness/i.test(clean)) {
    if (engineType === 'acp:gemini' && /^gemini\s+cli$/i.test(clean)) {
      return 'Gemini';
    }
    return clean;
  }
  return formatEngineLabel(engineType, locale);
}

function mergeModelInfos(
  engineType: AgentEngineType,
  primary: readonly AcpSessionModelInfo[] | undefined,
  secondary: readonly AcpSessionModelInfo[] | undefined,
  defaultModel: string | undefined,
  currentModelId: string | undefined
): AcpSessionModelInfo[] {
  const seen = new Set<string>();
  const out: AcpSessionModelInfo[] = [];
  const push = (item: AcpSessionModelInfo): void => {
    const id = item.modelId.trim();
    if (!id || seen.has(id) || isGenericEngineModelAlias(engineType, id)) return;
    seen.add(id);
    out.push({
      modelId: id,
      name: item.name?.trim() || formatCompactModelLabel(id) || id,
      ...(item.description ? { description: item.description } : {}),
      ...(item.supportedReasoningEfforts && item.supportedReasoningEfforts.length > 0
        ? { supportedReasoningEfforts: [...item.supportedReasoningEfforts] }
        : {}),
      ...(item.defaultReasoningEffort !== undefined
        ? { defaultReasoningEffort: item.defaultReasoningEffort }
        : {})
    });
  };
  for (const m of primary ?? []) push(m);
  for (const m of secondary ?? []) push(m);
  const cleanCurrent = currentModelId?.trim();
  if (cleanCurrent && !isGenericEngineModelAlias(engineType, cleanCurrent) && !seen.has(cleanCurrent)) {
    push({ modelId: cleanCurrent, name: formatCompactModelLabel(cleanCurrent) });
  }
  const cleanDefault = defaultModel?.trim();
  if (cleanDefault && !isGenericEngineModelAlias(engineType, cleanDefault) && !seen.has(cleanDefault)) {
    push({ modelId: cleanDefault, name: formatCompactModelLabel(cleanDefault) });
  }
  return out;
}

export function formatCompactModelLabel(modelId: string): string {
  const clean = modelId.trim();
  if (!clean) return '';
  const known: Record<string, string> = {
    'claude-sonnet-4-5': 'Sonnet 4.5',
    'claude-sonnet-4-6': 'Sonnet 4.6',
    'claude-opus-4-5': 'Opus 4.5',
    'claude-opus-4-6': 'Opus 4.6',
    'claude-haiku-4-5': 'Haiku 4.5',
    'gpt-5.3-codex': 'GPT-5.3 Codex',
    'gpt-5.4': 'GPT-5.4',
    'gpt-5': 'GPT-5',
    'gemini-2.5-pro': 'Gemini 2.5 Pro',
    'deepseek-reasoner': 'DeepSeek R1',
    'deepseek-chat': 'DeepSeek V3'
  };
  return Object.hasOwn(known, clean) ? known[clean]! : clean;
}

/**
 * Builds left-column Local Agent entries strictly ordered per frozen spec:
 * `DSH -> Claude Code -> Codex -> Gemini -> OpenCode -> Custom ACP -> non-duplicate legacy bridges`.
 */
export function buildOrderedLocalAgentItems(params: {
  locale: EffectiveLocale;
  acpAgents: readonly AcpAgentDescriptor[];
  acpHealthById?: Readonly<Record<string, AcpPresetHealthView>>;
  enabledBridges: readonly BridgeStatusSummary[];
  acpHandleState?: AcpSessionHandleState;
  activeEngineType: AgentEngineType;
  activeModelId: string;
}): SwitcherLocalAgentItem[] {
  const {
    locale,
    acpAgents,
    acpHealthById,
    enabledBridges,
    acpHandleState,
    activeEngineType,
    activeModelId
  } = params;

  const byEngine = new Map<string, AcpAgentDescriptor>();
  for (const agent of acpAgents) {
    byEngine.set(agent.engineType, agent);
  }
  const presetByEngine = new Map(BUILT_IN_ACP_PRESETS.map((p) => [p.engineType as string, p]));

  const orderedEngineTypes: Exclude<AgentEngineType, 'native'>[] = [
    ...DEFAULT_ACP_ENGINE_PRIORITY
  ];
  for (const agent of acpAgents) {
    if (!orderedEngineTypes.includes(agent.engineType)) {
      orderedEngineTypes.push(agent.engineType);
    }
  }

  const coveredLegacy = new Set<string>();
  const items: SwitcherLocalAgentItem[] = [];

  for (const engineType of orderedEngineTypes) {
    const desc = byEngine.get(engineType);
    const preset = presetByEngine.get(engineType);
    if (!desc && !preset) continue;

    if (engineType === 'acp:codex') coveredLegacy.add('bridge:codex');
    if (engineType === 'acp:opencode') coveredLegacy.add('bridge:opencode');

    const id = desc?.id ?? preset?.id ?? engineType;
    const health =
      (acpHealthById && Object.hasOwn(acpHealthById, id) ? acpHealthById[id] : undefined) ??
      (acpHealthById && Object.hasOwn(acpHealthById, engineType) ? acpHealthById[engineType] : undefined) ??
      (desc ? deriveAcpAgentHealth(desc) : undefined);
    const status: AcpPresetHealthStatus = health?.status ?? (desc?.available ? 'available' : 'disabled');
    const ready = Boolean(desc?.enabled && desc?.available);
    const liveMatch =
      acpHandleState &&
      acpHandleState.engineType === engineType &&
      activeEngineType === engineType
        ? acpHandleState
        : undefined;

    const models = mergeModelInfos(
      engineType,
      liveMatch?.availableModels,
      desc?.discoveredModels,
      desc?.defaultModel,
      activeEngineType === engineType ? (liveMatch?.currentModelId ?? activeModelId) : undefined
    );
    const discoveredOpts = desc?.discoveredConfigOptions ?? [];
    const discoveredById = new Map(discoveredOpts.map((opt) => [opt.id, opt]));
    const configOptions =
      liveMatch?.configOptions && liveMatch.configOptions.length > 0
        ? [
            ...liveMatch.configOptions.map((opt) => {
              const fallback = discoveredById.get(opt.id);
              return !fallback || opt.options.length >= fallback.options.length
                ? opt
                : { ...fallback, currentValue: opt.currentValue ?? fallback.currentValue };
            }),
            ...discoveredOpts.filter(
              (opt) => !liveMatch.configOptions!.some((live) => live.id === opt.id)
            )
          ]
        : discoveredOpts;

    const effectiveDefaultModel = liveMatch?.currentModelId?.trim() || desc?.defaultModel;
    items.push({
      key: engineType,
      id,
      displayName: normalizeDisplayNameForEngine(
        engineType,
        desc?.displayName ?? preset?.displayName,
        locale
      ),
      command: desc?.command ?? preset?.defaultCommand ?? id,
      status,
      ready,
      quotaExhausted: Boolean(desc?.quotaExhausted || health?.quotaExhausted),
      ...(effectiveDefaultModel ? { defaultModel: effectiveDefaultModel } : {}),
      models,
      configOptions
    });
  }

  for (const bridge of enabledBridges) {
    if (coveredLegacy.has(bridge.engineType) && items.some((i) => i.ready && i.key.includes(bridge.engineType.split(':')[1] ?? ''))) {
      continue;
    }
    if (!bridge.enabled || !bridge.available) continue;
    const specificModel =
      bridge.model && !isGenericEngineModelAlias(bridge.engineType, bridge.model)
        ? bridge.model
        : undefined;
    items.push({
      key: bridge.engineType,
      id: bridge.engineType,
      displayName: formatEngineLabel(bridge.engineType, locale),
      command: bridge.engineType === 'bridge:codex' ? 'codex' : 'opencode',
      status: 'available',
      ready: true,
      quotaExhausted: Boolean(bridge.quotaExhausted),
      ...(specificModel ? { defaultModel: specificModel } : {}),
      models: specificModel ? [{ modelId: specificModel, name: formatCompactModelLabel(specificModel) }] : [],
      configOptions: []
    });
  }

  return items;
}

const PROVIDER_GROUP_LABELS: Readonly<Record<string, { zh: string; en: string }>> = {
  deepseek: { zh: 'DeepSeek', en: 'DeepSeek' },
  anthropic: { zh: 'Anthropic', en: 'Anthropic' },
  openai: { zh: 'OpenAI', en: 'OpenAI' },
  gemini: { zh: 'Google Gemini', en: 'Google Gemini' },
  custom: { zh: '自定义接口', en: 'Custom API' }
};

export function groupDirectModelsByProvider(
  enabledModels: readonly ProviderModelConfigItem[],
  locale: EffectiveLocale
): SwitcherDirectModelGroup[] {
  const buckets = new Map<string, ProviderModelConfigItem[]>();
  const order: string[] = [];

  for (const item of enabledModels) {
    const accountId = inferProviderAccountId({
      providerId: item.providerId,
      provider: item.provider,
      dialect: item.dialect,
      baseUrl: item.baseUrl
    });
    const list = buckets.get(accountId);
    if (list) {
      list.push(item);
    } else {
      buckets.set(accountId, [item]);
      order.push(accountId);
    }
  }

  return order.map((groupId) => {
    const meta = Object.hasOwn(PROVIDER_GROUP_LABELS, groupId)
      ? PROVIDER_GROUP_LABELS[groupId]
      : undefined;
    return {
      groupId,
      label: meta ? (locale === 'zh-CN' ? meta.zh : meta.en) : groupId,
      models: buckets.get(groupId) ?? []
    };
  });
}

export function buildRemoteEngineItems(
  cloudStatus: CloudConnectionStatus | undefined,
  locale: EffectiveLocale
): SwitcherRemoteEngineItem[] {
  if (!cloudStatus?.loggedIn || !Array.isArray(cloudStatus.devices)) {
    return [];
  }
  const out: SwitcherRemoteEngineItem[] = [];
  for (const device of cloudStatus.devices) {
    if (!device.online || !device.isHostNode || device.deviceId === cloudStatus.deviceId) {
      continue;
    }
    const available = device.engines.filter((e) => e.available);
    if (available.length > 0) {
      for (const eng of available) {
        const modelId = eng.modelId?.trim() || eng.engineType;
        out.push({
          key: `remote::${device.deviceId}::${eng.engineType}::${modelId}`,
          deviceId: device.deviceId,
          deviceName: device.name,
          engineType: eng.engineType,
          modelId,
          displayName: eng.displayName || formatEngineLabel(eng.engineType, locale)
        });
      }
    } else {
      out.push({
        key: `remote::${device.deviceId}::native::default`,
        deviceId: device.deviceId,
        deviceName: device.name,
        engineType: 'native',
        modelId: 'default',
        displayName: formatEngineLabel('native', locale)
      });
    }
  }
  return out;
}

export function formatUnifiedSwitcherTriggerLabel(params: {
  locale: EffectiveLocale;
  effectiveEngineType: AgentEngineType;
  effectiveModelId: string;
  localAgents: readonly SwitcherLocalAgentItem[];
  enabledModels: readonly ProviderModelConfigItem[];
  models: readonly ModelProfile[];
  acpAgents: readonly AcpAgentDescriptor[];
  activeRemoteTarget?: RemoteExecutionTarget | null;
}): { label: string; isLocalReady: boolean; quotaExhausted: boolean } {
  const {
    locale,
    effectiveEngineType,
    effectiveModelId,
    localAgents,
    enabledModels,
    models,
    acpAgents,
    activeRemoteTarget
  } = params;

  if (activeRemoteTarget) {
    return {
      label: `${activeRemoteTarget.deviceName} · ${activeRemoteTarget.displayName}`,
      isLocalReady: true,
      quotaExhausted: false
    };
  }

  if (effectiveEngineType !== 'native') {
    const matched = localAgents.find((item) => item.key === effectiveEngineType);
    const engineLabel = matched?.displayName ?? formatEngineLabel(effectiveEngineType, locale);
    const cleanModel = effectiveModelId.trim();
    const matchedModelInfo = matched?.models.find((m) => m.modelId === cleanModel);
    const modelDisplay = matchedModelInfo?.name || formatCompactModelLabel(cleanModel);
    const isRedundant =
      !modelDisplay ||
      isGenericEngineModelAlias(effectiveEngineType, cleanModel) ||
      cleanModel === matched?.id ||
      modelDisplay.toLowerCase() === engineLabel.toLowerCase();
    return {
      label: isRedundant ? engineLabel : `${engineLabel} · ${modelDisplay}`,
      isLocalReady: Boolean(matched?.ready),
      quotaExhausted: Boolean(matched?.quotaExhausted)
    };
  }

  const directName = resolveAssistantDisplayName(
    effectiveModelId,
    undefined,
    enabledModels,
    models,
    acpAgents
  );
  return {
    label: directName || (locale === 'zh-CN' ? '选择模型' : 'Select model'),
    isLocalReady: false,
    quotaExhausted: false
  };
}
