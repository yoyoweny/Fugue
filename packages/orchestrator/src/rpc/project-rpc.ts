import type {
  AgentInspectDeleteSafetyRpcResult,
  ProjectDeleteRpcResult,
  ProjectInspectDeleteSafetyRpcResult,
  ProjectInspectGitRpcResult,
  ProjectRenameRpcResult
} from '@fugue/protocol';
import { GENERAL_WORKSPACE_PROJECT_ID, OrchestratorValidationError } from '../orchestrator.js';
import { registerAgentRpcMethods } from './project-agent-rpc.js';
import {
  inspectAgentWorktreeDeleteSafety,
  summarizeWorktreeUnsafety,
  type ProjectRpcRegistrationContext
} from './project-worktree-rpc.js';
import { readRpcOptionalWorktreeDeleteAction, readRpcRequiredString } from './rpc-utils.js';

export { inspectAgentWorktreeDeleteSafety, type ProjectRpcRegistrationContext };

export function registerProjectAndAgentRpcMethods(ctx: ProjectRpcRegistrationContext): void {
  ctx.registerMethod('project.register', async (params) => {
    const name = String(params.name ?? '');
    const workspaceRoot = String(params.workspaceRoot ?? '');
    if (workspaceRoot) ctx.providerVault?.assertOutsideWorkspace(workspaceRoot);
    return ctx.orchestrator.registerProject(name, workspaceRoot);
  });

  ctx.registerMethod('project.list', async () => ctx.orchestrator.listProjects());

  ctx.registerMethod('project.rename', (params): ProjectRenameRpcResult => {
    const projectId = readRpcRequiredString(params, 'projectId');
    const name = readRpcRequiredString(params, 'name');
    return ctx.orchestrator.renameProject(projectId, name);
  });

  ctx.registerMethod(
    'project.inspectDeleteSafety',
    async (params): Promise<ProjectInspectDeleteSafetyRpcResult> => {
      const projectId = readRpcRequiredString(params, 'projectId');
      if (projectId.trim() === GENERAL_WORKSPACE_PROJECT_ID) {
        throw new OrchestratorValidationError('Cannot delete the built-in general workspace.');
      }
      const project = ctx.orchestrator.store.getProject(projectId);
      if (!project) {
        return {
          projectId,
          safeToDelete: true,
          unsafeAgents: []
        };
      }
      const agents = ctx.orchestrator.store.listProjectAgents(project.projectId);
      const unsafeAgents: AgentInspectDeleteSafetyRpcResult[] = [];
      for (const agent of agents) {
        if (!agent.worktreePath) {
          continue;
        }
        const check = await inspectAgentWorktreeDeleteSafety(
          ctx.orchestrator,
          ctx.worktreeManager,
          agent
        );
        if (!check.safeToDelete) {
          unsafeAgents.push(check);
        }
      }
      return {
        projectId,
        safeToDelete: unsafeAgents.length === 0,
        unsafeAgents
      };
    }
  );

  ctx.registerMethod('project.delete', async (params): Promise<ProjectDeleteRpcResult> => {
    const projectId = readRpcRequiredString(params, 'projectId');
    if (projectId.trim() === GENERAL_WORKSPACE_PROJECT_ID) {
      throw new OrchestratorValidationError('Cannot delete the built-in general workspace.');
    }
    const requestedAction = readRpcOptionalWorktreeDeleteAction(params);
    const project = ctx.orchestrator.store.getProject(projectId);
    if (project) {
      const agents = ctx.orchestrator.store.listProjectAgents(project.projectId);
      const safetyByAgent = new Map<string, AgentInspectDeleteSafetyRpcResult>();
      const unsafeAgents: AgentInspectDeleteSafetyRpcResult[] = [];

      if (requestedAction !== 'discard') {
        for (const agent of agents) {
          if (!agent.worktreePath) {
            continue;
          }
          const safety = await inspectAgentWorktreeDeleteSafety(
            ctx.orchestrator,
            ctx.worktreeManager,
            agent
          );
          safetyByAgent.set(agent.agentId, safety);
          if (!safety.safeToDelete) {
            unsafeAgents.push(safety);
          }
        }
      }

      if (requestedAction === 'prompt' && unsafeAgents.length > 0) {
        const payload: ProjectInspectDeleteSafetyRpcResult = {
          projectId,
          safeToDelete: false,
          unsafeAgents
        };
        const summary = unsafeAgents
          .map((item) => `${item.agentId} (${summarizeWorktreeUnsafety(item)})`)
          .join(' | ');
        throw new OrchestratorValidationError(
          `WORKTREE_DIRTY:${JSON.stringify(payload)} — Project "${project.name}" has ${unsafeAgents.length} dirty/unmerged git worktree(s): ${summary}. Pass worktreeAction: "keep" to preserve worktrees on disk or "discard" to permanently remove them.`
        );
      }

      for (const agent of agents) {
        await ctx.sessionHost?.cleanupAgentSession?.(agent.agentId);
        if (!agent.worktreePath) {
          continue;
        }
        if (requestedAction === 'keep') {
          continue;
        }
        if (requestedAction === 'discard') {
          try {
            await ctx.worktreeManager.removeWorktree({
              workspaceRoot: project.workspaceRoot,
              worktreePath: agent.worktreePath,
              ...(agent.worktreeBranch ? { branchName: agent.worktreeBranch } : {}),
              force: true,
              deleteBranch: true
            });
          } catch {
            // Best-effort cleanup when discarding already-removed worktrees.
          }
          continue;
        }

        const safety = safetyByAgent.get(agent.agentId);
        if (safety?.safeToDelete) {
          try {
            await ctx.worktreeManager.removeWorktree({
              workspaceRoot: project.workspaceRoot,
              worktreePath: agent.worktreePath,
              ...(agent.worktreeBranch ? { branchName: agent.worktreeBranch } : {}),
              force: false,
              deleteBranch: true
            });
          } catch {
            // Leave worktree untouched on disk if non-forced removal fails.
          }
        }
      }
    }
    const deleted = ctx.orchestrator.deleteProject(projectId);
    return { ok: deleted, projectId };
  });

  ctx.registerMethod(
    'project.inspectGit',
    async (params): Promise<ProjectInspectGitRpcResult> => {
      const projectId = readRpcRequiredString(params, 'projectId');
      return ctx.orchestrator.inspectProjectGit(projectId);
    }
  );

  registerAgentRpcMethods(ctx);
}
