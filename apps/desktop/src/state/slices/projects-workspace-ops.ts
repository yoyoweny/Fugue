import type {
  WorkspaceGitDiffRpcResult,
  WorkspaceReadFileRpcResult,
  WorkspaceRunCommandRpcResult,
  WorkspaceTreeEntry
} from '@fugue/protocol';
import type { WorkbenchStoreContext } from './context';
import { GENERAL_PROJECT_ID } from './types';

export {
  dismissDiffUndoToast,
  gitCommitWorkspace,
  gitDiscardWorkspace,
  gitGenerateCommitMessage,
  revertDiffHunk,
  undoLastDiffRevert
} from './projects-git-ops';

export function clearPendingDiffRefresh(ctx: WorkbenchStoreContext, agentId?: string): void {
  if (agentId !== undefined) {
    const pending = ctx.pendingDiffRefreshByAgent.get(agentId);
    if (!pending) {
      return;
    }
    clearTimeout(pending.timer);
    ctx.pendingDiffRefreshByAgent.delete(agentId);
    for (const resolve of pending.resolvers) {
      resolve(null);
    }
    return;
  }

  for (const pending of ctx.pendingDiffRefreshByAgent.values()) {
    clearTimeout(pending.timer);
    for (const resolve of pending.resolvers) {
      resolve(null);
    }
  }
  ctx.pendingDiffRefreshByAgent.clear();
}

async function executeRefreshWorkspaceDiff(
  ctx: WorkbenchStoreContext,
  agentId: string
): Promise<WorkspaceGitDiffRpcResult | null> {
  if (ctx.isDisposed()) {
    return null;
  }
  const state = ctx.getState();
  const agent = state.agents.find((a) => a.agentId === agentId);
  if (!agent || agent.projectId === GENERAL_PROJECT_ID) {
    return null;
  }

  const client = ctx.getClient();
  if (state.connectionMode === 'live' && client) {
    try {
      const result = await client.getWorkspaceGitDiff({
        projectId: agent.projectId,
        agentId: agent.agentId
      });
      if (
        ctx.isDisposed() ||
        ctx.getClient() !== client ||
        !ctx.getState().agents.some((a) => a.agentId === agentId)
      ) {
        return null;
      }
      ctx.setState((prev) => ({
        ...prev,
        workspaceGitDiffByAgent: {
          ...prev.workspaceGitDiffByAgent,
          [agentId]: result
        }
      }));
      return result;
    } catch {
      return null;
    }
  }

  const demoFiles = state.diffs
    .filter((d) => d.projectId === agent.projectId)
    .map((d) => ({
      path: d.filePath,
      status: 'modified' as const,
      staged: false,
      additions: d.additions,
      deletions: d.deletions,
      diff: d.diffPreview
    }));
  const demoResult: WorkspaceGitDiffRpcResult = {
    isGitRepo: true,
    branch: agent.worktreeBranch ?? 'main',
    files: demoFiles
  };
  ctx.setState((prev) => ({
    ...prev,
    workspaceGitDiffByAgent: {
      ...prev.workspaceGitDiffByAgent,
      [agentId]: demoResult
    }
  }));
  return demoResult;
}

function flushPendingDiffRefresh(ctx: WorkbenchStoreContext, agentId: string): void {
  const pending = ctx.pendingDiffRefreshByAgent.get(agentId);
  if (!pending) {
    return;
  }
  ctx.pendingDiffRefreshByAgent.delete(agentId);

  if (ctx.isDisposed()) {
    for (const resolve of pending.resolvers) {
      resolve(null);
    }
    return;
  }

  void executeRefreshWorkspaceDiff(ctx, agentId).then((result) => {
    for (const resolve of pending.resolvers) {
      resolve(result);
    }
  });
}

export async function refreshWorkspaceDiff(
  ctx: WorkbenchStoreContext,
  agentId: string,
  options?: { immediate?: boolean }
): Promise<WorkspaceGitDiffRpcResult | null> {
  if (ctx.isDisposed()) {
    return null;
  }
  const agent = ctx.getState().agents.find((a) => a.agentId === agentId);
  if (!agent || agent.projectId === GENERAL_PROJECT_ID) {
    clearPendingDiffRefresh(ctx, agentId);
    return null;
  }

  if (options?.immediate || ctx.workspaceDiffDebounceMs <= 0) {
    const pending = ctx.pendingDiffRefreshByAgent.get(agentId);
    if (pending) {
      clearTimeout(pending.timer);
      ctx.pendingDiffRefreshByAgent.delete(agentId);
    }
    const result = await executeRefreshWorkspaceDiff(ctx, agentId);
    if (pending) {
      for (const resolve of pending.resolvers) {
        resolve(result);
      }
    }
    return result;
  }

  return new Promise<WorkspaceGitDiffRpcResult | null>((resolve) => {
    const existing = ctx.pendingDiffRefreshByAgent.get(agentId);
    if (existing) {
      clearTimeout(existing.timer);
      existing.resolvers.push(resolve);
      existing.timer = setTimeout(() => {
        flushPendingDiffRefresh(ctx, agentId);
      }, ctx.workspaceDiffDebounceMs);
      return;
    }

    const timer = setTimeout(() => {
      flushPendingDiffRefresh(ctx, agentId);
    }, ctx.workspaceDiffDebounceMs);
    ctx.pendingDiffRefreshByAgent.set(agentId, {
      timer,
      resolvers: [resolve]
    });
  });
}

export async function loadWorkspaceTree(
  ctx: WorkbenchStoreContext,
  agentId: string,
  subPath?: string,
  depth?: number
): Promise<WorkspaceTreeEntry[]> {
  const state = ctx.getState();
  const agent = state.agents.find((a) => a.agentId === agentId);
  if (!agent || agent.projectId === GENERAL_PROJECT_ID) {
    return [];
  }

  const cleanSubPath = subPath?.trim();
  const isRootQuery = !cleanSubPath || cleanSubPath === '.';
  const client = ctx.getClient();

  if (state.connectionMode === 'live' && client) {
    const result = await client.listWorkspaceTree({
      projectId: agent.projectId,
      agentId: agent.agentId,
      ...(cleanSubPath ? { subPath: cleanSubPath } : {}),
      ...(depth !== undefined ? { depth } : {})
    });
    if (ctx.isDisposed() || ctx.getClient() !== client) {
      return result.entries;
    }
    if (isRootQuery) {
      ctx.setState((prev) => ({
        ...prev,
        workspaceTreeByAgent: {
          ...prev.workspaceTreeByAgent,
          [agentId]: result.entries
        }
      }));
    }
    return result.entries;
  }

  const demoEntries: WorkspaceTreeEntry[] = [
    {
      name: 'src',
      path: 'src',
      type: 'directory',
      children: [
        { name: 'index.ts', path: 'src/index.ts', type: 'file', size: 1_240 },
        { name: 'runtime.ts', path: 'src/runtime.ts', type: 'file', size: 3_480 }
      ]
    },
    { name: 'README.md', path: 'README.md', type: 'file', size: 860 },
    { name: 'package.json', path: 'package.json', type: 'file', size: 520 }
  ];
  if (isRootQuery) {
    ctx.setState((prev) => ({
      ...prev,
      workspaceTreeByAgent: {
        ...prev.workspaceTreeByAgent,
        [agentId]: demoEntries
      }
    }));
  }
  return demoEntries;
}

export async function readWorkspaceFile(
  ctx: WorkbenchStoreContext,
  agentId: string,
  filePath: string,
  maxBytes?: number
): Promise<WorkspaceReadFileRpcResult> {
  const state = ctx.getState();
  const agent = state.agents.find((a) => a.agentId === agentId);
  if (!agent || agent.projectId === GENERAL_PROJECT_ID) {
    throw new Error('Workspace files are only available for project agents.');
  }

  const client = ctx.getClient();
  if (state.connectionMode === 'live' && client) {
    return client.readWorkspaceFile({
      projectId: agent.projectId,
      agentId: agent.agentId,
      path: filePath,
      ...(maxBytes !== undefined ? { maxBytes } : {})
    });
  }

  const previewContent = `// Preview for ${filePath}\nexport const project = '${agent.projectId}';\n`;
  return {
    path: filePath,
    content: previewContent,
    lineCount: 2,
    truncated: false,
    binary: false
  };
}

export async function runWorkspaceCommand(
  ctx: WorkbenchStoreContext,
  agentId: string,
  command: string,
  timeoutMs?: number
): Promise<WorkspaceRunCommandRpcResult> {
  const state = ctx.getState();
  const agent = state.agents.find((a) => a.agentId === agentId);
  if (!agent || agent.projectId === GENERAL_PROJECT_ID) {
    throw new Error('Workspace terminal is only available for project agents.');
  }

  const client = ctx.getClient();
  if (state.connectionMode === 'live' && client) {
    const result = await client.runWorkspaceCommand({
      projectId: agent.projectId,
      agentId: agent.agentId,
      command,
      ...(timeoutMs !== undefined ? { timeoutMs } : {})
    });
    if (ctx.isDisposed() || ctx.getClient() !== client) {
      return result;
    }
    void ctx.refreshWorkspaceDiff(agentId);
    return result;
  }

  const project = state.projects.find((p) => p.projectId === agent.projectId);
  return {
    cwd: agent.worktreePath ?? project?.workspaceRoot ?? '/workspace/preview',
    exitCode: 0,
    stdout: `[Preview] $ ${command}\nCommand executed in local preview sandbox.\n`,
    stderr: '',
    durationMs: 12,
    timedOut: false
  };
}
