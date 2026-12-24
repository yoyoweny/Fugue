import {
  computeTriggerThreshold,
  inferProviderAccountId,
  isAcpEngineType,
  type AgentInstanceSummary,
  type ModelProfile,
  type ProviderModelConfigItem,
  type WorkspaceGitDiffRpcResult
} from '@fugue/protocol';
import { ownRecordGet } from '../state/helpers/preferences-storage';
import { computeSweetSpotGauge, type SweetSpotGaugeMetrics } from '../state/inspector-metrics';
import {
  useWorkbenchSelector,
  type NewChatDraftState,
  type WorkbenchState,
  type WorkbenchStore
} from '../state/workbench-store';
import type { InspectorTurnTelemetry } from '../state/workbench-types';

export function shallowEqualObject<T extends object>(a: T, b: T): boolean {
  if (Object.is(a, b)) {
    return true;
  }
  const recA = a as Record<string, unknown>;
  const recB = b as Record<string, unknown>;
  const keysA = Object.keys(recA);
  const keysB = Object.keys(recB);
  if (keysA.length !== keysB.length) {
    return false;
  }
  for (const key of keysA) {
    if (!Object.hasOwn(recB, key) || !Object.is(recA[key], recB[key])) {
      return false;
    }
  }
  return true;
}

/**
 * Fine-grained shell subscription that deliberately EXCLUDES `messages`, `messagesByAgent`,
 * `messagesByAgentId`, `agentActivityById`, and `lastSeenSeqByProject` so background agent
 * delta flushes NEVER trigger shell/sidebar/topbar/overlays re-renders.
 */
export function useShellChromeSlice(store: WorkbenchStore) {
  return useWorkbenchSelector(
    store,
    (s: WorkbenchState) => ({
      connectionMode: s.connectionMode,
      connectionNote: s.connectionNote,
      systemAlerts: s.systemAlerts,
      streamStatus: s.streamStatus,
      activeProjectId: s.activeProjectId,
      activeAgentId: s.activeAgentId,
      activeMainView: s.activeMainView,
      newChatDraft: s.newChatDraft,
      sidebarOpen: s.sidebarOpen,
      inspectorOpen: s.inspectorOpen,
      rightPanelWidth: s.rightPanelWidth,
      themePreference: s.themePreference,
      localePreference: s.localePreference,
      sendShortcut: s.sendShortcut,
      projects: s.projects,
      agents: s.agents,
      collabGroups: s.collabGroups,
      collabMembers: s.collabMembers,
      tasks: s.tasks,
      approvals: s.approvals,
      models: s.models,
      configuredModels: s.configuredModels,
      bridgeStatuses: s.bridgeStatuses,
      acpAgents: s.acpAgents,
      acpHealthById: s.acpHealthById,
      cloudStatus: s.cloudStatus,
      dismissedRelayDeviceIds: s.dismissedRelayDeviceIds,
      pinnedAgentIds: s.pinnedAgentIds,
      pinnedProjectIds: s.pinnedProjectIds,
      unreadAgentIds: s.unreadAgentIds,
      projectGitById: s.projectGitById,
      projectSettingsProjectId: s.projectSettingsProjectId,
      activeCitation: s.activeCitation,
      updateState: s.updateState,
      updateNotice: s.updateNotice,
      generalPreferences: s.generalPreferences,
      activeAgentGitDiff: s.activeAgentId
        ? ownRecordGet(s.workspaceGitDiffByAgent, s.activeAgentId)
        : undefined,
      activeSwarmSession: s.activeAgentId
        ? ownRecordGet(s.swarmSessionsByAgent, s.activeAgentId)
        : undefined
    }),
    shallowEqualObject
  );
}

export function resolveProviderTargetForStage(
  activeAgent: AgentInstanceSummary | undefined,
  newChatDraft: NewChatDraftState | null,
  configuredModels: readonly ProviderModelConfigItem[],
  activeModel: ModelProfile | undefined,
  models: readonly ModelProfile[]
): string | null {
  const engineType = activeAgent?.engineType ?? newChatDraft?.engineType;
  if (
    engineType === 'bridge:codex' ||
    engineType === 'bridge:opencode' ||
    (engineType && isAcpEngineType(engineType))
  ) {
    return engineType;
  }
  const modelId = activeAgent?.modelId ?? newChatDraft?.modelId;
  if (!modelId) {
    return null;
  }
  const configured = configuredModels.find((item) => item.modelId === modelId);
  if (configured) {
    return inferProviderAccountId({
      provider: configured.provider,
      providerId: configured.providerId,
      dialect: configured.dialect,
      baseUrl: configured.baseUrl,
      modelId: configured.modelId
    });
  }
  const profile =
    activeModel?.id === modelId ? activeModel : models.find((item) => item.id === modelId);
  if (profile) {
    return inferProviderAccountId({
      provider: profile.provider,
      providerId: profile.providerId,
      dialect: profile.dialect,
      baseUrl: profile.baseUrl,
      modelId: profile.id
    });
  }
  const lower = modelId.toLowerCase();
  const guessedProvider = lower.includes('claude')
    ? 'anthropic'
    : lower.includes('gemini')
      ? 'gemini'
      : 'openai-compat';
  return inferProviderAccountId({
    provider: guessedProvider,
    modelId
  });
}

export function computeDiffTotals(
  diff: WorkspaceGitDiffRpcResult | undefined
): { additions: number; deletions: number } {
  let additions = 0;
  let deletions = 0;
  for (const file of diff?.files ?? []) {
    additions += file.additions;
    deletions += file.deletions;
  }
  return { additions, deletions };
}

export function computeActiveStageGauge(
  activeAgent: AgentInstanceSummary | undefined,
  inspectorTurns: readonly InspectorTurnTelemetry[],
  activeConfiguredModel: ProviderModelConfigItem | undefined,
  activeModel: ModelProfile | undefined
): { latestGauge: SweetSpotGaugeMetrics | undefined; showProjectionHint: boolean } {
  if (!activeAgent) {
    return { latestGauge: undefined, showProjectionHint: false };
  }
  const agentTurns = inspectorTurns.filter(
    (t) => t.projectId === activeAgent.projectId && t.agentId === activeAgent.agentId
  );
  const latestTurn = [...agentTurns].sort(
    (a, b) => b.timestamp - a.timestamp || b.turn - a.turn
  )[0];
  if (!latestTurn) {
    return { latestGauge: undefined, showProjectionHint: false };
  }
  const isSameModel = activeAgent.modelId === latestTurn.modelId;
  const effectiveContextLimit =
    activeConfiguredModel?.effectiveContextLimit ??
    activeModel?.effectiveContextLimit ??
    latestTurn.effectiveContextLimit;
  const maxContextWindow =
    activeConfiguredModel?.maxContextWindow ??
    activeModel?.maxContextWindow ??
    Math.max(effectiveContextLimit, latestTurn.effectiveContextLimit);
  const maxOutputTokens =
    activeConfiguredModel?.maxOutputTokens ?? activeModel?.maxOutputTokens ?? 16_384;
  const triggerThreshold = isSameModel
    ? latestTurn.triggerThreshold
    : computeTriggerThreshold({ maxContextWindow, effectiveContextLimit, maxOutputTokens });
  const gauge = computeSweetSpotGauge(latestTurn.estimatedInputTokens, {
    triggerThreshold,
    effectiveContextLimit,
    maxContextWindow
  });
  return {
    latestGauge: gauge,
    showProjectionHint: !isSameModel && latestTurn.estimatedInputTokens >= triggerThreshold
  };
}
