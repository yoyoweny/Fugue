import {
  normalizeExecutionPermissionMode,
  normalizeReasoningEffort,
  type AgentEngineType,
  type ExecutionPermissionMode,
  type ReasoningEffortLevel,
  type WorkspaceIsolationMode
} from '@fugue/protocol';
import { resolveActiveThinkingCapability } from '../helpers/model-capabilities';
import { ownRecordGet } from '../helpers/preferences-storage';
import type { WorkbenchStoreContext } from './context';
import { GENERAL_PROJECT_ID } from './types';

export { submitDraftPrompt } from './sessions-draft-submit';

export function startNewChatDraft(
  ctx: WorkbenchStoreContext,
  projectId?: string | null
): void {
  const defaults = ctx.resolveDefaultAgentSpec();
  const targetProjectId =
    projectId && projectId.trim().length > 0 && projectId !== GENERAL_PROJECT_ID
      ? projectId.trim()
      : null;
  const cachedGit = targetProjectId ? ownRecordGet(ctx.getState().projectGitById, targetProjectId) : undefined;

  ctx.setState((prev) => ({
    ...prev,
    activeAgentId: '',
    activeProjectId: targetProjectId ?? '',
    activeMainView: 'chat',
    activeTab: 'chat',
    inspectorOpen: false,
    newChatDraft: {
      projectId: targetProjectId,
      baseBranch: cachedGit?.isGitRepo
        ? (cachedGit.currentBranch ?? cachedGit.branches[0] ?? null)
        : null,
      isolationMode: 'shared_tree',
      engineType: defaults.engineType,
      modelId: defaults.modelId,
      reasoningEffort: 'default'
    }
  }));

  if (targetProjectId) {
    void ctx.inspectProjectGit(targetProjectId, true);
  }
}

export function setDraftProject(ctx: WorkbenchStoreContext, projectId: string | null): void {
  const targetProjectId =
    projectId && projectId.trim().length > 0 && projectId !== GENERAL_PROJECT_ID
      ? projectId.trim()
      : null;
  const cachedGit = targetProjectId ? ownRecordGet(ctx.getState().projectGitById, targetProjectId) : undefined;

  ctx.setState((prev) => {
    if (!prev.newChatDraft) {
      return prev;
    }
    return {
      ...prev,
      activeAgentId: '',
      activeProjectId: targetProjectId ?? '',
      activeMainView: 'chat',
      activeTab: 'chat',
      inspectorOpen: false,
      newChatDraft: {
        ...prev.newChatDraft,
        projectId: targetProjectId,
        baseBranch: cachedGit?.isGitRepo
          ? (cachedGit.currentBranch ?? cachedGit.branches[0] ?? null)
          : null,
        isolationMode: targetProjectId ? prev.newChatDraft.isolationMode : 'shared_tree'
      }
    };
  });

  if (targetProjectId) {
    void ctx.inspectProjectGit(targetProjectId, true);
  }
}

export function setDraftBranch(ctx: WorkbenchStoreContext, branch: string | null): void {
  ctx.setState((prev) => {
    if (!prev.newChatDraft) {
      return prev;
    }
    return {
      ...prev,
      newChatDraft: {
        ...prev.newChatDraft,
        baseBranch: branch && branch.trim().length > 0 ? branch.trim() : null
      }
    };
  });
}

export function setDraftIsolationMode(
  ctx: WorkbenchStoreContext,
  isolationMode: WorkspaceIsolationMode
): void {
  ctx.setState((prev) => {
    if (!prev.newChatDraft) {
      return prev;
    }
    return {
      ...prev,
      newChatDraft: {
        ...prev.newChatDraft,
        isolationMode
      }
    };
  });
}

export function setDraftModel(
  ctx: WorkbenchStoreContext,
  engineType: AgentEngineType,
  modelId: string,
  providerId?: string
): void {
  const cleanModelId = modelId.trim();
  if (!cleanModelId) {
    return;
  }
  const cleanProviderId =
    engineType === 'native' ? providerId?.trim().toLowerCase() || undefined : undefined;
  ctx.setState((prev) => {
    if (!prev.newChatDraft) {
      return prev;
    }
    const cap = resolveActiveThinkingCapability(
      engineType,
      cleanModelId,
      prev.models,
      prev.configuredModels,
      prev.acpAgents
    );
    const currentEffort = prev.newChatDraft.reasoningEffort;
    const nextEffort: ReasoningEffortLevel =
      cap.mode === 'effort_levels' &&
      (currentEffort === 'default' || cap.efforts.includes(currentEffort))
        ? currentEffort
        : 'default';
    return {
      ...prev,
      lastSelectedEngine: { engineType, modelId: cleanModelId },
      newChatDraft: {
        ...prev.newChatDraft,
        engineType,
        modelId: cleanModelId,
        providerId: cleanProviderId,
        reasoningEffort: nextEffort,
        ...(prev.newChatDraft.engineType !== engineType ? { acpConfigOptions: undefined } : {})
      }
    };
  });
  ctx.scheduleWorkspaceSnapshotPersist();
}

export function setDraftAcpConfigOption(
  ctx: WorkbenchStoreContext,
  engineType: AgentEngineType,
  configId: string,
  value: string,
  targetModelId?: string,
  maybeEffort?: ReasoningEffortLevel
): void {
  const cleanId = configId.trim();
  const cleanValue = value.trim();
  if (!cleanId || !cleanValue) return;
  ctx.setState((prev) => {
    if (!prev.newChatDraft) return prev;
    const switchedEngine = prev.newChatDraft.engineType !== engineType;
    const nextModelId = switchedEngine
      ? targetModelId?.trim() || engineType
      : prev.newChatDraft.modelId;
    const baseOpts = switchedEngine ? {} : (prev.newChatDraft.acpConfigOptions ?? {});
    return {
      ...prev,
      ...(switchedEngine ? { lastSelectedEngine: { engineType, modelId: nextModelId } } : {}),
      newChatDraft: {
        ...prev.newChatDraft,
        engineType,
        modelId: nextModelId,
        acpConfigOptions: { ...baseOpts, [cleanId]: cleanValue },
        ...(maybeEffort !== undefined ? { reasoningEffort: maybeEffort } : {})
      }
    };
  });
  ctx.scheduleWorkspaceSnapshotPersist();
}

export function setDraftReasoningEffort(
  ctx: WorkbenchStoreContext,
  effort: ReasoningEffortLevel
): void {
  const normalized = normalizeReasoningEffort(effort) ?? 'default';
  ctx.setState((prev) => {
    if (!prev.newChatDraft) {
      return prev;
    }
    return {
      ...prev,
      newChatDraft: {
        ...prev.newChatDraft,
        reasoningEffort: normalized
      }
    };
  });
}

export function setDraftPermissionMode(
  ctx: WorkbenchStoreContext,
  mode?: ExecutionPermissionMode
): void {
  const normalized = mode !== undefined ? normalizeExecutionPermissionMode(mode) : undefined;
  ctx.setState((prev) => {
    if (!prev.newChatDraft) {
      return prev;
    }
    return {
      ...prev,
      newChatDraft: {
        ...prev.newChatDraft,
        ...(normalized !== undefined ? { permissionMode: normalized } : { permissionMode: undefined })
      }
    };
  });
}

export function cancelNewChatDraft(ctx: WorkbenchStoreContext): void {
  ctx.setState((prev) => ({
    ...prev,
    newChatDraft: null
  }));
}
