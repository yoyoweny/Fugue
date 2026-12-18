import type {
  AgentDeleteRpcParams,
  AgentDeleteRpcResult,
  AgentForkRpcParams,
  AgentInspectDeleteSafetyRpcParams,
  AgentInspectDeleteSafetyRpcResult,
  AgentInstanceSummary,
  AgentUpdateConfigRpcParams,
  ProjectDeleteRpcParams,
  ProjectDeleteRpcResult,
  ProjectInspectDeleteSafetyRpcParams,
  ProjectInspectDeleteSafetyRpcResult,
  ProjectInspectGitRpcResult,
  ProjectRenameRpcParams,
  ProjectRenameRpcResult,
  ProjectWorkspace,
  WorktreeDeleteAction
} from '@fugue/protocol';
import type {
  CreateAgentRpcParams,
  CreateStandaloneChatRpcParams,
  DaemonRpcCaller
} from './types';

export function createProjectApi(call: DaemonRpcCaller) {
  return {
    listProjects(signal?: AbortSignal): Promise<ProjectWorkspace[]> {
      return call('project.list', undefined, signal);
    },

    registerProject(
      name: string,
      workspaceRoot: string,
      signal?: AbortSignal
    ): Promise<ProjectWorkspace> {
      return call('project.register', { name, workspaceRoot }, signal);
    },

    inspectProjectGit(
      projectId: string,
      signal?: AbortSignal
    ): Promise<ProjectInspectGitRpcResult> {
      return call('project.inspectGit', { projectId }, signal, 10_000);
    },

    renameProject(
      params: ProjectRenameRpcParams,
      signal?: AbortSignal
    ): Promise<ProjectRenameRpcResult> {
      return call('project.rename', params, signal);
    },

    deleteProject(
      params: ProjectDeleteRpcParams,
      signal?: AbortSignal
    ): Promise<ProjectDeleteRpcResult> {
      return call('project.delete', params, signal);
    },

    inspectDeleteProjectSafety(
      projectIdOrParams: string | ProjectInspectDeleteSafetyRpcParams,
      signal?: AbortSignal
    ): Promise<ProjectInspectDeleteSafetyRpcResult> {
      const params: ProjectInspectDeleteSafetyRpcParams =
        typeof projectIdOrParams === 'string'
          ? { projectId: projectIdOrParams }
          : projectIdOrParams;
      return call('project.inspectDeleteSafety', params, signal, 10_000);
    },

    listAgents(projectId: string, signal?: AbortSignal): Promise<AgentInstanceSummary[]> {
      return call('agent.list', { projectId }, signal);
    },

    createAgent(
      params: CreateAgentRpcParams,
      signal?: AbortSignal
    ): Promise<AgentInstanceSummary> {
      return call('agent.create', params, signal);
    },

    async updateAgentConfig(
      params: AgentUpdateConfigRpcParams,
      signal?: AbortSignal
    ): Promise<AgentInstanceSummary> {
      return call('agent.updateConfig', params, signal);
    },

    inspectDeleteAgentSafety(
      agentIdOrParams: string | AgentInspectDeleteSafetyRpcParams,
      signal?: AbortSignal
    ): Promise<AgentInspectDeleteSafetyRpcResult> {
      const params: AgentInspectDeleteSafetyRpcParams =
        typeof agentIdOrParams === 'string' ? { agentId: agentIdOrParams } : agentIdOrParams;
      return call('agent.inspectDeleteSafety', params, signal, 10_000);
    },

    async deleteAgent(
      agentIdOrParams: string | AgentDeleteRpcParams,
      worktreeActionOrSignal?: WorktreeDeleteAction | AbortSignal,
      signal?: AbortSignal
    ): Promise<AgentDeleteRpcResult> {
      let params: AgentDeleteRpcParams;
      let effectiveSignal = signal;
      if (typeof agentIdOrParams === 'string') {
        if (typeof worktreeActionOrSignal === 'string') {
          params = { agentId: agentIdOrParams, worktreeAction: worktreeActionOrSignal };
        } else {
          params = { agentId: agentIdOrParams };
          effectiveSignal = worktreeActionOrSignal;
        }
      } else {
        params = agentIdOrParams;
        if (worktreeActionOrSignal && typeof worktreeActionOrSignal !== 'string') {
          effectiveSignal = worktreeActionOrSignal;
        }
      }
      return call('agent.delete', params, effectiveSignal);
    },

    async forkAgent(
      params: AgentForkRpcParams,
      signal?: AbortSignal
    ): Promise<AgentInstanceSummary> {
      return call('agent.fork', params, signal);
    },

    async createStandaloneChat(
      params?: CreateStandaloneChatRpcParams,
      signal?: AbortSignal
    ): Promise<AgentInstanceSummary> {
      return call('chat.createStandalone', params ?? {}, signal);
    }
  };
}

export type DaemonProjectApi = ReturnType<typeof createProjectApi>;
