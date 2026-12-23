import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { isGenericEngineModelAlias, pickDefaultReadyEngine } from '@fugue/client-core';
import {
  DEFAULT_EXECUTION_PERMISSION_POLICY,
  normalizeReasoningEffort,
  type AgentEngineType,
  type ExecutionPermissionMode,
  type ReasoningEffortLevel
} from '@fugue/protocol';
import { formatEffortLabel, formatEngineLabel, getMessages } from '../../i18n';
import { resolveActiveThinkingCapability } from '../../state/workbench-store';
import type { SelectMenuOption } from '../ui/SelectMenu';
import {
  buildEngineModelKey,
  buildGroupedModelSelectorOptions,
  buildRemoteEngineKey,
  parseRemoteEngineKey
} from './model-selector-helpers';
import type { ChatStageProps } from './types';

export function useModelSelectionState(
  props: ChatStageProps,
  composerKey: string,
  isDraftMode: boolean
) {
  const {
    locale,
    activeAgent,
    newChatDraft = null,
    enabledModels,
    enabledBridges,
    acpAgents = [],
    acpHealthById,
    acpHandleState,
    cloudStatus,
    activeRemoteTarget = null,
    onRemoteTargetChange,
    models,
    reasoningEffort,
    permissionPolicy,
    permissionMode,
    onUpdateAgentConfig,
    onChangePermissionMode,
    onDraftModelChange,
    onDraftEffortChange,
    onDraftAcpConfigOptionChange
  } = props;

  const m = getMessages(locale);
  const [engineSwitchNotice, setEngineSwitchNotice] = useState<string | null>(null);
  const engineSwitchTimerRef = useRef<number | null>(null);

  useEffect(() => {
    setEngineSwitchNotice(null);
  }, [composerKey]);

  useEffect(() => {
    return () => {
      if (engineSwitchTimerRef.current !== null && typeof window !== 'undefined') {
        window.clearTimeout(engineSwitchTimerRef.current);
      }
    };
  }, []);

  const flashEngineSwitchNotice = useCallback((text: string) => {
    setEngineSwitchNotice(text);
    if (typeof window !== 'undefined') {
      if (engineSwitchTimerRef.current !== null) {
        window.clearTimeout(engineSwitchTimerRef.current);
      }
      engineSwitchTimerRef.current = window.setTimeout(() => {
        engineSwitchTimerRef.current = null;
        setEngineSwitchNotice(null);
      }, 3_500);
    }
  }, []);

  const enabledAcpAgents = useMemo(
    () => acpAgents.filter((agent) => agent.enabled && agent.available),
    [acpAgents]
  );
  const hasOnlineRemoteHost = Boolean(
    cloudStatus?.loggedIn &&
      cloudStatus.devices.some(
        (d) => d.online && d.isHostNode && d.deviceId !== cloudStatus.deviceId
      )
  );
  const hasAnyActiveModel =
    enabledModels.length > 0 ||
    enabledAcpAgents.length > 0 ||
    enabledBridges.length > 0 ||
    hasOnlineRemoteHost;

  const defaultPicked = useMemo(
    () =>
      pickDefaultReadyEngine({
        acpAgents: acpAgents.map((a) => {
          const pickedModel = a.defaultModel ?? a.discoveredModels?.[0]?.modelId;
          return {
            engineType: a.engineType,
            displayName: a.displayName,
            enabled: a.enabled,
            available: a.available,
            quotaExhausted: a.quotaExhausted,
            ...(pickedModel !== undefined ? { defaultModel: pickedModel } : {})
          };
        }),
        directModels: enabledModels.map((item) => ({
          modelId: item.modelId,
          displayName: item.displayName,
          enabled: item.enabled,
          providerConfigured: true
        }))
      }),
    [acpAgents, enabledModels]
  );

  const effectiveEngineType: AgentEngineType =
    activeAgent?.engineType ?? newChatDraft?.engineType ?? defaultPicked?.engineType ?? 'native';
  const liveHandleModelId =
    effectiveEngineType !== 'native' &&
    acpHandleState?.engineType === effectiveEngineType &&
    acpHandleState.currentModelId?.trim() &&
    !isGenericEngineModelAlias(effectiveEngineType, acpHandleState.currentModelId)
      ? acpHandleState.currentModelId.trim()
      : undefined;
  const rawAgentModelId = activeAgent?.modelId?.trim() || '';
  const resolvedActiveModelId =
    effectiveEngineType !== 'native' &&
    liveHandleModelId &&
    (!rawAgentModelId || isGenericEngineModelAlias(effectiveEngineType, rawAgentModelId))
      ? liveHandleModelId
      : rawAgentModelId || undefined;
  const effectiveModelId: string =
    resolvedActiveModelId ??
    newChatDraft?.modelId ??
    defaultPicked?.modelId ??
    defaultPicked?.engineType ??
    enabledAcpAgents[0]?.defaultModel ??
    enabledAcpAgents[0]?.id ??
    enabledModels[0]?.modelId ??
    enabledBridges[0]?.model ??
    '';

  const activeModelProfile = useMemo(() => {
    const preferredProviderId = activeAgent?.providerId ?? newChatDraft?.providerId;
    if (preferredProviderId) {
      const exact = models.find(
        (item) => item.id === effectiveModelId && item.providerId === preferredProviderId
      );
      if (exact) return exact;
    }
    return models.find((item) => item.id === effectiveModelId);
  }, [activeAgent?.providerId, effectiveModelId, models, newChatDraft?.providerId]);
  const activeAcpDescriptor = useMemo(
    () =>
      effectiveEngineType !== 'native'
        ? acpAgents.find((a) => a.engineType === effectiveEngineType)
        : undefined,
    [acpAgents, effectiveEngineType]
  );
  const activeModelVisionSupported: boolean | undefined =
    effectiveEngineType === 'native'
      ? activeModelProfile?.capabilities?.vision
      : acpHandleState?.engineType === effectiveEngineType &&
          acpHandleState.promptCapabilities?.image !== undefined
        ? Boolean(acpHandleState.promptCapabilities.image)
        : activeAcpDescriptor?.promptCapabilities?.image !== undefined
          ? Boolean(activeAcpDescriptor.promptCapabilities.image)
          : false;

  const thinkingCapability = resolveActiveThinkingCapability(
    effectiveEngineType,
    effectiveModelId,
    models,
    enabledModels,
    acpAgents,
    acpHandleState
  );
  const normalizedEffort = normalizeReasoningEffort(reasoningEffort) ?? 'default';
  const validEffortValue: ReasoningEffortLevel =
    thinkingCapability.mode === 'effort_levels' &&
    (normalizedEffort === 'default' || thinkingCapability.efforts.includes(normalizedEffort))
      ? normalizedEffort
      : 'default';
  const availableEffortOptions: readonly ReasoningEffortLevel[] =
    thinkingCapability.mode === 'effort_levels' ? ['default', ...thinkingCapability.efforts] : [];

  const resolvedPolicy = permissionPolicy ?? DEFAULT_EXECUTION_PERMISSION_POLICY;
  const effectivePermissionMode: ExecutionPermissionMode =
    permissionMode ??
    (isDraftMode ? newChatDraft?.permissionMode : activeAgent?.permissionMode) ??
    resolvedPolicy.mode;

  const currentSelectorValue = useMemo(() => {
    if (activeRemoteTarget) {
      return buildRemoteEngineKey(
        activeRemoteTarget.deviceId,
        activeRemoteTarget.engineType,
        activeRemoteTarget.modelId
      );
    }
    if (effectiveEngineType !== 'native') {
      const matchingAcp = enabledAcpAgents.find((a) => a.engineType === effectiveEngineType);
      if (matchingAcp) {
        const chosenModel =
          (!isGenericEngineModelAlias(matchingAcp.engineType, effectiveModelId)
            ? effectiveModelId.trim()
            : undefined) ||
          matchingAcp.defaultModel?.trim() ||
          matchingAcp.discoveredModels?.[0]?.modelId ||
          matchingAcp.id;
        return buildEngineModelKey(matchingAcp.engineType, chosenModel);
      }
      const matchingBridge = enabledBridges.find((b) => b.engineType === effectiveEngineType);
      if (matchingBridge) {
        return buildEngineModelKey(
          matchingBridge.engineType,
          matchingBridge.model ?? enabledModels[0]?.modelId ?? 'gpt-4.1'
        );
      }
    }
    return buildEngineModelKey(effectiveEngineType, effectiveModelId);
  }, [
    activeRemoteTarget,
    effectiveEngineType,
    effectiveModelId,
    enabledAcpAgents,
    enabledBridges,
    enabledModels
  ]);

  const modelSelectorOptions = useMemo<SelectMenuOption<string>[]>(
    () =>
      buildGroupedModelSelectorOptions({
        locale,
        acpAgents,
        acpHealthById,
        enabledBridges,
        enabledModels,
        models,
        cloudStatus,
        effectiveEngineType,
        effectiveModelId,
        activeRemoteTarget
      }),
    [
      acpAgents,
      acpHealthById,
      activeRemoteTarget,
      cloudStatus,
      effectiveEngineType,
      effectiveModelId,
      enabledBridges,
      enabledModels,
      locale,
      models
    ]
  );

  const effortSelectorOptions = useMemo<SelectMenuOption<ReasoningEffortLevel>[]>(
    () =>
      availableEffortOptions.map((level) => ({
        value: level,
        label: `${m.composer.effortPrefix}: ${formatEffortLabel(
          level,
          locale,
          level === 'default' ? thinkingCapability.defaultEffort : undefined
        )}`
      })),
    [availableEffortOptions, locale, m.composer.effortPrefix, thinkingCapability.defaultEffort]
  );

  const handleModelSelectionChange = (encoded: string) => {
    const parsedRemote = parseRemoteEngineKey(encoded);
    if (parsedRemote) {
      const device = cloudStatus?.devices.find((d) => d.deviceId === parsedRemote.deviceId);
      const engineInfo = device?.engines.find(
        (e) =>
          e.engineType === parsedRemote.engineType &&
          (e.modelId ?? e.engineType) === parsedRemote.modelId
      );
      const deviceName = device?.name ?? parsedRemote.deviceId;
      const engineDisplay =
        engineInfo?.displayName ?? formatEngineLabel(parsedRemote.engineType, locale);
      onRemoteTargetChange?.(composerKey, {
        deviceId: parsedRemote.deviceId,
        deviceName,
        engineType: parsedRemote.engineType,
        modelId: parsedRemote.modelId,
        displayName: engineDisplay
      });
      flashEngineSwitchNotice(m.composer.remoteDeviceStatus(`${deviceName} · ${engineDisplay}`));
      return;
    }

    const wasRemote = Boolean(activeRemoteTarget);
    if (wasRemote) {
      onRemoteTargetChange?.(composerKey, null);
    }
    const sep = encoded.indexOf('::');
    if (sep < 0) {
      return;
    }
    const engineType = encoded.slice(0, sep) as AgentEngineType;
    const modelId = encoded.slice(sep + 2);
    handleSelectEngineModel(engineType, modelId);
  };

  const handleSelectEngineModel = (
    engineType: AgentEngineType,
    modelId: string,
    providerId?: string
  ) => {
    if (activeRemoteTarget) {
      onRemoteTargetChange?.(composerKey, null);
    }
    const cleanProviderId =
      engineType === 'native' ? providerId?.trim().toLowerCase() || undefined : undefined;
    if (isDraftMode) {
      onDraftModelChange?.(engineType, modelId, cleanProviderId);
      return;
    }
    if (activeAgent) {
      const nextCap = resolveActiveThinkingCapability(
        engineType,
        modelId,
        models,
        enabledModels,
        acpAgents,
        acpHandleState
      );
      const nextEffort: ReasoningEffortLevel | undefined =
        nextCap.mode === 'effort_levels'
          ? validEffortValue === 'default' || nextCap.efforts.includes(validEffortValue)
            ? validEffortValue
            : 'default'
          : engineType === 'native'
            ? 'default'
            : undefined;
      // Per desktop-v1-spec §4: quiet mid-thread switch — no toast, no fake bubble;
      // the inline 1px handoff divider renders on the next turn from persisted backend metadata.
      void Promise.resolve(
        onUpdateAgentConfig(activeAgent.agentId, {
          engineType,
          modelId,
          ...(cleanProviderId ? { providerId: cleanProviderId } : {}),
          ...(nextEffort !== undefined ? { reasoningEffort: nextEffort } : {})
        })
      ).catch(() => undefined);
    }
  };

  const handleSelectAcpConfigOption = (
    engineType: AgentEngineType,
    configId: string,
    value: string,
    category?: string,
    targetModelId?: string
  ) => {
    if (activeRemoteTarget) {
      onRemoteTargetChange?.(composerKey, null);
    }
    const maybeEffort =
      category === 'thought_level' || /thought|reason|effort/i.test(configId)
        ? normalizeReasoningEffort(value)
        : undefined;
    if (isDraftMode) {
      if (onDraftAcpConfigOptionChange) {
        onDraftAcpConfigOptionChange(engineType, configId, value, targetModelId, maybeEffort);
      } else {
        if (effectiveEngineType !== engineType) {
          onDraftModelChange?.(engineType, targetModelId?.trim() || engineType);
        }
        if (maybeEffort) {
          onDraftEffortChange?.(maybeEffort);
        }
      }
      return;
    }
    if (activeAgent) {
      const switched = activeAgent.engineType !== engineType;
      void Promise.resolve(
        onUpdateAgentConfig(activeAgent.agentId, {
          engineType,
          ...(switched ? { modelId: targetModelId?.trim() || engineType } : {}),
          acpConfigOptions: {
            [configId]: value
          },
          ...(maybeEffort ? { reasoningEffort: maybeEffort } : {})
        })
      ).catch(() => undefined);
    }
  };

  const handleEffortChange = (nextEffort: ReasoningEffortLevel) => {
    if (isDraftMode) {
      onDraftEffortChange?.(nextEffort);
    } else if (activeAgent) {
      void Promise.resolve(
        onUpdateAgentConfig(activeAgent.agentId, { reasoningEffort: nextEffort })
      ).catch(() => undefined);
    }
  };

  const handlePermissionModeChange = (nextMode: ExecutionPermissionMode) => {
    if (onChangePermissionMode) {
      onChangePermissionMode(nextMode);
    } else if (!isDraftMode && activeAgent) {
      void Promise.resolve(
        onUpdateAgentConfig(activeAgent.agentId, { permissionMode: nextMode })
      ).catch(() => undefined);
    }
  };

  return {
    hasAnyActiveModel,
    effectiveEngineType,
    effectiveModelId,
    activeModelVisionSupported,
    thinkingCapability,
    validEffortValue,
    availableEffortOptions,
    resolvedPolicy,
    effectivePermissionMode,
    currentSelectorValue,
    modelSelectorOptions,
    effortSelectorOptions,
    engineSwitchNotice,
    handleModelSelectionChange,
    handleSelectEngineModel,
    handleSelectAcpConfigOption,
    handleEffortChange,
    handlePermissionModeChange
  };
}
