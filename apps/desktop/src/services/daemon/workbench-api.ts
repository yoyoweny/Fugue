import type {
  WorkspaceGitCommitRpcParams,
  WorkspaceGitCommitRpcResult,
  WorkspaceGitDiffRpcParams,
  WorkspaceGitDiffRpcResult,
  WorkspaceGitDiscardRpcParams,
  WorkspaceGitDiscardRpcResult,
  WorkspaceGitGenerateCommitMessageRpcParams,
  WorkspaceGitGenerateCommitMessageRpcResult,
  WorkspaceListTreeRpcParams,
  WorkspaceListTreeRpcResult,
  WorkspaceReadFileRpcParams,
  WorkspaceReadFileRpcResult,
  WorkspaceRevertDiffHunkRpcParams,
  WorkspaceRevertDiffHunkRpcResult,
  WorkspaceRunCommandRpcParams,
  WorkspaceRunCommandRpcResult
} from '@fugue/protocol';
import type { DaemonRpcCaller } from './types';

export function createWorkbenchApi(call: DaemonRpcCaller, defaultRpcTimeoutMs: number) {
  return {
    listWorkspaceTree(
      params: WorkspaceListTreeRpcParams,
      signal?: AbortSignal
    ): Promise<WorkspaceListTreeRpcResult> {
      return call('workspace.listTree', params, signal);
    },

    readWorkspaceFile(
      params: WorkspaceReadFileRpcParams,
      signal?: AbortSignal
    ): Promise<WorkspaceReadFileRpcResult> {
      return call('workspace.readFile', params, signal);
    },

    getWorkspaceGitDiff(
      params: WorkspaceGitDiffRpcParams,
      signal?: AbortSignal
    ): Promise<WorkspaceGitDiffRpcResult> {
      return call('workspace.gitDiff', params, signal);
    },

    runWorkspaceCommand(
      params: WorkspaceRunCommandRpcParams,
      signal?: AbortSignal
    ): Promise<WorkspaceRunCommandRpcResult> {
      const cmdTimeout = Math.max(
        defaultRpcTimeoutMs,
        (params.timeoutMs ?? defaultRpcTimeoutMs) + 5_000
      );
      return call('workspace.runCommand', params, signal, cmdTimeout);
    },

    gitDiscardWorkspace(
      params: WorkspaceGitDiscardRpcParams,
      signal?: AbortSignal
    ): Promise<WorkspaceGitDiscardRpcResult> {
      return call('workspace.gitDiscard', params, signal);
    },

    gitCommitWorkspace(
      params: WorkspaceGitCommitRpcParams,
      signal?: AbortSignal
    ): Promise<WorkspaceGitCommitRpcResult> {
      return call('workspace.gitCommit', params, signal);
    },

    gitGenerateCommitMessage(
      params: WorkspaceGitGenerateCommitMessageRpcParams,
      signal?: AbortSignal
    ): Promise<WorkspaceGitGenerateCommitMessageRpcResult> {
      return call('workspace.gitGenerateCommitMessage', params, signal, 60_000);
    },

    revertWorkspaceDiffHunk(
      params: WorkspaceRevertDiffHunkRpcParams,
      signal?: AbortSignal
    ): Promise<WorkspaceRevertDiffHunkRpcResult> {
      return call('workspace.revertDiffHunk', params, signal);
    }
  };
}

export type DaemonWorkbenchApi = ReturnType<typeof createWorkbenchApi>;
