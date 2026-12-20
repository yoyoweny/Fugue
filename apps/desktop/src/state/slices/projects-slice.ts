import type { ProjectInspectGitRpcResult, ProjectWorkspace } from '@fugue/protocol';
import {
  extractFolderBasename,
  normalizeWorkspacePath,
  sortInspectorTurnsDesc
} from '../helpers/interaction-and-utils';
import { ownRecordGet, withOwnRecordValue } from '../helpers/preferences-storage';
import type { WorkbenchStoreContext } from './context';
import { GENERAL_PROJECT_ID } from './types';

export { deleteProject, inspectDeleteProjectSafety } from './projects-delete';
export {
  clearPendingDiffRefresh,
  dismissDiffUndoToast,
  gitCommitWorkspace,
  gitDiscardWorkspace,
  gitGenerateCommitMessage,
  loadWorkspaceTree,
  readWorkspaceFile,
  refreshWorkspaceDiff,
  revertDiffHunk,
  runWorkspaceCommand,
  undoLastDiffRevert
} from './projects-workspace-ops';

export function selectProject(ctx: WorkbenchStoreContext, projectId: string): void {
  const state = ctx.getState();
  const projectAgents = state.agents.filter((a) => a.projectId === projectId);
  const nextAgentId = projectAgents[0]?.agentId ?? '';

  if (projectAgents.length === 0 && ctx.hasAnyActiveModel()) {
    ctx.startNewChatDraft(projectId);
  } else {
    const latestTurn = sortInspectorTurnsDesc(
      state.inspectorTurns.filter((t) => t.projectId === projectId && t.agentId === nextAgentId)
    )[0];

    ctx.setState((prev) => ({
      ...prev,
      activeProjectId: projectId,
      activeAgentId: nextAgentId,
      newChatDraft: null,
      ...(nextAgentId ? {} : { inspectorOpen: false }),
      selectedInspectorTurnId: latestTurn?.id
    }));
    if (nextAgentId) {
      void ctx.refreshWorkspaceDiff(nextAgentId);
    }
  }

  const client = ctx.getClient();
  if (client && ctx.getState().connectionMode === 'live') {
    void (async () => {
      await ctx.refreshLiveProject(projectId);
      if (ctx.isDisposed() || ctx.getClient() !== client) {
        return;
      }
      const afterRefresh = ctx.getState();
      const targetAgentId =
        afterRefresh.activeProjectId === projectId ? afterRefresh.activeAgentId : nextAgentId;
      if (targetAgentId) {
        await ctx.hydrateAgentHistory(projectId, targetAgentId);
        if (ctx.isDisposed() || ctx.getClient() !== client) {
          return;
        }
      }
      const latest = ctx.getState();
      const currentAgent = latest.agents.find((a) => a.agentId === latest.activeAgentId);
      const desiredProjectId =
        currentAgent?.projectId ?? (latest.activeProjectId || GENERAL_PROJECT_ID);
      if (desiredProjectId === projectId) {
        ctx.connectProjectStream(projectId);
      }
    })();
  }
}

export function openProjectSettings(ctx: WorkbenchStoreContext, projectId: string | null): void {
  ctx.setState((prev) => ({ ...prev, projectSettingsProjectId: projectId }));
  if (
    projectId &&
    projectId !== GENERAL_PROJECT_ID &&
    ctx.getClient() &&
    ctx.getState().connectionMode === 'live'
  ) {
    void ctx.refreshProjectKnowledge(projectId);
  }
}

export async function registerProject(
  ctx: WorkbenchStoreContext,
  name: string,
  workspaceRoot: string
): Promise<ProjectWorkspace> {
  const cleanName = name.trim();
  const cleanRoot = workspaceRoot.trim();
  if (!cleanName || !cleanRoot) {
    throw new Error('Project name and workspace folder path are required.');
  }

  const state = ctx.getState();
  const client = ctx.getClient();
  let created: ProjectWorkspace;
  if (state.connectionMode === 'live' && client) {
    created = await client.registerProject(cleanName, cleanRoot);
    if (ctx.isDisposed() || ctx.getClient() !== client) {
      return created;
    }
  } else {
    created = {
      projectId: `proj-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      name: cleanName,
      workspaceRoot: cleanRoot,
      createdAt: Date.now()
    };
  }

  const existingProjectAgent = ctx
    .getState()
    .agents.find((a) => a.projectId === created.projectId);
  ctx.setState((prev) => ({
    ...prev,
    projects: [...prev.projects.filter((p) => p.projectId !== created.projectId), created],
    activeProjectId: created.projectId,
    activeAgentId: existingProjectAgent?.agentId ?? '',
    selectedInspectorTurnId: undefined,
    statusBanner: `Registered workspace "${created.name}" (${created.workspaceRoot}).`
  }));

  if (!existingProjectAgent && ctx.hasAnyActiveModel()) {
    ctx.startNewChatDraft(created.projectId);
  }

  if (ctx.getState().connectionMode === 'live' && ctx.getClient()) {
    const activeClient = ctx.getClient();
    await ctx.refreshLiveProject(created.projectId);
    if (ctx.isDisposed() || ctx.getClient() !== activeClient) {
      return created;
    }
    ctx.connectProjectStream(created.projectId);
  }

  return created;
}

export async function addProjectWorkspace(
  ctx: WorkbenchStoreContext,
  workspaceRoot: string,
  name?: string,
  options?: { bindToDraft?: boolean }
): Promise<ProjectWorkspace | undefined> {
  const trimmedRoot = workspaceRoot.trim();
  if (!trimmedRoot) {
    return undefined;
  }

  const normalizedTarget = normalizeWorkspacePath(trimmedRoot);
  const existing = ctx
    .getState()
    .projects.find((project) => normalizeWorkspacePath(project.workspaceRoot) === normalizedTarget);
  if (existing) {
    if (options?.bindToDraft) {
      ctx.setDraftProject(existing.projectId);
    } else {
      selectProject(ctx, existing.projectId);
    }
    return existing;
  }

  const derivedName = name?.trim() || extractFolderBasename(trimmedRoot);
  const previousDraft = options?.bindToDraft ? ctx.getState().newChatDraft : null;
  const client = ctx.getClient();
  const wasLive = ctx.getState().connectionMode === 'live' && Boolean(client);
  const registered = await registerProject(ctx, derivedName, trimmedRoot);
  if (ctx.isDisposed() || (wasLive && ctx.getClient() !== client)) {
    return registered;
  }
  if (options?.bindToDraft && previousDraft) {
    ctx.setState((prev) => ({
      ...prev,
      activeAgentId: '',
      newChatDraft: {
        ...previousDraft,
        projectId: registered.projectId
      }
    }));
    ctx.setDraftProject(registered.projectId);
  }
  return registered;
}

export async function renameProject(
  ctx: WorkbenchStoreContext,
  projectId: string,
  name: string
): Promise<ProjectWorkspace | undefined> {
  const cleanProjectId = projectId.trim();
  const cleanName = name.trim();
  if (!cleanProjectId || !cleanName) {
    throw new Error('Project ID and name are required.');
  }
  const state = ctx.getState();
  const existing = state.projects.find((p) => p.projectId === cleanProjectId);
  if (!existing) {
    return undefined;
  }

  const client = ctx.getClient();
  let updated: ProjectWorkspace;
  if (state.connectionMode === 'live' && client) {
    updated = await client.renameProject({ projectId: cleanProjectId, name: cleanName });
    if (ctx.isDisposed() || ctx.getClient() !== client) {
      return updated;
    }
  } else {
    updated = { ...existing, name: cleanName };
  }

  ctx.setState((prev) => ({
    ...prev,
    projects: prev.projects.map((p) => (p.projectId === cleanProjectId ? updated : p)),
    statusBanner: `Renamed project to "${updated.name}".`
  }));
  return updated;
}

export async function openProjectWithDefaultAgent(
  ctx: WorkbenchStoreContext,
  workspaceRoot: string,
  name?: string
): Promise<void> {
  if (ctx.isDisposed()) {
    return;
  }
  const trimmedRoot = workspaceRoot.trim();
  if (!trimmedRoot) {
    throw new Error('Workspace folder path is required.');
  }

  const normalizedTarget = normalizeWorkspacePath(trimmedRoot);
  const existingProject = ctx
    .getState()
    .projects.find((project) => normalizeWorkspacePath(project.workspaceRoot) === normalizedTarget);
  const client = ctx.getClient();
  const wasLive = ctx.getState().connectionMode === 'live' && Boolean(client);

  let projectId: string;
  if (existingProject) {
    projectId = existingProject.projectId;
    selectProject(ctx, projectId);
    if (client && ctx.getState().connectionMode === 'live') {
      await ctx.refreshLiveProject(projectId);
    }
  } else {
    const derivedName = name?.trim() || extractFolderBasename(trimmedRoot);
    const registered = await registerProject(ctx, derivedName, trimmedRoot);
    projectId = registered.projectId;
  }
  if (ctx.isDisposed() || (wasLive && ctx.getClient() !== client)) {
    return;
  }

  const projectAgents = ctx.getState().agents.filter((agent) => agent.projectId === projectId);
  if (projectAgents.length === 0) {
    await ctx.createNewChat(projectId);
    if (ctx.isDisposed() || (wasLive && ctx.getClient() !== client)) {
      return;
    }
  }

  ctx.setState((prev) => ({
    ...prev,
    activeMainView: 'chat',
    activeTab: 'chat'
  }));
}

export async function inspectProjectGit(
  ctx: WorkbenchStoreContext,
  projectId: string,
  force = false
): Promise<ProjectInspectGitRpcResult | undefined> {
  if (ctx.isDisposed()) {
    return undefined;
  }
  const cleanProjectId = projectId.trim();
  if (!cleanProjectId || cleanProjectId === GENERAL_PROJECT_ID) {
    return undefined;
  }
  const initialState = ctx.getState();
  const cachedProjectGit = ownRecordGet(initialState.projectGitById, cleanProjectId);
  if (!force && cachedProjectGit) {
    return cachedProjectGit;
  }

  ctx.setState((prev) => ({
    ...prev,
    projectGitLoadingById: withOwnRecordValue(prev.projectGitLoadingById, cleanProjectId, true)
  }));

  const state = ctx.getState();
  const client = ctx.getClient();
  const isLiveRpc = state.connectionMode === 'live' && Boolean(client);
  let result: ProjectInspectGitRpcResult;
  try {
    if (isLiveRpc && client) {
      result = await client.inspectProjectGit(cleanProjectId);
    } else {
      const project = state.projects.find((p) => p.projectId === cleanProjectId);
      const rootLower = (project?.workspaceRoot ?? '').toLowerCase();
      if (cleanProjectId === 'proj-checkout-core') {
        result = {
          projectId: cleanProjectId,
          isGitRepo: true,
          currentBranch: 'main',
          branches: ['main', 'feat/checkout-v3', 'fix/idempotency-ttl'],
          hasChanges: true
        };
      } else if (cleanProjectId === 'proj-telemetry-sdk') {
        result = {
          projectId: cleanProjectId,
          isGitRepo: true,
          currentBranch: 'main',
          branches: ['main', 'perf/ring-buffer'],
          hasChanges: false
        };
      } else if (
        rootLower.includes('notes') ||
        rootLower.includes('plain') ||
        rootLower.includes('docs-only')
      ) {
        result = {
          projectId: cleanProjectId,
          isGitRepo: false,
          branches: []
        };
      } else {
        result = {
          projectId: cleanProjectId,
          isGitRepo: true,
          currentBranch: 'main',
          branches: ['main'],
          hasChanges: false
        };
      }
    }
  } catch {
    result = {
      projectId: cleanProjectId,
      isGitRepo: false,
      branches: []
    };
  }

  if (ctx.isDisposed() || (isLiveRpc && ctx.getClient() !== client)) {
    return result;
  }

  ctx.setState((prev) => {
    const nextLoading = { ...prev.projectGitLoadingById };
    delete nextLoading[cleanProjectId];

    let nextDraft = prev.newChatDraft;
    if (nextDraft && nextDraft.projectId === cleanProjectId) {
      if (result.isGitRepo) {
        const validBranch =
          nextDraft.baseBranch && result.branches.includes(nextDraft.baseBranch)
            ? nextDraft.baseBranch
            : (result.currentBranch ?? result.branches[0] ?? null);
        nextDraft = { ...nextDraft, baseBranch: validBranch };
      } else {
        nextDraft = { ...nextDraft, baseBranch: null, isolationMode: 'shared_tree' };
      }
    }

    return {
      ...prev,
      projectGitById: {
        ...prev.projectGitById,
        [cleanProjectId]: result
      },
      projectGitLoadingById: nextLoading,
      newChatDraft: nextDraft
    };
  });

  return result;
}
