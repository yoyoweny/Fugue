import { randomUUID } from 'node:crypto';
import {
  normalizeReasoningEffort,
  type AcpSessionConfigOption,
  type AgentInspectDeleteSafetyRpcResult,
  type AgentInstanceSummary,
  type ProjectWorkspace,
  type ReasoningEffortLevel
} from '@fugue/protocol';
import type { ModelRegistry } from '@fugue/providers';
import type { GatewaySessionController, RpcMethodHandler } from '../gateway.js';
import {
  OrchestratorValidationError,
  type LocalWorkspaceOrchestrator
} from '../orchestrator.js';
import type { LocalProviderVault } from '../provider-vault.js';
import type { RuntimeSettingsStore } from '../runtime-config.js';
import { GitWorktreeManager, inspectGitRepository } from '../worktree-manager.js';

export interface ProjectRpcRegistrationContext {
  registerMethod: (method: string, handler: RpcMethodHandler) => void;
  orchestrator: LocalWorkspaceOrchestrator;
  worktreeManager: GitWorktreeManager;
  sessionHost?: GatewaySessionController;
  providerVault?: LocalProviderVault;
  runtimeSettings?: RuntimeSettingsStore;
  modelRegistry?: ModelRegistry;
  generalWorkspaceRoot?: string;
}

export function sanitizeWorkspaceErrorDetail(detail: string): string {
  return detail
    .replace(/\bgit[_\s]+worktrees?\b/gi, 'isolated branch workspace')
    .replace(/\bworktrees?\b/gi, 'isolated branch workspace')
    .replace(/\bshared_tree\b/gi, 'shared workspace');
}

export function summarizeWorktreeUnsafety(safety: AgentInspectDeleteSafetyRpcResult): string {
  const parts: string[] = [];
  if (safety.uninspectable) {
    parts.push('isolated branch workspace directory or Git metadata could not be inspected safely');
  }
  if (safety.dirtyFiles.length > 0) {
    const preview = safety.dirtyFiles.slice(0, 5).join(', ');
    const extra = safety.dirtyFiles.length > 5 ? ` (+${safety.dirtyFiles.length - 5} more)` : '';
    parts.push(`${safety.dirtyFiles.length} modified/staged file(s): ${preview}${extra}`);
  }
  if (safety.untrackedFiles.length > 0) {
    const preview = safety.untrackedFiles.slice(0, 5).join(', ');
    const extra =
      safety.untrackedFiles.length > 5 ? ` (+${safety.untrackedFiles.length - 5} more)` : '';
    parts.push(`${safety.untrackedFiles.length} untracked file(s): ${preview}${extra}`);
  }
  if (safety.unmergedCommitCount > 0) {
    parts.push(`${safety.unmergedCommitCount} unmerged commit(s)`);
  }
  return parts.length > 0 ? parts.join('; ') : 'uncommitted or unmerged local changes detected';
}

export async function inspectAgentWorktreeDeleteSafety(
  orchestrator: LocalWorkspaceOrchestrator,
  worktreeManager: GitWorktreeManager,
  agent: AgentInstanceSummary
): Promise<AgentInspectDeleteSafetyRpcResult> {
  if (!agent.worktreePath || agent.worktreePath.trim().length === 0) {
    return {
      agentId: agent.agentId,
      hasWorktree: false,
      safeToDelete: true,
      dirtyFiles: [],
      untrackedFiles: [],
      unmergedCommitCount: 0
    };
  }

  const project = orchestrator.store.getProject(agent.projectId);
  if (!project) {
    return {
      agentId: agent.agentId,
      hasWorktree: true,
      safeToDelete: false,
      dirtyFiles: [],
      untrackedFiles: [],
      unmergedCommitCount: 0,
      uninspectable: true,
      worktreePath: agent.worktreePath,
      ...(agent.worktreeBranch ? { branchName: agent.worktreeBranch } : {})
    };
  }

  const safety = await worktreeManager.inspectWorktreeSafety({
    workspaceRoot: project.workspaceRoot,
    worktreePath: agent.worktreePath,
    ...(agent.worktreeBranch ? { branchName: agent.worktreeBranch } : {}),
    ...(agent.baseBranch ? { baseRef: agent.baseBranch } : {})
  });

  const safeToDelete =
    !safety.hasUncommittedChanges &&
    safety.trackedDirtyFiles.length === 0 &&
    safety.untrackedFiles.length === 0 &&
    safety.unmergedCommitCount === 0 &&
    !safety.uninspectable;

  return {
    agentId: agent.agentId,
    hasWorktree: true,
    safeToDelete,
    dirtyFiles: [...safety.trackedDirtyFiles],
    untrackedFiles: [...safety.untrackedFiles],
    unmergedCommitCount: safety.unmergedCommitCount,
    ...(safety.uninspectable ? { uninspectable: true } : {}),
    worktreePath: agent.worktreePath,
    ...(agent.worktreeBranch ? { branchName: agent.worktreeBranch } : {})
  };
}

export async function provisionAgentGitWorktree(params: {
  worktreeManager: GitWorktreeManager;
  providerVault?: LocalProviderVault;
  project: ProjectWorkspace;
  aliasPrefix: string;
  baseRef?: string;
  actionLabel: 'enable' | 'switch';
  checkVaultOutsideWorkspace?: boolean;
}): Promise<{ worktreePath: string; branchName: string; currentBranch?: string }> {
  const gitInfo = await inspectGitRepository(params.project.workspaceRoot);
  if (
    !gitInfo.isGitRepo ||
    gitInfo.worktreeSupported === false ||
    gitInfo.branches.length === 0
  ) {
    const verb =
      params.actionLabel === 'enable'
        ? 'Cannot enable isolated branch workspace'
        : 'Cannot switch agent to isolated branch workspace';
    throw new OrchestratorValidationError(
      `${verb}: workspace must be a Git repository root with at least one commit.`
    );
  }
  const rawAlias = `${params.aliasPrefix}-${randomUUID().slice(0, 6)}`;
  const safeAlias = /[a-zA-Z0-9]/.test(rawAlias)
    ? rawAlias
    : `agent-${randomUUID().slice(0, 8)}`;
  try {
    const wt = await params.worktreeManager.createWorktree({
      projectId: params.project.projectId,
      workspaceRoot: params.project.workspaceRoot,
      alias: safeAlias,
      baseRef: params.baseRef ?? gitInfo.currentBranch
    });
    if (params.checkVaultOutsideWorkspace) {
      params.providerVault?.assertOutsideWorkspace(wt.worktreePath);
    }
    return {
      worktreePath: wt.worktreePath,
      branchName: wt.branchName,
      ...(gitInfo.currentBranch ? { currentBranch: gitInfo.currentBranch } : {})
    };
  } catch (err) {
    if (err instanceof OrchestratorValidationError) {
      throw err;
    }
    const detail = sanitizeWorkspaceErrorDetail(err instanceof Error ? err.message : String(err));
    throw new OrchestratorValidationError(
      `Failed to provision isolated branch workspace: ${detail}`
    );
  }
}

export async function detachAgentWorktreeForSharedTree(params: {
  worktreeManager: GitWorktreeManager;
  project: ProjectWorkspace;
  agent: AgentInstanceSummary;
  forceWorktreeRemoval: boolean;
  beforeRemove?: () => Promise<void>;
}): Promise<void> {
  const { worktreeManager, project, agent, forceWorktreeRemoval } = params;
  if (!agent.worktreePath) {
    return;
  }
  if (!forceWorktreeRemoval) {
    const safety = await worktreeManager.inspectWorktreeSafety({
      workspaceRoot: project.workspaceRoot,
      worktreePath: agent.worktreePath,
      ...(agent.worktreeBranch ? { branchName: agent.worktreeBranch } : {}),
      ...(agent.baseBranch ? { baseRef: agent.baseBranch } : {})
    });
    if (safety.hasUncommittedChanges || safety.unmergedCommitCount > 0) {
      const reasons: string[] = [];
      if (safety.uninspectable) {
        reasons.push('isolated branch workspace directory could not be inspected cleanly');
      }
      if (safety.dirtyFiles.length > 0) {
        const preview = safety.dirtyFiles.slice(0, 5).join(', ');
        const extra =
          safety.dirtyFiles.length > 5 ? ` (+${safety.dirtyFiles.length - 5} more)` : '';
        reasons.push(`${safety.dirtyFiles.length} uncommitted file(s): ${preview}${extra}`);
      }
      if (safety.unmergedCommitCount > 0) {
        const baseLabel = safety.baseRefUsed ?? agent.baseBranch ?? 'HEAD';
        reasons.push(
          `${safety.unmergedCommitCount} unmerged commit(s) ahead of "${baseLabel}"`
        );
      }
      throw new OrchestratorValidationError(
        `Refusing to remove dirty isolated branch workspace "${agent.worktreePath}" when switching to shared workspace (${reasons.join('; ')}). Commit, merge, or stash your changes first, or confirm discarding local changes to proceed.`
      );
    }
  }
  await params.beforeRemove?.();
  try {
    await worktreeManager.removeWorktree({
      workspaceRoot: project.workspaceRoot,
      worktreePath: agent.worktreePath,
      ...(agent.worktreeBranch ? { branchName: agent.worktreeBranch } : {}),
      force: forceWorktreeRemoval,
      deleteBranch: true
    });
  } catch (err) {
    if (!forceWorktreeRemoval) {
      const detail = err instanceof Error ? err.message : String(err);
      if (!/is not registered under project repo|not a Git repository/i.test(detail)) {
        throw new OrchestratorValidationError(
          `Failed to safely remove isolated branch workspace when switching to shared workspace: ${sanitizeWorkspaceErrorDetail(detail)}`
        );
      }
    }
  }
}

export function resolveEffortSyncFromAcpOptions(
  reasoningEffort: ReasoningEffortLevel | undefined,
  acpConfigOptions: Readonly<Record<string, string>> | undefined,
  existingOptions?: readonly AcpSessionConfigOption[]
): ReasoningEffortLevel | undefined {
  if (reasoningEffort !== undefined) return reasoningEffort;
  if (!acpConfigOptions) return undefined;
  for (const [key, value] of Object.entries(acpConfigOptions)) {
    const isThoughtCategory = existingOptions?.some(
      (opt) => opt.id === key && opt.category === 'thought_level'
    );
    if (isThoughtCategory || /thought|reason|effort/i.test(key)) {
      return normalizeReasoningEffort(value) ?? 'default';
    }
  }
  return undefined;
}

export function persistAgentAcpConfigOptions(
  orchestrator: LocalWorkspaceOrchestrator,
  agent: AgentInstanceSummary,
  acpConfigOptions: Readonly<Record<string, string>>,
  discoveredOptions?: readonly AcpSessionConfigOption[]
): void {
  if (agent.engineType === 'native') {
    return;
  }
  const existingHandle = orchestrator.store.getEngineHandle(agent.agentId, agent.engineType);
  const project = orchestrator.store.getProject(agent.projectId);
  const effectiveCwd =
    agent.isolationMode === 'git_worktree' && agent.worktreePath
      ? agent.worktreePath
      : (project?.workspaceRoot ?? existingHandle?.cwd ?? '');
  const baseOptions =
    existingHandle?.configOptions && existingHandle.configOptions.length > 0
      ? existingHandle.configOptions
      : (discoveredOptions ?? []);
  const discoveredById = new Map((discoveredOptions ?? []).map((opt) => [opt.id, opt]));
  const mergedOptions: AcpSessionConfigOption[] = baseOptions.map((opt) => {
    const discovered = discoveredById.get(opt.id);
    const base =
      discovered !== undefined && discovered.options.length > opt.options.length ? discovered : opt;
    return {
      ...base,
      options: base.options.map((choice) => ({ ...choice })),
      currentValue:
        (Object.hasOwn(acpConfigOptions, opt.id) ? acpConfigOptions[opt.id] : undefined) ??
        opt.currentValue ??
        base.currentValue
    };
  });
  const existingIds = new Set(mergedOptions.map((opt) => opt.id));
  for (const [configId, value] of Object.entries(acpConfigOptions)) {
    if (!existingIds.has(configId)) {
      const discovered = discoveredById.get(configId);
      mergedOptions.push(
        discovered
          ? {
              ...discovered,
              options: discovered.options.map((choice) => ({ ...choice })),
              currentValue: value
            }
          : {
              id: configId,
              name: configId,
              currentValue: value,
              options: [{ value, name: value }]
            }
      );
    }
  }
  orchestrator.store.upsertEngineHandle({
    agentId: agent.agentId,
    engineType: agent.engineType,
    cwd: effectiveCwd,
    configOptions: mergedOptions
  });
}
