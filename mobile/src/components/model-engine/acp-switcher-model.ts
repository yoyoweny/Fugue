import {
  DEFAULT_ACP_ENGINE_PRIORITY,
  getEngineDisplayName,
  isGenericEngineModelAlias
} from '@fugue/client-core';
import type {
  AcpAgentDescriptor,
  AcpAgentInstallProgress,
  AcpAgentInstallState,
  AcpRegistryMirrorId,
  AcpSessionModelInfo,
  AgentEngineType,
  CloudDeviceEngineCapability,
  ReasoningEffortLevel
} from '@fugue/protocol';
import { formatCompactModelShortName, type ResolvedMobileLocale } from '../../i18n/mobile-i18n';

export interface MobileAcpEngineItem {
  engineType: Exclude<AgentEngineType, 'native'>;
  presetId: AcpAgentDescriptor['presetId'];
  id: string;
  displayName: string;
  enabled: boolean;
  ready: boolean;
  authRequired: boolean;
  quotaExhausted: boolean;
  installed: boolean;
  installState: AcpAgentInstallState;
  installable: boolean;
  legacyHost: boolean;
  installedVersion?: string;
  latestVersion?: string;
  updateAvailable: boolean;
  managedSizeBytes?: number;
  removableConfigPaths?: string[];
  installProgress?: AcpAgentInstallProgress;
  registryMirror?: AcpRegistryMirrorId;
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

const DEFAULT_PRESET_ID_BY_ENGINE: Readonly<Record<string, AcpAgentDescriptor['presetId']>> = {
  'acp:dsh': 'dsh',
  'acp:claude-code': 'claude-code',
  'acp:codex': 'codex',
  'acp:gemini': 'gemini',
  'acp:opencode': 'opencode'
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

function isLiveOperationProgress(progress?: AcpAgentInstallProgress): boolean {
  return Boolean(
    progress &&
      !progress.error &&
      progress.phase !== 'done' &&
      progress.phase !== 'cancelled' &&
      progress.phase !== 'failed'
  );
}

/**
 * Resolves orthogonal installation state with seamless fallback for `<0.10.0` hosts omitting `installState`.
 */
export function resolveAcpAgentInstallState(
  desc?: AcpAgentDescriptor,
  liveProgress?: AcpAgentInstallProgress,
  capability?: CloudDeviceEngineCapability
): {
  installState: AcpAgentInstallState;
  installable: boolean;
  legacyHost: boolean;
  effectiveProgress?: AcpAgentInstallProgress;
} {
  const activeProgress = isLiveOperationProgress(liveProgress)
    ? liveProgress
    : isLiveOperationProgress(desc?.installProgress)
      ? desc?.installProgress
      : undefined;
  const effectiveProgress = liveProgress ?? desc?.installProgress;

  if (activeProgress) {
    const opState: AcpAgentInstallState =
      activeProgress.operation === 'update'
        ? 'updating'
        : activeProgress.operation === 'uninstall'
          ? 'uninstalling'
          : 'installing';
    return {
      installState: opState,
      installable: Boolean(desc?.installable),
      legacyHost: desc ? desc.installState === undefined : true,
      effectiveProgress
    };
  }

  if (desc?.installState !== undefined) {
    return {
      installState: desc.installState,
      installable: Boolean(desc.installable),
      legacyHost: false,
      effectiveProgress
    };
  }

  if (desc) {
    const missing =
      desc.healthStatus === 'missing_binary' ||
      (!desc.available && desc.healthStatus !== 'auth_required' && desc.healthStatus !== 'disabled');
    return {
      installState: missing ? 'not_installed' : 'installed_external',
      installable: false,
      legacyHost: true,
      effectiveProgress
    };
  }

  if (capability?.available) {
    return {
      installState: 'installed_external',
      installable: false,
      legacyHost: true,
      effectiveProgress
    };
  }

  return {
    installState: 'not_installed',
    installable: false,
    legacyHost: true,
    effectiveProgress
  };
}

/**
 * Builds local ACP agent items for both the 360dp switcher accordion and Settings
 * strictly ordered `DSH -> Claude Code -> Codex -> Gemini -> OpenCode`, with custom
 * ACP agents appended afterwards (`mobile-v1-spec.zh-CN.md` §2 & §5).
 */
export function buildMobileAcpEngineItems(params: {
  acpAgents: readonly AcpAgentDescriptor[];
  hostCapabilities?: readonly CloudDeviceEngineCapability[];
  progressByAgentId?: Readonly<Record<string, AcpAgentInstallProgress>>;
  activeEngineType?: AgentEngineType;
  activeModelId?: string;
  hostOnline: boolean;
  locale?: ResolvedMobileLocale;
}): MobileAcpEngineItem[] {
  const {
    acpAgents,
    hostCapabilities = [],
    progressByAgentId,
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

    const presetId =
      desc?.presetId ?? DEFAULT_PRESET_ID_BY_ENGINE[engineType] ?? 'custom';
    const resolvedId = desc?.id ?? (presetId !== 'custom' ? presetId : engineType);
    const liveProgress =
      progressByAgentId?.[resolvedId] ?? progressByAgentId?.[engineType];
    const resolvedState = resolveAcpAgentInstallState(desc, liveProgress, cap);

    const authRequired = desc?.healthStatus === 'auth_required';
    const quotaExhausted = Boolean(desc?.quotaExhausted);
    const enabled = desc ? Boolean(desc.enabled) : Boolean(cap?.available);
    const rawAvailable = desc ? Boolean(desc.enabled && desc.available) : Boolean(cap?.available);
    const busy =
      resolvedState.installState === 'installing' ||
      resolvedState.installState === 'updating' ||
      resolvedState.installState === 'uninstalling';
    const installed =
      resolvedState.installState !== 'not_installed' &&
      resolvedState.installState !== 'installing';
    const ready =
      hostOnline &&
      rawAvailable &&
      !authRequired &&
      !quotaExhausted &&
      resolvedState.installState !== 'not_installed' &&
      !busy;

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
      presetId,
      id: resolvedId,
      displayName,
      enabled,
      ready,
      authRequired,
      quotaExhausted,
      installed,
      installState: resolvedState.installState,
      installable: resolvedState.installable,
      legacyHost: resolvedState.legacyHost,
      ...(desc?.installedVersion ? { installedVersion: desc.installedVersion } : {}),
      ...(desc?.latestVersion ? { latestVersion: desc.latestVersion } : {}),
      updateAvailable: Boolean(desc?.updateAvailable),
      ...(desc?.managedSizeBytes !== undefined ? { managedSizeBytes: desc.managedSizeBytes } : {}),
      ...(desc?.removableConfigPaths ? { removableConfigPaths: desc.removableConfigPaths } : {}),
      ...(resolvedState.effectiveProgress
        ? { installProgress: resolvedState.effectiveProgress }
        : {}),
      ...(desc?.registryMirror ? { registryMirror: desc.registryMirror } : {}),
      ...(defaultModel ? { defaultModel } : {}),
      models,
      thoughtLevels: ['low', 'medium', 'high', 'max']
    };
  });
}
