import {
  normalizeExecutionPermissionMode,
  normalizeReasoningEffort,
  type AgentInstanceSummary,
  type ChatFileAttachment,
  type ChatImageAttachment,
  type ReasoningEffortLevel,
  type WorkspaceIsolationMode
} from '@fugue/protocol';
import {
  cloneAttachments,
  cloneFileAttachments,
  deriveAgentTitleFromPrompt
} from '../helpers/interaction-and-utils';
import { omitRecordKey, ownRecordGet, STORAGE_KEYS, withOwnRecordValue, writeStoredValue } from '../helpers/preferences-storage';
import type { WorkbenchTabId } from '../workbench-types';
import { mergeOptimisticAcpConfigOptions } from './acp-scan-ops';
import type { WorkbenchStoreContext } from './context';
import { GENERAL_PROJECT_ID, type ActiveMainView } from './types';

export async function submitDraftPrompt(
  ctx: WorkbenchStoreContext,
  text: string,
  options?: {
    attachments?: readonly ChatImageAttachment[];
    fileAttachments?: readonly ChatFileAttachment[];
    referencedPeerAgentIds?: readonly string[];
  }
): Promise<void> {
  if (ctx.isDisposed()) {
    return;
  }
  const prompt = text.trim();
  const clonedAttachments = cloneAttachments(options?.attachments);
  const clonedFileAttachments = cloneFileAttachments(options?.fileAttachments);
  const referencedPeerAgentIds =
    options?.referencedPeerAgentIds && options.referencedPeerAgentIds.length > 0
      ? [...options.referencedPeerAgentIds]
      : undefined;
  if (
    !prompt &&
    (!clonedAttachments || clonedAttachments.length === 0) &&
    (!clonedFileAttachments || clonedFileAttachments.length === 0) &&
    (!referencedPeerAgentIds || referencedPeerAgentIds.length === 0)
  ) {
    return;
  }
  const draft = ctx.getState().newChatDraft;
  if (!draft) {
    await ctx.sendPrompt(prompt, {
      ...(clonedAttachments ? { attachments: clonedAttachments } : {}),
      ...(clonedFileAttachments ? { fileAttachments: clonedFileAttachments } : {}),
      ...(referencedPeerAgentIds ? { referencedPeerAgentIds } : {})
    });
    return;
  }

  // P1-07: Atomically snapshot the submitted draft parameters BEFORE any async `await`
  // so switching projects/chats mid-flight NEVER hijacks the target project or drops
  // the user's newly selected draft.
  const draftIdentity = draft;
  const draftSnapshot = {
    projectId: draft.projectId,
    baseBranch: draft.baseBranch,
    isolationMode: draft.isolationMode,
    engineType: draft.engineType,
    modelId: draft.modelId,
    ...(draft.providerId ? { providerId: draft.providerId } : {}),
    reasoningEffort: normalizeReasoningEffort(draft.reasoningEffort) ?? 'default',
    acpConfigOptions: draft.acpConfigOptions ? { ...draft.acpConfigOptions } : undefined,
    permissionMode: normalizeExecutionPermissionMode(draft.permissionMode),
    swarmMode: Boolean(draft.swarmMode)
  };

  const initialClient = ctx.getClient();
  const wasInitiallyLive = ctx.getState().connectionMode === 'live' && Boolean(initialClient);
  let gitInfo = draftSnapshot.projectId
    ? ownRecordGet(ctx.getState().projectGitById, draftSnapshot.projectId)
    : undefined;
  if (draftSnapshot.projectId && !gitInfo) {
    gitInfo = await ctx.inspectProjectGit(draftSnapshot.projectId);
    if (ctx.isDisposed() || (wasInitiallyLive && ctx.getClient() !== initialClient)) {
      return;
    }
  }

  const firstPeerName = referencedPeerAgentIds?.length
    ? ctx.getState().agents.find((a) => a.agentId === referencedPeerAgentIds[0])?.displayName
    : undefined;
  const title =
    deriveAgentTitleFromPrompt(
      prompt ||
        (clonedAttachments?.length
          ? clonedAttachments[0]?.fileName ?? 'Image'
          : clonedFileAttachments?.length
            ? clonedFileAttachments[0]?.fileName ?? 'File'
            : firstPeerName
              ? `@${firstPeerName}`
              : ''),
      24
    ) || ctx.getDefaultChatTitle();
  const isGitRepo = Boolean(gitInfo?.isGitRepo);
  const canUseWorktree = isGitRepo && gitInfo?.worktreeSupported !== false;
  const resolvedBaseBranch = isGitRepo
    ? draftSnapshot.baseBranch && gitInfo?.branches.includes(draftSnapshot.baseBranch)
      ? draftSnapshot.baseBranch
      : (draftSnapshot.baseBranch ?? gitInfo?.currentBranch ?? gitInfo?.branches[0] ?? undefined)
    : undefined;

  const currentState = ctx.getState();
  const client = ctx.getClient();
  const isLiveRpc = currentState.connectionMode === 'live' && Boolean(client);
  const defaults = ctx.resolveDefaultAgentSpec();
  const engineType = draftSnapshot.engineType ?? defaults.engineType;
  const modelId = draftSnapshot.modelId.trim() || defaults.modelId;
  const providerId =
    engineType === 'native' ? draftSnapshot.providerId?.trim().toLowerCase() || undefined : undefined;

  let created: AgentInstanceSummary;
  if (!draftSnapshot.projectId) {
    if (currentState.connectionMode === 'live' && client) {
      created = await client.createStandaloneChat({
        displayName: title,
        engineType,
        modelId,
        ...(providerId ? { providerId } : {}),
        reasoningEffort: draftSnapshot.reasoningEffort,
        ...(draftSnapshot.permissionMode !== undefined
          ? { permissionMode: draftSnapshot.permissionMode }
          : {})
      });
    } else {
      created = {
        agentId: `chat-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
        projectId: GENERAL_PROJECT_ID,
        displayName: title,
        engineType,
        modelId,
        ...(providerId ? { providerId } : {}),
        isolationMode: 'shared_tree',
        ...(draftSnapshot.permissionMode !== undefined
          ? { permissionMode: draftSnapshot.permissionMode }
          : {}),
        lifecycleState: 'WAITING',
        createdAt: Date.now()
      };
    }
  } else {
    const targetProjectId = draftSnapshot.projectId;
    const effectiveIsolation: WorkspaceIsolationMode = canUseWorktree
      ? draftSnapshot.isolationMode
      : 'shared_tree';
    if (currentState.connectionMode === 'live' && client) {
      created = await client.createAgent({
        projectId: targetProjectId,
        displayName: title,
        engineType,
        modelId,
        ...(providerId ? { providerId } : {}),
        isolationMode: effectiveIsolation,
        ...(resolvedBaseBranch ? { baseBranch: resolvedBaseBranch } : {}),
        reasoningEffort: draftSnapshot.reasoningEffort,
        ...(draftSnapshot.permissionMode !== undefined
          ? { permissionMode: draftSnapshot.permissionMode }
          : {})
      });
    } else {
      const slug =
        title
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/^-|-$/g, '')
          .slice(0, 18) || 'agent';
      created = {
        agentId: `agent-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
        projectId: targetProjectId,
        displayName: title,
        engineType,
        modelId,
        ...(providerId ? { providerId } : {}),
        isolationMode: effectiveIsolation,
        ...(resolvedBaseBranch ? { baseBranch: resolvedBaseBranch } : {}),
        ...(effectiveIsolation === 'git_worktree'
          ? { worktreeBranch: `ca/${targetProjectId.replace(/^proj[-_]?/, '').slice(0, 10)}/${slug}` }
          : {}),
        reasoningEffort: draftSnapshot.reasoningEffort,
        ...(draftSnapshot.permissionMode !== undefined
          ? { permissionMode: draftSnapshot.permissionMode }
          : {}),
        lifecycleState: 'WAITING',
        createdAt: Date.now()
      };
    }
  }

  if (ctx.isDisposed() || (isLiveRpc && ctx.getClient() !== client)) {
    return;
  }

  if (
    draftSnapshot.acpConfigOptions &&
    Object.keys(draftSnapshot.acpConfigOptions).length > 0 &&
    created.engineType !== 'native' &&
    isLiveRpc &&
    client
  ) {
    await client
      .updateAgentConfig({
        agentId: created.agentId,
        engineType: created.engineType,
        acpConfigOptions: draftSnapshot.acpConfigOptions
      })
      .catch(() => undefined);
    if (ctx.isDisposed() || ctx.getClient() !== client) {
      return;
    }
  }

  let persistedEffortMap: Record<string, ReasoningEffortLevel> | undefined;
  ctx.setState((prev) => {
    const nextEffortMap = withOwnRecordValue(
      prev.reasoningEffortByAgent,
      created.agentId,
      draftSnapshot.reasoningEffort
    );
    persistedEffortMap = nextEffortMap;
    const stillOnSubmittedDraft =
      prev.newChatDraft === draftIdentity ||
      (prev.newChatDraft !== null &&
        prev.newChatDraft.projectId === draftSnapshot.projectId &&
        prev.activeAgentId === '');
    const nextHandleStateByAgent =
      draftSnapshot.acpConfigOptions &&
      Object.keys(draftSnapshot.acpConfigOptions).length > 0 &&
      created.engineType !== 'native'
        ? mergeOptimisticAcpConfigOptions({
            prevHandles: prev.acpHandleStateByAgent,
            acpAgents: prev.acpAgents,
            agentId: created.agentId,
            engineType: created.engineType,
            patchOptions: draftSnapshot.acpConfigOptions
          })
        : prev.acpHandleStateByAgent;
    return {
      ...prev,
      agents: [...prev.agents.filter((a) => a.agentId !== created.agentId), created],
      acpHandleStateByAgent: nextHandleStateByAgent,
      projects: prev.projects.filter((p) => p.projectId !== GENERAL_PROJECT_ID),
      reasoningEffortByAgent: nextEffortMap,
      ...(draftSnapshot.swarmMode
        ? {
            swarmModeByAgent: {
              ...prev.swarmModeByAgent,
              [created.agentId]: true
            }
          }
        : {}),
      ...(stillOnSubmittedDraft
        ? {
            activeProjectId: created.projectId === GENERAL_PROJECT_ID ? '' : created.projectId,
            activeAgentId: created.agentId,
            newChatDraft: null,
            activeMainView: 'chat' as ActiveMainView,
            activeTab: 'chat' as WorkbenchTabId,
            selectedInspectorTurnId: undefined
          }
        : {})
    };
  });
  if (persistedEffortMap !== undefined) {
    writeStoredValue(STORAGE_KEYS.reasoningEffortByAgent, JSON.stringify(persistedEffortMap));
  }

  if (ctx.getState().connectionMode === 'live' && ctx.getClient()) {
    ctx.connectProjectStream(created.projectId);
  }

  const draftComposerKey = draftSnapshot.projectId
    ? `draft:project:${draftSnapshot.projectId}`
    : 'draft:standalone';
  const inheritedRemoteTarget = ownRecordGet(ctx.getState().remoteTargetByKey, draftComposerKey);
  ctx.setState((prev) => ({
    ...prev,
    draftsByKey: omitRecordKey(prev.draftsByKey, draftComposerKey),
    unsentAttachmentsByKey: omitRecordKey(prev.unsentAttachmentsByKey, draftComposerKey),
    unsentChipsByKey: omitRecordKey(prev.unsentChipsByKey, draftComposerKey),
    remoteTargetByKey: inheritedRemoteTarget
      ? withOwnRecordValue(
          omitRecordKey(prev.remoteTargetByKey, draftComposerKey),
          `agent:${created.agentId}`,
          inheritedRemoteTarget
        )
      : omitRecordKey(prev.remoteTargetByKey, draftComposerKey)
  }));

  if (ctx.isDisposed() || (isLiveRpc && ctx.getClient() !== client)) {
    return;
  }
  await ctx.sendPrompt(prompt, {
    agentId: created.agentId,
    projectId: created.projectId,
    swarmMode: draftSnapshot.swarmMode,
    ...(clonedAttachments ? { attachments: clonedAttachments } : {}),
    ...(clonedFileAttachments ? { fileAttachments: clonedFileAttachments } : {}),
    ...(referencedPeerAgentIds ? { referencedPeerAgentIds } : {})
  });
}
