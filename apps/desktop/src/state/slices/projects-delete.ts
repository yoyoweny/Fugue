import type {
  AgentInstanceSummary,
  ProjectInspectDeleteSafetyRpcResult,
  ReasoningEffortLevel,
  WorktreeDeleteAction
} from '@fugue/protocol';
import { sortInspectorTurnsDesc } from '../helpers/interaction-and-utils';
import { omitRecordKey, setOwnRecordValue, STORAGE_KEYS, writeStoredValue } from '../helpers/preferences-storage';
import { collectAgentNativeResources } from '../workbench-tabs-state';
import type { ResolvedUserChoice } from '../workbench-types';
import type { WorkbenchStoreContext } from './context';
import { GENERAL_PROJECT_ID } from './types';

export async function inspectDeleteProjectSafety(
  ctx: WorkbenchStoreContext,
  projectId: string
): Promise<ProjectInspectDeleteSafetyRpcResult | null> {
  const cleanProjectId = projectId.trim();
  if (!cleanProjectId) {
    return null;
  }
  const state = ctx.getState();
  const target = state.projects.find((p) => p.projectId === cleanProjectId);
  if (!target) {
    return null;
  }
  const client = ctx.getClient();
  if (state.connectionMode === 'live' && client) {
    return client.inspectDeleteProjectSafety(cleanProjectId);
  }
  return {
    projectId: cleanProjectId,
    safeToDelete: true,
    unsafeAgents: []
  };
}

export async function deleteProject(
  ctx: WorkbenchStoreContext,
  projectId: string,
  worktreeAction?: WorktreeDeleteAction
): Promise<void> {
  if (ctx.isDisposed()) {
    return;
  }
  const cleanProjectId = projectId.trim();
  const state = ctx.getState();
  const target = state.projects.find((p) => p.projectId === cleanProjectId);
  if (!target) {
    return;
  }

  const client = ctx.getClient();
  if (state.connectionMode === 'live' && client) {
    await client.deleteProject({
      projectId: cleanProjectId,
      ...(worktreeAction !== undefined ? { worktreeAction } : {})
    });
    if (ctx.isDisposed() || ctx.getClient() !== client) {
      return;
    }
  }

  const liveState = ctx.getState();
  const removedAgentIds = new Set(
    liveState.agents.filter((a) => a.projectId === cleanProjectId).map((a) => a.agentId)
  );
  const nativeResources = collectAgentNativeResources(liveState.workbenchTabsByAgent, removedAgentIds);
  const ptyPrefixes = Array.from(removedAgentIds).map((id) => `pty-${id}-`);
  if (
    nativeResources.browserTabIds.length > 0 ||
    nativeResources.ptySessionIds.length > 0 ||
    ptyPrefixes.length > 0
  ) {
    void ctx
      .cleanupNativeResourcesImpl({
        ...nativeResources,
        ptyPrefixes
      })
      .catch(() => undefined);
  }
  const removedGroupIds = new Set(
    liveState.collabGroups.filter((g) => g.projectId === cleanProjectId).map((g) => g.groupId)
  );
  const removedCollectionIds = new Set(
    liveState.kbCollections
      .filter((c) => c.scope === 'project' && c.projectId === cleanProjectId)
      .map((c) => c.collectionId)
  );
  const removedDocIds = new Set(
    liveState.kbDocuments
      .filter((d) => removedCollectionIds.has(d.collectionId))
      .map((d) => d.docId)
  );

  for (const agentId of removedAgentIds) {
    ctx.hydratedAgents.delete(agentId);
    ctx.clearPendingDiffRefresh(agentId);
  }

  let nextFocusAgent: AgentInstanceSummary | undefined;
  let nextStreamProjectId = GENERAL_PROJECT_ID;
  let persistedEffortMap: Record<string, ReasoningEffortLevel> | undefined;
  let persistedPinned: string[] | undefined;

  ctx.setState((prev) => {
    const nextEffortMap: Record<string, ReasoningEffortLevel> = {
      ...prev.reasoningEffortByAgent
    };
    for (const agentId of removedAgentIds) {
      delete nextEffortMap[agentId];
    }
    persistedEffortMap = nextEffortMap;
    const nextPinned = prev.pinnedAgentIds.filter((id) => !removedAgentIds.has(id));
    if (nextPinned.length !== prev.pinnedAgentIds.length) {
      persistedPinned = nextPinned;
    }
    const remainingProjects = prev.projects.filter((p) => p.projectId !== cleanProjectId);
    const remainingAgents = prev.agents.filter((a) => a.projectId !== cleanProjectId);
    const activeWasRemoved =
      prev.activeProjectId === cleanProjectId || removedAgentIds.has(prev.activeAgentId);

    const fallbackAgent = activeWasRemoved
      ? (remainingAgents.find((a) => a.projectId === remainingProjects[0]?.projectId) ??
        remainingAgents[0])
      : remainingAgents.find((a) => a.agentId === prev.activeAgentId);

    nextFocusAgent = fallbackAgent;
    const nextActiveAgentId = fallbackAgent?.agentId ?? '';
    const nextActiveProjectId = activeWasRemoved
      ? fallbackAgent?.projectId === GENERAL_PROJECT_ID
        ? ''
        : (fallbackAgent?.projectId ?? remainingProjects[0]?.projectId ?? '')
      : prev.activeProjectId;

    nextStreamProjectId = fallbackAgent?.projectId ?? (nextActiveProjectId || GENERAL_PROJECT_ID);

    const nextActivity = { ...prev.agentActivityById };
    const nextExecutionModes = { ...prev.executionModeByAgent };
    const nextPendingChoices = { ...prev.pendingChoicesByAgent };
    const nextPreviewUrls = { ...prev.previewUrlByAgent };
    const nextSwarmSessions = { ...prev.swarmSessionsByAgent };
    const nextSwarmModes = { ...prev.swarmModeByAgent };
    const nextWorkspaceDiffs = { ...prev.workspaceGitDiffByAgent };
    const nextWorkspaceTrees = { ...prev.workspaceTreeByAgent };
    const nextSideChats = { ...prev.sideChatByAgent };
    const nextSideChatBusy = { ...prev.sideChatBusyByAgent };
    const nextWorkbenchTabs = { ...prev.workbenchTabsByAgent };
    const nextActiveWorkbenchTabs = { ...prev.activeWorkbenchTabIdByAgent };
    const nextDrafts = { ...prev.draftsByKey };
    const nextPreviousDrafts = { ...prev.previousDraftByAgent };
    for (const agentId of removedAgentIds) {
      delete nextActivity[agentId];
      delete nextExecutionModes[agentId];
      delete nextPendingChoices[agentId];
      delete nextPreviewUrls[agentId];
      delete nextSwarmSessions[agentId];
      delete nextSwarmModes[agentId];
      delete nextWorkspaceDiffs[agentId];
      delete nextWorkspaceTrees[agentId];
      delete nextSideChats[agentId];
      delete nextSideChatBusy[agentId];
      delete nextWorkbenchTabs[agentId];
      delete nextActiveWorkbenchTabs[agentId];
      delete nextDrafts[`agent:${agentId}`];
      delete nextPreviousDrafts[agentId];
    }
    const nextResolvedChoices: Record<string, ResolvedUserChoice> = {};
    for (const [k, v] of Object.entries(prev.resolvedChoicesByCallId)) {
      if (v.projectId !== cleanProjectId && !removedAgentIds.has(v.agentId)) {
        setOwnRecordValue(nextResolvedChoices, k, v);
      }
    }

    const nextExcerpts = { ...prev.kbExcerpts };
    for (const docId of removedDocIds) {
      delete nextExcerpts[docId];
    }

    const remainingTurns = prev.inspectorTurns.filter((t) => t.projectId !== cleanProjectId);
    const latestTurn = sortInspectorTurnsDesc(
      remainingTurns.filter((t) => t.agentId === nextActiveAgentId)
    )[0];

    return {
      ...prev,
      projects: remainingProjects,
      agents: remainingAgents,
      collabGroups: prev.collabGroups.filter((g) => g.projectId !== cleanProjectId),
      collabMembers: prev.collabMembers.filter((m) => !removedGroupIds.has(m.groupId)),
      tasks: prev.tasks.filter((t) => !removedGroupIds.has(t.groupId)),
      boardMessages: prev.boardMessages.filter((b) => !removedGroupIds.has(b.groupId)),
      messages: prev.messages.filter((m) => m.projectId !== cleanProjectId),
      diffs: prev.diffs.filter((d) => d.projectId !== cleanProjectId),
      approvals: prev.approvals.filter((a) => a.projectId !== cleanProjectId),
      inspectorTurns: remainingTurns,
      compactions: prev.compactions.filter((c) => c.projectId !== cleanProjectId),
      kbCollections: prev.kbCollections.filter((c) => !removedCollectionIds.has(c.collectionId)),
      kbDocuments: prev.kbDocuments.filter((d) => !removedCollectionIds.has(d.collectionId)),
      kbExcerpts: nextExcerpts,
      projectGitById: omitRecordKey(prev.projectGitById, cleanProjectId),
      projectGitLoadingById: omitRecordKey(prev.projectGitLoadingById, cleanProjectId),
      lastSeenSeqByProject: omitRecordKey(prev.lastSeenSeqByProject, cleanProjectId),
      reasoningEffortByAgent: nextEffortMap,
      executionModeByAgent: nextExecutionModes,
      agentActivityById: nextActivity,
      pendingChoicesByAgent: nextPendingChoices,
      resolvedChoicesByCallId: nextResolvedChoices,
      previewUrlByAgent: nextPreviewUrls,
      swarmSessionsByAgent: nextSwarmSessions,
      swarmModeByAgent: nextSwarmModes,
      workspaceGitDiffByAgent: nextWorkspaceDiffs,
      workspaceTreeByAgent: nextWorkspaceTrees,
      sideChatByAgent: nextSideChats,
      sideChatBusyByAgent: nextSideChatBusy,
      workbenchTabsByAgent: nextWorkbenchTabs,
      activeWorkbenchTabIdByAgent: nextActiveWorkbenchTabs,
      draftsByKey: nextDrafts,
      previousDraftByAgent: nextPreviousDrafts,
      pinnedAgentIds: nextPinned,
      newChatDraft:
        prev.newChatDraft?.projectId === cleanProjectId
          ? { ...prev.newChatDraft, projectId: null, baseBranch: null, isolationMode: 'shared_tree' }
          : prev.newChatDraft,
      projectSettingsProjectId:
        prev.projectSettingsProjectId === cleanProjectId ? null : prev.projectSettingsProjectId,
      activeProjectId: nextActiveProjectId,
      activeAgentId: nextActiveAgentId,
      selectedInspectorTurnId: latestTurn?.id,
      statusBanner: `Removed project "${target.name}" from workspace.`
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
    if (nextFocusAgent && !ctx.hydratedAgents.has(nextFocusAgent.agentId)) {
      await ctx.hydrateAgentHistory(nextFocusAgent.projectId, nextFocusAgent.agentId);
      if (ctx.isDisposed() || ctx.getClient() !== activeClient) {
        return;
      }
    }
    ctx.connectProjectStream(nextStreamProjectId);
  }
}
