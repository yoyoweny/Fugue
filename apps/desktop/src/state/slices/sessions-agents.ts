import {
  normalizeExecutionPermissionMode,
  normalizeReasoningEffort,
  type AgentInstanceSummary,
  type AgentUpdateConfigRpcParams,
  type ReasoningEffortLevel
} from '@fugue/protocol';
import { formatEngineLabel } from '../../i18n';
import { trackEngineSelected } from '../../services/desktop-diagnostics';
import { omitRecordKey, ownRecordGet, STORAGE_KEYS, withOwnRecordValue, writeStoredValue } from '../helpers/preferences-storage';
import { beginAgentConfigMutation, bumpAgentConfigMutationEpoch, endAgentConfigMutation, mergeOptimisticAcpConfigOptions, runSerializedAgentConfigUpdate } from './acp-scan-ops';
import type { WorkbenchStoreContext } from './context';
import { GENERAL_PROJECT_ID, type CreateNewChatOptions, type CreateStandaloneChatOptions, type CreateWorkbenchAgentInput, type UpdateAgentConfigPatch } from './types';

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
    if (ctx.isDisposed() || ctx.getClient() !== client) return created;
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
    statusBanner: `Created ${created.displayName} (${formatEngineLabel(created.engineType, 'en')} · ${created.modelId}).`
  }));

  return created;
}

export async function createStandaloneChat(
  ctx: WorkbenchStoreContext,
  options?: CreateStandaloneChatOptions
): Promise<void> {
  if (ctx.isDisposed()) return;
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
    if (ctx.isDisposed() || ctx.getClient() !== client) return;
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
  if (ctx.isDisposed()) return;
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
  const client = ctx.getClient();
  const wasLive = ctx.getState().connectionMode === 'live' && Boolean(client);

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
  if (ctx.isDisposed() || (wasLive && ctx.getClient() !== client)) return;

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

export async function renameAgent(ctx: WorkbenchStoreContext, agentId: string, displayName: string): Promise<void> {
  const cleanName = displayName.trim();
  if (cleanName) await updateAgentConfig(ctx, agentId, { displayName: cleanName });
}

const updateConfigSeqByAgent = new Map<string, number>();
const preservedNativeEffortByAgent = new Map<string, ReasoningEffortLevel>();

export async function updateAgentConfig(ctx: WorkbenchStoreContext, agentId: string, patch: UpdateAgentConfigPatch): Promise<void> {
  return runSerializedAgentConfigUpdate(agentId, () => executeUpdateAgentConfig(ctx, agentId, patch));
}

async function executeUpdateAgentConfig(ctx: WorkbenchStoreContext, agentId: string, patch: UpdateAgentConfigPatch): Promise<void> {
  if (ctx.isDisposed()) return;
  const state = ctx.getState();
  const existing = state.agents.find((agent) => agent.agentId === agentId);
  if (!existing) return;
  const hadPrevEffort = Object.hasOwn(state.reasoningEffortByAgent, agentId);
  const prevAgentEffort = hadPrevEffort ? state.reasoningEffortByAgent[agentId] : undefined;
  const prevHandleState = Object.hasOwn(state.acpHandleStateByAgent, agentId) ? state.acpHandleStateByAgent[agentId] : undefined;
  const prevLastSelectedEngine = state.lastSelectedEngine;
  const reqSeq = (updateConfigSeqByAgent.get(agentId) ?? 0) + 1;
  updateConfigSeqByAgent.set(agentId, reqSeq);
  const client = ctx.getClient();
  const isLiveRpc = state.connectionMode === 'live' && Boolean(client);
  if (isLiveRpc) beginAgentConfigMutation(agentId);
  else bumpAgentConfigMutationEpoch(agentId);

  const cleanName = patch.displayName?.trim();
  const cleanModelId = patch.modelId?.trim();
  const cleanProviderId = patch.providerId?.trim().toLowerCase() || undefined;
  let optimisticEffortMap: Record<string, ReasoningEffortLevel> | undefined;

  const targetEngineType = patch.engineType ?? existing.engineType;
  const switchedEngine = targetEngineType !== existing.engineType;
  if (switchedEngine && existing.engineType === 'native' && targetEngineType !== 'native') {
    const currentNativeEffort = prevAgentEffort ?? existing.reasoningEffort;
    if (currentNativeEffort && currentNativeEffort !== 'default') {
      preservedNativeEffortByAgent.set(agentId, currentNativeEffort);
    }
  }
  const restoredNativeEffort: ReasoningEffortLevel | undefined =
    switchedEngine &&
    targetEngineType === 'native' &&
    (patch.reasoningEffort === undefined || patch.reasoningEffort === 'default')
      ? preservedNativeEffortByAgent.get(agentId)
      : undefined;
  const effectiveEffortPatch = restoredNativeEffort ?? patch.reasoningEffort;

  const nextProviderId: string | undefined =
    targetEngineType !== 'native'
      ? undefined
      : cleanProviderId !== undefined
        ? cleanProviderId
        : cleanModelId && cleanModelId !== existing.modelId
          ? undefined
          : existing.providerId;

  const optimistic: AgentInstanceSummary = {
    ...existing,
    ...(cleanName ? { displayName: cleanName } : {}),
    ...(patch.engineType !== undefined ? { engineType: patch.engineType } : {}),
    ...(cleanModelId ? { modelId: cleanModelId } : {}),
    ...(nextProviderId !== undefined ? { providerId: nextProviderId } : { providerId: undefined }),
    ...(patch.isolationMode !== undefined ? { isolationMode: patch.isolationMode } : {}),
    ...(patch.permissionMode !== undefined ? { permissionMode: patch.permissionMode } : {}),
    ...(patch.archived !== undefined
      ? { archivedAt: patch.archived ? (existing.archivedAt ?? Date.now()) : undefined }
      : {})
  };
  if (optimistic.providerId === undefined) {
    delete optimistic.providerId;
  }

  if (switchedEngine) {
    trackEngineSelected(optimistic.engineType);
  }

  const nextLastEngine =
    patch.engineType !== undefined || cleanModelId
      ? {
          engineType: optimistic.engineType,
          modelId: cleanModelId ?? existing.modelId
        }
      : undefined;

  ctx.setState((prev) => {
    let nextHandleStateByAgent = switchedEngine
      ? omitRecordKey(prev.acpHandleStateByAgent, agentId)
      : prev.acpHandleStateByAgent;
    if (patch.acpConfigOptions !== undefined && optimistic.engineType !== 'native') {
      nextHandleStateByAgent = mergeOptimisticAcpConfigOptions({
        prevHandles: nextHandleStateByAgent, acpAgents: prev.acpAgents,
        agentId, engineType: optimistic.engineType, patchOptions: patch.acpConfigOptions
      });
    } else if (cleanModelId && !switchedEngine && optimistic.engineType !== 'native') {
      const existingHandle = ownRecordGet(nextHandleStateByAgent, agentId);
      if (existingHandle) {
        nextHandleStateByAgent = withOwnRecordValue(nextHandleStateByAgent, agentId, {
          ...existingHandle,
          currentModelId: cleanModelId
        });
      }
    }
    const nextEffortForState =
      effectiveEffortPatch !== undefined
        ? withOwnRecordValue(prev.reasoningEffortByAgent, agentId, effectiveEffortPatch)
        : prev.reasoningEffortByAgent;
    if (effectiveEffortPatch !== undefined) optimisticEffortMap = nextEffortForState;
    return {
      ...prev,
      agents: prev.agents.map((agent) => (agent.agentId === agentId ? optimistic : agent)),
      acpHandleStateByAgent: nextHandleStateByAgent,
      reasoningEffortByAgent: nextEffortForState,
      ...(nextLastEngine !== undefined ? { lastSelectedEngine: nextLastEngine } : {})
    };
  });
  if (optimisticEffortMap !== undefined) {
    writeStoredValue(STORAGE_KEYS.reasoningEffortByAgent, JSON.stringify(optimisticEffortMap));
  }
  if (nextLastEngine !== undefined) {
    ctx.scheduleWorkspaceSnapshotPersist();
  }

  if (isLiveRpc && client) {
    const rpcParams: AgentUpdateConfigRpcParams = {
      agentId,
      ...(cleanName ? { displayName: cleanName } : {}),
      ...(patch.engineType !== undefined ? { engineType: patch.engineType } : {}),
      ...(cleanModelId ? { modelId: cleanModelId } : {}),
      ...(cleanProviderId !== undefined ? { providerId: cleanProviderId } : {}),
      ...(patch.isolationMode !== undefined ? { isolationMode: patch.isolationMode } : {}),
      ...(effectiveEffortPatch !== undefined ? { reasoningEffort: effectiveEffortPatch } : {}),
      ...(patch.permissionMode !== undefined ? { permissionMode: patch.permissionMode } : {}),
      ...(patch.acpConfigOptions !== undefined ? { acpConfigOptions: patch.acpConfigOptions } : {}),
      ...(patch.archived !== undefined ? { archived: patch.archived } : {})
    };
    let shouldHydrateAfterSwitch: AgentInstanceSummary | undefined;
    try {
      const updated = await client.updateAgentConfig(rpcParams);
      if (updateConfigSeqByAgent.get(agentId) !== reqSeq || ctx.isDisposed() || ctx.getClient() !== client) return;
      let syncedEffortMap: Record<string, ReasoningEffortLevel> | undefined;
      ctx.setState((prev) => {
        let nextEffort = prev.reasoningEffortByAgent;
        const currentEffort = ownRecordGet(nextEffort, agentId);
        if (updated.reasoningEffort !== undefined && currentEffort !== updated.reasoningEffort) {
          nextEffort = withOwnRecordValue(nextEffort, agentId, updated.reasoningEffort);
          syncedEffortMap = nextEffort;
        } else if (
          updated.reasoningEffort === undefined &&
          currentEffort !== undefined &&
          effectiveEffortPatch !== undefined &&
          updated.engineType === 'native'
        ) {
          nextEffort = omitRecordKey(nextEffort, agentId);
          syncedEffortMap = nextEffort;
        }
        return { ...prev, agents: prev.agents.map((a) => (a.agentId === agentId ? updated : a)), reasoningEffortByAgent: nextEffort };
      });
      if (syncedEffortMap !== undefined) writeStoredValue(STORAGE_KEYS.reasoningEffortByAgent, JSON.stringify(syncedEffortMap));
      if (updated.engineType !== 'native' && switchedEngine) {
        shouldHydrateAfterSwitch = updated;
      }
    } catch (err) {
      if (updateConfigSeqByAgent.get(agentId) === reqSeq && !ctx.isDisposed() && ctx.getClient() === client) {
        let rolledBackEffortMap: Record<string, ReasoningEffortLevel> | undefined;
        let rolledBackLastEngine = false;
        ctx.setState((prev) => {
          const restoredHandles = prevHandleState
            ? withOwnRecordValue(prev.acpHandleStateByAgent, agentId, prevHandleState)
            : omitRecordKey(prev.acpHandleStateByAgent, agentId);
          let restoredEffort = prev.reasoningEffortByAgent;
          if (patch.reasoningEffort !== undefined) {
            restoredEffort =
              hadPrevEffort && prevAgentEffort !== undefined
                ? withOwnRecordValue(prev.reasoningEffortByAgent, agentId, prevAgentEffort)
                : omitRecordKey(prev.reasoningEffortByAgent, agentId);
            rolledBackEffortMap = restoredEffort;
          }
          const nextState = { ...prev, agents: prev.agents.map((a) => (a.agentId === agentId ? existing : a)), acpHandleStateByAgent: restoredHandles, reasoningEffortByAgent: restoredEffort };
          if (nextLastEngine && prev.lastSelectedEngine?.engineType === nextLastEngine.engineType && prev.lastSelectedEngine?.modelId === nextLastEngine.modelId) {
            rolledBackLastEngine = true;
            if (prevLastSelectedEngine !== undefined) nextState.lastSelectedEngine = prevLastSelectedEngine;
            else delete nextState.lastSelectedEngine;
          }
          return nextState;
        });
        if (rolledBackEffortMap !== undefined) writeStoredValue(STORAGE_KEYS.reasoningEffortByAgent, JSON.stringify(rolledBackEffortMap));
        if (rolledBackLastEngine) ctx.scheduleWorkspaceSnapshotPersist();
      }
      throw err;
    } finally {
      endAgentConfigMutation(agentId);
    }
    if (shouldHydrateAfterSwitch && !ctx.isDisposed() && ctx.getClient() === client) {
      void ctx.hydrateAgentHistory(shouldHydrateAfterSwitch.projectId, shouldHydrateAfterSwitch.agentId).catch(() => undefined);
    }
  }
}

export async function archiveAgent(ctx: WorkbenchStoreContext, agentId: string, archived: boolean): Promise<void> {
  if (ctx.isDisposed()) return;
  const cleanId = agentId.trim();
  if (!cleanId) return;
  const client = ctx.getClient();
  const wasLive = ctx.getState().connectionMode === 'live' && Boolean(client);
  await updateAgentConfig(ctx, cleanId, { archived });
  if (ctx.isDisposed() || (wasLive && ctx.getClient() !== client)) return;
  if (archived) {
    ctx.setState((prev) => {
      const nextUnread = prev.unreadAgentIds.filter((id) => id !== cleanId);
      if (prev.activeAgentId !== cleanId) {
        return nextUnread.length === prev.unreadAgentIds.length ? prev : { ...prev, unreadAgentIds: nextUnread };
      }
      const replacement = prev.agents.find((a) => a.agentId !== cleanId && a.archivedAt === undefined);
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
