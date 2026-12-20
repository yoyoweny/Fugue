import { Laptop } from '@phosphor-icons/react';
import {
  isValidAgentEngineType,
  type AcpAgentDescriptor,
  type AgentEngineType,
  type ModelProfile,
  type ProviderModelConfigItem
} from '@fugue/protocol';
import { formatEngineLabel, getMessages } from '../../i18n';
import type { SelectMenuOption } from '../ui/SelectMenu';
import type { BuildGroupedModelSelectorOptionsInput } from './types';

export function resolveAssistantDisplayName(
  msgModelId: string | undefined,
  agentModelId: string | undefined,
  enabledModels: readonly ProviderModelConfigItem[],
  models: readonly ModelProfile[],
  acpAgents?: readonly AcpAgentDescriptor[]
): string {
  const targetModelId = (msgModelId ?? agentModelId ?? '').trim();
  if (!targetModelId) {
    return 'Fugue';
  }
  const configured = enabledModels.find((item) => item.modelId === targetModelId);
  if (configured?.displayName) {
    return configured.displayName;
  }
  const profile = models.find((item) => item.id === targetModelId);
  if (profile?.displayName) {
    return profile.displayName;
  }
  const acpMatch = acpAgents?.find(
    (item) =>
      item.id === targetModelId ||
      item.defaultModel === targetModelId ||
      item.engineType === targetModelId
  );
  if (acpMatch?.displayName) {
    return acpMatch.displayName;
  }
  return targetModelId;
}

export function buildEngineModelKey(engineType: AgentEngineType, modelId: string): string {
  return `${engineType}::${modelId}`;
}

export function buildRemoteEngineKey(
  deviceId: string,
  engineType: AgentEngineType,
  modelId: string
): string {
  return `remote::${deviceId}::${engineType}::${modelId}`;
}

export function parseRemoteEngineKey(
  encoded: string
): { deviceId: string; engineType: AgentEngineType; modelId: string } | null {
  if (!encoded.startsWith('remote::')) {
    return null;
  }
  const parts = encoded.split('::');
  if (parts.length < 4) {
    return null;
  }
  const deviceId = (parts[1] ?? '').trim();
  const engineTypeRaw = (parts[2] ?? '').trim();
  const modelId = parts.slice(3).join('::').trim();
  if (!deviceId || !isValidAgentEngineType(engineTypeRaw) || !modelId) {
    return null;
  }
  return {
    deviceId,
    engineType: engineTypeRaw,
    modelId
  };
}

/**
 * Builds the 3-bucket human-centric composer engine/model selector options:
 * 1. Local CLI Engines · Local Subscription (enabled ACP agents + non-duplicate legacy bridges)
 * 2. Other Online Devices (online Host-Node peers over E2EE Cloud Relay)
 * 3. Direct API Models (enabled native API models)
 */
export function buildGroupedModelSelectorOptions({
  locale,
  acpAgents = [],
  acpHealthById,
  enabledBridges,
  enabledModels,
  models,
  cloudStatus,
  effectiveEngineType,
  effectiveModelId,
  activeRemoteTarget
}: BuildGroupedModelSelectorOptionsInput): SelectMenuOption<string>[] {
  const m = getMessages(locale);
  const opts: SelectMenuOption<string>[] = [];
  const seenValues = new Set<string>();

  const pushUnique = (opt: SelectMenuOption<string>): void => {
    if (seenValues.has(opt.value)) {
      return;
    }
    seenValues.add(opt.value);
    opts.push(opt);
  };

  // Bucket 1: Local CLI Engines · Local Subscription
  const activeAcpAgents = acpAgents.filter((agent) => agent.enabled && agent.available);
  const coveredLegacyEngines = new Set<string>();
  for (const agent of activeAcpAgents) {
    if (agent.engineType === 'acp:codex' || agent.presetId === 'codex') {
      coveredLegacyEngines.add('bridge:codex');
    }
    if (agent.engineType === 'acp:opencode' || agent.presetId === 'opencode') {
      coveredLegacyEngines.add('bridge:opencode');
    }
    const modelId = agent.defaultModel?.trim() || agent.id;
    const health =
      (acpHealthById && Object.hasOwn(acpHealthById, agent.id) ? acpHealthById[agent.id] : undefined) ??
      (acpHealthById && Object.hasOwn(acpHealthById, agent.engineType) ? acpHealthById[agent.engineType] : undefined);
    const quotaExhausted = Boolean(agent.quotaExhausted || health?.quotaExhausted);
    pushUnique({
      value: buildEngineModelKey(agent.engineType, modelId),
      label: agent.displayName || formatEngineLabel(agent.engineType, locale),
      group: m.composer.engineGroupLocalAcp,
      badge: quotaExhausted ? m.composer.quotaFallbackBadge : m.composer.subscriptionBadge,
      badgeTone: quotaExhausted ? 'amber' : 'muted'
    });
  }

  for (const bridge of enabledBridges) {
    if (coveredLegacyEngines.has(bridge.engineType)) {
      continue;
    }
    const bridgeModel = bridge.model ?? enabledModels[0]?.modelId ?? 'gpt-4.1';
    pushUnique({
      value: buildEngineModelKey(bridge.engineType, bridgeModel),
      label: formatEngineLabel(bridge.engineType, locale),
      group: m.composer.engineGroupLocalAcp,
      badge: bridge.quotaExhausted ? m.composer.quotaFallbackBadge : m.composer.subscriptionBadge,
      badgeTone: bridge.quotaExhausted ? 'amber' : 'muted'
    });
  }

  // Bucket 2: My Other Online Devices
  const remoteHostDevices =
    cloudStatus?.loggedIn && Array.isArray(cloudStatus.devices)
      ? cloudStatus.devices.filter(
          (device) =>
            device.online &&
            device.isHostNode &&
            device.deviceId !== cloudStatus.deviceId
        )
      : [];

  for (const device of remoteHostDevices) {
    const availableEngines = device.engines.filter((eng) => eng.available);
    const remoteIcon = (
      <span className="inline-flex items-center gap-1">
        <Laptop
          size={13}
          weight="regular"
          className="text-[var(--ink-secondary)]"
          aria-hidden="true"
        />
        <span
          aria-hidden="true"
          className="inline-block h-1.5 w-1.5 rounded-full bg-[var(--tone-emerald)]"
        />
      </span>
    );
    if (availableEngines.length > 0) {
      for (const eng of availableEngines) {
        const modelId = eng.modelId?.trim() || eng.engineType;
        pushUnique({
          value: buildRemoteEngineKey(device.deviceId, eng.engineType, modelId),
          label: `${device.name} · ${eng.displayName || formatEngineLabel(eng.engineType, locale)}`,
          group: m.composer.engineGroupRemoteDevices,
          icon: remoteIcon
        });
      }
    } else {
      pushUnique({
        value: buildRemoteEngineKey(device.deviceId, 'native', 'default'),
        label: device.name,
        group: m.composer.engineGroupRemoteDevices,
        icon: remoteIcon
      });
    }
  }

  // Bucket 3: Direct API Models
  for (const model of enabledModels) {
    pushUnique({
      value: buildEngineModelKey('native', model.modelId),
      label: model.displayName,
      group: m.composer.engineGroupDirectApi
    });
  }

  // Preserve the currently selected option if archived/disabled
  if (activeRemoteTarget) {
    const activeRemoteVal = buildRemoteEngineKey(
      activeRemoteTarget.deviceId,
      activeRemoteTarget.engineType,
      activeRemoteTarget.modelId
    );
    if (!seenValues.has(activeRemoteVal)) {
      opts.unshift({
        value: activeRemoteVal,
        label: `${activeRemoteTarget.deviceName} · ${activeRemoteTarget.displayName}`,
        group: m.composer.engineGroupRemoteDevices
      });
      seenValues.add(activeRemoteVal);
    }
  } else if (effectiveModelId) {
    const currentLocalVal = buildEngineModelKey(effectiveEngineType, effectiveModelId);
    const isCurrentMatched =
      seenValues.has(currentLocalVal) ||
      (effectiveEngineType !== 'native' &&
        (activeAcpAgents.some((a) => a.engineType === effectiveEngineType) ||
          enabledBridges.some((b) => b.engineType === effectiveEngineType)));
    if (!isCurrentMatched) {
      opts.unshift({
        value: currentLocalVal,
        label:
          effectiveEngineType !== 'native'
            ? formatEngineLabel(effectiveEngineType, locale)
            : resolveAssistantDisplayName(
                effectiveModelId,
                undefined,
                enabledModels,
                models,
                acpAgents
              )
      });
      seenValues.add(currentLocalVal);
    }
  }

  return opts;
}
