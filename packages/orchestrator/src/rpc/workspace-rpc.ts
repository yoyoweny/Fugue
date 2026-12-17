import type {
  WorkspaceGitCommitRpcResult,
  WorkspaceGitDiffRpcResult,
  WorkspaceGitDiscardRpcResult,
  WorkspaceGitGenerateCommitMessageRpcResult,
  WorkspaceListTreeRpcResult,
  WorkspaceReadFileRpcResult,
  WorkspaceRevertDiffHunkInput,
  WorkspaceRevertDiffHunkRpcResult,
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
  revertWorkspaceDiffHunk,
  runWorkspaceTerminalCommand
} from '../workspace-inspector.js';
import {
  isRecord,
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
    'workspace.revertDiffHunk',
    async (params): Promise<WorkspaceRevertDiffHunkRpcResult> => {
      const projectId = readRpcRequiredString(params, 'projectId');
      const agentId = readRpcOptionalString(params, 'agentId');
      const filePath = readRpcRequiredString(params, 'filePath');
      const undoToken = readRpcOptionalString(params, 'undoToken');
      const restoreText = readRpcOptionalString(params, 'restoreText');

      let hunk: WorkspaceRevertDiffHunkInput | undefined;
      if (params.hunk !== undefined && params.hunk !== null) {
        if (!isRecord(params.hunk)) {
          throw new OrchestratorValidationError('RPC parameter "hunk" must be an object.');
        }
        const rawHunk = params.hunk;
        const oldStart = rawHunk.oldStart;
        const oldCount = rawHunk.oldCount;
        const newStart = rawHunk.newStart;
        const newCount = rawHunk.newCount;
        const rawLines = rawHunk.lines;
        const header = rawHunk.header;

        if (
          typeof oldStart !== 'number' ||
          !Number.isFinite(oldStart) ||
          typeof oldCount !== 'number' ||
          !Number.isFinite(oldCount) ||
          typeof newStart !== 'number' ||
          !Number.isFinite(newStart) ||
          typeof newCount !== 'number' ||
          !Number.isFinite(newCount)
        ) {
          throw new OrchestratorValidationError(
            'RPC parameter "hunk" requires finite numeric oldStart, oldCount, newStart, and newCount.'
          );
        }
        if (
          !Array.isArray(rawLines) ||
          !rawLines.every((line): line is string => typeof line === 'string')
        ) {
          throw new OrchestratorValidationError(
            'RPC parameter "hunk.lines" must be an array of strings.'
          );
        }
        if (header !== undefined && header !== null && typeof header !== 'string') {
          throw new OrchestratorValidationError(
            'RPC parameter "hunk.header" must be a string when provided.'
          );
        }

        hunk = {
          ...(typeof header === 'string' ? { header } : {}),
          oldStart,
          oldCount,
          newStart,
          newCount,
          lines: rawLines
        };
      }

      const hasUndoToken = undoToken !== undefined && undoToken.trim().length > 0;
      if (!hunk && !hasUndoToken && restoreText === undefined) {
        throw new OrchestratorValidationError(
          'workspace.revertDiffHunk requires at least one of "hunk", "undoToken", or "restoreText".'
        );
      }

      const workspaceRoot = resolveWorkspaceRootForRpc(projectId, agentId);
      try {
        return await revertWorkspaceDiffHunk(workspaceRoot, {
          filePath,
          ...(hunk !== undefined ? { hunk } : {}),
          ...(undoToken !== undefined ? { undoToken } : {}),
          ...(restoreText !== undefined ? { restoreText } : {})
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        throw new OrchestratorValidationError(msg);
      }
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
