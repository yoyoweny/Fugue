import { randomUUID } from 'node:crypto';
import type {
  AgentForkRpcParams,
  AgentInstanceSummary,
  CanonicalMessage,
  WorkspaceIsolationMode
} from '@fugue/protocol';
import {
  GENERAL_WORKSPACE_PROJECT_ID,
  OrchestratorNotFoundError,
  OrchestratorValidationError
} from '../orchestrator.js';
import type { StoredSessionMessage } from '../store.js';
import type { ForkRewindServiceDeps } from './types.js';

function inferRunIdFromMessageId(messageId: string): string | undefined {
  const match = /^(.+?)_msg_(?:user|assistant|tool)_/.exec(messageId);
  return match?.[1];
}

function resolveEntryRunId(entry: StoredSessionMessage): string | undefined {
  return entry.runId ?? inferRunIdFromMessageId(entry.message.id);
}

function resolveStoredMessageIndex(
  stored: readonly StoredSessionMessage[],
  sourceAgentId: string,
  targetId: string
): number {
  const exactIdx = stored.findIndex((entry) => entry.message.id === targetId);
  if (exactIdx >= 0) {
    return exactIdx;
  }

  // Also resolve live-streamed UI IDs (`stream-<agentId>-<runId>-<turn|tools|thinking>`)
  if (targetId.startsWith(`stream-${sourceAgentId}-`)) {
    const remainder = targetId.slice(`stream-${sourceAgentId}-`.length);
    const lastDash = remainder.lastIndexOf('-');
    if (lastDash > 0) {
      const parsedRunId = remainder.slice(0, lastDash);
      const parsedTail = remainder.slice(lastDash + 1);
      const runIndices: number[] = [];
      for (let i = 0; i < stored.length; i += 1) {
        const entry = stored[i];
        if (entry && resolveEntryRunId(entry) === parsedRunId) {
          runIndices.push(i);
        }
      }
      if (runIndices.length > 0) {
        if (/^\d+$/.test(parsedTail)) {
          const targetTurn = Number.parseInt(parsedTail, 10);
          const exactTurnIdx = [...runIndices]
            .reverse()
            .find((idx) => {
              const m = stored[idx]?.message;
              return m?.role === 'assistant' && m.turnIndex === targetTurn;
            });
          if (exactTurnIdx !== undefined) {
            return exactTurnIdx;
          }
          const assistantIndices = runIndices.filter(
            (idx) => stored[idx]?.message.role === 'assistant'
          );
          return (
            assistantIndices[targetTurn - 1] ??
            assistantIndices[assistantIndices.length - 1] ??
            runIndices[runIndices.length - 1]!
          );
        }
        return runIndices[runIndices.length - 1]!;
      }
    }
  }

  return -1;
}

/**
 * P1-08: Clones an existing agent into a sibling agent, resolving merged-bubble intermediate
 * assistant IDs through the final assistant turn of that same `runId` (preserving valid
 * `tool_call`/`tool_result` pairs) and creating a fresh sibling `git_worktree` from the
 * source worktree's `HEAD` when the source uses `git_worktree` (never silently falling back
 * to `shared_tree` unless `isolationMode: 'shared_tree'` is explicitly requested).
 */
export async function executeForkAgent(
  deps: ForkRewindServiceDeps,
  params: AgentForkRpcParams
): Promise<AgentInstanceSummary> {
  const sourceAgentId = params.agentId.trim();
  if (!sourceAgentId) {
    throw new OrchestratorValidationError('agent.fork requires a non-empty agentId.');
  }
  const { orchestrator } = deps;
  const source = orchestrator.store.getAgent(sourceAgentId);
  if (!source) {
    throw new OrchestratorNotFoundError(`Agent not found: ${sourceAgentId}`);
  }
  const project = orchestrator.store.getProject(source.projectId);
  if (!project) {
    throw new OrchestratorNotFoundError(`Project not found: ${source.projectId}`);
  }

  const stored = orchestrator.store.listAgentMessagesWithMeta(source.agentId);
  let sliceEnd = stored.length;
  const rawUpTo = params.upToMessageId?.trim();
  const rawLastMsg = params.lastMessageId?.trim();

  if ((rawUpTo && rawUpTo.length > 0) || (rawLastMsg && rawLastMsg.length > 0)) {
    const primaryTarget = rawUpTo && rawUpTo.length > 0 ? rawUpTo : rawLastMsg!;
    let matchedIdx = resolveStoredMessageIndex(stored, source.agentId, primaryTarget);
    if (matchedIdx < 0) {
      throw new OrchestratorNotFoundError(
        `Message "${primaryTarget}" not found for agent "${sourceAgentId}".`
      );
    }

    let explicitLaterMessageProvided = false;
    if (rawLastMsg && rawLastMsg.length > 0 && rawLastMsg !== primaryTarget) {
      const lastIdx = resolveStoredMessageIndex(stored, source.agentId, rawLastMsg);
      if (lastIdx > matchedIdx) {
        matchedIdx = lastIdx;
        explicitLaterMessageProvided = true;
      }
    }

    // P1-08: When UI merged bubbles retain the run's first assistant turn ID, advance through
    // the final assistant message of that same runId (stopping before any new user turn).
    const matchedEntry = stored[matchedIdx];
    if (matchedEntry && matchedEntry.message.role !== 'user' && !explicitLaterMessageProvided) {
      const targetRunId = params.runId?.trim() || resolveEntryRunId(matchedEntry);
      if (targetRunId) {
        let cursor = matchedIdx + 1;
        let lastAssistantInRun = matchedIdx;
        while (cursor < stored.length) {
          const candidate = stored[cursor];
          if (!candidate || candidate.message.role === 'user') {
            break;
          }
          const candidateRunId = resolveEntryRunId(candidate);
          if (candidateRunId !== targetRunId) {
            break;
          }
          if (candidate.message.role === 'assistant') {
            lastAssistantInRun = cursor;
          }
          cursor += 1;
        }
        if (lastAssistantInRun > matchedIdx) {
          matchedIdx = lastAssistantInRun;
        }
      }
    }

    sliceEnd = matchedIdx + 1;

    // Always keep valid tool_call -> tool_result pairs if the boundary turn ended with tool calls
    const boundaryMsg = stored[matchedIdx]?.message;
    if (boundaryMsg?.role === 'assistant') {
      const callIds = new Set<string>();
      for (const b of boundaryMsg.blocks) {
        if (b.type === 'tool_call') {
          callIds.add(b.callId);
        }
      }
      while (callIds.size > 0 && sliceEnd < stored.length) {
        const nextMsg = stored[sliceEnd]?.message;
        if (!nextMsg || nextMsg.role !== 'tool') {
          break;
        }
        const matchesBoundary = nextMsg.blocks.some(
          (b) => b.type === 'tool_result' && callIds.has(b.callId)
        );
        if (!matchesBoundary) {
          break;
        }
        sliceEnd += 1;
      }
    }
  }

  const customName = params.displayName?.trim();
  const cleanedBase =
    source.displayName.replace(/\s*\((?:分支|Fork)\)\s*$/u, '').trim() || source.displayName;
  const defaultSuffix = /[\u4e00-\u9fff]/.test(cleanedBase) ? '(分支)' : '(Fork)';
  const displayName =
    customName && customName.length > 0 ? customName : `${cleanedBase} ${defaultSuffix}`;

  const forkTag = randomUUID().replace(/-/g, '').slice(0, 10);
  const targetIsolationMode: WorkspaceIsolationMode =
    params.isolationMode ?? source.isolationMode;

  let worktreePath: string | undefined;
  let worktreeBranch: string | undefined;
  let baseBranch = source.baseBranch;

  const sanitizeWorkspaceDetail = (detail: string): string =>
    detail
      .replace(/\bgit[_\s]+worktrees?\b/gi, 'isolated branch workspace')
      .replace(/\bworktrees?\b/gi, 'isolated branch workspace')
      .replace(/\bshared_tree\b/gi, 'shared workspace');

  if (targetIsolationMode === 'git_worktree') {
    if (source.projectId === GENERAL_WORKSPACE_PROJECT_ID) {
      throw new OrchestratorValidationError(
        'Standalone chats cannot use an isolated branch workspace on fork.'
      );
    }
    const worktreeManager = deps.getWorktreeManager();
    if (!worktreeManager) {
      throw new OrchestratorValidationError(
        'Cannot fork into an isolated branch workspace because branch isolation is not configured. Switch to the shared workspace to continue.'
      );
    }

    let baseRef = source.worktreeBranch ?? source.baseBranch ?? 'HEAD';
    if (source.worktreePath) {
      try {
        baseRef = await worktreeManager.resolveWorktreeHeadCommit(source.worktreePath);
      } catch (err) {
        const detail = sanitizeWorkspaceDetail(err instanceof Error ? err.message : String(err));
        throw new OrchestratorValidationError(
          `Cannot fork isolated branch workspace from "${source.worktreePath}" (${detail}). Switch to the shared workspace if you want to continue without branch isolation.`
        );
      }
    }

    try {
      const wt = await worktreeManager.createWorktree({
        projectId: source.projectId,
        workspaceRoot: project.workspaceRoot,
        alias: `fork-${forkTag}`,
        baseRef
      });
      worktreePath = wt.worktreePath;
      worktreeBranch = wt.branchName;
      baseBranch = source.baseBranch ?? source.worktreeBranch ?? baseRef;
    } catch (err) {
      const detail = sanitizeWorkspaceDetail(err instanceof Error ? err.message : String(err));
      throw new OrchestratorValidationError(
        `Failed to provision isolated branch workspace for forked agent (${detail}). Switch to the shared workspace instead.`
      );
    }
  }

  let forked: AgentInstanceSummary;
  try {
    forked = await orchestrator.createAgent({
      projectId: source.projectId,
      displayName,
      engineType: source.engineType,
      modelId: source.modelId,
      ...(source.providerId !== undefined ? { providerId: source.providerId } : {}),
      isolationMode: targetIsolationMode,
      ...(baseBranch !== undefined ? { baseBranch } : {}),
      ...(worktreePath !== undefined ? { worktreePath } : {}),
      ...(worktreeBranch !== undefined ? { worktreeBranch } : {}),
      ...(source.reasoningEffort !== undefined
        ? { reasoningEffort: source.reasoningEffort }
        : {}),
      ...(source.permissionMode !== undefined ? { permissionMode: source.permissionMode } : {})
    });
  } catch (err) {
    if (worktreePath) {
      const worktreeManager = deps.getWorktreeManager();
      await worktreeManager
        ?.removeWorktree({
          workspaceRoot: project.workspaceRoot,
          worktreePath,
          ...(worktreeBranch ? { branchName: worktreeBranch } : {}),
          force: true,
          deleteBranch: true
        })
        .catch(() => {});
    }
    throw err;
  }

  const clonedMessages: CanonicalMessage[] = stored.slice(0, sliceEnd).map((entry, idx) => {
    const cloned = structuredClone(entry.message);
    const turnTag = Number.isFinite(cloned.turnIndex) && cloned.turnIndex > 0 ? cloned.turnIndex : idx + 1;
    const resolvedModelId = cloned.originModelId ?? (cloned.role === 'assistant' ? entry.modelId : undefined);
    const resolvedEngine = cloned.originEngineType ?? entry.originEngineType;
    return {
      ...cloned,
      id: `fork_${forkTag}_t${turnTag}_msg_${cloned.role}_${idx}`,
      ...(resolvedModelId !== undefined ? { originModelId: resolvedModelId } : {}),
      ...(resolvedEngine !== undefined ? { originEngineType: resolvedEngine } : {})
    };
  });

  if (clonedMessages.length > 0) {
    orchestrator.store.replaceAgentMessages({
      projectId: forked.projectId,
      agentId: forked.agentId,
      messages: clonedMessages,
      modelId: forked.modelId
    });
  }

  return forked;
}
