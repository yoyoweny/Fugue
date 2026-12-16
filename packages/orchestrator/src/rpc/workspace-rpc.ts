import type {
  WorkspaceGitCommitRpcResult,
  WorkspaceGitDiffRpcResult,
  WorkspaceGitDiscardRpcResult,
  WorkspaceGitGenerateCommitMessageRpcResult,
  WorkspaceListTreeRpcResult,
  WorkspaceReadFileRpcResult,
  WorkspaceRunCommandRpcResult
} from '@fugue/protocol';
import type { RpcMethodHandler } from '../gateway.js';
import {
  CrossProjectIsolationError,
  OrchestratorNotFoundError,
  OrchestratorValidationError,
  type LocalWorkspaceOrchestrator
} from '../orchestrator.js';
import {
  commitWorkspaceGitChanges,
  discardWorkspaceGitChanges,
  generateWorkspaceGitCommitMessage,
  inspectWorkspaceGitDiff,
  listWorkspaceTree,
  readWorkspaceFile,
  runWorkspaceTerminalCommand
} from '../workspace-inspector.js';
import {
  readRpcOptionalFiniteNumber,
  readRpcOptionalString,
  readRpcOptionalStringArray,
  readRpcRequiredString
} from './rpc-utils.js';

export interface WorkspaceRpcRegistrationContext {
  registerMethod: (method: string, handler: RpcMethodHandler) => void;
  orchestrator: LocalWorkspaceOrchestrator;
  generateCommitMessageWithLlm?: (
    prompt: string,
    options: { projectId: string; agentId?: string; modelId?: string }
  ) => Promise<{ message: string; modelId: string } | null>;
}

export function registerWorkspaceRpcMethods(ctx: WorkspaceRpcRegistrationContext): void {
  const resolveWorkspaceRootForRpc = (projectId: string, agentId?: string): string => {
    const project = ctx.orchestrator.store.getProject(projectId);
    if (!project) {
      throw new OrchestratorNotFoundError(`Project not found: ${projectId}`);
    }
    if (agentId !== undefined && agentId.trim().length > 0) {
      const trimmedAgentId = agentId.trim();
      const agent = ctx.orchestrator.store.getAgent(trimmedAgentId);
      if (!agent) {
        throw new OrchestratorNotFoundError(`Agent not found: ${trimmedAgentId}`);
      }
      if (agent.projectId !== projectId) {
        throw new CrossProjectIsolationError(
          `Agent "${trimmedAgentId}" belongs to project "${agent.projectId}", not "${projectId}".`
        );
      }
      if (agent.worktreePath && agent.worktreePath.trim().length > 0) {
        return agent.worktreePath;
      }
    }
    return project.workspaceRoot;
  };

  ctx.registerMethod(
    'workspace.listTree',
    async (params): Promise<WorkspaceListTreeRpcResult> => {
      const projectId = readRpcRequiredString(params, 'projectId');
      const agentId = readRpcOptionalString(params, 'agentId');
      const subPath = readRpcOptionalString(params, 'subPath');
      const depth = readRpcOptionalFiniteNumber(params, 'depth');
      const workspaceRoot = resolveWorkspaceRootForRpc(projectId, agentId);
      return listWorkspaceTree(workspaceRoot, {
        ...(subPath !== undefined ? { subPath } : {}),
        ...(depth !== undefined ? { depth } : {})
      });
    }
  );

  ctx.registerMethod(
    'workspace.readFile',
    async (params): Promise<WorkspaceReadFileRpcResult> => {
      const projectId = readRpcRequiredString(params, 'projectId');
      const agentId = readRpcOptionalString(params, 'agentId');
      const filePath = readRpcRequiredString(params, 'path');
      const maxBytes = readRpcOptionalFiniteNumber(params, 'maxBytes');
      const workspaceRoot = resolveWorkspaceRootForRpc(projectId, agentId);
      return readWorkspaceFile(workspaceRoot, filePath, {
        ...(maxBytes !== undefined ? { maxBytes } : {})
      });
    }
  );

  ctx.registerMethod(
    'workspace.gitDiff',
    async (params): Promise<WorkspaceGitDiffRpcResult> => {
      const projectId = readRpcRequiredString(params, 'projectId');
      const agentId = readRpcOptionalString(params, 'agentId');
      const workspaceRoot = resolveWorkspaceRootForRpc(projectId, agentId);
      return inspectWorkspaceGitDiff(workspaceRoot);
    }
  );

  ctx.registerMethod(
    'workspace.gitDiscard',
    async (params): Promise<WorkspaceGitDiscardRpcResult> => {
      const projectId = readRpcRequiredString(params, 'projectId');
      const agentId = readRpcOptionalString(params, 'agentId');
      const paths = readRpcOptionalStringArray(params, 'paths') ?? [];
      const singlePath = readRpcOptionalString(params, 'filePath');
      const combinedPaths =
        singlePath && singlePath.trim().length > 0 ? [...paths, singlePath.trim()] : paths;
      const workspaceRoot = resolveWorkspaceRootForRpc(projectId, agentId);
      try {
        return await discardWorkspaceGitChanges(workspaceRoot, combinedPaths);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        throw new OrchestratorValidationError(msg);
      }
    }
  );

  ctx.registerMethod(
    'workspace.gitCommit',
    async (params): Promise<WorkspaceGitCommitRpcResult> => {
      const projectId = readRpcRequiredString(params, 'projectId');
      const agentId = readRpcOptionalString(params, 'agentId');
      const message = readRpcRequiredString(params, 'message');
      const paths = readRpcOptionalStringArray(params, 'paths');
      const workspaceRoot = resolveWorkspaceRootForRpc(projectId, agentId);
      try {
        return await commitWorkspaceGitChanges(workspaceRoot, {
          message,
          ...(paths !== undefined ? { paths } : {})
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        throw new OrchestratorValidationError(msg);
      }
    }
  );

  ctx.registerMethod(
    'workspace.gitGenerateCommitMessage',
    async (params): Promise<WorkspaceGitGenerateCommitMessageRpcResult> => {
      const projectId = readRpcRequiredString(params, 'projectId');
      const agentId = readRpcOptionalString(params, 'agentId');
      const paths = readRpcOptionalStringArray(params, 'paths');
      const modelId = readRpcOptionalString(params, 'modelId');
      const workspaceRoot = resolveWorkspaceRootForRpc(projectId, agentId);
      return generateWorkspaceGitCommitMessage(workspaceRoot, {
        ...(paths !== undefined ? { paths } : {}),
        ...(modelId !== undefined ? { modelId } : {}),
        ...(ctx.generateCommitMessageWithLlm
          ? {
              llmGenerator: (prompt, requestedModelId) =>
                ctx.generateCommitMessageWithLlm!(prompt, {
                  projectId,
                  ...(agentId !== undefined ? { agentId } : {}),
                  ...(requestedModelId !== undefined ? { modelId: requestedModelId } : {})
                })
            }
          : {})
      });
    }
  );

  ctx.registerMethod(
    'workspace.runCommand',
    async (params): Promise<WorkspaceRunCommandRpcResult> => {
      const projectId = readRpcRequiredString(params, 'projectId');
      const agentId = readRpcOptionalString(params, 'agentId');
      const command = readRpcRequiredString(params, 'command');
      const timeoutMs = readRpcOptionalFiniteNumber(params, 'timeoutMs');
      const workspaceRoot = resolveWorkspaceRootForRpc(projectId, agentId);
      return runWorkspaceTerminalCommand(workspaceRoot, command, {
        ...(timeoutMs !== undefined ? { timeoutMs } : {})
      });
    }
  );
}
