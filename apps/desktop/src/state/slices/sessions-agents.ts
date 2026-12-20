import {
  normalizeExecutionPermissionMode,
  normalizeReasoningEffort,
  type AgentInstanceSummary,
  type AgentUpdateConfigRpcParams,
  type ReasoningEffortLevel
} from '@fugue/protocol';
import { trackEngineSelected } from '../../services/desktop-diagnostics';
import { STORAGE_KEYS, writeStoredValue } from '../helpers/preferences-storage';
import type { WorkbenchStoreContext } from './context';
import {
  GENERAL_PROJECT_ID,
  type CreateNewChatOptions,
  type CreateStandaloneChatOptions,
  type CreateWorkbenchAgentInput,
  type UpdateAgentConfigPatch
} from './types';

export { deleteAgent, inspectDeleteAgentSafety } from './sessions-agent-delete';

export async function createAgent(
  ctx: WorkbenchStoreContext,
  input: CreateWorkbenchAgentInput
): Promise<AgentInstanceSummary> {
  const state = ctx.getState();
  const projectId = input.projectId ?? state.activeProjectId;
  const cleanName = input.displayName.trim();
  const cleanModelId = input.modelId.trim();
  if (!projectId) {
    throw new Error('Register or select a Project Workspace before creating an agent.');
  }
  if (!cleanName || !cleanModelId) {
    throw new Error('Agent display name and model ID are required.');
  }

  const client = ctx.getClient();
  let created: AgentInstanceSummary;
  if (state.connectionMode === 'live' && client) {
    created = await client.createAgent({
      projectId,
      displayName: cleanName,
      engineType: input.engineType,
      modelId: cleanModelId,
      ...(input.isolationMode ? { isolationMode: input.isolationMode } : {}),
      ...(input.baseBranch ? { baseBranch: input.baseBranch } : {}),
      ...(input.reasoningEffort ? { reasoningEffort: input.reasoningEffort } : {}),
      ...(input.permissionMode ? { permissionMode: input.permissionMode } : {})
    });
  } else {
    const slug =
      cleanName
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '')
        .slice(0, 18) || 'agent';
    created = {
      agentId: `agent-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      projectId,
      displayName: cleanName,
      engineType: input.engineType,
      modelId: cleanModelId,
      isolationMode: input.isolationMode ?? 'shared_tree',
      ...(input.baseBranch ? { baseBranch: input.baseBranch } : {}),
      ...(input.isolationMode === 'git_worktree'
        ? { worktreeBranch: `ca/${projectId.replace(/^proj[-_]?/, '').slice(0, 10)}/${slug}` }
        : {}),
      ...(input.reasoningEffort ? { reasoningEffort: input.reasoningEffort } : {}),
      ...(input.permissionMode ? { permissionMode: input.permissionMode } : {}),
      lifecycleState: 'WAITING',
      createdAt: Date.now()
    };
  }

  ctx.setState((prev) => ({
    ...prev,
    agents: [...prev.agents.filter((a) => a.agentId !== created.agentId), created],
    activeProjectId: created.projectId,
    activeAgentId: created.agentId,
    newChatDraft: null,
    activeMainView: 'chat',
    activeTab: 'chat',
    statusBanner: `Created ${created.displayName} (${created.engineType} · ${created.modelId}).`
  }));

  return created;
}

export async function createStandaloneChat(
  ctx: WorkbenchStoreContext,
  options?: CreateStandaloneChatOptions
): Promise<void> {
  const defaults = ctx.resolveDefaultAgentSpec();
  const displayName = options?.displayName?.trim() || ctx.getDefaultChatTitle();
  const engineType = options?.engineType ?? defaults.engineType;
  const modelId = options?.modelId?.trim() || defaults.modelId;
  const reasoningEffort: ReasoningEffortLevel =
    normalizeReasoningEffort(options?.reasoningEffort) ?? 'default';
  const permissionMode = normalizeExecutionPermissionMode(options?.permissionMode);

  const state = ctx.getState();
  const client = ctx.getClient();
  let created: AgentInstanceSummary;
  if (state.connectionMode === 'live' && client) {
    created = await client.createStandaloneChat({
      displayName,
      engineType,
      modelId,
      reasoningEffort,
      ...(permissionMode !== undefined ? { permissionMode } : {})
    });
  } else {
    created = {
      agentId: `chat-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      projectId: GENERAL_PROJECT_ID,
      displayName,
      engineType,
      modelId,
      isolationMode: 'shared_tree',
      ...(permissionMode !== undefined ? { permissionMode } : {}),
      lifecycleState: 'WAITING',
      createdAt: Date.now()
    };
  }

  const nextEffortMap: Record<string, ReasoningEffortLevel> = {
    ...ctx.getState().reasoningEffortByAgent,
    [created.agentId]: reasoningEffort
  };
  writeStoredValue(STORAGE_KEYS.reasoningEffortByAgent, JSON.stringify(nextEffortMap));

  ctx.setState((prev) => ({
    ...prev,
    agents: [...prev.agents.filter((a) => a.agentId !== created.agentId), created],
    projects: prev.projects.filter((p) => p.projectId !== GENERAL_PROJECT_ID),
    reasoningEffortByAgent: nextEffortMap,
    activeProjectId: '',
    activeAgentId: created.agentId,
    newChatDraft: null,
    activeMainView: 'chat',
    activeTab: 'chat',
    selectedInspectorTurnId: undefined
  }));

  if (ctx.getState().connectionMode === 'live' && ctx.getClient()) {
    ctx.connectProjectStream(GENERAL_PROJECT_ID);
  }
}

export async function createProjectAgent(
  ctx: WorkbenchStoreContext,
  projectId: string,
  options?: CreateNewChatOptions
): Promise<void> {
  const cleanProjectId = projectId.trim();
  if (!cleanProjectId || cleanProjectId === GENERAL_PROJECT_ID) {
    throw new Error('A valid local Project Workspace ID is required to create a project agent.');
  }
  await createNewChat(ctx, cleanProjectId, options);
}

export async function createNewChat(
  ctx: WorkbenchStoreContext,
  projectId?: string,
  options?: CreateNewChatOptions
): Promise<void> {
  const targetProjectId = projectId ?? ctx.getState().activeProjectId;
  if (!targetProjectId || targetProjectId === GENERAL_PROJECT_ID) {
    await createStandaloneChat(ctx, {
      displayName: options?.displayName,
      engineType: options?.engineType,
      modelId: options?.modelId,
      reasoningEffort: options?.reasoningEffort,
      permissionMode: options?.permissionMode
    });
    return;
  }

  const defaults = ctx.resolveDefaultAgentSpec();
  const displayName = options?.displayName?.trim() || ctx.getDefaultChatTitle();
  const engineType = options?.engineType ?? defaults.engineType;
  const modelId = options?.modelId?.trim() || defaults.modelId;
  const reasoningEffort: ReasoningEffortLevel =
    normalizeReasoningEffort(options?.reasoningEffort) ?? 'default';

  const created = await createAgent(ctx, {
    projectId: targetProjectId,
    displayName,
    engineType,
    modelId,
    ...(options?.isolationMode ? { isolationMode: options.isolationMode } : {}),
    ...(options?.baseBranch ? { baseBranch: options.baseBranch } : {}),
    reasoningEffort,
    ...(options?.permissionMode ? { permissionMode: options.permissionMode } : {})
  });

  const nextEffortMap: Record<string, ReasoningEffortLevel> = {
    ...ctx.getState().reasoningEffortByAgent,
    [created.agentId]: reasoningEffort
  };
  writeStoredValue(STORAGE_KEYS.reasoningEffortByAgent, JSON.stringify(nextEffortMap));

  ctx.setState((prev) => ({
    ...prev,
    reasoningEffortByAgent: nextEffortMap,
    newChatDraft: null,
    activeMainView: 'chat',
    activeTab: 'chat'
  }));
}

export async function renameAgent(
  ctx: WorkbenchStoreContext,
  agentId: string,
  displayName: string
): Promise<void> {
  const cleanName = displayName.trim();
  if (!cleanName) {
    return;
  }
  await updateAgentConfig(ctx, agentId, { displayName: cleanName });
}

export async function updateAgentConfig(
  ctx: WorkbenchStoreContext,
  agentId: string,
  patch: UpdateAgentConfigPatch
): Promise<void> {
  const state = ctx.getState();
  const existing = state.agents.find((agent) => agent.agentId === agentId);
  if (!existing) {
    return;
  }

  const cleanName = patch.displayName?.trim();
  const cleanModelId = patch.modelId?.trim();
  const nextEffortMap: Record<string, ReasoningEffortLevel> =
    patch.reasoningEffort !== undefined
      ? { ...state.reasoningEffortByAgent, [agentId]: patch.reasoningEffort }
      : state.reasoningEffortByAgent;

  if (patch.reasoningEffort !== undefined) {
    writeStoredValue(STORAGE_KEYS.reasoningEffortByAgent, JSON.stringify(nextEffortMap));
  }

  const optimistic: AgentInstanceSummary = {
    ...existing,
    ...(cleanName ? { displayName: cleanName } : {}),
    ...(patch.engineType !== undefined ? { engineType: patch.engineType } : {}),
    ...(cleanModelId ? { modelId: cleanModelId } : {}),
    ...(patch.isolationMode !== undefined ? { isolationMode: patch.isolationMode } : {}),
    ...(patch.permissionMode !== undefined ? { permissionMode: patch.permissionMode } : {}),
    ...(patch.archived !== undefined
      ? { archivedAt: patch.archived ? (existing.archivedAt ?? Date.now()) : undefined }
      : {})
  };

  if (patch.engineType !== undefined && patch.engineType !== existing.engineType) {
    trackEngineSelected(patch.engineType);
  }

  const nextLastEngine =
    patch.engineType !== undefined || cleanModelId
      ? {
          engineType: patch.engineType ?? existing.engineType,
          modelId: cleanModelId ?? existing.modelId
        }
      : undefined;

  ctx.setState((prev) => {
    let nextHandleStateByAgent = prev.acpHandleStateByAgent;
    if (patch.acpConfigOptions !== undefined && optimistic.engineType !== 'native') {
      const currentHandle = prev.acpHandleStateByAgent[agentId];
      const existingOpts = currentHandle?.configOptions ?? [];
      const mergedOpts = existingOpts.map((opt) =>
        patch.acpConfigOptions?.[opt.id] !== undefined
          ? { ...opt, currentValue: patch.acpConfigOptions[opt.id]! }
          : opt
      );
      const seenIds = new Set(mergedOpts.map((opt) => opt.id));
      for (const [configId, value] of Object.entries(patch.acpConfigOptions)) {
        if (!seenIds.has(configId)) {
          mergedOpts.push({
            id: configId,
            name: configId,
            currentValue: value,
            options: [{ value, name: value }]
          });
        }
      }
      nextHandleStateByAgent = {
        ...prev.acpHandleStateByAgent,
        [agentId]: {
          ...currentHandle,
          engineType: optimistic.engineType,
          warm: currentHandle?.warm ?? false,
          ...(currentHandle?.currentModelId ? { currentModelId: currentHandle.currentModelId } : {}),
          ...(currentHandle?.availableModels
            ? { availableModels: currentHandle.availableModels }
            : {}),
          configOptions: mergedOpts
        }
      };
    }
    return {
      ...prev,
      agents: prev.agents.map((agent) => (agent.agentId === agentId ? optimistic : agent)),
      acpHandleStateByAgent: nextHandleStateByAgent,
      reasoningEffortByAgent: nextEffortMap,
      ...(nextLastEngine !== undefined ? { lastSelectedEngine: nextLastEngine } : {})
    };
  });
  if (nextLastEngine !== undefined) {
    ctx.scheduleWorkspaceSnapshotPersist();
  }

  const client = ctx.getClient();
  if (state.connectionMode === 'live' && client) {
    const rpcParams: AgentUpdateConfigRpcParams = {
      agentId,
      ...(cleanName ? { displayName: cleanName } : {}),
      ...(patch.engineType !== undefined ? { engineType: patch.engineType } : {}),
      ...(cleanModelId ? { modelId: cleanModelId } : {}),
      ...(patch.isolationMode !== undefined ? { isolationMode: patch.isolationMode } : {}),
      ...(patch.reasoningEffort !== undefined ? { reasoningEffort: patch.reasoningEffort } : {}),
      ...(patch.permissionMode !== undefined ? { permissionMode: patch.permissionMode } : {}),
      ...(patch.acpConfigOptions !== undefined ? { acpConfigOptions: patch.acpConfigOptions } : {}),
      ...(patch.archived !== undefined ? { archived: patch.archived } : {})
    };
    const updated = await client.updateAgentConfig(rpcParams);
    ctx.setState((prev) => ({
      ...prev,
      agents: prev.agents.map((agent) => (agent.agentId === agentId ? updated : agent))
    }));
  }
}

export async function archiveAgent(
  ctx: WorkbenchStoreContext,
  agentId: string,
  archived: boolean
): Promise<void> {
  const cleanId = agentId.trim();
  if (!cleanId) {
    return;
  }
  await updateAgentConfig(ctx, cleanId, { archived });
  if (archived) {
    ctx.setState((prev) => {
      const nextUnread = prev.unreadAgentIds.filter((id) => id !== cleanId);
      if (prev.activeAgentId !== cleanId) {
        return nextUnread.length === prev.unreadAgentIds.length
          ? prev
          : { ...prev, unreadAgentIds: nextUnread };
      }
      const replacement = prev.agents.find(
        (a) => a.agentId !== cleanId && a.archivedAt === undefined
      );
      return {
        ...prev,
        unreadAgentIds: nextUnread,
        activeAgentId: replacement?.agentId ?? '',
        activeProjectId:
          replacement && replacement.projectId !== GENERAL_PROJECT_ID
            ? replacement.projectId
            : '',
        inspectorOpen: false
      };
    });
  }
}
