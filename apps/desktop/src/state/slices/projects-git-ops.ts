import type {
  WorkspaceGitCommitRpcResult,
  WorkspaceGitDiscardRpcResult,
  WorkspaceGitGenerateCommitMessageRpcResult,
  WorkspaceRevertDiffHunkRpcParams,
  WorkspaceRevertDiffHunkRpcResult
} from '@fugue/protocol';
import { trackDiffHunkAction } from '../../services/desktop-diagnostics';
import { generateClientId } from '../helpers/interaction-and-utils';
import type { WorkbenchStoreContext } from './context';
import {
  DIFF_UNDO_TOAST_DURATION_MS,
  GENERAL_PROJECT_ID,
  type RevertDiffHunkInput
} from './types';

export async function gitDiscardWorkspace(
  ctx: WorkbenchStoreContext,
  agentId: string,
  paths?: string[],
  filePath?: string
): Promise<WorkspaceGitDiscardRpcResult | null> {
  const cleanAgentId = agentId.trim();
  const state = ctx.getState();
  const agent = state.agents.find((a) => a.agentId === cleanAgentId);
  if (!agent || agent.projectId === GENERAL_PROJECT_ID) {
    return null;
  }
  const client = ctx.getClient();
  if (state.connectionMode === 'live' && client) {
    const res = await client.gitDiscardWorkspace({
      projectId: agent.projectId,
      agentId: cleanAgentId,
      ...(paths && paths.length > 0 ? { paths } : {}),
      ...(filePath ? { filePath } : {})
    });
    if (ctx.isDisposed() || ctx.getClient() !== client) {
      return res;
    }
    await ctx.refreshWorkspaceDiff(cleanAgentId, { immediate: true });
    return res;
  }
  const discarded = filePath ? [filePath] : (paths ?? []);
  return { ok: true, discardedPaths: discarded };
}

export async function gitCommitWorkspace(
  ctx: WorkbenchStoreContext,
  agentId: string,
  message: string,
  paths?: string[]
): Promise<WorkspaceGitCommitRpcResult | null> {
  const cleanAgentId = agentId.trim();
  const cleanMessage = message.trim();
  const state = ctx.getState();
  const agent = state.agents.find((a) => a.agentId === cleanAgentId);
  if (!agent || agent.projectId === GENERAL_PROJECT_ID || !cleanMessage) {
    return null;
  }
  const client = ctx.getClient();
  if (state.connectionMode === 'live' && client) {
    const res = await client.gitCommitWorkspace({
      projectId: agent.projectId,
      agentId: cleanAgentId,
      message: cleanMessage,
      ...(paths && paths.length > 0 ? { paths } : {})
    });
    if (ctx.isDisposed() || ctx.getClient() !== client) {
      return res;
    }
    await ctx.refreshWorkspaceDiff(cleanAgentId, { immediate: true });
    return res;
  }
  return { ok: true, commitHash: 'demo000', summary: cleanMessage };
}

export async function gitGenerateCommitMessage(
  ctx: WorkbenchStoreContext,
  agentId: string,
  paths?: string[]
): Promise<WorkspaceGitGenerateCommitMessageRpcResult | null> {
  const cleanAgentId = agentId.trim();
  const state = ctx.getState();
  const agent = state.agents.find((a) => a.agentId === cleanAgentId);
  if (!agent || agent.projectId === GENERAL_PROJECT_ID) {
    return null;
  }
  const client = ctx.getClient();
  if (state.connectionMode === 'live' && client) {
    return client.gitGenerateCommitMessage({
      projectId: agent.projectId,
      agentId: cleanAgentId,
      ...(paths && paths.length > 0 ? { paths } : {})
    });
  }
  return {
    message: 'chore: update workspace changes',
    source: 'heuristic'
  };
}

function callRevertDiffHunk(
  client: NonNullable<ReturnType<WorkbenchStoreContext['getClient']>>,
  rpcParams: WorkspaceRevertDiffHunkRpcParams
): Promise<WorkspaceRevertDiffHunkRpcResult> {
  if (typeof client.revertWorkspaceDiffHunk === 'function') {
    return client.revertWorkspaceDiffHunk(rpcParams);
  }
  return client.call<WorkspaceRevertDiffHunkRpcResult, WorkspaceRevertDiffHunkRpcParams>(
    'workspace.revertDiffHunk',
    rpcParams
  );
}

function clearDiffUndoTimer(ctx: WorkbenchStoreContext): void {
  const timer = ctx.getDiffUndoTimer();
  if (timer !== undefined) {
    clearTimeout(timer);
    ctx.setDiffUndoTimer(undefined);
  }
}

export function dismissDiffUndoToast(ctx: WorkbenchStoreContext): void {
  clearDiffUndoTimer(ctx);
  if (ctx.getState().diffUndoToast === null) {
    return;
  }
  ctx.setState((prev) => ({
    ...prev,
    diffUndoToast: null
  }));
}

export async function revertDiffHunk(
  ctx: WorkbenchStoreContext,
  input: RevertDiffHunkInput
): Promise<WorkspaceRevertDiffHunkRpcResult> {
  if (ctx.isDisposed()) {
    return {
      ok: false,
      filePath: input.filePath.trim(),
      error: 'Workbench store is disposed.'
    };
  }
  const state = ctx.getState();
  const cleanFilePath = input.filePath.trim();
  const resolvedAgentId = input.agentId?.trim() || state.activeAgentId || undefined;
  const agent = resolvedAgentId
    ? state.agents.find((a) => a.agentId === resolvedAgentId)
    : undefined;
  const resolvedProjectId =
    input.projectId?.trim() ||
    (agent && agent.projectId !== GENERAL_PROJECT_ID ? agent.projectId : undefined) ||
    state.activeProjectId;

  if (!cleanFilePath || !resolvedProjectId || resolvedProjectId === GENERAL_PROJECT_ID) {
    return {
      ok: false,
      filePath: cleanFilePath,
      error: 'A project workspace and filePath are required to revert a diff hunk.'
    };
  }

  const rpcParams: WorkspaceRevertDiffHunkRpcParams = {
    projectId: resolvedProjectId,
    ...(resolvedAgentId ? { agentId: resolvedAgentId } : {}),
    filePath: cleanFilePath,
    hunk: input.hunk
  };

  const client = ctx.getClient();
  let result: WorkspaceRevertDiffHunkRpcResult;
  if (state.connectionMode === 'live' && client) {
    result = await callRevertDiffHunk(client, rpcParams);
    if (ctx.isDisposed() || ctx.getClient() !== client) {
      return result;
    }
  } else {
    result = {
      ok: true,
      filePath: cleanFilePath,
      undoToken: generateClientId('undo'),
      undoText: input.hunk.lines.join('\n')
    };
  }

  if (result.ok && !ctx.isDisposed()) {
    trackDiffHunkAction('revert');
    clearDiffUndoTimer(ctx);
    const createdAt = Date.now();
    const expiresAt = createdAt + DIFF_UNDO_TOAST_DURATION_MS;
    const toastFilePath = result.filePath || cleanFilePath;
    ctx.setState((prev) => ({
      ...prev,
      diffUndoToast: {
        projectId: resolvedProjectId,
        ...(resolvedAgentId ? { agentId: resolvedAgentId } : {}),
        filePath: toastFilePath,
        ...(result.undoToken ? { undoToken: result.undoToken } : {}),
        ...(result.undoText !== undefined ? { undoText: result.undoText } : {}),
        createdAt,
        expiresAt
      }
    }));
    const timer = setTimeout(() => {
      ctx.setDiffUndoTimer(undefined);
      if (ctx.isDisposed()) {
        return;
      }
      ctx.setState((prev) =>
        prev.diffUndoToast?.createdAt === createdAt
          ? { ...prev, diffUndoToast: null }
          : prev
      );
    }, DIFF_UNDO_TOAST_DURATION_MS);
    (timer as { unref?: () => void }).unref?.();
    ctx.setDiffUndoTimer(timer);

    if (resolvedAgentId) {
      await ctx.refreshWorkspaceDiff(resolvedAgentId, { immediate: true }).catch(() => null);
    }
  }

  return result;
}

export async function undoLastDiffRevert(
  ctx: WorkbenchStoreContext
): Promise<WorkspaceRevertDiffHunkRpcResult | null> {
  const toast = ctx.getState().diffUndoToast;
  if (!toast) {
    return null;
  }
  clearDiffUndoTimer(ctx);

  const rpcParams: WorkspaceRevertDiffHunkRpcParams = {
    projectId: toast.projectId,
    ...(toast.agentId ? { agentId: toast.agentId } : {}),
    filePath: toast.filePath,
    ...(toast.undoToken ? { undoToken: toast.undoToken } : {}),
    ...(toast.undoText !== undefined ? { restoreText: toast.undoText } : {})
  };

  const state = ctx.getState();
  const client = ctx.getClient();
  let result: WorkspaceRevertDiffHunkRpcResult;
  if (state.connectionMode === 'live' && client) {
    result = await callRevertDiffHunk(client, rpcParams);
    if (ctx.isDisposed() || ctx.getClient() !== client) {
      return result;
    }
  } else {
    result = {
      ok: true,
      filePath: toast.filePath
    };
  }

  if (result.ok && !ctx.isDisposed()) {
    ctx.setState((prev) => ({
      ...prev,
      diffUndoToast: null
    }));
    if (toast.agentId) {
      await ctx.refreshWorkspaceDiff(toast.agentId, { immediate: true }).catch(() => null);
    }
  }

  return result;
}
