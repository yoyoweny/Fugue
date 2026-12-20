import type {
  AgentInspectDeleteSafetyRpcResult,
  AgentInstanceSummary,
  ReasoningEffortLevel,
  WorktreeDeleteAction
} from '@fugue/protocol';
import { sortInspectorTurnsDesc } from '../helpers/interaction-and-utils';
import { omitRecordKey, setOwnRecordValue, STORAGE_KEYS, writeStoredValue } from '../helpers/preferences-storage';
import { collectAgentNativeResources } from '../workbench-tabs-state';
import type { ResolvedUserChoice } from '../workbench-types';
import type { WorkbenchStoreContext } from './context';
import { GENERAL_PROJECT_ID } from './types';

export async function inspectDeleteAgentSafety(
  ctx: WorkbenchStoreContext,
  agentId: string
): Promise<AgentInspectDeleteSafetyRpcResult | null> {
  const cleanAgentId = agentId.trim();
  if (!cleanAgentId) {
    return null;
  }
  const state = ctx.getState();
  const target = state.agents.find((agent) => agent.agentId === cleanAgentId);
  if (!target) {
    return null;
  }
  const client = ctx.getClient();
  if (state.connectionMode === 'live' && client) {
    return client.inspectDeleteAgentSafety({
      agentId: cleanAgentId,
      projectId: target.projectId
    });
  }
  return {
    agentId: cleanAgentId,
    hasWorktree: target.isolationMode === 'git_worktree',
    safeToDelete: true,
    dirtyFiles: [],
    untrackedFiles: [],
    unmergedCommitCount: 0,
    ...(target.worktreePath ? { worktreePath: target.worktreePath } : {}),
    ...(target.worktreeBranch ? { branchName: target.worktreeBranch } : {})
  };
}

export async function deleteAgent(
  ctx: WorkbenchStoreContext,
  agentId: string,
  worktreeAction?: WorktreeDeleteAction
): Promise<void> {
  if (ctx.isDisposed()) {
    return;
  }
  const state = ctx.getState();
  const target = state.agents.find((agent) => agent.agentId === agentId);
  if (!target) {
    return;
  }

  const client = ctx.getClient();
  if (state.connectionMode === 'live' && client) {
    await client.deleteAgent(agentId, worktreeAction);
    if (ctx.isDisposed() || ctx.getClient() !== client) {
      return;
    }
  }

  const liveState = ctx.getState();
  const nativeResources = collectAgentNativeResources(liveState.workbenchTabsByAgent, [agentId]);
  const ptyPrefixes = [`pty-${agentId}-`];
  void ctx
    .cleanupNativeResourcesImpl({
      ...nativeResources,
      ptyPrefixes
    })
    .catch(() => undefined);

  ctx.hydratedAgents.delete(agentId);
  ctx.clearPendingDiffRefresh(agentId);

  let nextFocusedAgent: AgentInstanceSummary | undefined;
  let nextStreamProjectId = GENERAL_PROJECT_ID;
  let persistedEffortMap: Record<string, ReasoningEffortLevel> | undefined;
  let persistedPinned: string[] | undefined;

  ctx.setState((prev) => {
    const nextEffortMap = omitRecordKey(prev.reasoningEffortByAgent, agentId);
    persistedEffortMap = nextEffortMap;
    const nextPinned = prev.pinnedAgentIds.filter((id) => id !== agentId);
    if (nextPinned.length !== prev.pinnedAgentIds.length) {
      persistedPinned = nextPinned;
    }
    const remainingAgents = prev.agents.filter((agent) => agent.agentId !== agentId);
    const preferredBucketProjectId =
      target.projectId === GENERAL_PROJECT_ID ? GENERAL_PROJECT_ID : prev.activeProjectId;
    const sameBucketAgents = remainingAgents.filter(
      (agent) => agent.projectId === preferredBucketProjectId
    );
    const nextAgent =
      prev.activeAgentId === agentId
        ? (sameBucketAgents[0] ?? remainingAgents[0])
        : remainingAgents.find((a) => a.agentId === prev.activeAgentId);
    nextFocusedAgent = nextAgent;
    const nextActiveAgentId = nextAgent?.agentId ?? '';
    const nextActiveProjectId =
      nextAgent?.projectId === GENERAL_PROJECT_ID
        ? ''
        : (nextAgent?.projectId ?? prev.activeProjectId);
    nextStreamProjectId = nextAgent?.projectId ?? (nextActiveProjectId || GENERAL_PROJECT_ID);

    const remainingTurns = prev.inspectorTurns.filter((t) => t.agentId !== agentId);
    const latestTurn = sortInspectorTurnsDesc(
      remainingTurns.filter((t) => t.agentId === nextActiveAgentId)
    )[0];

    const nextResolvedChoices: Record<string, ResolvedUserChoice> = {};
    for (const [k, v] of Object.entries(prev.resolvedChoicesByCallId)) {
      if (v.agentId !== agentId) {
        setOwnRecordValue(nextResolvedChoices, k, v);
      }
    }

    return {
      ...prev,
      agents: remainingAgents,
      collabMembers: prev.collabMembers.filter((member) => member.agentId !== agentId),
      messages: prev.messages.filter((m) => m.agentId !== agentId),
      diffs: prev.diffs.filter((d) => d.agentId !== agentId),
      approvals: prev.approvals.filter((a) => a.agentId !== agentId),
      inspectorTurns: remainingTurns,
      compactions: prev.compactions.filter((c) => c.agentId !== agentId),
      agentActivityById: omitRecordKey(prev.agentActivityById, agentId),
      executionModeByAgent: omitRecordKey(prev.executionModeByAgent, agentId),
      pendingChoicesByAgent: omitRecordKey(prev.pendingChoicesByAgent, agentId),
      resolvedChoicesByCallId: nextResolvedChoices,
      previewUrlByAgent: omitRecordKey(prev.previewUrlByAgent, agentId),
      swarmSessionsByAgent: omitRecordKey(prev.swarmSessionsByAgent, agentId),
      swarmModeByAgent: omitRecordKey(prev.swarmModeByAgent, agentId),
      workspaceGitDiffByAgent: omitRecordKey(prev.workspaceGitDiffByAgent, agentId),
      workspaceTreeByAgent: omitRecordKey(prev.workspaceTreeByAgent, agentId),
      sideChatByAgent: omitRecordKey(prev.sideChatByAgent, agentId),
      sideChatBusyByAgent: omitRecordKey(prev.sideChatBusyByAgent, agentId),
      workbenchTabsByAgent: omitRecordKey(prev.workbenchTabsByAgent, agentId),
      activeWorkbenchTabIdByAgent: omitRecordKey(prev.activeWorkbenchTabIdByAgent, agentId),
      draftsByKey: omitRecordKey(prev.draftsByKey, `agent:${agentId}`),
      previousDraftByAgent: omitRecordKey(prev.previousDraftByAgent, agentId),
      pinnedAgentIds: nextPinned,
      reasoningEffortByAgent: nextEffortMap,
      activeProjectId: nextActiveProjectId,
      activeAgentId: nextActiveAgentId,
      selectedInspectorTurnId: latestTurn?.id,
      statusBanner: `Deleted agent "${target.displayName}".`
    };
  });
  if (persistedEffortMap !== undefined) {
    writeStoredValue(STORAGE_KEYS.reasoningEffortByAgent, JSON.stringify(persistedEffortMap));
  }
  if (persistedPinned !== undefined) {
    writeStoredValue(STORAGE_KEYS.pinnedAgentIds, JSON.stringify(persistedPinned));
  }

  if (ctx.getClient() && ctx.getState().connectionMode === 'live') {
    const activeClient = ctx.getClient();
    if (nextFocusedAgent && !ctx.hydratedAgents.has(nextFocusedAgent.agentId)) {
      await ctx.hydrateAgentHistory(nextFocusedAgent.projectId, nextFocusedAgent.agentId);
      if (ctx.isDisposed() || ctx.getClient() !== activeClient) {
        return;
      }
    }
    if (ctx.getActiveStreamProjectId() !== nextStreamProjectId) {
      ctx.connectProjectStream(nextStreamProjectId);
    }
  }
}
